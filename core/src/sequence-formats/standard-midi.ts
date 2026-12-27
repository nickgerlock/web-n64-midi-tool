import { ByteReader, Cursor, hex } from '../bytes.ts';
import { failure, success, type Result } from '../result.ts';
import { DEFAULT_PITCH_BEND_RANGE, type ControlName, type InstrumentEvent, type NoteEvent, type PitchBendEvent, type Sequence, type SequenceEvent, type TempoChange, type Track } from '../song.ts';
import { WarningList } from '../warnings.ts';
import type { StaticSequenceFormat } from './sequence-format.ts';

/**
 * The Standard MIDI File (SMF), as some games keep it in the ROM. /slop
 *
 * The file starts with an "MThd" chunk: the format (0, 1 or 2), the number of tracks and the division. /slop
 * Then each track is an "MTrk" chunk of MIDI events. Other chunks are possible, and the reader skips them. /slop
 * Each MIDI channel of a track chunk becomes one track of the sequence, because a channel keeps its own instrument and /slop
 * controls. Channel 10 becomes a percussion track. /slop
 * The markers "loopStart" and "loopEnd" (the markers of the MIDI writer) become the loop of the sequence. /slop
 */
export const standardMidi: StaticSequenceFormat = {
  id: 'standard-midi',
  probe(data, at) {
    if (!hasHeaderTag(data.bytes, at)) return null;
    const header = readHeader(data, at);
    return header.ok ? { length: header.value.end - at } : null;
  },
  parse(data) {
    try {
      return decode(new ByteReader(data));
    } catch (error) {
      if (error instanceof RangeError) return failure(error.message);
      throw error;
    }
  },
};

const HEADER_TAG = 'MThd';
const TRACK_TAG = 'MTrk';
const MIN_HEADER_LENGTH = 6;
const PERCUSSION_CHANNEL = 9;
const CHANNEL_COUNT = 16;
/** A sequence without tempo events plays at 120 beats per minute. /slop */
const DEFAULT_BEATS_PER_MINUTE = 120;
/** The writer writes the loop of a sequence as these two markers (meta event 0x06). /slop */
const LOOP_START_MARKER = 'loopStart';
const LOOP_END_MARKER = 'loopEnd';

const CONTROLS = {
  1: 'modulation',
  7: 'volume',
  10: 'pan',
  11: 'expression',
  64: 'sustain',
  76: 'vibratoRate',
  78: 'vibratoDelay',
  91: 'reverb',
  93: 'chorus',
} as const satisfies Record<number, ControlName>;

const CONTROLLER = {
  bankHigh: 0,
  dataEntryHigh: 6,
  bankLow: 32,
  dataEntryLow: 38,
  nonRegisteredParameterLow: 98,
  nonRegisteredParameterHigh: 99,
  registeredParameterLow: 100,
  registeredParameterHigh: 101,
} as const satisfies Record<string, number>;

const META = {
  trackName: 0x03,
  marker: 0x06,
  endOfTrack: 0x2f,
  tempo: 0x51,
} as const satisfies Record<string, number>;

interface Header {
  format: number;
  trackCount: number;
  division: number;
  /**
   * The positions of the track chunks: the first byte after the length of each chunk, and the end of the chunk. /slop
   * `extraLength` is set if the length of the chunk is too short (see trackEnd). /slop
   */
  tracks: { start: number; end: number; extraLength?: number }[];
  /** The position after the last track chunk. /slop */
  end: number;
}

/**
 * Reads the header chunk and finds the track chunks. It reads the events of a track chunk only if the chunk does not /slop
 * end with an end-of-track event (see trackEnd). /slop
 */
