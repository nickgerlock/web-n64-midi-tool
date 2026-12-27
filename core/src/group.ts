import { success, type Result } from './result.ts';
import { sustainedEnd } from './sustain.ts';
import {
  CONTROL_DEFAULTS,
  DEFAULT_PITCH_BEND_RANGE,
  sequenceEnd,
  type ControlName,
  type NoteEvent,
  type Sequence,
  type SequenceEvent,
  type Track,
} from './song.ts';

/**
 * Makes a sequence with one track for each instrument. The notes of all tracks that use an instrument go on its track. /slop
 * In many formats, a track is a voice that changes its instrument often. In a DAW, one track for each sound is easier to use. /slop
 *
 * A note goes on an extra track of its instrument when it cannot share a MIDI channel with the notes that sound with it: /slop
 * - A note on the same key sounds. This includes doubled notes: the same key at the same tick on two tracks. /slop
 * - A setting that applies to the full channel is different while the two notes sound: the pitch bend, the coarse tuning, or a control. /slop
 *   A note sounds until the sustain pedal of its track releases it, so a note that the pedal holds cannot share a /slop
 *   channel with a note that the pedal of another track does not hold. /slop
 *   A pan or a volume that does not change during a note is a value of that note, so it does not make an extra track. /slop
 * Echoes go on their own tracks, one for each instrument and delay. See findEchoes. /slop
 *
 * The result does not have format-specific events, because they belong to the tracks of the format. /slop
 */
export function groupByInstrument(sequence: Sequence): Result<Sequence> {
  const notes = sourceNotes(sequence);
  const groups = new Map<string, SourceNote[]>();
  for (const note of notes) {
    const key = instrumentKey(note);
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(note);
  }

  const tracks: Track[] = [];
  for (const group of groups.values()) {
    const echoes = findEchoes(group, ECHO_MAX_BEATS * sequence.ticksPerBeat);
    const label = instrumentLabel(group[0]!);
    const mainLanes = assignLanes(group.filter((note) => !echoes.has(note)));
    // [COPY] [USER-FACING] /slop
    mainLanes.forEach((lane, index) => tracks.push(laneTrack(lane, index === 0 ? label : `${label} (${index + 1})`)));

    const byDelay = new Map<number, SourceNote[]>();
    for (const [note, delay] of echoes) (byDelay.get(delay) ?? byDelay.set(delay, []).get(delay)!).push(note);
    for (const [delay, copies] of [...byDelay].sort((a, b) => a[0] - b[0])) {
      // [COPY] [USER-FACING] /slop
      const name = `${label} (echo, ${delay} ticks later)`;
      const lanes = assignLanes(copies.sort(byStart));
      lanes.forEach((lane, index) => tracks.push(laneTrack(lane, index === 0 ? name : `${name} (${index + 1})`)));
    }
  }

  return success({ ...sequence, tracks });
}

/** The longest echo delay that findEchoes looks for, in beats. /slop */
const ECHO_MAX_BEATS = 2;
/** An instrument must have this number of notes or more before findEchoes looks for echoes. /slop */
const ECHO_MIN_NOTES = 8;
/** The part of the notes of an instrument that must have a copy at a delay, so that the delay is an echo. /slop */
const ECHO_MIN_SHARE = 0.3;

type StateKind = ControlName | 'pitchBend' | 'coarseTune';
const STATE_KINDS: readonly StateKind[] = [
  'volume',
  'pan',
  'expression',
  'reverb',
  'chorus',
  'modulation',
  'vibratoRate',
  'vibratoDelay',
  'sustain',
  'pitchBend',
  'coarseTune',
];

/** The value of a kind of state before the first change on its track. /slop */
function stateDefault(kind: StateKind): number {
  return kind === 'pitchBend' || kind === 'coarseTune' ? 0 : CONTROL_DEFAULTS[kind];
}

/** A change of a control, of the pitch bend or of the coarse tuning. A pitch bend value is in semitones. /slop */
interface Change {
  tick: number;
  value: number;
  rampLength?: number;
}

