import { ByteReader, hex, type Cursor } from '../bytes.ts';
import { failure, success, type Result } from '../result.ts';
import type { ControlName, NoteEvent, Sequence, SequenceEvent, TempoChange, Track } from '../song.ts';
import { WarningList } from '../warnings.ts';
import type { StaticSequenceFormat } from './sequence-format.ts';
import { combineTrackLoops, type TrackLoop, type TrackWithLoop } from './track-loops.ts';

/**
 * The SNG format. Many N64 games use it. /slop
 *
 * A sequence starts with a header that points to tables. Each track has a pointer to its commands, and can have /slop
 * pointers to a volume stream and a pitch bend stream. The streams are separate from the commands. /slop
 * Each track plays one voice. A voice can change its instrument at any time. /slop
 *
 * This parser knows three variants of the header. Their names, "binary", "old" and "hexen", come from N64MidiTool. /slop
 * We do not know why N64MidiTool uses these names, and they should probably change. /slop
 * The binary header starts with 00000215 (possibly a version number, 2.15). It has an instrument table and a master track. /slop
 * The old header starts with the number of tracks. In our test games, only older games use it, but this is not confirmed. /slop
 * The hexen header (only Hexen) is like the old header, but it has no pitch bend table. /slop
 */
export const sng: StaticSequenceFormat<SngParams | void> = {
  id: 'sng',
  probe(data, at) {
    if (!readHeader(data, at)) return null;
    // The rest note does not change which bytes are read, so the length is the same for the two conventions. /slop
    const decoded = decode(new ByteReader(data.bytes.subarray(at)), HIGH_REST_NOTE);
    // NASCAR 99 and NASCAR 2000 have a valid header with no tracks. It is not a song. /slop
    return decoded.ok && decoded.value.sequence.tracks.length > 0 ? { length: decoded.value.length } : null;
  },
  parse(data, params) {
    const reader = new ByteReader(data);
    const restNote = params ? params.restNote : undefined;
    // The player of Hexen releases the note on byte 0x00 and plays all other bytes as notes (its note reader, at /slop
    // 0x80050BDC in the ROM). /slop
    const isHexen = readHeader(reader, 0)?.variant === 'hexen';
    let decoded = decode(reader, restNote ?? (isHexen ? ZERO_REST_NOTE : HIGH_REST_NOTE));
    if (restNote === undefined && !isHexen && decoded.ok && decoded.value.usesZeroNote && !decoded.value.usesHighNotes) {
      decoded = decode(reader, ZERO_REST_NOTE);
    }
    return decoded.ok ? success(decoded.value.sequence, decoded.warnings) : failure(decoded.error, decoded.warnings);
  },
};

export interface SngParams {
  /**
   * The note byte that is a rest. It depends on the version of the sound driver of the game. /slop
   * With 0x60, only 0x60 is a rest, and 0x00 is a note (Mario Golf, Rocket, Wetrix). The driver code of 9 games shows /slop
   * that bytes from 0x61 to 0x7F are notes (for example NFL Blitz and Top Gear Rally 2). /slop
   * With 0x00, only 0x00 is a rest, and all other bytes are notes (Snowboard Kids, from its decompiled player, and /slop
   * Milo's Astro Lanes, from its data). /slop
   * If you do not set it, the parser finds it from the song: if a note byte is 0x60 or more, the rest note is 0x60. /slop
   * A song with the hexen header always uses 0x00, as the player of Hexen does. /slop
   */
  restNote?: SngRestNote;
}

export type SngRestNote = typeof ZERO_REST_NOTE | typeof HIGH_REST_NOTE;

const TICKS_PER_BEAT = 48;
/**
 * The first 4 bytes of a binary SNG header (00 00 02 15). An old header starts with the number of tracks there. /slop
 * This value is not a valid number of tracks (the maximum is MAX_TRACKS), so the two variants cannot be confused. /slop
 * We do not know what the value means. It is possibly a version number (2.15). N64MidiTool uses the same test. /slop
 */
