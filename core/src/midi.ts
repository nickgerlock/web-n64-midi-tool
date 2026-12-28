import { ByteWriter } from './bytes.ts';
import { CONTROL_DEFAULTS, DEFAULT_PITCH_BEND_RANGE, sequenceEnd, type ControlName, type NoteEvent, type Sequence, type SequenceEvent, type Track } from './song.ts';
import { success, type Result } from './result.ts';
import { WarningList } from './warnings.ts';

const CONTROLLER_NUMBERS = {
  volume: 7,
  pan: 10,
  expression: 11,
  reverb: 91,
  chorus: 93,
  modulation: 1,
  // The General MIDI 2 sound controllers for vibrato rate and vibrato delay. /slop
  vibratoRate: 76,
  vibratoDelay: 78,
  sustain: 64,
} as const satisfies Record<ControlName, number>;

export const DEFAULT_BEATS_PER_MINUTE = 120;
const RPN_PITCH_BEND_RANGE = 0;
/** The value of this RPN is 64 + the change of pitch in semitones. /slop */
const RPN_COARSE_TUNE = 2;
const PERCUSSION_CHANNEL = 9;
const MAX_TICKS_PER_BEAT = 0x7fff;
/** A tempo or pitch bend ramp has this number of steps in each beat. /slop */
const RAMP_STEPS_PER_BEAT = 32;

/**
 * The order of events that have the same tick: the track name first, then the message that makes a channel a drum /slop
 * channel (a synth resets the channel when it gets it), then note-offs, then restored values, then pitch bend and legato /slop
 * changes (they must come before the notes that they change), then all other events. Last, the note-offs of notes that /slop
 * a legato note continues: a synth connects the two notes only if the second note starts before the first note stops. /slop
 */
const EVENT_PRIORITY = { trackName: 0, channelType: 1, noteOff: 2, restore: 3, setup: 4, normal: 5, legatoNoteOff: 6 } as const satisfies Record<string, number>;

/** The MIDI controller for legato (a footswitch): when it is on, a synth connects the notes that overlap. /slop */
const LEGATO_CONTROLLER = 68;

interface MidiEvent {
  tick: number;
  priority: number;
  order: number;
  data: number[];
}

interface WriteContext {
  toMidiTick: (tick: number) => number;
  rampStep: number;
  endTick: number;
  warnings: WarningList;
}

/**
 * Writes a sequence as a Standard MIDI File (type 1). /slop
 * The warnings tell where the file is not fully the same as the sequence. /slop
 */
export function writeMidi(sequence: Sequence): Result<Uint8Array> {
  const { ticksPerBeat } = sequence;
  if (!Number.isInteger(ticksPerBeat) || ticksPerBeat <= 0) {
    throw new RangeError(`ticksPerBeat must be a positive integer, not ${ticksPerBeat}`);
  }

  const warnings = new WarningList();
  const divisor = Math.ceil(ticksPerBeat / MAX_TICKS_PER_BEAT);
  if (divisor > 1) {
    // [COPY] [USER-FACING] /slop
    warnings.add(`MIDI allows at most ${MAX_TICKS_PER_BEAT} ticks per beat, so the writer divided all times by ${divisor}.`);
  }
  const context: WriteContext = {
    toMidiTick: (tick) => Math.round(tick / divisor),
    rampStep: Math.max(1, Math.round(ticksPerBeat / RAMP_STEPS_PER_BEAT)),
    endTick: sequenceEnd(sequence),
    warnings,
  };

  const channels = assignChannels(sequence.tracks, warnings);
  const eventLists = [
    conductorEvents(sequence, context),
    ...sequence.tracks.map((track, index) => trackEvents(track, index, channels[index]!, context)),
  ];

  const out = new ByteWriter();
  out.ascii('MThd');
  out.u32(6);
  out.u16(1);
  out.u16(eventLists.length);
  out.u16(Math.round(ticksPerBeat / divisor));
  for (const events of eventLists) writeTrackChunk(out, events, context.toMidiTick(context.endTick));
  return success(out.toUint8Array(), warnings.list());
}

