import { failure, success, type Result } from './result.ts';
import type { NoteOff, NoteOn, PlaybackEvent, SequenceInputChange, SequenceProgram } from './sequence-formats/sequence-program.ts';
import type { NoteEvent, Sequence, TempoChange, Track } from './song.ts';

export interface ProgramRenderOptions {
  /** Changes of inputs at given ticks. An input that does not change keeps its default value. /slop */
  inputChanges?: SequenceInputChange[];
  /** The seed of the random numbers. The default is 1. /slop */
  randomSeed?: number;
  /** The render stops at this tick if the playback does not stop or repeat before. The default is 10,000 beats. /slop */
  maxTicks?: number;
}

export interface RenderedProgram {
  sequence: Sequence;
  /** The ids of the inputs that the playback read, in the order of the first read. /slop */
  inputsRead: string[];
}

const DEFAULT_MAX_BEATS = 10_000;

/**
 * Plays a program and records what it plays as a Sequence. /slop
 *
 * After the last input change, the renderer looks for a loop. If the playback gives a state key that it gave at an /slop
 * earlier tick, the ticks between the two become the loop, and the render stops. The random numbers must not change /slop
 * this: the renderer accepts the loop only if the playback took no random numbers in the loop. /slop
 * If the two ticks also had the same events, the loop starts at the earlier tick and ends at the later tick: then the /slop
 * loop boundaries are where the program starts a section of the music, not one tick after. For this comparison, an event /slop
 * that sets a value that is already set when the loop repeats (for example a track start) has no effect. Note-offs have /slop
 * no effect either: the same notes sound after the two ticks, so a note-off in the later tick stops a note at the loop /slop
 * end. /slop
 * After the loop end, the renderer plays more ticks only to find the ends of the notes that still sound. /slop
 */
export function renderProgram(program: SequenceProgram, options: ProgramRenderOptions = {}): Result<RenderedProgram> {
  const maxTicks = options.maxTicks ?? DEFAULT_MAX_BEATS * program.ticksPerBeat;
  const values = new Map(program.inputs.map((input) => [input.id, input.defaultValue]));
  const changes = [...(options.inputChanges ?? [])].sort((a, b) => a.tick - b.tick);
  for (const change of changes) {
    const input = program.inputs.find((candidate) => candidate.id === change.input);
    if (!input) throw new Error(`The program has no input "${change.input}"`);
    if (change.value < input.minimum || change.value > input.maximum) {
      throw new RangeError(`The value ${change.value} of input "${input.id}" is not in ${input.minimum} to ${input.maximum}`);
    }
  }
  const lastChange = changes.at(-1)?.tick ?? 0;

  const inputsRead: string[] = [];
  const random = seededRandom(options.randomSeed ?? 1);
  let randomCount = 0;
  const playback = program.start({
    input(id) {
      const value = values.get(id);
      if (value === undefined) throw new Error(`The program read the input "${id}", but it does not have that input`);
      if (!inputsRead.includes(id)) inputsRead.push(id);
      return value;
    },
    random() {
      randomCount++;
      return random();
    },
  });

  const warnings: string[] = [];
  const tempo: TempoChange[] = [];
  const tracks: Track[] = [];
  const trackIndex = new Map<string, number>();
  const sounding = new Map<number, { note: NoteEvent; track: string }>();
  const seen = new Map<string, { tick: number; randomCount: number; events: TickEvent[] }>();
  let loop: Sequence['loop'];
  let changeIndex = 0;
  let tick = 0;

  const closeNote = (id: number, end: number) => {
    const { note } = sounding.get(id)!;
    note.length = Math.max(end - note.tick, 1);
    sounding.delete(id);
  };
  /** Removes the events of a tick, so that the sequence ends before that tick. /slop */
  const removeTick = (removed: number) => {
    for (const track of tracks) track.events = track.events.filter((event) => event.tick !== removed);
    for (const [id, { note }] of sounding) if (note.tick === removed) sounding.delete(id);
    while (tempo.at(-1)?.tick === removed) tempo.pop();
  };

  for (; tick < maxTicks; tick++) {
    while (changeIndex < changes.length && changes[changeIndex]!.tick <= tick) {
      const change = changes[changeIndex++]!;
      values.set(change.input, change.value);
    }
    const played = playback.step();
    for (const warning of played.warnings ?? []) if (!warnings.includes(warning)) warnings.push(warning);
    // [COPY] [USER-FACING] /slop
    if (played.error !== undefined) return failure(`Tick ${tick}: ${played.error}`, warnings);
    const events = played.stateKey !== undefined && !loop ? tickEvents(played.events, sounding) : [];

    if (loop) {
      for (const event of played.events) if (event.type === 'noteOff' && sounding.has(event.note)) closeNote(event.note, tick);
      if (sounding.size === 0 || played.finished) break;
      continue;
    }

    for (const event of played.events) {
      const trackOf = (id: string): Track | undefined => tracks[trackIndex.get(id) ?? -1];
      switch (event.type) {
        case 'trackStart': {
          // [COPY] [USER-FACING] /slop
          if (trackIndex.has(event.track)) return failure(`Tick ${tick}: the track "${event.track}" started two times.`, warnings);
          const { type: _type, track: id, ...description } = event;
          trackIndex.set(id, tracks.length);
          tracks.push({ ...description, events: [] });
          break;
        }
        case 'tempo': {
          const { type: _type, ...change } = event;
          tempo.push({ tick, ...change });
          break;
        }
        case 'noteOn': {
          const track = trackOf(event.track);
          // [COPY] [USER-FACING] /slop
          if (!track) return failure(`Tick ${tick}: a note is on the track "${event.track}", which did not start.`, warnings);
          if (sounding.has(event.note)) return failure(`Tick ${tick}: the note id ${event.note} is already sounding.`, warnings);
          const { type: _type, track: _track, note: id, ...fields } = event;
          const note: NoteEvent = { type: 'note', tick, length: 0, ...fields };
          track.events.push(note);
          sounding.set(id, { note, track: event.track });
          break;
        }
        case 'noteOff':
          if (sounding.has(event.note)) closeNote(event.note, tick);
          break;
        case 'trackEvent': {
          const track = trackOf(event.track);
          // [COPY] [USER-FACING] /slop
          if (!track) return failure(`Tick ${tick}: an event is on the track "${event.track}", which did not start.`, warnings);
          track.events.push({ ...event.event, tick });
          break;
        }
      }
    }

    if (played.finished) {
      tick++;
      break;
    }
    if (played.stateKey !== undefined && tick >= lastChange) {
      const earlier = seen.get(played.stateKey);
      if (earlier && earlier.randomCount === randomCount) {
        const repeated = (list: TickEvent[]) => JSON.stringify(list.filter((event) => !hasNoEffect(event, tick, tracks, trackIndex, tempo)));
        if (repeated(earlier.events) === repeated(events)) {
          loop = { start: earlier.tick, end: tick };
          removeTick(tick);
        } else {
          loop = { start: earlier.tick + 1, end: tick + 1 };
        }
        if (sounding.size === 0) break;
      } else {
        seen.set(played.stateKey, { tick, randomCount, events });
      }
    }
  }

  if (tick >= maxTicks && !loop) {
    // [COPY] [USER-FACING] /slop
    warnings.push(`The playback did not stop or repeat in ${maxTicks} ticks, so the render stopped there.`);
  }
  for (const id of [...sounding.keys()]) closeNote(id, tick);

  const sequence: Sequence = { ticksPerBeat: program.ticksPerBeat, tempo, tracks, ...(loop && { loop }) };
  return success({ sequence, inputsRead }, warnings);
}