function readHeader(data: ByteReader, at: number): Result<Header> {
  // [COPY] [USER-FACING] /slop
  if (!hasHeaderTag(data.bytes, at) || at + 14 > data.length) return failure(`There is no "${HEADER_TAG}" chunk at ${hex(at)}.`);
  const headerLength = data.u32(at + 4);
  const format = data.u16(at + 8);
  const trackCount = data.u16(at + 10);
  const division = data.u16(at + 12);
  if (headerLength < MIN_HEADER_LENGTH || format > 2 || trackCount === 0 || division === 0) {
    // [COPY] [USER-FACING] /slop
    return failure(`The "${HEADER_TAG}" chunk at ${hex(at)} is not valid.`);
  }

  const tracks: Header['tracks'] = [];
  let position = at + 8 + headerLength;
  while (tracks.length < trackCount) {
    // [COPY] [USER-FACING] /slop
    if (position + 8 > data.length) return failure(`The file stops after ${tracks.length} of ${trackCount} track chunks.`);
    const tag = tagAt(data, position);
    const end = position + 8 + data.u32(position + 4);
    // [COPY] [USER-FACING] /slop
    if (end > data.length) return failure(`The "${tag}" chunk at ${hex(position)} goes past the end of the data.`);
    if (tag === TRACK_TAG) {
      const realEnd = trackEnd(data.bytes, position + 8, end);
      tracks.push({ start: position + 8, end: realEnd, ...(realEnd > end && { extraLength: realEnd - end }) });
      position = realEnd;
    } else if (!/^[\x20-\x7e]{4}$/.test(tag)) {
      // [COPY] [USER-FACING] /slop
      return failure(`There is no chunk at ${hex(position)}.`);
    } else {
      position = end;
    }
  }
  return success({ format, trackCount, division, tracks, end: position });
}

/**
 * The end of a track chunk. Usually this is `end`, the end that the length of the chunk gives. /slop
 * In Monaco Grand Prix and Tonic Trouble, the length of some chunks is too short by 0x68 to 0xF0 bytes: the events /slop
 * continue after `end` to an end-of-track event, and the next file starts after that event. So, if the chunk does not end /slop
 * with an end-of-track event, this function reads the events from `start`. If it finds an end-of-track event after /slop
 * `end`, it gives the position after that event. Otherwise it gives `end`. /slop
 */
function trackEnd(bytes: Uint8Array, start: number, end: number): number {
  if (bytes[end - 3] === 0xff && bytes[end - 2] === META.endOfTrack && bytes[end - 1] === 0x00) return end;
  const variableLengthEnd = (at: number) => {
    for (let count = 0; count < 4; count++) if (!(bytes[at + count]! & 0x80)) return at + count + 1;
    return -1;
  };
  const valueAt = (at: number) => {
    let value = 0;
    for (let count = 0; count < 4; count++) {
      const byte = bytes[at + count]!;
      value = (value << 7) | (byte & 0x7f);
      if (!(byte & 0x80)) break;
    }
    return value;
  };
  let position = start;
  let status = 0;
  while (position < bytes.length) {
    position = variableLengthEnd(position);
    if (position < 0 || position >= bytes.length) return end;
    let first = bytes[position]!;
    if (first >= 0x80) {
      position++;
      if (first < 0xf0) status = first;
    } else if (status === 0) {
      return end;
    } else {
      first = status;
    }
    if (first === 0xff) {
      const type = bytes[position]!;
      const lengthEnd = variableLengthEnd(position + 1);
      if (lengthEnd < 0) return end;
      const next = lengthEnd + valueAt(position + 1);
      if (type === META.endOfTrack) return next > end && next <= bytes.length ? next : end;
      position = next;
    } else if (first === 0xf0 || first === 0xf7) {
      const lengthEnd = variableLengthEnd(position);
      if (lengthEnd < 0) return end;
      position = lengthEnd + valueAt(position);
    } else if (first >= 0xf0) {
      return end;
    } else {
      const type = first & 0xf0;
      position += type === 0xc0 || type === 0xd0 ? 1 : 2;
    }
  }
  return end;
}

/** True if the bytes at `at` are "MThd". A scan calls this at each position, so it makes no objects. /slop */
function hasHeaderTag(bytes: Uint8Array, at: number): boolean {
  return bytes[at] === 0x4d && bytes[at + 1] === 0x54 && bytes[at + 2] === 0x68 && bytes[at + 3] === 0x64;
}