const BINARY_MAGIC = 0x215;
const MAX_TRACKS = 64;
/** The pitch bend range of a track before its first 0xA8 command. /slop */
const DEFAULT_PITCH_BEND_RANGE = 2;
const ZERO_REST_NOTE = 0x00;
const HIGH_REST_NOTE = 0x60;
/** SNG keys are one octave below MIDI keys. /slop */
const KEY_OFFSET = 12;
const DRUM_ENTRY_SIZE = 6;
/**
 * A drum note goes on a percussion track. Its key is DRUM_KEY_BASE + the index of its entry in the drum table of the /slop
 * song. A drum kit for the song must give each key the instrument, the key and the envelope of the entry. The instrument /slop
 * is a u16 at the start of the entry. In the binary variant it is an index in the instrument table, as for 0x81. The pan /slop
 * of the entry is a value of the note, so the kit must not pan. /slop
 */
const DRUM_KEY_BASE = 36;
/** The loop start argument that we see in all test games. /slop */
const LOOP_FOREVER = 0xff;

type HeaderVariant = 'binary' | 'old' | 'hexen';

interface Header {
  variant: HeaderVariant;
  trackCount: number;
  trackTable: number;
  volumeTable: number;
  /** 0 in the hexen variant, which has no pitch bend streams. /slop */
  pitchBendTable: number;
  drumTable: number;
  adsrTable: number;
  /** Only in the binary variant. /slop */
  instrumentTable?: number;
  instrumentCount?: number;
  masterTrack?: number;
}

const OLD_TRACK_TABLE = 0x18;
/** The position of the track table in the hexen header. With 2 tracks, the old header has the same second word. /slop */
const HEXEN_TRACK_TABLE = 0x10;

/** The number of bytes that `isSngStart` examines. /slop */
export const SNG_START_LENGTH = 24;

/**
 * Gives true if the bytes can be the first SNG_START_LENGTH bytes of an SNG sequence: the track count, and the /slop
 * positions of the track, volume and pitch bend tables, are as readHeader requires. /slop
 * A scan for compressed files uses it, because it needs only the first decompressed bytes. /slop
 */
export function isSngStart(bytes: Uint8Array): boolean {
  if (bytes.length < SNG_START_LENGTH) return false;
  // It reads the bytes directly, with no reader, because a scan calls it at many positions. /slop
  const word = (index: number) => ((bytes[index * 4]! << 24) | (bytes[index * 4 + 1]! << 16) | (bytes[index * 4 + 2]! << 8) | bytes[index * 4 + 3]!) >>> 0;
  const binary = word(0) === BINARY_MAGIC;
  const trackCount = word(binary ? 1 : 0);
  if (trackCount === 0 || trackCount > MAX_TRACKS) return false;
  const firstTable = binary ? 3 : 1;
  const trackTable = binary ? 0x38 : 0x18;
  const tableSize = trackCount * 4;
  if (word(firstTable) === trackTable && word(firstTable + 1) === trackTable + tableSize && word(firstTable + 2) === trackTable + 2 * tableSize) return true;
  // The hexen header: the volume table, the ADSR table, then the drum table, which follows the volume table. /slop
  return !binary && word(1) === HEXEN_TRACK_TABLE + tableSize && word(3) === word(1) + tableSize && word(2) >= word(3);
}