/** An event of a tick without note ids, which are different each time: a note-off gives the track and key of its note. /slop */
type TickEvent =
  | Exclude<PlaybackEvent, NoteOn | NoteOff>
  | Omit<NoteOn, 'note'>
  | { type: 'noteOff'; track: string | undefined; key: number | undefined };

function tickEvents(events: PlaybackEvent[], sounding: Map<number, { note: NoteEvent; track: string }>): TickEvent[] {
  return events.map((event) => {
    if (event.type === 'noteOff') {
      const off = sounding.get(event.note);
      return { type: 'noteOff', track: off?.track, key: off?.note.key };
    }
    if (event.type === 'noteOn') {
      const { note: _note, ...rest } = event;
      return rest;
    }
    return event;
  });
}

/**
 * True if an event does not change what plays when the loop repeats from `tick`: a note-off, a start of a track that /slop
 * started, a tempo that is the current tempo, or a track event whose value the track has already. /slop
 */
function hasNoEffect(event: TickEvent, tick: number, tracks: Track[], trackIndex: Map<string, number>, tempo: TempoChange[]): boolean {
  if (event.type === 'noteOff') return true;
  if (event.type === 'trackStart') return trackIndex.has(event.track);
  if (event.type === 'tempo') {
    const current = tempo.filter((change) => change.tick < tick).at(-1);
    return current?.beatsPerMinute === event.beatsPerMinute && !current.rampLength && !event.rampLength;
  }
  if (event.type !== 'trackEvent') return false;
  const track = tracks[trackIndex.get(event.track) ?? -1];
  if (!track) return false;
  const kind = eventKind(event.event);
  const current = track.events.filter((other) => other.tick < tick && other.type !== 'note' && eventKind(other) === kind).at(-1);
  if (!current) return false;
  const { tick: _tick, ...value } = current;
  return JSON.stringify(value) === JSON.stringify(event.event);
}

/** Events of the same kind change the same value of a track. /slop */
function eventKind(event: { type: string; control?: string; command?: number }): string {
  return `${event.type}:${event.control ?? event.command ?? ''}`;
}

/** A small, fast generator of random numbers (mulberry32). The same seed gives the same numbers. /slop */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}