/** The changes of each kind on one track of the input, in order of tick. /slop */
type SourceState = Record<StateKind, Change[]>;

interface SourceNote {
  note: NoteEvent;
  /** The tick where the note stops sounding. If the sustain pedal holds the note, this is after the end of the note. /slop */
  end: number;
  /** The index of the input track. /slop */
  source: number;
  state: SourceState;
  pitchBendRange: number;
  percussion: boolean;
  program?: number;
  bank?: number;
}

/** All notes of the sequence with their instrument and the state of their track, in order of start. /slop */
function sourceNotes(sequence: Sequence): SourceNote[] {
  const notes: SourceNote[] = [];
  const limit = sequenceEnd(sequence);
  sequence.tracks.forEach((track, source) => {
    const trackNotes: SourceNote[] = [];
    const pitchBendRange = track.pitchBendRange ?? DEFAULT_PITCH_BEND_RANGE;
    const state = Object.fromEntries(STATE_KINDS.map((kind) => [kind, [] as Change[]])) as SourceState;
    let program: number | undefined;
    let bank: number | undefined;
    for (const event of [...track.events].sort((a, b) => a.tick - b.tick)) {
      const ramp = 'rampLength' in event && event.rampLength !== undefined ? { rampLength: event.rampLength } : {};
      if (event.type === 'control') state[event.control].push({ tick: event.tick, value: event.value, ...ramp });
      else if (event.type === 'pitchBend') state.pitchBend.push({ tick: event.tick, value: event.amount * pitchBendRange, ...ramp });
      else if (event.type === 'coarseTune') state.coarseTune.push({ tick: event.tick, value: event.semitones });
      else if (event.type === 'instrument') {
        program = event.program;
        bank = event.bank;
      } else if (event.type === 'note') {
        trackNotes.push({
          note: event,
          end: event.tick + event.length,
          source,
          state,
          pitchBendRange,
          percussion: track.percussion ?? false,
          ...(program !== undefined && { program }),
          ...(bank !== undefined && { bank }),
        });
      }
    }
    for (const note of trackNotes) note.end = sustainedEnd(note.end, state.sustain, limit);
    notes.push(...trackNotes);
  });
  return notes.sort(byStart);
}

function byStart(a: SourceNote, b: SourceNote): number {
  return a.note.tick - b.note.tick || a.source - b.source || a.note.key - b.note.key;
}

function instrumentKey(note: SourceNote): string {
  return `${note.percussion ? 'percussion' : 'melodic'}:${note.bank ?? ''}:${note.program ?? ''}`;
}

function instrumentLabel(note: SourceNote): string {
  const instrument =
    // [COPY] [USER-FACING] /slop
    note.program === undefined ? 'No instrument' : note.bank !== undefined ? `Bank ${note.bank}, instrument ${note.program}` : `Instrument ${note.program}`;
  return note.percussion ? `Percussion: ${instrument}` : instrument;
}

/**
 * Finds echoes: copies of notes on other tracks at a fixed delay, with the same key and length and a lower level. /slop
 * The level is the velocity, multiplied by the volume and the expression at the start of the note. Thus, a copy can be /slop
 * quieter because of its velocity (Wetrix) or because of the volume of its track (Diddy Kong Racing). /slop
 * Only a note that is not a possible copy of an earlier note can be an original. Thus, the copies of an echo with two /slop
 * delays (for example 24 and 36 ticks) do not make a third delay (12 ticks). /slop
 * A delay is an echo if ECHO_MIN_SHARE or more of the notes of the instrument are originals with a copy at that delay. /slop
 * Gives the delay of each copy. /slop
 */