function tagAt(data: ByteReader, at: number): string {
  return String.fromCharCode(data.u8(at), data.u8(at + 1), data.u8(at + 2), data.u8(at + 3));
}

/** The time base of the file. /slop */
interface Timing {
  ticksPerBeat: number;
  /** True if the division gives frames per second, not ticks per beat. Then the tempo events have no effect. /slop */
  fixedTempo: boolean;
}

/**
 * A division with the high bit set gives SMPTE frames per second and ticks per frame. /slop
 * Then the reader uses a tempo of 60 beats per minute, so that one beat is one second. /slop
 */
function timing(division: number): Timing {
  if (!(division & 0x8000)) return { ticksPerBeat: division, fixedTempo: false };
  const framesPerSecond = -((division >> 8) - 0x100);
  // SMPTE 30 drop-frame has the code -29, but its real rate is 29.97 frames per second. The reader uses 30. /slop
  const rate = framesPerSecond === 29 ? 30 : framesPerSecond;
  return { ticksPerBeat: rate * (division & 0xff), fixedTempo: true };
}

function decode(data: ByteReader): Result<Sequence> {
  const header = readHeader(data, 0);
  if (!header.ok) return header;
  const { format, tracks: chunks, division } = header.value;
  // [COPY] [USER-FACING] /slop
  if (format === 2) return failure('The file is format 2 (independent sequences in one file). The reader cannot read this format.');
  const warnings = new WarningList();
  const { ticksPerBeat, fixedTempo } = timing(division);
  // [COPY] [USER-FACING] /slop
  if (ticksPerBeat === 0) return failure('The division of the file gives 0 ticks per beat.');
  if (fixedTempo) warnings.add('The file gives its times in SMPTE frames. The sequence uses a fixed tempo of 60 beats per minute.');

  const tempo: TempoChange[] = [];
  const tracks: Track[] = [];
  const orphanEvents: SequenceEvent[] = [];
  let loopStart: number | undefined;
  let loopEnd: number | undefined;

  for (const [index, chunk] of chunks.entries()) {
    if (chunk.extraLength) {
      // [COPY] [USER-FACING] /slop
      warnings.add(
        `Track chunk ${index + 1}: its length is ${chunk.extraLength} bytes too short. The reader reads the events to the end-of-track event.`,
      );
    }
    const read = readTrackChunk(data, chunk, index, warnings);
    // [COPY] [USER-FACING] /slop
    if (!read.ok) return failure(`Track chunk ${index + 1}: ${read.error}`, warnings.list());
    const { channels, name, shared } = read.value;
    if (!fixedTempo) tempo.push(...shared.tempo);
    for (const marker of shared.markers) {
      if (marker.text === LOOP_START_MARKER) loopStart ??= marker.tick;
      else if (marker.text === LOOP_END_MARKER) loopEnd ??= marker.tick;
    }
    const channelTracks = [...channels.entries()].sort(([a], [b]) => a - b).map(([channel, read]) => makeTrack(channel, read, name, channels.size));
    if (channelTracks[0]) channelTracks[0].events.push(...shared.other);
    else orphanEvents.push(...shared.other);
    tracks.push(...channelTracks);
  }
  if (tracks[0]) tracks[0].events.push(...orphanEvents);
  // [COPY] [USER-FACING] /slop
  else if (orphanEvents.length > 0) warnings.add('The file has no channel events, so the sequence does not keep its other events.');
  for (const track of tracks) track.events.sort((a, b) => a.tick - b.tick);

  if (fixedTempo || tempo.length === 0) tempo.unshift({ tick: 0, beatsPerMinute: fixedTempo ? 60 : DEFAULT_BEATS_PER_MINUTE });
  const loop = loopStart !== undefined && (loopEnd === undefined || loopEnd > loopStart) ? { start: loopStart, ...(loopEnd !== undefined && { end: loopEnd }) } : undefined;
  return success({ ticksPerBeat, tempo: tempo.sort((a, b) => a.tick - b.tick), tracks, ...(loop && { loop }) }, warnings.list());
}