/**
 * Gives each track a MIDI channel. The melodic tracks use the 15 channels that are not channel 10 (number 9), in /slop
 * sequence. If there are more than 15, they share channels. /slop
 * The first percussion track uses channel 10, so a General MIDI player plays a song with one percussion track /slop
 * correctly. Each other percussion track uses a channel that no melodic track uses, and makes it a drum channel (see /slop
 * `drumChannelMessage`). If no channel is free, it shares channel 10. /slop
 */
function assignChannels(tracks: Track[], warnings: WarningList): number[] {
  const melodicChannels = Array.from({ length: 16 }, (_, channel) => channel).filter((c) => c !== PERCUSSION_CHANNEL);
  const melodicCount = tracks.filter((track) => !track.percussion).length;
  const freeChannels = melodicChannels.slice(Math.min(melodicCount, melodicChannels.length));
  let melodicIndex = 0;
  let percussionIndex = 0;
  let sharedPercussion = 0;
  const channels = tracks.map((track) => {
    if (!track.percussion) return melodicChannels[melodicIndex++ % melodicChannels.length]!;
    const extra = percussionIndex++ - 1;
    if (extra < 0) return PERCUSSION_CHANNEL;
    if (extra < freeChannels.length) return freeChannels[extra]!;
    sharedPercussion++;
    return PERCUSSION_CHANNEL;
  });
  if (melodicCount > melodicChannels.length) {
    // [COPY] [USER-FACING] /slop
    warnings.add(
      `${melodicCount} tracks need a channel, but MIDI has only ${melodicChannels.length} channels for instruments ` +
        `(channel 10 is for drums). Some tracks share a channel, so they can change the instruments and controls of each other.`,
    );
  }
  if (sharedPercussion > 0) {
    // [COPY] [USER-FACING] /slop
    warnings.add(`${sharedPercussion + 1} percussion tracks share channel 10, because no other channel is free. They can change the controls of each other.`);
  }
  return channels;
}

/** The events of the first MIDI track: tempo changes and loop markers. /slop */
function conductorEvents(sequence: Sequence, context: WriteContext): EventList {
  const events = new EventList(context);
  const tempo = [...sequence.tempo].sort((a, b) => a.tick - b.tick);
  let current = DEFAULT_BEATS_PER_MINUTE;

  tempo.forEach((change, index) => {
    if (!(change.beatsPerMinute > 0)) {
      // [COPY] [USER-FACING] /slop
      context.warnings.add(`A tempo of ${change.beatsPerMinute} beats per minute is not possible, so the writer left it out.`);
      return;
    }
    const cutoff = tempo[index + 1]?.tick ?? Infinity;
    for (const point of rampPoints(change.tick, change.rampLength, cutoff, current, change.beatsPerMinute, context.rampStep, (v) => v)) {
      const microseconds = Math.min(0xffffff, Math.max(1, Math.round(60_000_000 / point.value)));
      events.add(point.tick, metaEvent(0x51, [microseconds >>> 16, (microseconds >>> 8) & 0xff, microseconds & 0xff]));
    }
    current = change.beatsPerMinute;
  });

  if (sequence.loop) {
    events.add(sequence.loop.start, metaEvent(0x06, ascii('loopStart')));
    events.add(sequence.loop.end ?? context.endTick, metaEvent(0x06, ascii('loopEnd')));
  }
  return events;
}