function findEchoes(notes: SourceNote[], maxDelay: number): Map<SourceNote, number> {
  const copies = new Map<SourceNote, number>();
  if (notes.length < ECHO_MIN_NOTES) return copies;
  const byKey = new Map<number, SourceNote[]>();
  for (const note of notes) (byKey.get(note.note.key) ?? byKey.set(note.note.key, []).get(note.note.key)!).push(note);

  /** The possible copies of each note, by delay. /slop */
  const candidates = new Map<SourceNote, Map<number, SourceNote[]>>();
  const possibleCopies = new Set<SourceNote>();
  for (const sameKey of byKey.values()) {
    sameKey.forEach((original, index) => {
      const delays = new Map<number, SourceNote[]>();
      for (let next = index + 1; next < sameKey.length; next++) {
        const copy = sameKey[next]!;
        const delay = copy.note.tick - original.note.tick;
        if (delay > maxDelay) break;
        if (delay === 0 || copy.source === original.source) continue;
        if (copy.note.length !== original.note.length || level(copy) >= level(original)) continue;
        (delays.get(delay) ?? delays.set(delay, []).get(delay)!).push(copy);
        possibleCopies.add(copy);
      }
      candidates.set(original, delays);
    });
  }

  const originals = [...candidates].filter(([note]) => !possibleCopies.has(note));
  const support = new Map<number, number>();
  for (const [, delays] of originals) for (const delay of delays.keys()) support.set(delay, (support.get(delay) ?? 0) + 1);
  for (const [delay, count] of support) {
    if (count < ECHO_MIN_SHARE * notes.length) continue;
    for (const [, delays] of originals) for (const copy of delays.get(delay) ?? []) if (!copies.has(copy)) copies.set(copy, delay);
  }
  return copies;
}

function level(note: SourceNote): number {
  const tick = note.note.tick;
  return note.note.velocity * valueOf(note, 'volume', tick) * valueOf(note, 'expression', tick);
}

/** Puts each note on the first lane where it does not conflict with the notes that sound. Notes must be in order of start. /slop */
function assignLanes(notes: SourceNote[]): SourceNote[][] {
  const lanes: { notes: SourceNote[]; sounding: SourceNote[] }[] = [];
  for (const note of notes) {
    let lane = lanes.find((candidate) => {
      candidate.sounding = candidate.sounding.filter((other) => other.end > note.note.tick);
      return !candidate.sounding.some((other) => conflicts(other, note));
    });
    if (!lane) {
      lane = { notes: [], sounding: [] };
      lanes.push(lane);
    }
    lane.notes.push(note);
    lane.sounding.push(note);
  }
  return lanes.map((lane) => lane.notes);
}

/** True if two notes cannot sound on one MIDI channel at the same time. /slop */
function conflicts(a: SourceNote, b: SourceNote): boolean {
  const start = Math.max(a.note.tick, b.note.tick);
  const end = Math.min(a.end, b.end);
  if (start >= end) return false;
  if (a.note.key === b.note.key) return true;
  return STATE_KINDS.some((kind) => {
    if ((kind === 'pan' || kind === 'volume') && isStatic(a, kind) && isStatic(b, kind)) return false;
    return !sameTimeline(a, b, kind, start, end);
  });
}

/** True if the pan or volume of the note does not change while it sounds. /slop */
function isStatic(note: SourceNote, kind: 'pan' | 'volume'): boolean {
  return changesDuring(note.state[kind], note.note.tick, note.end).length === 0;
}

function sameTimeline(a: SourceNote, b: SourceNote, kind: StateKind, start: number, end: number): boolean {
  if (valueOf(a, kind, start) !== valueOf(b, kind, start)) return false;
  const changesA = changesDuring(a.state[kind], start, end);
  const changesB = changesDuring(b.state[kind], start, end);
  return (
    changesA.length === changesB.length &&
    changesA.every((change, index) => {
      const other = changesB[index]!;
      return change.tick === other.tick && change.value === other.value && change.rampLength === other.rampLength;
    })
  );
}

/**
 * The value of a kind of state for a note at a tick in the note. /slop
 * The pan or volume of the note itself is used until the track changes the value after the start of the note. /slop
 */
function valueOf(note: SourceNote, kind: StateKind, tick: number): number {
  const change = lastChangeAt(note.state[kind], tick);
  if (kind === 'pan' || kind === 'volume') {
    const own = note.note[kind];
    if (own !== undefined && (!change || change.tick <= note.note.tick)) return own;
  }
  if (change) return change.value;
  return stateDefault(kind);
}

