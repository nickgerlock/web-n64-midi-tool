import { ByteReader, hex, type Cursor } from '../bytes.ts';
import { failure, success, type Result } from '../result.ts';
import type { ControlName, Sequence, SequenceEvent, TempoChange, Track } from '../song.ts';
import { WarningList } from '../warnings.ts';
import type { SequenceFormat } from './sequence-format.ts';
import { combineTrackLoops, type TrackLoop, type TrackWithLoop } from './track-loops.ts';

/**
 * The SNG format. Many N64 games use it. /slop
 *
 * A sequence starts with a header that points to tables. Each track has a pointer to its commands, and can have /slop
 * pointers to a volume stream and a pitch bend stream. The streams are separate from the commands. /slop
 * Each track plays one voice. A voice can change its instrument at any time. /slop
 *
 * This parser knows two variants of the header. Their names, "binary" and "old", come from N64MidiTool. /slop
 * We do not know why N64MidiTool uses these names, and they should probably change. /slop
 * The binary header starts with 00000215 (possibly a version number, 2.15). It has an instrument table and a master track. /slop
 * The old header starts with the number of tracks. In our test games, only older games use it, but this is not confirmed. /slop
 */
export const sng: SequenceFormat = {
  id: 'sng',
  probe(data, at) {
    if (!readHeader(data, at)) return null;
    const decoded = decode(new ByteReader(data.bytes.subarray(at)));
    return decoded.ok ? { length: decoded.value.length } : null;
  },
  parse(data) {
    const decoded = decode(new ByteReader(data));
    return decoded.ok ? success(decoded.value.sequence, decoded.warnings) : failure(decoded.error, decoded.warnings);
  },
};

const TICKS_PER_BEAT = 48;
/**
 * The first 4 bytes of a binary SNG header (00 00 02 15). An old header starts with the number of tracks there. /slop
 * This value is not a valid number of tracks (the maximum is MAX_TRACKS), so the two variants cannot be confused. /slop
 * We do not know what the value means. It is possibly a version number (2.15). N64MidiTool uses the same test. /slop
 */
const BINARY_MAGIC = 0x215;
const MAX_TRACKS = 64;
/** Keys from this value are rests. Notes with velocity 0 are also silent, so the parser treats them as rests. /slop */
const FIRST_REST_KEY = 0x60;
/** SNG keys are one octave below MIDI keys. /slop */
const KEY_OFFSET = 12;
const DRUM_ENTRY_SIZE = 6;
/** The loop start argument that we see in all test games. /slop */
const LOOP_FOREVER = 0xff;

type HeaderVariant = 'binary' | 'old';

interface Header {
  variant: HeaderVariant;
  trackCount: number;
  trackTable: number;
  volumeTable: number;
  pitchBendTable: number;
  drumTable: number;
  adsrTable: number;
  /** Only in the binary variant. /slop */
  instrumentTable?: number;
  instrumentCount?: number;
  masterTrack?: number;
}

/**
 * Reads the header, and makes sure that its tables are where the variant puts them. /slop
 * The volume and pitch bend tables follow the track table, with 4 bytes for each track. /slop
 */
function readHeader(data: ByteReader, at: number): Header | null {
  if (at + 0x40 > data.length) return null;
  const word = (index: number) => data.u32(at + index * 4);
  let header: Header;
  if (word(0) === BINARY_MAGIC) {
    header = {
      variant: 'binary',
      trackCount: word(1),
      instrumentCount: word(2),
      trackTable: word(3),
      volumeTable: word(4),
      pitchBendTable: word(5),
      adsrTable: word(6),
      drumTable: word(7),
      instrumentTable: word(8),
      masterTrack: word(9),
    };
    if (header.trackTable !== 0x38) return null;
  } else {
    header = {
      variant: 'old',
      trackCount: word(0),
      trackTable: word(1),
      volumeTable: word(2),
      pitchBendTable: word(3),
      drumTable: word(4),
      adsrTable: word(5),
    };
    if (header.trackTable !== 0x18) return null;
  }
  const tableSize = header.trackCount * 4;
  if (header.trackCount === 0 || header.trackCount > MAX_TRACKS) return null;
  if (header.volumeTable !== header.trackTable + tableSize || header.pitchBendTable !== header.volumeTable + tableSize) return null;
  const tablesEnd = header.pitchBendTable + tableSize;
  const pointers = [header.drumTable, header.adsrTable, header.instrumentTable ?? 0, header.masterTrack ?? 0];
  if (pointers.some((pointer) => pointer !== 0 && (pointer < tablesEnd || at + pointer > data.length))) return null;
  return header;
}