function makeTrack(channel: number, read: { events: SequenceEvent[]; pitchBendRange?: number }, name: string | undefined, channelCount: number): Track {
  const trackName = name === undefined ? undefined : channelCount > 1 ? `${name} (channel ${channel + 1})` : name;
  return {
    ...(trackName !== undefined && { name: trackName }),
    ...(channel === PERCUSSION_CHANNEL && { percussion: true }),
    ...(read.pitchBendRange !== undefined && { pitchBendRange: read.pitchBendRange }),
    events: read.events,
  };
}

interface ReadTrackChunk {
  /** The events of each MIDI channel that the chunk uses. /slop */
  channels: Map<number, { events: SequenceEvent[]; pitchBendRange?: number }>;
  name?: string;
  /** The events that are not for one channel. /slop */
  shared: {
    tempo: TempoChange[];
    markers: { tick: number; text: string }[];
    /** Meta events and system exclusive messages that the model cannot show. /slop */
    other: SequenceEvent[];
  };
}

function readTrackChunk(data: ByteReader, chunk: Header['tracks'][number], index: number, warnings: WarningList): Result<ReadTrackChunk> {
  const input = new Cursor(new ByteReader(data.bytes.subarray(0, chunk.end)), chunk.start);
  const channelStates = new Map<number, ChannelState>();
  const result: ReadTrackChunk = { channels: new Map(), shared: { tempo: [], markers: [], other: [] } };
  const state = (channel: number) => {
    let found = channelStates.get(channel);
    if (!found) {
      found = new ChannelState();
      channelStates.set(channel, found);
    }
    return found;
  };
  const formatSpecific = (tick: number, command: number, name: string, bytes: ArrayLike<number>): SequenceEvent => ({
    type: 'formatSpecific', tick, format: standardMidi.id, command, name, data: Uint8Array.from(bytes),
  });
  let tick = 0;
  let status = 0;
  let ended = false;

  while (!input.atEnd) {
    tick += variableLength(input);
    const first = input.u8();
    if (first >= 0x80) {
      if (first < 0xf0) status = first;
    } else if (status === 0) {
      // [COPY] [USER-FACING] /slop
      return failure(`the data byte ${hex(first)} at ${hex(input.offset - 1)} has no status`);
    }
    const isRunning = first < 0x80;
    const firstData = () => (isRunning ? first : input.u8());

    if (!isRunning && first >= 0xf0) {
      if (first === 0xf0 || first === 0xf7) {
        const bytes = input.slice(variableLength(input));
        result.shared.other.push(formatSpecific(tick, first, first === 0xf0 ? 'System exclusive' : 'System exclusive continuation', bytes));
        continue;
      }
      // [COPY] [USER-FACING] /slop
      if (first !== 0xff) return failure(`the status ${hex(first)} at ${hex(input.offset - 1)} is not possible in a MIDI file`);
      const type = input.u8();
      const bytes = input.slice(variableLength(input));
      if (type === META.endOfTrack) {
        ended = true;
        break;
      }
      if (type === META.tempo && bytes.length === 3) {
        const microseconds = (bytes[0]! << 16) | (bytes[1]! << 8) | bytes[2]!;
        // [COPY] [USER-FACING] /slop
        if (microseconds === 0) return failure(`a tempo at ${hex(input.offset - 3)} is 0`);
        result.shared.tempo.push({ tick, beatsPerMinute: 60_000_000 / microseconds });
      } else if (type === META.trackName && result.name === undefined && tick === 0) {
        result.name = new TextDecoder('latin1').decode(bytes);
      } else if (type === META.marker && [LOOP_START_MARKER, LOOP_END_MARKER].includes(ascii(bytes))) {
        result.shared.markers.push({ tick, text: ascii(bytes) });
      } else {
        result.shared.other.push(formatSpecific(tick, 0xff, `Meta event ${hex(type)}`, [type, ...bytes]));
      }
      continue;
    }

    const channel = status & 0x0f;
    const channelState = state(channel);
    switch (status & 0xf0) {
      case 0x80:
        channelState.noteOff(tick, firstData());
        input.u8();
        break;
      case 0x90: {
        const key = firstData();
        const velocity = input.u8();
        if (velocity === 0) channelState.noteOff(tick, key);
        else channelState.noteOn(tick, key, velocity);
        break;
      }
      case 0xa0: {
        const bytes = [firstData(), input.u8()];
        channelState.events.push(formatSpecific(tick, 0xa0, 'Key pressure', bytes));
        break;
      }
      case 0xb0: {
        const controller = firstData();
        channelState.controller(tick, controller, input.u8(), formatSpecific);
        break;
      }
      case 0xc0:
        channelState.program(tick, firstData());
        break;
      case 0xd0:
        channelState.events.push(formatSpecific(tick, 0xd0, 'Channel pressure', [firstData()]));
        break;
      case 0xe0: {
        const low = firstData();
        channelState.pitchBend(tick, (input.u8() << 7) | low);
        break;
      }
    }
  }
  // [COPY] [USER-FACING] /slop
  if (!ended) warnings.add(`Track chunk ${index + 1}: it has no end-of-track event.`);

  for (let channel = 0; channel < CHANNEL_COUNT; channel++) {
    const channelState = channelStates.get(channel);
    if (!channelState) continue;
    const finished = channelState.finish(tick);
    if (finished.unfinishedNotes > 0) {
      // [COPY] [USER-FACING] /slop
      warnings.add(`Track chunk ${index + 1}: some notes on channel ${channel + 1} have no note-off. They stop at the end of the track.`);
    }
    if (finished.events.length > 0) result.channels.set(channel, finished);
  }
  return success(result);
}

