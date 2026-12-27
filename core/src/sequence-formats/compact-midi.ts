import { ByteReader, hex } from '../bytes.ts';
import { failure, success, type Result } from '../result.ts';
import type { ControlName, Sequence, SequenceEvent, TempoChange, Track } from '../song.ts';
import { WarningList } from '../warnings.ts';
import type { StaticSequenceFormat } from './sequence-format.ts';
import { combineTrackLoops, type TrackWithLoop } from './track-loops.ts';

/**
 * The compact MIDI format of libultra, the Nintendo SDK for the N64. Many games use it. /slop
 *
 * A sequence starts with a header of 0x44 bytes: 16 track offsets of 4 bytes, then the ticks per beat. /slop
 * An offset of 0 means that there is no track. Each offset is from the start of the sequence. /slop
 * Tracks contain MIDI events, with these differences: /slop
 *
 * - A note-on has a length (a MIDI variable-length number) after its velocity. There are no note-offs. /slop
 * - A meta event has no length byte. /slop
 * - Meta events 0x2E and 0x2D are the start and end of a loop. /slop
 * - The bytes FE hh ll cc repeat cc bytes from hhll bytes before the FE. FE FE is one FE byte. /slop
 */
export const compactMidi: StaticSequenceFormat = compactMidiFormat('compact-midi', {
  trackOffsetsAt: 0,
  ticksPerBeatAt: 0x40,
  trackCount: (data, at) => (at + LIBULTRA_HEADER_SIZE <= data.length ? LIBULTRA_TRACK_COUNT : null),
});

/**
 * Compact MIDI with a different header, as in Banjo-Tooie: the ticks per beat (u32), the number of tracks (u32), /slop
 * then the offset of each track (u32). Banjo-Tooie songs have up to 32 tracks. An offset of 0 means that there is no track. /slop
 * The tracks are the same as in `compactMidi`. /slop
 */
export const compactMidiWithTrackCount: StaticSequenceFormat = compactMidiFormat('compact-midi-track-count', {
  trackOffsetsAt: 8,
  ticksPerBeatAt: 0,
  trackCount: countedTracks,
});

function countedTracks(data: ByteReader, at: number): number | null {
  if (at + 8 > data.length) return null;
  const count = data.u32(at + 4);
  return count === 0 || count > MAX_COUNTED_TRACKS || at + 8 + count * 4 > data.length ? null : count;
}

interface Header {
  ticksPerBeat: number;
  /** The offset of each track from the start of the sequence, or 0 if there is no track. /slop */
  trackOffsets: number[];
  /** The number of bytes in the header. /slop */
  size: number;
}

/** Where the fields of a header are, from the start of the header. The track offsets are consecutive u32 words. /slop */
interface HeaderLayout {
  trackOffsetsAt: number;
  ticksPerBeatAt: number;
  /** The number of tracks of the header at `at`. Gives null if the data is too short for the header. /slop */
  trackCount(data: ByteReader, at: number): number | null;
}

/** The number of bytes in the header, from the start of the header to the end of its last field. /slop */
function headerSize(layout: HeaderLayout, trackCount: number): number {
  return Math.max(layout.trackOffsetsAt + trackCount * 4, layout.ticksPerBeatAt + 4);
}

function readHeader(data: ByteReader, at: number, layout: HeaderLayout): Header | null {
  const count = layout.trackCount(data, at);
  if (count === null) return null;
  const trackOffsets = Array.from({ length: count }, (_, track) => data.u32(at + layout.trackOffsetsAt + track * 4));
  return { ticksPerBeat: data.u32(at + layout.ticksPerBeatAt), trackOffsets, size: headerSize(layout, count) };
}

function compactMidiFormat(id: string, layout: HeaderLayout): StaticSequenceFormat {
  return {
    id,
    probe(data, at) {
      if (!hasPossibleHeader(data, at, layout)) return null;
      const decoded = decode(new ByteReader(data.bytes.subarray(at)), layout);
      return decoded.ok ? { length: decoded.value.length } : null;
    },
    parse(data) {
      const decoded = decode(new ByteReader(data), layout);
      return decoded.ok ? success(decoded.value.sequence, decoded.warnings) : failure(decoded.error, decoded.warnings);
    },
  };
}

const LIBULTRA_HEADER_SIZE = 0x44;
const LIBULTRA_TRACK_COUNT = 16;
/** A header with a track count that is larger than this is not a real header. /slop */
const MAX_COUNTED_TRACKS = 64;
const MAX_TICKS_PER_BEAT = 0x7fff;