function trackEvents(track: Track, index: number, channel: number, context: WriteContext): EventList {
  const events = new EventList(context);
  // [COPY] [USER-FACING] /slop
  const warn = (message: string) => context.warnings.add(`Track ${index + 1}: ${message}`);
  const clamp = (value: number, min: number, max: number, what: string) => {
    const result = Math.min(max, Math.max(min, Math.round(value)));
    // [COPY] [USER-FACING] /slop
    if (result !== value) warn(`some ${what} values were not integers from ${min} to ${max}, so the writer changed them to the nearest valid value.`);
    return result;
  };

  if (track.name) events.add(0, metaEvent(0x03, [...new TextEncoder().encode(track.name)]), EVENT_PRIORITY.trackName);
  if (track.percussion && channel !== PERCUSSION_CHANNEL) events.add(0, drumChannelMessage(channel), EVENT_PRIORITY.channelType);
  const bendRange = clamp(track.pitchBendRange ?? DEFAULT_PITCH_BEND_RANGE, 0, 127, 'pitch bend range');

  const sorted = shiftIntoKeyRange(track, warn).sort((a, b) => a.tick - b.tick);
  const cutoffs = nextTicksOfSameKind(sorted);
  const noteEnds = findNoteEnds(sorted, warn);
  const current: Partial<Record<ControlName, number>> = {};
  const history: Record<'pan' | 'volume', { tick: number; value: number }[]> = { pan: [], volume: [] };
  const restores: { tick: number; control: 'pan' | 'volume' }[] = [];
  const sounding: { end: number; pan: number; volume: number }[] = [];
  const bendPoints: { tick: number; semitones: number }[] = [];
  const notes = sorted.filter((event): event is NoteEvent => event.type === 'note' && noteEnds.has(event));
  const legatoStarts = new Map(notes.filter((note) => note.legato).map((note) => [note.tick, note.key]));
  let bend = 0;
  let legato = false;

  sorted.forEach((event, eventIndex) => {
    const cutoff = cutoffs[eventIndex] ?? Infinity;
    switch (event.type) {
      case 'control': {
        const controller = CONTROLLER_NUMBERS[event.control];
        const from = current[event.control] ?? CONTROL_DEFAULTS[event.control];
        const to = clamp(event.value, 0, 127, event.control);
        for (const point of rampPoints(event.tick, event.rampLength, cutoff, from, to, 1, Math.round)) {
          events.add(point.tick, [0xb0 | channel, controller, point.value]);
        }
        current[event.control] = to;
        if (event.control === 'pan' || event.control === 'volume') history[event.control].push({ tick: event.tick, value: to });
        break;
      }
      case 'pitchBend': {
        const to = Math.min(1, Math.max(-1, event.amount));
        // [COPY] [USER-FACING] /slop
        if (to !== event.amount) warn('some pitch bend amounts were not from -1 to 1, so the writer changed them to the nearest valid value.');
        for (const point of rampPoints(event.tick, event.rampLength, cutoff, bend, to, context.rampStep, (v) => v)) {
          bendPoints.push({ tick: point.tick, semitones: point.value * bendRange });
        }
        bend = to;
        break;
      }
      case 'instrument': {
        if (!Number.isInteger(event.program) || event.program < 0) {
          // [COPY] [USER-FACING] /slop
          warn(`instrument ${event.program} is not a valid instrument number, so the writer left it out.`);
          break;
        }
        const bankHigh = Math.floor(event.program / 128);
        if (event.bank !== undefined || bankHigh > 0) {
          events.add(event.tick, [0xb0 | channel, 0, clamp(event.bank ?? 0, 0, 127, 'bank')]);
          events.add(event.tick, [0xb0 | channel, 32, clamp(bankHigh, 0, 127, 'instrument')]);
        }
        events.add(event.tick, [0xc0 | channel, event.program % 128]);
        break;
      }
      case 'note': {
        const end = noteEnds.get(event);
        if (end === undefined) break;
        const pan = writeNoteOverride(event, 'pan', current, events, channel, clamp, restores, end);
        const volume = writeNoteOverride(event, 'volume', current, events, channel, clamp, restores, end);
        const stillSounding = sounding.filter((note) => note.end > event.tick);
        if (stillSounding.some((note) => note.pan !== pan || note.volume !== volume)) {
          // [COPY] [USER-FACING] /slop
          warn('some notes with a different pan or volume play at the same time. MIDI cannot do this on one channel, so they use the same pan and volume.');
        }
        sounding.splice(0, sounding.length, ...stillSounding, { end, pan, volume });
        if (Boolean(event.legato) !== legato) {
          legato = !legato;
          events.add(event.tick, [0xb0 | channel, LEGATO_CONTROLLER, legato ? 127 : 0], EVENT_PRIORITY.setup);
        }
        events.add(event.tick, [0x90 | channel, event.key, clamp(event.velocity, 1, 127, 'velocity')]);
        // If a legato note on a different key starts where this note stops, this note must stop after it starts. /slop
        const continued = legatoStarts.has(end) && legatoStarts.get(end) !== event.key;
        events.add(end, [0x80 | channel, event.key, 0x40], continued ? EVENT_PRIORITY.legatoNoteOff : EVENT_PRIORITY.noteOff);
        break;
      }
      case 'coarseTune':
        writeRegisteredParameter(events, event.tick, channel, RPN_COARSE_TUNE, 64 + clamp(event.semitones, -64, 63, 'coarse tuning'));
        break;
      case 'formatSpecific':
        break;
    }
  });

  for (const restore of restores) {
    const value = valueAt(history[restore.control], restore.tick) ?? CONTROL_DEFAULTS[restore.control];
    events.add(restore.tick, [0xb0 | channel, CONTROLLER_NUMBERS[restore.control], value], EVENT_PRIORITY.restore);
  }
  writePitchBends(events, channel, bendRange, bendPoints, glideBends(notes, context.rampStep), warn);
  return events;
}