interface Decoded {
  sequence: Sequence;
  /** The number of bytes from the start of the sequence to the last byte that a track uses. /slop */
  length: number;
}

interface Context {
  data: ByteReader;
  header: Header;
  warnings: WarningList;
}

/** Tempo changes stay in their track until the loops of the tracks are combined. /slop */
type TrackEvent = SequenceEvent | ({ type: 'tempo' } & TempoChange);

function decode(data: ByteReader): Result<Decoded> {
  const warnings = new WarningList();
  const header = readHeader(data, 0);
  if (!header) return failure('The data does not start with a known SNG header');
  const context: Context = { data, header, warnings };

  const read: TrackWithLoop<TrackEvent>[] = [];
  const names: string[] = [];
  let length = 0;
  try {
    const streamEnds = blockStarts(data, header);
    if (header.masterTrack !== undefined) {
      const master = readTrack(context, header.masterTrack, 'Master track');
      if (!master.ok) return failure(`Master track: ${master.error}`, warnings.list());
      length = Math.max(length, master.value.end);
      read.push(master.value);
      names.push('Master track');
    }
    for (let index = 0; index < header.trackCount; index++) {
      const offset = data.u32(header.trackTable + index * 4);
      if (offset === 0) continue;
      const name = `Track ${index + 1}`;
      const track = readTrack(context, offset, name);
      if (!track.ok) return failure(`${name}: ${track.error}`, warnings.list());
      const streams = [
        ...readStream(data, data.u32(header.volumeTable + index * 4), streamEnds, (tick, value): SequenceEvent => ({ type: 'control', tick, control: 'volume', value })),
        ...readStream(data, data.u32(header.pitchBendTable + index * 4), streamEnds, (tick, value): SequenceEvent => ({ type: 'pitchBend', tick, amount: (value - 0x40) / 0x40 })),
      ];
      read.push({ ...track.value, events: mergeByTick(streams, track.value.events) });
      names.push(name);
      length = Math.max(length, track.value.end);
    }
  } catch (error) {
    if (error instanceof RangeError) return failure(error.message, warnings.list());
    throw error;
  }

  const combined = combineTrackLoops(read, names, warnings);
  const tempo: TempoChange[] = [];
  const tracks: Track[] = [];
  for (const events of combined.events) {
    const music = events.filter((event): event is SequenceEvent => {
      if (event.type !== 'tempo') return true;
      tempo.push({ tick: event.tick, beatsPerMinute: event.beatsPerMinute });
      return false;
    });
    if (music.length > 0) tracks.push({ events: music });
  }

  const sequence: Sequence = {
    ticksPerBeat: TICKS_PER_BEAT,
    tempo: tempo.sort((a, b) => a.tick - b.tick),
    tracks,
    ...(combined.loop && { loop: combined.loop }),
  };
  return success({ sequence, length }, warnings.list());
}

/**
 * The start positions of all blocks of data that the header points to, in order. /slop
 * A stream has no end marker. It ends where the next block starts. /slop
 */
function blockStarts(data: ByteReader, header: Header): number[] {
  const starts = [header.drumTable, header.adsrTable];
  if (header.instrumentTable !== undefined) starts.push(header.instrumentTable);
  if (header.masterTrack !== undefined) starts.push(header.masterTrack);
  for (const table of [header.trackTable, header.volumeTable, header.pitchBendTable]) {
    for (let index = 0; index < header.trackCount; index++) starts.push(data.u32(table + index * 4));
  }
  return starts.filter((start) => start !== 0).sort((a, b) => a - b);
}

/**
 * Reads a volume or pitch bend stream: values that each last for a number of ticks. /slop
 * Each value is one byte. If its high bit is set, a length follows, and the value lasts for that length + 2 ticks. /slop
 * Otherwise, the value lasts for 1 tick. The stream gives an event only where the value changes. /slop
 */