/** The number of bytes that `isCompactMidiWithTrackCountStart` needs: the largest header. /slop */
export const COMPACT_MIDI_WITH_TRACK_COUNT_START_LENGTH = 8 + MAX_COUNTED_TRACKS * 4;

/**
 * Gives true if the bytes can be the start of a `compactMidiWithTrackCount` sequence: the track count and the ticks /slop
 * per beat are possible, and the first track starts immediately after the header. It does not read the tracks. /slop
 * A scan for compressed files uses it, because it needs only the first decompressed bytes. /slop
 */
export function isCompactMidiWithTrackCountStart(bytes: Uint8Array): boolean {
  return hasPossibleHeader(new ByteReader(bytes), 0, { trackOffsetsAt: 8, ticksPerBeatAt: 0, trackCount: countedTracks }, false);
}
/** The loop counter that repeats a loop forever. /slop */
const FOREVER = 0xff;
/** A track with more events than this is not a real track, for example a loop that does not end. /slop */
const MAX_EVENTS_PER_TRACK = 500_000;

const CONTROLS = {
  1: 'modulation',
  7: 'volume',
  10: 'pan',
  11: 'expression',
  64: 'sustain',
  91: 'reverb',
  93: 'chorus',
} as const satisfies Record<number, ControlName>;

/**
 * A fast test of the header. It does not read the tracks. /slop
 * The first track must start immediately after the header, and all tracks must start in the data. /slop
 * The scan calls this test at each position of the ROM, so it does not make objects. /slop
 */
/** With `wholeSequence` false, the data is only the start of the sequence, so the track offsets can be after its end. /slop */
function hasPossibleHeader(data: ByteReader, at: number, layout: HeaderLayout, wholeSequence = true): boolean {
  const count = layout.trackCount(data, at);
  if (count === null) return false;
  const ticksPerBeat = data.u32(at + layout.ticksPerBeatAt);
  if (ticksPerBeat === 0 || ticksPerBeat > MAX_TICKS_PER_BEAT) return false;
  const size = headerSize(layout, count);
  let first = Infinity;
  for (let track = 0; track < count; track++) {
    const offset = data.u32(at + layout.trackOffsetsAt + track * 4);
    if (offset === 0) continue;
    if (offset < size || (wholeSequence && at + offset >= data.length)) return false;
    first = Math.min(first, offset);
  }
  return first === size;
}

interface Decoded {
  sequence: Sequence;
  /** The number of bytes from the start of the sequence to the last byte that a track uses. /slop */
  length: number;
}

/** Tempo changes stay in their track until the loops of the tracks are combined. /slop */
type TrackEvent = SequenceEvent | ({ type: 'tempo' } & TempoChange);

function decode(data: ByteReader, layout: HeaderLayout): Result<Decoded> {
  const warnings = new WarningList();
  const header = readHeader(data, 0, layout);
  // [COPY] [USER-FACING] /slop
  if (!header) return failure('The data is too short for a compact MIDI header');

  const read: TrackWithLoop<TrackEvent>[] = [];
  const names: string[] = [];
  let length = header.size;

  try {
    for (const [index, offset] of header.trackOffsets.entries()) {
      if (offset === 0) continue;
      const track = readTrack(data, offset, index, warnings);
      // [COPY] [USER-FACING] /slop
      if (!track.ok) return failure(`Track ${index + 1}: ${track.error}`, warnings.list());
      read.push(track.value);
      names.push(`Track ${index + 1}`);
      length = Math.max(length, track.value.end);
    }
  } catch (error) {
    if (error instanceof RangeError) return failure(error.message, warnings.list());
    throw error;
  }
  // [COPY] [USER-FACING] /slop
  if (read.length === 0) return failure('The header has no tracks', warnings.list());

  const combined = combineTrackLoops(read, names, warnings);
  const tempo: TempoChange[] = [];
  const tracks: Track[] = combined.events.map((events) => ({
    events: events.filter((event): event is SequenceEvent => {
      if (event.type !== 'tempo') return true;
      tempo.push({ tick: event.tick, beatsPerMinute: event.beatsPerMinute });
      return false;
    }),
  }));

  const sequence: Sequence = {
    ticksPerBeat: header.ticksPerBeat,
    tempo: tempo.sort((a, b) => a.tick - b.tick),
    tracks,
    ...(combined.loop && { loop: combined.loop }),
  };
  return success({ sequence, length }, warnings.list());
}

interface ReadTrack extends TrackWithLoop<TrackEvent> {
  /** The position after the last byte that the track uses. /slop */
  end: number;
}