/**
 * The pitch bend of the glides of the notes, in semitones from the pitch of the track. /slop
 * A glide starts at the distance from `fromKey` to the key and goes to 0 in a straight line. It stops early when the /slop
 * next note of the track starts. /slop
 */
function glideBends(notes: NoteEvent[], step: number): { tick: number; semitones: number }[] {
  const points: { tick: number; semitones: number }[] = [];
  notes.forEach((note, index) => {
    const next = notes.slice(index + 1).find((later) => later.tick > note.tick);
    const stop = next?.tick ?? Infinity;
    if (!note.glide) {
      if (points.length > 0) points.push({ tick: note.tick, semitones: 0 });
      return;
    }
    const { fromKey, length } = note.glide;
    for (const point of rampPoints(note.tick, length, stop, fromKey - note.key, 0, step, (v) => v)) {
      points.push({ tick: point.tick, semitones: point.value });
    }
  });
  return points;
}

/**
 * Writes the pitch bend of a track: the pitch bend events of the track and the glides of its notes, added together. /slop
 * If the sum goes past the pitch bend range of the track, the writer uses a larger range. /slop
 */
function writePitchBends(
  events: EventList,
  channel: number,
  trackRange: number,
  trackPoints: { tick: number; semitones: number }[],
  glidePoints: { tick: number; semitones: number }[],
  warn: (message: string) => void,
): void {
  const ticks = [...new Set([...trackPoints, ...glidePoints].map((point) => point.tick))].sort((a, b) => a - b);
  const totals: { tick: number; semitones: number }[] = [];
  let trackIndex = -1;
  let glideIndex = -1;
  for (const tick of ticks) {
    while (trackIndex + 1 < trackPoints.length && trackPoints[trackIndex + 1]!.tick <= tick) trackIndex++;
    while (glideIndex + 1 < glidePoints.length && glidePoints[glideIndex + 1]!.tick <= tick) glideIndex++;
    const semitones = (trackPoints[trackIndex]?.semitones ?? 0) + (glidePoints[glideIndex]?.semitones ?? 0);
    if (semitones !== (totals.at(-1)?.semitones ?? 0)) totals.push({ tick, semitones });
  }

  const needed = Math.ceil(Math.max(0, ...totals.map((point) => Math.abs(point.semitones))) - 1e-9);
  let range = Math.max(trackRange, needed);
  if (range > 127) {
    // [COPY] [USER-FACING] /slop
    warn('some glides are larger than 127 semitones, so the writer made them smaller.');
    range = 127;
  }
  writePitchBendRange(events, channel, range);
  for (const point of totals) {
    const amount = range === 0 ? 0 : Math.min(1, Math.max(-1, point.semitones / range));
    const value = Math.round(((amount + 1) / 2) * 0x3fff);
    events.add(point.tick, [0xe0 | channel, value & 0x7f, value >>> 7], EVENT_PRIORITY.setup);
  }
}