/**
 * Reads the header, and makes sure that its tables are where the variant puts them. /slop
 * The volume and pitch bend tables follow the track table, with 4 bytes for each track. /slop
 * In the hexen variant, the drum table follows the volume table, because there is no pitch bend table. /slop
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
  } else if (word(1) === HEXEN_TRACK_TABLE + word(0) * 4 && !(word(1) === OLD_TRACK_TABLE && word(3) === OLD_TRACK_TABLE + word(0) * 8)) {
    header = {
      variant: 'hexen',
      trackCount: word(0),
      trackTable: HEXEN_TRACK_TABLE,
      volumeTable: word(1),
      pitchBendTable: 0,
      adsrTable: word(2),
      drumTable: word(3),
    };
    if (header.drumTable !== header.volumeTable + header.trackCount * 4) return null;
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
    if (header.trackTable !== OLD_TRACK_TABLE) return null;
  }
  const tableSize = header.trackCount * 4;
  if (header.trackCount === 0 || header.trackCount > MAX_TRACKS) return null;
  if (header.volumeTable !== header.trackTable + tableSize) return null;
  if (header.variant !== 'hexen' && header.pitchBendTable !== header.volumeTable + tableSize) return null;
  const tablesEnd = (header.variant === 'hexen' ? header.volumeTable : header.pitchBendTable) + tableSize;
  const pointers = [header.drumTable, header.adsrTable, header.instrumentTable ?? 0, header.masterTrack ?? 0];
  if (pointers.some((pointer) => pointer !== 0 && (pointer < tablesEnd || at + pointer > data.length))) return null;
  return header;
}

interface Decoded {
  sequence: Sequence;
  /** The number of bytes from the start of the sequence to the last byte that a track uses. /slop */
  length: number;
  /** True if a note byte is 0x00. /slop */
  usesZeroNote: boolean;
  /** True if a note byte is 0x60 or more. /slop */
  usesHighNotes: boolean;
}

interface Context {
  data: ByteReader;
  header: Header;
  warnings: WarningList;
  restNote: SngRestNote;
  usesZeroNote: boolean;
  usesHighNotes: boolean;
}

/**
 * Tempo changes stay in their track until the loops of the tracks are combined. /slop
 * Pitch bend range changes stay in their track until applyPitchBendRanges changes them into pitch bends. /slop
 */
type TrackEvent = SequenceEvent | ({ type: 'tempo' } & TempoChange) | PitchBendRangeChange | DrumNote;

/** A note of the drum table. It stays in its track until the tracks are split into melodic and percussion tracks. /slop */
interface DrumNote extends Omit<NoteEvent, 'type'> {
  type: 'drumNote';
}

/** Command 0xA8. The range of the pitch bend stream, in semitones, from this tick. /slop */
interface PitchBendRangeChange {
  type: 'pitchBendRange';
  tick: number;
  semitones: number;
}