function readStream(data: ByteReader, start: number, blocks: number[], event: (tick: number, value: number) => SequenceEvent): SequenceEvent[] {
  if (start === 0) return [];
  const end = blocks.find((block) => block > start) ?? data.length;
  const cursor = data.cursor(start);
  const events: SequenceEvent[] = [];
  let tick = 0;
  let previous: number | undefined;
  while (cursor.offset < end) {
    const byte = cursor.u8();
    const value = byte & 0x7f;
    const length = byte & 0x80 ? variableLength(cursor) + 2 : 1;
    if (value !== previous) events.push(event(tick, value));
    previous = value;
    tick += length;
  }
  return events;
}

/** Merges two lists of events that are in order of tick. At the same tick, events of `first` come first. /slop */
function mergeByTick<T extends { tick: number }>(first: T[], second: T[]): T[] {
  return [...first, ...second].sort((a, b) => a.tick - b.tick);
}

/** One byte if it is less than 0x80. Otherwise, two bytes with 15 bits of value. /slop */
function variableLength(cursor: Cursor): number {
  const first = cursor.u8();
  return first & 0x80 ? ((first & 0x7f) << 8) | cursor.u8() : first;
}

/** The number of argument bytes of the commands that this parser does not change into model events. /slop */
const OTHER_COMMANDS = {
  0x82: { name: 'Slide', size: 1 },
  0x83: { name: 'Command 0x83', size: 0 },
  0x84: { name: 'ADSR', size: 7 },
  0x88: { name: 'Vibrato up', size: 3 },
  0x89: { name: 'Vibrato down', size: 3 },
  0x8a: { name: 'Solo', size: 0 },
  0x8f: { name: 'Detune', size: 1 },
  0x90: { name: 'ADSR index', size: 1 },
  0x91: { name: 'Envelope trigger off', size: 0 },
  0x92: { name: 'Envelope trigger on', size: 0 },
  0x93: { name: 'Sample trigger off', size: 0 },
  0x94: { name: 'Sample trigger on', size: 0 },
  0x97: { name: 'Wobble', size: 3 },
  0x98: { name: 'Command 0x98', size: 0 },
  0xa3: { name: 'Transpose range', size: 2 },
  0xa4: { name: 'Volume range', size: 2 },
  0xa5: { name: 'Pan range', size: 2 },
  0xa9: { name: 'Stereo sweep speed', size: 1 },
  0xaa: { name: 'Master effect', size: 1 },
  0xab: { name: 'Master track sync', size: 1 },
  0xb0: { name: 'Command 0xB0', size: 1 },
} as const satisfies Record<number, { name: string; size: number }>;

const CONTROL_COMMANDS = {
  0x9c: 'pan',
  0xa2: 'reverb',
  0xa6: 'volume',
} as const satisfies Record<number, ControlName>;

interface ReadTrack extends TrackWithLoop<TrackEvent> {
  /** The position after the last byte of the track. /slop */
  end: number;
}

/**
 * Reads the commands of one track, until the end (0x80) or the loop back (0x96). /slop
 * A byte less than 0x80 is a note. Its velocity and length follow, except when they are fixed by earlier commands. /slop
 * The length of a note is also the time until the next event. A release time (0x86) can make the sound shorter. /slop
 */