/**
 * Reads one track, and writes out its loops that do not repeat forever. /slop
 * A loop end has two counts: the count of the data, then the counter. The rules are the rules of the libultra player /slop
 * (cseq.c). A counter of N goes back N times, so the loop plays N + 1 times. A counter of 0xFF repeats forever. /slop
 * A counter of 0 does not go back. When a loop is done, the counter starts again from the count of the data. /slop
 */
function readTrack(data: ByteReader, offset: number, index: number, warnings: WarningList): Result<ReadTrack> {
  const input = new TrackInput(data, offset);
  const events: TrackEvent[] = [];
  const loopStarts: LoopStart[] = [];
  const timesLeft = new Map<number, number>();
  const channels = new Set<number>();
  let loop: ReadTrack['loop'];
  let tick = 0;
  let status = 0;

  for (let count = 0; count < MAX_EVENTS_PER_TRACK; count++) {
    tick += input.variableLength();
    const first = input.byte();
    const isRunning = first < 0x80;
    if (!isRunning) status = first;
    // [COPY] [USER-FACING] /slop
    if (status === 0) return failure(`the data byte ${hex(first)} at ${hex(input.position - 1)} has no status`);
    const firstData = () => (isRunning ? first : input.byte());
    const kind = status & 0xf0;
    if (kind !== 0xf0) channels.add(status & 0x0f);

    switch (kind) {
      case 0x90: {
        const key = firstData();
        const velocity = input.byte();
        events.push({ type: 'note', tick, length: input.variableLength(), key, velocity });
        break;
      }
      case 0xb0: {
        const controller = firstData();
        const value = input.byte();
        const control = CONTROLS[controller as keyof typeof CONTROLS];
        events.push(
          control
            ? { type: 'control', tick, control, value }
            // [COPY] [USER-FACING] /slop
            : { type: 'formatSpecific', tick, format: compactMidi.id, command: 0xb0, name: `Controller ${controller}`, data: Uint8Array.of(controller, value) },
        );
        break;
      }
      case 0xc0:
        events.push({ type: 'instrument', tick, program: firstData() });
        break;
      case 0xe0: {
        const low = firstData();
        const value = (input.byte() << 7) | low;
        events.push({ type: 'pitchBend', tick, amount: (value - 0x2000) / 0x2000 });
        break;
      }
      case 0x80:
      case 0xa0:
      case 0xd0: {
        const bytes = kind === 0xd0 ? [firstData()] : [firstData(), input.byte()];
        // [COPY] [USER-FACING] /slop
        const name = { 0x80: 'Note off', 0xa0: 'Key pressure', 0xd0: 'Channel pressure' }[kind];
        events.push({ type: 'formatSpecific', tick, format: compactMidi.id, command: kind, name, data: Uint8Array.from(bytes) });
        // [COPY] [USER-FACING] /slop
        warnings.add(`Track ${index + 1}: it has "${name}" events, which compact MIDI does not usually use. The sequence keeps them, but does not play them.`);
        break;
      }
      case 0xf0: {
        // [COPY] [USER-FACING] /slop
        if (status !== 0xff) return failure(`the status ${hex(status)} at ${hex(input.position - 1)} is not used in compact MIDI`);
        const type = firstData();
        if (type === 0x51) {
          const microseconds = (input.byte() << 16) | (input.byte() << 8) | input.byte();
          // [COPY] [USER-FACING] /slop
          if (microseconds === 0) return failure(`a tempo at ${hex(input.position - 3)} is 0`);
          events.push({ type: 'tempo', tick, beatsPerMinute: 60_000_000 / microseconds });
        } else if (type === 0x2e) {
          input.byte();
          input.byte();
          loopStarts.push({ tick, position: input.position });
        } else if (type === 0x2d) {
          const count = input.byte();
          const counter = input.byte();
          const back = input.unencodedU32();
          const marker = popLoopStart(loopStarts, input.position - back);
          const start = marker?.tick ?? 0;
          const key = input.position;
          const left = timesLeft.get(key) ?? counter;
          if (left === FOREVER) {
            if (start < tick) loop ??= { start, end: tick };
            // [COPY] [USER-FACING] /slop
            else warnings.add(`Track ${index + 1}: it has a loop with no length at tick ${tick}. The track does not loop there.`);
          } else if (left > 0 && input.jumpBack(back)) {
            timesLeft.set(key, left - 1);
            if (marker) loopStarts.push(marker);
          } else {
            timesLeft.set(key, count);
          }
        } else if (type === 0x2f) {
          if (channels.size > 1) {
            // [COPY] [USER-FACING] /slop
            warnings.add(`Track ${index + 1}: it uses ${channels.size} MIDI channels. The sequence plays them all on one track.`);
          }
          return success({ events, ...(loop && { loop }), end: input.furthest });
        } else {
          // [COPY] [USER-FACING] /slop
          events.push({ type: 'formatSpecific', tick, format: compactMidi.id, command: 0xff, name: `Meta event ${hex(type)}`, data: Uint8Array.of(type) });
          warnings.add(`Track ${index + 1}: it has the meta event ${hex(type)}, which is not known. The sequence keeps it, but does not play it.`);
        }
        break;
      }
    }
  }
  // [COPY] [USER-FACING] /slop
  return failure(`it has more than ${MAX_EVENTS_PER_TRACK} events`);
}