function decode(data: ByteReader, restNote: SngRestNote): Result<Decoded> {
  const warnings = new WarningList();
  const header = readHeader(data, 0);
  // [COPY] [USER-FACING] /slop
  if (!header) return failure('The data does not start with a known SNG header');
  const context: Context = { data, header, warnings, restNote, usesZeroNote: false, usesHighNotes: false };

  const read: TrackWithLoop<TrackEvent>[] = [];
  const names: string[] = [];
  /** The pitch bend range of each track in `read`. /slop */
  const ranges: number[] = [];
  const add = (track: TrackWithLoop<TrackEvent>, name: string) => {
    const { events, pitchBendRange } = applyPitchBendRanges(track.events);
    read.push({ ...track, events });
    ranges.push(pitchBendRange);
    names.push(name);
  };
  let length = 0;
  try {
    const streamEnds = blockStarts(data, header);
    if (header.masterTrack !== undefined) {
      // [COPY] [USER-FACING] /slop
      const master = readTrack(context, header.masterTrack, 'Master track');
      if (!master.ok) return failure(`Master track: ${master.error}`, warnings.list());
      length = Math.max(length, master.value.end);
      // [COPY] [USER-FACING] /slop
      add(master.value, 'Master track');
    }
    for (let index = 0; index < header.trackCount; index++) {
      const offset = data.u32(header.trackTable + index * 4);
      if (offset === 0) continue;
      // [COPY] [USER-FACING] /slop
      const name = `Track ${index + 1}`;
      const track = readTrack(context, offset, name);
      // [COPY] [USER-FACING] /slop
      if (!track.ok) return failure(`${name}: ${track.error}`, warnings.list());
      const streams = [
        ...readStream(data, data.u32(header.volumeTable + index * 4), streamEnds, (tick, value): SequenceEvent => ({ type: 'control', tick, control: 'volume', value })),
        ...readStream(data, header.pitchBendTable && data.u32(header.pitchBendTable + index * 4), streamEnds, (tick, value): SequenceEvent => ({ type: 'pitchBend', tick, amount: (value - 0x40) / 0x40 })),
      ];
      add({ ...track.value, events: mergeByTick(streams, track.value.events) }, name);
      length = Math.max(length, track.value.end);
    }
  } catch (error) {
    if (error instanceof RangeError) return failure(error.message, warnings.list());
    throw error;
  }

  const combined = combineTrackLoops(read, names, warnings);
  const tempo: TempoChange[] = [];
  const tracks: Track[] = [];
  for (const [index, events] of combined.events.entries()) {
    const music = events.filter((event): event is SequenceEvent | DrumNote => {
      if (event.type === 'pitchBendRange') return false;
      if (event.type !== 'tempo') return true;
      tempo.push({ tick: event.tick, beatsPerMinute: event.beatsPerMinute });
      return false;
    });
    const range = ranges[index]!;
    const pitchBendRange = range !== DEFAULT_PITCH_BEND_RANGE && { pitchBendRange: range };
    // The keys of ordinary notes already have the transpose, so only the percussion track has the coarse tune events. /slop
    const melodic = music.filter((event): event is SequenceEvent => event.type !== 'drumNote' && event.type !== 'coarseTune');
    const drums = drumTrack(music);
    if (melodic.length > 0 && (!drums || melodic.some((event) => event.type === 'note' || event.type === 'formatSpecific'))) tracks.push({ ...pitchBendRange, events: melodic });
    if (drums) tracks.push({ percussion: true, ...pitchBendRange, events: drums });
  }

  const sequence: Sequence = {
    ticksPerBeat: TICKS_PER_BEAT,
    tempo: tempo.sort((a, b) => a.tick - b.tick),
    tracks,
    ...(combined.loop && { loop: combined.loop }),
  };
  return success({ sequence, length, usesZeroNote: context.usesZeroNote, usesHighNotes: context.usesHighNotes }, warnings.list());
}

/**
 * The events of the percussion track of a track: its drum notes, and the settings of the channel that change how they /slop
 * sound (controls, pitch bends and the transpose as coarse tune events). Undefined if the track has no drum notes. /slop
 */