/**
 * Writes the pan or volume of one note, if the note sets one that is different from the track. /slop
 * Then the value goes back to the value of the track when the note ends. /slop
 * Gives the value that the note plays with. /slop
 */
function writeNoteOverride(
  note: NoteEvent,
  control: 'pan' | 'volume',
  current: Partial<Record<ControlName, number>>,
  events: EventList,
  channel: number,
  clamp: (value: number, min: number, max: number, what: string) => number,
  restores: { tick: number; control: 'pan' | 'volume' }[],
  end: number,
): number {
  const trackValue = current[control] ?? CONTROL_DEFAULTS[control];
  const noteValue = note[control];
  if (noteValue === undefined) return trackValue;
  const value = clamp(noteValue, 0, 127, control);
  if (value !== trackValue) {
    events.add(note.tick, [0xb0 | channel, CONTROLLER_NUMBERS[control], value]);
    restores.push({ tick: end, control });
  }
  return value;
}

/**
 * Moves a note whose key is less than 0 or more than 127 by whole octaves into the MIDI key range, so that the note is /slop
 * not lost. A transpose can move a note out of the range, for example in SNG songs. /slop
 */
/**
 * Gives the events of a track with all its keys from 0 to 127. /slop
 * If some keys of a melodic track are not in that range, the full track moves by whole octaves into it, and a coarse /slop
 * tuning (RPN 2) moves the pitch back by the same octaves. Thus each note keeps its pitch, and notes that are an /slop
 * octave apart stay on different keys. This is correct because the drivers that give such keys (Konami, SNG) select /slop
 * the sample of a note from its instrument, not from its key. On a percussion track, a key selects a drum, so each /slop
 * note moves by itself (see moveIntoKeyRange), as also on a track whose keys cover more than 128 keys. /slop
 */
function shiftIntoKeyRange(track: Track, warn: (message: string) => void): SequenceEvent[] {
  const keys = track.events.flatMap((event) => (event.type === 'note' && Number.isInteger(event.key) ? [event.key] : []));
  const lowest = Math.min(...keys);
  const highest = Math.max(...keys);
  if (keys.length === 0 || (lowest >= 0 && highest <= 127)) return track.events;
  const octaves = lowest < 0 ? Math.ceil(-lowest / 12) : -Math.ceil((highest - 127) / 12);
  const semitones = octaves * 12;
  const fits = lowest + semitones >= 0 && highest + semitones <= 127;
  const tunings = [-semitones, ...track.events.flatMap((event) => (event.type === 'coarseTune' ? [event.semitones - semitones] : []))];
  if (track.percussion || !fits || tunings.some((value) => value < -64 || value > 63)) {
    return track.events.map((event) => moveIntoKeyRange(event, warn));
  }
  const events = track.events.map((event): SequenceEvent => {
    if (event.type === 'coarseTune') return { ...event, semitones: event.semitones - semitones };
    if (event.type !== 'note') return event;
    return { ...event, key: event.key + semitones, ...(event.glide && { glide: { ...event.glide, fromKey: event.glide.fromKey + semitones } }) };
  });
  if (!track.events.some((event) => event.type === 'coarseTune' && event.tick === 0)) events.push({ type: 'coarseTune', tick: 0, semitones: -semitones });
  const count = Math.abs(octaves);
  const amount = `${count} ${count === 1 ? 'octave' : 'octaves'}`;
  // [COPY] [USER-FACING] /slop
  warn(
    `its keys go from ${lowest} to ${highest}, but MIDI keys go from 0 to 127. Thus the keys move ${amount} ${octaves > 0 ? 'up' : 'down'}, and the channel is tuned ${amount} ${octaves > 0 ? 'down' : 'up'} (RPN 2), so that the notes sound as in the game. A synthesizer that ignores RPN 2 plays them ${amount} too ${octaves > 0 ? 'high' : 'low'}.`,
  );
  return events;
}