/** The state of one MIDI channel in one track chunk, and the events that it made. /slop */
class ChannelState {
  readonly events: SequenceEvent[] = [];
  /** The notes that are sounding on each key, first started first. /slop */
  readonly #sounding = new Map<number, NoteEvent[]>();
  #bankHigh: number | undefined;
  #bankLow: number | undefined;
  /** The selected parameter: "registered" or "nonRegistered", with its high and low numbers. /slop */
  #parameter: { kind: 'registered' | 'nonRegistered'; high: number; low: number } = { kind: 'registered', high: 0x7f, low: 0x7f };
  #pitchBendRange = DEFAULT_PITCH_BEND_RANGE;
  /** The pitch bend as a fraction of the range (-1 to 1), and the pitch bend events with the range when they started. /slop */
  #bend = 0;
  readonly #bends: { event: PitchBendEvent; range: number }[] = [];

  noteOn(tick: number, key: number, velocity: number): void {
    const note: NoteEvent = { type: 'note', tick, length: 0, key, velocity };
    this.events.push(note);
    this.#sounding.set(key, [...(this.#sounding.get(key) ?? []), note]);
  }

  /** Stops the note on `key` that started first. A note-off with no sounding note has no effect. /slop */
  noteOff(tick: number, key: number): void {
    const note = this.#sounding.get(key)?.shift();
    // A note that stops at its start tick gets a length of 1 tick, so that it still plays. /slop
    if (note) note.length = Math.max(1, tick - note.tick);
  }