function readTrack({ data, header, warnings }: Context, offset: number, name: string): Result<ReadTrack> {
  const cursor = data.cursor(offset);
  const events: TrackEvent[] = [];
  let tick = 0;
  let loopStart: number | undefined;
  let instrument: number | undefined;
  let lastInstrument: number | undefined;
  let fixedLength: number | undefined;
  let velocityIsFixed = false;
  let fixedVelocity = 0x7f;
  let releaseTime: number | undefined;
  let transpose = 0;
  let drumStart: number | undefined;

  /** In the binary variant, an instrument number is an index in the instrument table of the song. /slop */
  const lookUpInstrument = (index: number) => {
    const { instrumentTable, instrumentCount } = header;
    if (instrumentTable === undefined || instrumentCount === undefined || index >= instrumentCount) return index;
    return data.u16(instrumentTable + index * 2);
  };
  const setInstrument = (program: number) => {
    if (program === lastInstrument) return;
    events.push({ type: 'instrument', tick, program });
    lastInstrument = program;
  };
  const other = (command: number, commandName: string, size: number) => {
    events.push({ type: 'formatSpecific', tick, format: sng.id, command, name: commandName, data: Uint8Array.from(cursor.slice(size)) });
  };

  for (;;) {
    const command = cursor.u8();
    if (command < 0x80) {
      let velocity = fixedVelocity;
      if (!velocityIsFixed) {
        const byte = cursor.u8();
        velocity = byte & 0x7f;
        if (byte & 0x80) {
          velocityIsFixed = true;
          fixedVelocity = velocity;
        }
      }
      const step = fixedLength ?? variableLength(cursor);
      if (command < FIRST_REST_KEY && velocity > 0) {
        const length = releaseTime ?? step;
        if (drumStart !== undefined) {
          const entry = header.drumTable + (drumStart + command) * DRUM_ENTRY_SIZE;
          setInstrument(lookUpInstrument(data.u8(entry + 1)));
          const pan = data.u8(entry + 4) >> 1;
          events.push({ type: 'note', tick, length, key: data.u8(entry + 5) + KEY_OFFSET + transpose, velocity, pan });
        } else {
          setInstrument(instrument ?? 0);
          events.push({ type: 'note', tick, length, key: command + KEY_OFFSET + transpose, velocity });
        }
      }
      tick += step;
      continue;
    }

    switch (command) {
      case 0x80:
        return success({ events, end: cursor.offset });
      case 0x96: {
        if (loopStart === undefined) {
          warnings.add(`${name}: it loops back without a loop start. The loop starts at the start of the track.`);
        }
        const loop: TrackLoop = { start: loopStart ?? 0, end: tick };
        return success({ events, loop, end: cursor.offset });
      }
      case 0x81:
        instrument = lookUpInstrument(variableLength(cursor));
        break;
      case 0x85: {
        const beatsPerMinute = cursor.u8();
        if (beatsPerMinute > 0) events.push({ type: 'tempo', tick, beatsPerMinute });
        break;
      }
      case 0x86:
        releaseTime = cursor.u16();
        break;
      case 0x87:
        cursor.u8();
        releaseTime = undefined;
        break;
      case 0x8b: {
        const length = variableLength(cursor);
        fixedLength = length === 0 ? undefined : length;
        break;
      }
      case 0xac:
        fixedLength = undefined;
        break;
      case 0x8d:
        transpose = cursor.s8();
        break;
      case 0x95: {
        const count = cursor.u8();
        if (count !== LOOP_FOREVER) warnings.add(`${name}: it has a loop start with the count ${hex(count)}, which is not known. The loop repeats forever.`);
        loopStart = tick;
        break;
      }
      case 0x99:
        velocityIsFixed = false;
        break;
      case 0x9a:
        velocityIsFixed = true;
        break;
      case 0x9b:
        velocityIsFixed = true;
        fixedVelocity = cursor.u8() & 0x7f;
        break;
      case 0x9e:
        drumStart = cursor.u8();
        break;
      case 0x9f:
        drumStart = undefined;
        break;
      case 0xa7:
        other(command, 'Command 0xA7', data.u8(cursor.offset) & 0x80 ? 2 : 1);
        break;
      case 0xa8:
        events.push({ type: 'pitchBend', tick, amount: (cursor.u8() - 0x40) / 0x40 });
        break;
      default: {
        if (command in CONTROL_COMMANDS) {
          const control = CONTROL_COMMANDS[command as keyof typeof CONTROL_COMMANDS];
          const value = cursor.u8();
          events.push({ type: 'control', tick, control, value: control === 'pan' ? value >> 1 : Math.min(value, 0x7f) });
        } else if (command in OTHER_COMMANDS) {
          const { name: commandName, size } = OTHER_COMMANDS[command as keyof typeof OTHER_COMMANDS];
          other(command, commandName, size);
        } else {
          return failure(`the command ${hex(command)} at ${hex(cursor.offset - 1)} is not known`);
        }
      }
    }
  }
}