function moveIntoKeyRange(event: SequenceEvent, warn: (message: string) => void): SequenceEvent {
  if (event.type !== 'note' || !Number.isInteger(event.key) || (event.key >= 0 && event.key <= 127)) return event;
  const octaves = event.key < 0 ? Math.ceil(-event.key / 12) : -Math.ceil((event.key - 127) / 12);
  // [COPY] [USER-FACING] /slop
  warn('some notes had keys that were not from 0 to 127, so the writer moved them by whole octaves into that range.');
  return { ...event, key: event.key + octaves * 12 };
}

/**
 * Finds the tick where each note stops. /slop
 * MIDI cannot play two notes on the same key and channel at the same time. /slop
 * Thus, if a note on a key starts before the previous note on that key stops, the previous note stops early. /slop
 * The result does not include the notes that the writer cannot write. /slop
 */
function findNoteEnds(events: SequenceEvent[], warn: (message: string) => void): Map<NoteEvent, number> {
  const byKey = new Map<number, NoteEvent[]>();
  for (const event of events) {
    if (event.type !== 'note') continue;
    if (!Number.isInteger(event.key) || event.key < 0 || event.key > 127) {
      // [COPY] [USER-FACING] /slop
      warn(`some notes had keys that were not whole numbers, so the writer left them out.`);
    } else if (!(event.length > 0)) {
      // [COPY] [USER-FACING] /slop
      warn(`some notes had no length, so the writer left them out.`);
    } else {
      byKey.set(event.key, [...(byKey.get(event.key) ?? []), event]);
    }
  }

  const ends = new Map<NoteEvent, number>();
  for (const notes of byKey.values()) {
    notes.forEach((note, index) => {
      const next = notes[index + 1];
      let end = note.tick + note.length;
      if (next && next.tick < end) {
        end = next.tick;
        // [COPY] [USER-FACING] /slop
        warn('some notes overlapped a later note on the same key, so the writer stopped them early.');
      }
      if (end > note.tick) ends.set(note, end);
      // [COPY] [USER-FACING] /slop
      else warn('some notes started at the same tick as another note on the same key, so the writer left them out.');
    });
  }
  return ends;
}

/** For each control and pitch bend event, the tick of the next event of the same kind. A ramp stops at that tick. /slop */
function nextTicksOfSameKind(events: SequenceEvent[]): (number | undefined)[] {
  const next = new Map<string, number>();
  const result: (number | undefined)[] = new Array(events.length);
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!;
    const kind = event.type === 'control' ? `control:${event.control}` : event.type === 'pitchBend' ? 'pitchBend' : undefined;
    if (!kind) continue;
    result[i] = next.get(kind);
    next.set(kind, event.tick);
  }
  return result;
}

/**
 * The points of a change from `from` to `to`. If there is no ramp, the only point is the new value at `start`. /slop
 * A ramp has a point each `step` ticks, on a straight line. It gives no points at or after `cutoff`. /slop
 * Points that have the same value as the previous point are not included. /slop
 */
function rampPoints(
  start: number,
  length: number | undefined,
  cutoff: number,
  from: number,
  to: number,
  step: number,
  round: (value: number) => number,
): { tick: number; value: number }[] {
  if (!length || length <= 0) return [{ tick: start, value: round(to) }];
  const points = [{ tick: start, value: round(from) }];
  const add = (tick: number, value: number) => {
    if (tick < cutoff && value !== points[points.length - 1]!.value) points.push({ tick, value });
  };
  for (let tick = start + step; tick < start + length; tick += step) add(tick, round(from + ((to - from) * (tick - start)) / length));
  add(start + length, round(to));
  return points;
}