/** The last change at or before `tick`. /slop */
function lastChangeAt(changes: Change[], tick: number): Change | undefined {
  return changes[firstChangeAfter(changes, tick) - 1];
}

/** The index of the first change after `tick`, or the number of changes if there is none. /slop */
function firstChangeAfter(changes: Change[], tick: number): number {
  let low = 0;
  let high = changes.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (changes[middle]!.tick <= tick) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** The changes after `start` and before `end`. /slop */
function changesDuring(changes: Change[], start: number, end: number): Change[] {
  const result: Change[] = [];
  for (let index = firstChangeAfter(changes, start); index < changes.length && changes[index]!.tick < end; index++) {
    result.push(changes[index]!);
  }
  return result;
}

/**
 * Makes the track of one lane. Each note brings the state of its input track: the value at its start, and the changes /slop
 * while it sounds. Notes that sound together have the same state (assignLanes makes sure of this), except a pan or /slop
 * volume that does not change during a note. If such a value is different from a note that started before and still /slop
 * sounds, the value goes on the note. Otherwise, it goes on the track. /slop
 */
function laneTrack(lane: SourceNote[], name: string): Track {
  const first = lane[0]!;
  const pitchBendRange = Math.max(...lane.map((note) => note.pitchBendRange));
  const changes: { kind: StateKind; change: Change }[] = [];
  const noteEvents: NoteEvent[] = [];

  lane.forEach((note, index) => {
    const { pan: _pan, volume: _volume, ...plain } = note.note;
    const output: NoteEvent = { ...plain };
    const earlierSounding = lane.slice(0, index).filter((other) => other.end > note.note.tick);
    for (const kind of STATE_KINDS) {
      const value = valueOf(note, kind, note.note.tick);
      if ((kind === 'pan' || kind === 'volume') && isStatic(note, kind)) {
        if (earlierSounding.some((other) => valueOf(other, kind, note.note.tick) !== value)) {
          output[kind] = value;
          continue;
        }
      }
      changes.push({ kind, change: { tick: note.note.tick, value } });
      // The pedal release that stops a held note is at the end of the note, so it must stay too. /slop
      const end = kind === 'sustain' ? note.end + 1 : note.end;
      for (const change of changesDuring(note.state[kind], note.note.tick, end)) changes.push({ kind, change });
    }
    noteEvents.push(output);
  });

  const stateEvents: SequenceEvent[] = [];
  const current = new Map<StateKind, number>();
  const written = new Set<string>();
  for (const { kind, change } of changes.sort((a, b) => a.change.tick - b.change.tick)) {
    const id = `${kind}:${change.tick}:${change.value}:${change.rampLength}`;
    if (written.has(id)) continue;
    const previous = current.get(kind) ?? stateDefault(kind);
    if (change.rampLength === undefined && change.value === previous) continue;
    written.add(id);
    current.set(kind, change.value);
    const ramp = change.rampLength !== undefined ? { rampLength: change.rampLength } : {};
    stateEvents.push(
      kind === 'pitchBend'
        ? { type: 'pitchBend', tick: change.tick, amount: change.value / pitchBendRange, ...ramp }
        : kind === 'coarseTune'
          ? { type: 'coarseTune', tick: change.tick, semitones: change.value }
          : { type: 'control', tick: change.tick, control: kind, value: change.value, ...ramp },
    );
  }

  const instrument: SequenceEvent[] =
    first.program === undefined ? [] : [{ type: 'instrument', tick: 0, program: first.program, ...(first.bank !== undefined && { bank: first.bank }) }];
  // The sort keeps the order of events at the same tick, so the state comes before the notes. /slop
  const events = [...instrument, ...stateEvents, ...noteEvents].sort((a, b) => a.tick - b.tick);
  return {
    name,
    ...(first.percussion && { percussion: true }),
    ...(pitchBendRange !== DEFAULT_PITCH_BEND_RANGE && { pitchBendRange }),
    events,
  };
}