function drumTrack(events: (SequenceEvent | DrumNote)[]): SequenceEvent[] | undefined {
  if (!events.some((event) => event.type === 'drumNote')) return undefined;
  return events.flatMap((event): SequenceEvent[] => {
    if (event.type === 'drumNote') return [{ ...event, type: 'note' }];
    return event.type === 'control' || event.type === 'pitchBend' || event.type === 'coarseTune' ? [event] : [];
  });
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
    if (table === 0) continue;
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

/**
 * The sound driver bends by (pitch bend range) × (stream value − 64) / 64 semitones, and 0xA8 can change the range at any time. /slop
 * A MIDI track has one pitch bend range in most DAWs, so this function gives the track one range: the largest range that /slop
 * bends a note. It changes each stream value and each range change into a pitch bend relative to that range. /slop
 * A pitch bend event comes only where the bend in semitones changes. Range 0 stops all bends. /slop
 * Input pitch bend amounts are stream values: (value − 64) / 64. /slop
 */
function applyPitchBendRanges(events: TrackEvent[]): { events: TrackEvent[]; pitchBendRange: number } {
  let range = DEFAULT_PITCH_BEND_RANGE;
  let amount = 0;
  const bends: { tick: number; semitones: number; range: number }[] = [];
  for (const event of events) {
    if (event.type === 'pitchBend') amount = event.amount;
    else if (event.type === 'pitchBendRange') range = event.semitones;
    else continue;
    const semitones = range * amount;
    const previous = bends.at(-1);
    if (previous?.tick === event.tick) bends.pop();
    if ((bends.at(-1)?.semitones ?? 0) !== semitones) bends.push({ tick: event.tick, semitones, range });
  }
  const bending = bends.filter((bend) => bend.semitones !== 0).map((bend) => bend.range);
  const pitchBendRange = bending.length > 0 ? Math.max(...bending) : DEFAULT_PITCH_BEND_RANGE;
  const output: TrackEvent[] = events.filter((event) => event.type !== 'pitchBend' && event.type !== 'pitchBendRange');
  const bendEvents = bends.map((bend): TrackEvent => ({ type: 'pitchBend', tick: bend.tick, amount: bend.semitones / pitchBendRange }));
  return { events: mergeByTick(bendEvents, output), pitchBendRange };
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

/**
 * The number of argument bytes of the commands that this parser does not change into model events. /slop
 * Most names come from the music player in the Snowboard Kids decompilation (github.com/cdlewis/snowboardkids-decomp, /slop
 * src/libmus). That player does not have the commands from 0xA9. Their names come from N64MidiTool. /slop
 */
const OTHER_COMMANDS = {
  0x82: { name: 'Portamento', size: 1 },
  0x83: { name: 'Portamento off', size: 0 },
  0x84: { name: 'Envelope', size: 7 },
  0x88: { name: 'Vibrato up', size: 3 },
  0x89: { name: 'Vibrato down', size: 3 },
  0x8a: { name: 'Vibrato off', size: 0 },
  0x8f: { name: 'Fine tune', size: 1 },
  0x90: { name: 'Envelope index', size: 1 },
  0x91: { name: 'Envelope trigger off', size: 0 },
  0x92: { name: 'Envelope trigger on', size: 0 },
  0x93: { name: 'Sample trigger off', size: 0 },
  0x94: { name: 'Sample trigger on', size: 0 },
  0x97: { name: 'Wobble', size: 3 },
  0x98: { name: 'Wobble off', size: 0 },
  0x9d: { name: 'Stereo', size: 2 },
  0xa0: { name: 'Print', size: 0 },
  0xa3: { name: 'Random note', size: 2 },
  0xa4: { name: 'Random volume', size: 2 },
  0xa5: { name: 'Random pan', size: 2 },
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
 * The length of a note is also the time until the next event. A cutoff (0x86) or an end release (0x87) can make the sound /slop
 * shorter. The length of a note event is the time until its release starts. /slop
 */
function readTrack(context: Context, offset: number, name: string): Result<ReadTrack> {
  const { data, header, warnings, restNote } = context;
  const cursor = data.cursor(offset);
  const events: TrackEvent[] = [];
  let tick = 0;
  let loopStart: number | undefined;
  let instrument: number | undefined;
  let lastInstrument: number | undefined;
  let fixedLength: number | undefined;
  /** Set by 0x8C: the next note has a length byte, also when the length is fixed. /slop */
  let readNextLength = false;
  let velocityIsFixed = false;
  let fixedVelocity = 0x7f;
  /** Set by 0x86 ("cutoff"): the release starts this number of ticks after the start of a note. /slop */
  let cutoff: number | undefined;
  /** Set by 0x87 ("end release"): the release starts this number of ticks before the end of a note. /slop */
  let endRelease = 0;
  let transpose = 0;
  let drumStart: number | undefined;
  /** The pan of the channel in the game. A pan command or a drum note sets it. /slop */
  let channelPan: number | undefined;
  /** The value of the last pan event of the track. /slop */
  let writtenPan: number | undefined;
  /**
   * The transpose of the last coarse tune event of the track. Only drums use these events. At the loop start it is not /slop
   * known, because a repeat of the loop continues with the transpose of the loop end. /slop
   */
  let drumTranspose: number | undefined = 0;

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
      const step = fixedLength !== undefined && !readNextLength ? fixedLength : variableLength(cursor);
      readNextLength = false;
      if (command === 0) context.usesZeroNote = true;
      if (command >= HIGH_REST_NOTE) context.usesHighNotes = true;
      const isRest = command === restNote;
      // In all test games, velocity 0 occurs only on rests. /slop
      if (!isRest && velocity > 0) {
        // When the end release is as long as the note, the release starts with the note. The sample still plays its /slop
        // release, so the note gets the shortest length (1 tick) instead of no length. /slop
        const length = cutoff ?? Math.max(step - endRelease, 1);
        if (drumStart !== undefined) {
          const index = drumStart + command;
          const entry = header.drumTable + index * DRUM_ENTRY_SIZE;
          // The kit needs the full entry, so an entry after the end of the data is an error. /slop
          data.u8(entry + DRUM_ENTRY_SIZE - 1);
          // The driver writes the instrument and the pan of the drum into the channel, and the next ordinary notes use them. /slop
          instrument = lookUpInstrument(data.u16(entry));
          channelPan = data.u8(entry + 4) >> 1;
          if (DRUM_KEY_BASE + index > 0x7f) {
            // [COPY] [USER-FACING] /slop
            warnings.add(`${name}: the drum at tick ${tick} has the index ${index} in the drum table, which is too large for a MIDI key. The note is not in the MIDI.`);
          } else {
            // The driver adds the transpose to the key of the entry, so the drum sounds higher or lower. A key of a kit /slop
            // selects a drum, so the transpose goes on the channel. /slop
            if (transpose !== drumTranspose) {
              events.push({ type: 'coarseTune', tick, semitones: transpose });
              drumTranspose = transpose;
            }
            events.push({ type: 'drumNote', tick, length, key: DRUM_KEY_BASE + index, velocity, pan: data.u8(entry + 4) >> 1 });
          }
        } else {
          if (channelPan !== undefined && channelPan !== writtenPan) {
            events.push({ type: 'control', tick, control: 'pan', value: channelPan });
            writtenPan = channelPan;
          }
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
          // [COPY] [USER-FACING] /slop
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
      // Each of the two commands stops the other. A cutoff of 0 is the same as no cutoff. /slop
      case 0x86: {
        const ticks = cursor.u16();
        cutoff = ticks === 0 ? undefined : ticks;
        endRelease = 0;
        break;
      }
      case 0x87:
        endRelease = cursor.u8();
        cutoff = undefined;
        break;
      case 0x8b: {
        const length = variableLength(cursor);
        fixedLength = length === 0 ? undefined : length;
        break;
      }
      case 0xac:
        fixedLength = undefined;
        break;
      case 0x8c:
        readNextLength = true;
        break;
      case 0x8d:
        transpose = cursor.s8();
        break;
      case 0x95: {
        const count = cursor.u8();
        // [COPY] [USER-FACING] /slop
        if (count !== LOOP_FOREVER) warnings.add(`${name}: it has a loop start with the count ${hex(count)}, which is not known. The loop repeats forever.`);
        loopStart = tick;
        drumTranspose = undefined;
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
        other(command, 'Start effect', data.u8(cursor.offset) & 0x80 ? 2 : 1);
        break;
      case 0xa8:
        events.push({ type: 'pitchBendRange', tick, semitones: cursor.u8() });
        break;
      default: {
        if (command in CONTROL_COMMANDS) {
          const control = CONTROL_COMMANDS[command as keyof typeof CONTROL_COMMANDS];
          const value = cursor.u8();
          events.push({ type: 'control', tick, control, value: control === 'pan' ? value >> 1 : Math.min(value, 0x7f) });
          if (control === 'pan') channelPan = writtenPan = value >> 1;
        } else if (command in OTHER_COMMANDS) {
          const { name: commandName, size } = OTHER_COMMANDS[command as keyof typeof OTHER_COMMANDS];
          other(command, commandName, size);
        } else {
          // [COPY] [USER-FACING] /slop
          return failure(`the command ${hex(command)} at ${hex(cursor.offset - 1)} is not known`);
        }
      }
    }
  }
}