/** The value of the last change at or before `tick`. /slop */
function valueAt(changes: { tick: number; value: number }[], tick: number): number | undefined {
  let value: number | undefined;
  for (const change of changes) {
    if (change.tick > tick) break;
    value = change.value;
  }
  return value;
}

/**
 * The Roland GS message "use for rhythm part" (a SysEx event), which makes `channel` a drum channel. /slop
 * FluidSynth obeys it in its default bank select mode ("gs"), and then uses the drum bank 128 of the SoundFont on the /slop
 * channel. A General MIDI player ignores it and plays the drums as melodic instruments. /slop
 */
function drumChannelMessage(channel: number): number[] {
  // The address gives the part, and parts are not in the order of the channels: part 0 is channel 10 (number 9). /slop
  const part = channel === PERCUSSION_CHANNEL ? 0 : channel < PERCUSSION_CHANNEL ? channel + 1 : channel;
  const body = [0x40, 0x10 | part, 0x15, 0x01];
  const checksum = (0x80 - (body.reduce((sum, byte) => sum + byte, 0) % 0x80)) % 0x80;
  const data = [0x41, 0x10, 0x42, 0x12, ...body, checksum, 0xf7];
  return [0xf0, ...variableLength(data.length), ...data];
}

/** Sets the pitch bend range of a channel with RPN 0. /slop */
function writePitchBendRange(events: EventList, channel: number, semitones: number): void {
  writeRegisteredParameter(events, 0, channel, RPN_PITCH_BEND_RANGE, semitones);
}

/** Sets a registered parameter (RPN) of a channel to `value`, with a data entry LSB of 0, then deselects the RPN. /slop */
function writeRegisteredParameter(events: EventList, tick: number, channel: number, parameter: number, value: number): void {
  for (const [controller, data] of [[101, 0], [100, parameter], [6, value], [38, 0], [101, 127], [100, 127]] as const) {
    events.add(tick, [0xb0 | channel, controller, data], EVENT_PRIORITY.setup);
  }
}

function writeTrackChunk(out: ByteWriter, events: EventList, endTick: number): void {
  const body = new ByteWriter();
  let previous = 0;
  for (const event of events.sorted()) {
    body.bytes(variableLength(event.tick - previous));
    body.bytes(event.data);
    previous = event.tick;
  }
  body.bytes(variableLength(Math.max(0, endTick - previous)));
  body.bytes([0xff, 0x2f, 0x00]);

  out.ascii('MTrk');
  out.u32(body.length);
  out.bytes(body.toUint8Array());
}

function metaEvent(type: number, data: number[]): number[] {
  return [0xff, type, ...variableLength(data.length), ...data];
}

function ascii(text: string): number[] {
  return Array.from(text, (character) => character.charCodeAt(0));
}

/** A MIDI variable-length number: 7 bits in each byte, and the high bit set on all bytes but the last. /slop */
function variableLength(value: number): number[] {
  if (!Number.isInteger(value) || value < 0 || value > 0x0fffffff) {
    throw new RangeError(`Cannot write ${value} as a MIDI variable-length number`);
  }
  const bytes = [value & 0x7f];
  for (value >>>= 7; value > 0; value >>>= 7) bytes.unshift((value & 0x7f) | 0x80);
  return bytes;
}

/** The events of one MIDI track. It changes sequence ticks into MIDI ticks when you add an event. /slop */
class EventList {
  readonly #events: MidiEvent[] = [];
  readonly #toMidiTick: (tick: number) => number;

  constructor(context: WriteContext) {
    this.#toMidiTick = context.toMidiTick;
  }

  add(tick: number, data: number[], priority: number = EVENT_PRIORITY.normal): void {
    this.#events.push({ tick: this.#toMidiTick(tick), priority, order: this.#events.length, data });
  }

  sorted(): MidiEvent[] {
    return [...this.#events].sort((a, b) => a.tick - b.tick || a.priority - b.priority || a.order - b.order);
  }
}