interface LoopStart {
  tick: number;
  /** The track position after the loop start event. /slop */
  position: number;
}

/**
 * Removes and gives the loop start that a loop end goes back to: the start at the position of the jump. /slop
 * Starts after it are removed too, because the loop end skips them. If no start has that position, it is the last start. /slop
 * Banjo-Kazooie has a song with a second loop start just before the end of a loop (Banjo-Kazooie at 0xD2A4E0, track 8). /slop
 */
function popLoopStart(starts: LoopStart[], target: number): LoopStart | undefined {
  const index = starts.findLastIndex((start) => start.position === target);
  if (index < 0) return starts.pop();
  const [marker] = starts.splice(index);
  return marker;
}

/**
 * Reads the bytes of one track, and gives the bytes of FE repeats as if they were in the track. /slop
 * All reads use a ByteReader. Thus, a read outside the data throws a RangeError. /slop
 */
class TrackInput {
  readonly #data: ByteReader;
  #position: number;
  #repeat: { position: number; left: number } | undefined;
  #furthest: number;

  constructor(data: ByteReader, position: number) {
    this.#data = data;
    this.#position = position;
    this.#furthest = position;
  }

  /** The position in the track, not in a repeat. /slop */
  get position(): number {
    return this.#position;
  }

  /** The position after the last byte of the track that this input read. /slop */
  get furthest(): number {
    return this.#furthest;
  }

  byte(): number {
    if (this.#repeat) {
      const value = this.#data.u8(this.#repeat.position++);
      if (--this.#repeat.left === 0) this.#repeat = undefined;
      return value;
    }

    const value = this.#read();
    if (value !== 0xfe) return value;
    const marker = this.#position - 1;
    if (this.#data.u8(this.#position) === 0xfe) {
      this.#read();
      return 0xfe;
    }
    const distance = (this.#read() << 8) | this.#read();
    const count = this.#read();
    if (count === 0 || distance > marker) {
      // [COPY] [USER-FACING] /slop
      throw new RangeError(`The repeat at ${hex(marker)} is not valid`);
    }
    this.#repeat = { position: marker - distance, left: count };
    return this.byte();
  }

  /** A MIDI variable-length number: 7 bits in each byte. The high bit is set on all bytes but the last. /slop */
  variableLength(): number {
    let value = 0;
    for (let i = 0; i < 4; i++) {
      const byte = this.byte();
      value = (value << 7) | (byte & 0x7f);
      if (!(byte & 0x80)) return value;
    }
    // [COPY] [USER-FACING] /slop
    throw new RangeError(`The variable-length number before ${hex(this.#position)} has more than 4 bytes`);
  }

  /**
   * Reads 4 bytes as one number, and does not change FE bytes into repeats. /slop
   * The offset in a loop end is in this form. Real songs have offsets such as 00 00 02 FE. /slop
   */
  unencodedU32(): number {
    if (this.#repeat) return ((this.byte() << 24) | (this.byte() << 16) | (this.byte() << 8) | this.byte()) >>> 0;
    const value = this.#data.u32(this.#position);
    this.#position += 4;
    this.#furthest = Math.max(this.#furthest, this.#position);
    return value;
  }

  /**
   * Goes back `distance` bytes for a loop. In a repeat, the input does not go back, and gives false. /slop
   * The original N64MidiTool does the same. /slop
   */
  jumpBack(distance: number): boolean {
    if (this.#repeat) return false;
    // [COPY] [USER-FACING] /slop
    if (distance > this.#position) throw new RangeError(`The loop at ${hex(this.#position)} goes back before the data`);
    this.#position -= distance;
    return true;
  }

  #read(): number {
    const value = this.#data.u8(this.#position++);
    this.#furthest = Math.max(this.#furthest, this.#position);
    return value;
  }
}