  program(tick: number, program: number): void {
    const event: InstrumentEvent = { type: 'instrument', tick, program: (this.#bankLow ?? 0) * 128 + program };
    if (this.#bankHigh !== undefined) event.bank = this.#bankHigh;
    this.events.push(event);
  }

  /**
   * Bank select and parameter numbers change the state of the channel. /slop
   * Data entry for registered parameter 0 sets the pitch bend range. Data entry for other parameters becomes a /slop
   * format-specific event with the bytes: controller, value, parameter high, parameter low. /slop
   * Controllers that the model has become control events, and the rest become format-specific events. /slop
   */
  controller(tick: number, controller: number, value: number, formatSpecific: (tick: number, command: number, name: string, bytes: number[]) => SequenceEvent): void {
    const control = CONTROLS[controller as keyof typeof CONTROLS];
    if (control) {
      this.events.push({ type: 'control', tick, control, value });
      return;
    }
    switch (controller) {
      case CONTROLLER.bankHigh:
        this.#bankHigh = value;
        return;
      case CONTROLLER.bankLow:
        this.#bankLow = value;
        return;
      case CONTROLLER.registeredParameterHigh:
      case CONTROLLER.registeredParameterLow:
      case CONTROLLER.nonRegisteredParameterHigh:
      case CONTROLLER.nonRegisteredParameterLow: {
        const kind = controller === CONTROLLER.registeredParameterHigh || controller === CONTROLLER.registeredParameterLow ? 'registered' : 'nonRegistered';
        const isHigh = controller === CONTROLLER.registeredParameterHigh || controller === CONTROLLER.nonRegisteredParameterHigh;
        if (this.#parameter.kind !== kind) this.#parameter = { kind, high: 0x7f, low: 0x7f };
        if (isHigh) this.#parameter.high = value;
        else this.#parameter.low = value;
        return;
      }
      case CONTROLLER.dataEntryHigh:
      case CONTROLLER.dataEntryLow: {
        const { kind, high, low } = this.#parameter;
        if (kind === 'registered' && high === 0 && low === 0) {
          // The low byte gives cents. The model has whole semitones only, so the reader does not use it. /slop
          if (controller === CONTROLLER.dataEntryHigh) this.#setPitchBendRange(tick, value);
          return;
        }
        const parameter = `${kind === 'registered' ? 'Registered' : 'Non-registered'} parameter ${hex((high << 7) | low)}`;
        const part = controller === CONTROLLER.dataEntryHigh ? 'high' : 'low';
        this.events.push(formatSpecific(tick, 0xb0, `${parameter}, data entry ${part}`, [controller, value, high, low]));
        return;
      }
    }
    this.events.push(formatSpecific(tick, 0xb0, `Controller ${controller}`, [controller, value]));
  }

  pitchBend(tick: number, value: number): void {
    this.#bend = (value - 0x2000) / 0x2000;
    this.#addBend(tick);
  }

  /**
   * Stops the notes that are still sounding at `endTick`, and changes the pitch bends to one range for the track. /slop
   * The range of the track is the largest range that a pitch bend of the channel uses. Each bend amount changes to /slop
   * that range. If all bends use the default range, the result has no range. /slop
   */
  finish(endTick: number): { events: SequenceEvent[]; pitchBendRange?: number; unfinishedNotes: number } {
    let unfinishedNotes = 0;
    for (const notes of this.#sounding.values()) {
      for (const note of notes) {
        note.length = Math.max(1, endTick - note.tick);
        unfinishedNotes++;
      }
    }
    this.#sounding.clear();

    if (this.#bends.every((bend) => bend.range === DEFAULT_PITCH_BEND_RANGE)) return { events: this.events, unfinishedNotes };
    const range = Math.max(...this.#bends.map((bend) => bend.range));
    for (const bend of this.#bends) bend.event.amount = range === 0 ? 0 : (bend.event.amount * bend.range) / range;
    return { events: this.events, pitchBendRange: range, unfinishedNotes };
  }

  /** A change of range also changes the pitch of a bend that is held. Thus, a held bend gets a new event at the change. /slop */
  #setPitchBendRange(tick: number, semitones: number): void {
    this.#pitchBendRange = semitones;
    if (this.#bend !== 0) this.#addBend(tick);
  }

  #addBend(tick: number): void {
    const event: PitchBendEvent = { type: 'pitchBend', tick, amount: this.#bend };
    this.events.push(event);
    this.#bends.push({ event, range: this.#pitchBendRange });
  }
}

/** A MIDI variable-length number: 7 bits in each byte. The high bit is set on all bytes but the last. /slop */
function variableLength(input: Cursor): number {
  let value = 0;
  for (let count = 0; count < 4; count++) {
    const byte = input.u8();
    value = (value << 7) | (byte & 0x7f);
    if (!(byte & 0x80)) return value;
  }
  // [COPY] [USER-FACING] /slop
  throw new RangeError(`The variable-length number before ${hex(input.offset)} has more than 4 bytes`);
}

function ascii(bytes: Uint8Array): string {
  return String.fromCharCode(...bytes);
}
