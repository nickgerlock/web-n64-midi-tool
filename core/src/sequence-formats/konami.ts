import { ByteReader, hex } from '../bytes.ts';
import { failure, success, type Result } from '../result.ts';
import { DEFAULT_PITCH_BEND_RANGE, type ControlName, type NoteEvent, type Sequence, type SequenceEvent, type TempoChange, type Track } from '../song.ts';
import { WarningList } from '../warnings.ts';
import type { CompressionScheme } from '../compression/compression-scheme.ts';
import { decompressKonamiLzStart, konamiLz } from '../compression/konami-lz.ts';
import { compressedFiles } from '../song-finders/compressed-files.ts';
import type { SongFinder } from '../song-finders/song-finder.ts';
import { dcArgumentSize, findDcRule, type DcRule } from './konami-driver.ts';
import type { StaticSequenceFormat } from './sequence-format.ts';
import { START_TEMPO, tempoGroups, type TempoTrack } from './konami-tempo.ts';
import { combineTrackLoops, type TrackLoop, type TrackWithLoop } from './track-loops.ts';

/**
 * The sequence format of the Konami N64 sound driver (Castlevania, Mystical Ninja, International Superstar Soccer, /slop
 * Hybrid Heaven and others). The games keep each sequence in its own Konami LZ file. /slop
 *
 * A sequence starts with a header of u16 words. The first word is the offset of the first track, so it is also the /slop
 * size of the header. There are two variants of the header: /slop
 * - `plain` (older games, for example Castlevania): each word is the offset of a track. /slop
 * - `checked` (newer games, for example Castlevania: Legacy of Darkness): the track offsets, then the number of bytes /slop
 *   after the header, then the 16-bit sum of these bytes. /slop
 * Each track ends with an end command (0xFF). The next track starts after it. /slop
 *
 * The rules here come from the sound driver code in the ROM of Castlevania (U) (V1.2), at ROM offset 0x7D5EC (the note /slop
 * and command reader) and the command table at 0xA0A90. N64MidiTool has a parser for this format. Where the two are /slop
 * different, the driver code is followed. The differences: /slop
 * - The gate is a part of the duration (see playTrack), not a number of ticks. /slop
 * - After a note with gate 0, the next note is legato for all keys. N64MidiTool joins only notes with the same key. /slop
 * - 0xF3 makes a note longer only if the note still sounds (gate 0). If its gate is not 0, the next note starts again. /slop
 * - 0xE8 and 0xEA add their velocity step and pitch step after each pass. N64MidiTool does not use the steps. /slop
 * - 0xE4 (a slide to a key after a note), 0xE5 and 0xE6 (portamento) change the pitch. /slop
 * - 0xF8 to 0xFE are commands with arguments, not the end of the track. 0xDC is a command, and 0xF1 has 1 argument. /slop
 * - The track count comes from the header variant, not from a test of each offset. The test of N64MidiTool finds a /slop
 *   track too many in some checked headers, when the length word is also a possible offset. /slop
 * - 0xD9 changes the release of the envelope (N64MidiTool: "section hold note"), and 0xEF is the reverb send. /slop
 */
export const konami: StaticSequenceFormat<KonamiParams | undefined> = {
  id: 'konami',
  probe(data, at) {
    const layout = readLayout(at === 0 ? data.bytes : data.bytes.subarray(at));
    return layout && layout.noteCount > 0 ? { length: layout.length } : null;
  },
  parse(data, params) {
    return decode(data, params?.dcRule);
  },
};

/** What the reader must know about the sound driver of the ROM. Without it, the reader does not know 0xDC. /slop */
export interface KonamiParams {
  dcRule: DcRule | undefined;
}

/** Finds Konami sequences in the Konami LZ files of a ROM, and gives each one the 0xDC rule of the driver of the ROM. /slop */
export function konamiSequences(): SongFinder<KonamiParams | undefined> {
  const files = compressedFiles<KonamiParams | undefined>(konamiLzSequenceFiles, { alignment: 16 });
  return {
    find(rom, format) {
      const found = files.find(rom, format);
      if (!found.ok || found.value.length === 0) return found;
      const params: KonamiParams = { dcRule: findDcRule(rom.bytes) };
      const songs = found.value.map((song) => ({ ...song, sequences: song.sequences.map((sequence) => ({ ...sequence, params })) }));
      return success(songs, found.warnings);
    },
  };
}

/**
 * Konami LZ files that start with a Konami sequence header. Use it to find Konami sequences in a ROM. /slop
 * The probe decompresses only the header of the sequence. Most data that is not compressed passes the probe of Konami /slop
 * LZ, and a full decompression of all of it takes too long. /slop
 */
export const konamiLzSequenceFiles: CompressionScheme = {
  id: konamiLz.id,
  probe(data, at) {
    if (!konamiLz.probe(data, at)) return null;
    const start = decompressKonamiLzStart(data.bytes.subarray(at), MAX_HEADER_SIZE);
    return start && headerWordsAreValid(start) ? {} : null;
  },
  decompress: konamiLz.decompress,
};

/** Durations are in ticks. A quarter note is 48 ticks in the data (N64MidiTool uses the same value). /slop */
const TICKS_PER_BEAT = 48;
const MAX_TRACKS = 64;
const MAX_HEADER_SIZE = (MAX_TRACKS + 2) * 2;
const FIRST_DRUM_NOTE = 0x48;
/**
 * A drum note becomes a note on a percussion track. Its key is the number of the drum + DRUM_KEY_BASE. (In the game, /slop
 * the driver plays each drum at key 60 with the instrument and the tuning of the drum, from a table in the ROM.) /slop
 */
const DRUM_KEY_BASE = 36;
const DRUM_NOTE_WITH_INDEX = 0x67;
/** A note byte from this value repeats the duration of the previous note: note = byte - 0x68. /slop */
const REPEATED_DURATION = 0x68;
/** Pitch values in the driver are in 1/256 of a semitone. /slop */
const PITCH_UNIT = 256;
/** A track stops if it runs more commands than this, for example in a loop that takes no time. /slop */
const MAX_COMMANDS = 1_000_000;

/**
 * The number of argument bytes of each command. All bytes from 0xD0 are commands, so a track can always be read to /slop
 * its end. The sizes are the same in all test games, except for 0xDC (see DC_SIZES). /slop
 */
const COMMAND_SIZES = {
  0xd0: 1, 0xd1: 2, 0xd2: 1, 0xd3: 2, 0xd4: 3, 0xd5: 1, 0xd6: 2, 0xd7: 2, 0xd8: 1, 0xd9: 1, 0xda: 2,
  0xdd: 1, 0xde: 2, 0xdf: 1, 0xe0: 1, 0xe1: 3, 0xe2: 1, 0xe3: 3, 0xe4: 3, 0xe5: 3, 0xe6: 1, 0xe7: 0,
  0xe8: 3, 0xe9: 0, 0xea: 3, 0xeb: 0, 0xec: 0, 0xed: 0, 0xee: 0, 0xef: 1, 0xf0: 1, 0xf1: 1, 0xf2: 1,
  0xf3: 2, 0xf8: 3, 0xf9: 2, 0xfa: 1, 0xfb: 2, 0xfc: 3, 0xfd: 3, 0xfe: 3,
} as const satisfies Record<number, number>;

/** Commands that stop the track. In the Castlevania driver, all of them go to the same code. /slop */
const END_COMMANDS: ReadonlySet<number> = new Set([0xdb, 0xf4, 0xf5, 0xf6, 0xf7, 0xff]);

/**
 * 0xDC has a different number of argument bytes in different driver versions: 0 in Castlevania (where it does /slop
 * nothing), 1 in Goemon's Great Adventure, 2 in Hybrid Heaven and 3 in International Track & Field 2000 (from the driver /slop
 * code of each game). The notes use the size from the driver code of the ROM (see findDcRule). /slop
 * The probe does not have the ROM, so it uses these sizes only to find sequences and their length: a size with which /slop
 * each track ends just before the next track, with no note of duration 0. If more than one size does this, it uses /slop
 * the size that agrees best with the data (see betterScan), then the first size in this list. /slop
 */
const DC_SIZES = [1, 2, 3, 0] as const;
const DC = 0xdc;

/**
 * Commands that the model cannot show. The parser keeps them as format-specific events. The names come from the driver /slop
 * code of Castlevania where we could find what the command changes. /slop
 */
const OTHER_COMMANDS = {
  0xd7: 'Envelope attack and decay',
  0xd8: 'Envelope sustain',
  0xd9: 'Envelope release',
  0xda: 'Echo effect',
  0xdc: 'Command 0xDC',
  0xe1: 'Vibrato',
  0xe2: 'Vibrato fade in',
  0xe3: 'Tremolo',
  0xf1: 'Command 0xF1',
  0xf8: 'Command 0xF8',
  0xf9: 'Command 0xF9',
  0xfa: 'Signal 0xFA',
  0xfb: 'Signal 0xFB',
  0xfc: 'Signal 0xFC',
  0xfd: 'Signal 0xFD',
  0xfe: 'Signal 0xFE',
} as const satisfies Record<number, string>;

type HeaderVariant = 'plain' | 'checked';

interface Layout {
  variant: HeaderVariant;
  trackOffsets: number[];
  /** The number of bytes of the sequence. /slop */
  length: number;
  noteCount: number;
}

/**
 * A fast test of the start of a sequence: the size of the header, and the order of the track offsets. Each track /slop
 * starts after the previous one. The last two words can be the length and the sum of a checked header, so they are /slop
 * not tested. /slop
 */
function headerWordsAreValid(bytes: Uint8Array): boolean {
  if (bytes.length < 2) return false;
  const first = (bytes[0]! << 8) | bytes[1]!;
  if (first === 0 || first % 2 !== 0 || first > MAX_HEADER_SIZE || first > bytes.length) return false;
  let previous = first;
  for (let index = 2; index < first - 4; index += 2) {
    const offset = (bytes[index]! << 8) | bytes[index + 1]!;
    if (offset <= previous) return false;
    previous = offset;
  }
  return true;
}

/**
 * Reads the header and makes sure that the tracks are where the header puts them: each track must end with an end /slop
 * command just before the next track. Only 0xFF bytes can come between the end command and the next track. /slop
 * Gives null if the data is not a sequence of this format. /slop
 */
function readLayout(bytes: Uint8Array): Layout | null {
  if (bytes.length < 4) return null;
  const word = (index: number) => (bytes[index * 2]! << 8) | bytes[index * 2 + 1]!;
  const first = word(0);
  const wordCount = first / 2;
  if (first === 0 || first % 2 !== 0 || wordCount > MAX_TRACKS + 2 || first >= bytes.length) return null;

  let variant: HeaderVariant = 'plain';
  let end = bytes.length;
  let trackCount = wordCount;
  if (wordCount >= 3 && first + word(wordCount - 2) <= bytes.length) {
    const checkedEnd = first + word(wordCount - 2);
    let sum = 0;
    for (let index = first; index < checkedEnd; index++) sum += bytes[index]!;
    if ((sum & 0xffff) === word(wordCount - 1)) {
      variant = 'checked';
      end = checkedEnd;
      trackCount = wordCount - 2;
    }
  }
  if (trackCount > MAX_TRACKS) return null;
  const trackOffsets: number[] = [];
  for (let index = 0; index < trackCount; index++) {
    const offset = word(index);
    if (offset >= end || (index > 0 && (offset <= trackOffsets[index - 1]! || bytes[offset - 1] !== 0xff))) return null;
    trackOffsets.push(offset);
  }
  let best: { dcSize: number; scanned: Scanned } | undefined;
  for (const dcSize of DC_SIZES) {
    const scanned = scanTracks(bytes, trackOffsets, end, dcSize);
    if (scanned && (!best || betterScan(scanned, best.scanned))) best = { dcSize, scanned };
  }
  if (!best) return null;
  const { scanned } = best;
  return { variant, trackOffsets, length: variant === 'checked' ? end : scanned.end, noteCount: scanned.noteCount };
}

interface Scanned {
  end: number;
  noteCount: number;
  /** The number of 0xDC commands that a command (a byte from 0xD0) follows. /slop */
  dcBeforeCommand: number;
  /** The number of notes with velocity 0, which are silent. /slop */
  silentNotes: number;
}

/**
 * True if the scan `a` agrees better with the data than the scan `b`, with a different size of 0xDC. In the test /slop
 * games, a command (not a note) almost always follows 0xDC, and silent notes are rare. /slop
 */
function betterScan(a: Scanned, b: Scanned): boolean {
  if (a.dcBeforeCommand !== b.dcBeforeCommand) return a.dcBeforeCommand > b.dcBeforeCommand;
  return a.silentNotes < b.silentNotes;
}

/**
 * Reads all tracks byte by byte, without loops. Gives null if a track does not end where the next track starts, or if /slop
 * a note has duration 0. No note in the test games has duration 0, and the rule stops most data that is not a sequence. /slop
 */
function scanTracks(bytes: Uint8Array, trackOffsets: number[], end: number, dcSize: number): Scanned | null {
  let noteCount = 0;
  let dcBeforeCommand = 0;
  let silentNotes = 0;
  let position = 0;
  for (const [index, start] of trackOffsets.entries()) {
    const limit = trackOffsets[index + 1] ?? end;
    position = start;
    for (;;) {
      if (position >= limit) return null;
      const command = bytes[position++]!;
      if (command < 0xd0) {
        if (command === DRUM_NOTE_WITH_INDEX || command === DRUM_NOTE_WITH_INDEX + REPEATED_DURATION) position++;
        if (command < REPEATED_DURATION && bytes[position++] === 0) return null;
        if (position < limit && bytes[position]! < 0x80) position++;
        if ((bytes[position++]! & 0x7f) === 0) silentNotes++;
        noteCount++;
        continue;
      }
      if (END_COMMANDS.has(command)) break;
      if (command === DC) {
        position += dcSize;
        if (bytes[position]! >= 0xd0) dcBeforeCommand++;
      } else {
        position += COMMAND_SIZES[command as keyof typeof COMMAND_SIZES];
      }
    }
    if (position > limit) return null;
    if (index + 1 < trackOffsets.length) {
      for (let padding = position; padding < limit; padding++) if (bytes[padding] !== 0xff) return null;
    }
  }
  return { end: position, noteCount, dcBeforeCommand, silentNotes };
}

/**
 * Events of one track before the loops of the tracks are combined. /slop
 * Tempo changes move to the sequence later. Bends become pitch bend events when the pitch bend range of the track is known. /slop
 */
type TrackEvent = SequenceEvent | ({ type: 'tempo' } & TempoChange) | BendEvent;

/** A change of the pitch of the track, in semitones from the key of the note. /slop */
interface BendEvent {
  type: 'bend';
  tick: number;
  semitones: number;
  rampLength?: number;
}

function decode(bytes: Uint8Array, dcRule: DcRule | undefined): Result<Sequence> {
  const layout = readLayout(bytes);
  // [COPY] [USER-FACING] /slop
  if (!layout) return failure('The data does not start with a valid Konami sequence header.');
  const warnings = new WarningList();
  const read: TrackWithLoop<TrackEvent>[] = [];
  const names: string[] = [];
  for (const [index, offset] of layout.trackOffsets.entries()) {
    // [COPY] [USER-FACING] /slop
    const name = `Track ${index + 1}`;
    const played = playTrack(new ByteReader(bytes), offset, dcRule, name, warnings);
    // [COPY] [USER-FACING] /slop
    if (!played.ok) return failure(`${name}: ${played.error}`, warnings.list());
    const { melodic, drums, loop } = played.value;
    read.push({ events: melodic, ...(loop && { loop }) }, { events: drums, ...(loop && { loop }) });
    names.push(name, `${name} drums`);
  }

  // Each voice of the driver has its own tempo. A MIDI file has one tempo, so voices whose tempos phase go into /slop
  // separate parts (see sameTempo). The sequence itself has all voices, with the tempo of the first part. /slop
  const voices = read.flatMap((track, index) => (index % 2 === 0 && [...track.events, ...read[index + 1]!.events].some((event) => event.type === 'note') ? [index] : []));
  const groups = tempoGroups(voices.map((index) => tempoTrack(read[index]!, read[index + 1]!))).map((group) => group.map((member) => voices[member]!));
  if (groups.length < 2) {
    const sequence = buildSequence(read, names, read.map((_, index) => index), warnings, true);
    return success(sequence, warnings.list());
  }
  const all = buildSequence(read, names, read.map((_, index) => index), new WarningList(), false);
  const tempoParts = groups.map((group) => buildSequence(read, names, group.flatMap((index) => [index, index + 1]), warnings, true));
  return success({ ...all, tempoParts }, warnings.list());
}

/** The tempo commands and the loop of a voice, from its melodic track and its drum track. /slop */
function tempoTrack(melodic: TrackWithLoop<TrackEvent>, drums: TrackWithLoop<TrackEvent>): TempoTrack {
  const tempo = melodic.events.flatMap((event) =>
    event.type === 'tempo' ? [{ tick: event.tick, beatsPerMinute: event.beatsPerMinute, ...(event.rampLength !== undefined && { rampLength: event.rampLength }) }] : [],
  );
  const end = Math.max(1, ...[...melodic.events, ...drums.events].map((event) => event.tick + (event.type === 'note' ? event.length : 0)));
  return { tempo, end, ...(melodic.loop && { loop: melodic.loop }) };
}

/**
 * Makes a sequence from some of the tracks that the reader read (`indexes`), with the tempo of the first of them that /slop
 * sets a tempo. If `driftWarnings` is true, a warning tells about each track that moves away from that tempo by more /slop
 * than MAX_TEMPO_DRIFT. Many tracks change the tempo 1 or 2 ticks before or after the first track, and that is not audible. /slop
 */
function buildSequence(read: TrackWithLoop<TrackEvent>[], allNames: string[], indexes: number[], warnings: WarningList, driftWarnings: boolean): Sequence {
  const names = indexes.map((index) => allNames[index]!);
  const combined = combineTrackLoops(alignLoops(indexes.map((index) => read[index]!)), names, warnings);
  const tempoMaps: { name: string; tempo: TempoChange[]; end: number }[] = [];
  const tracks: Track[] = [];
  for (const [position, events] of combined.events.entries()) {
    const percussion = indexes[position]! % 2 === 1;
    const end = Math.max(0, ...events.map((event) => event.tick + (event.type === 'note' ? event.length : 0)));
    if (!percussion) tempoMaps.push({ name: names[position]!, tempo: tempoChanges(events), end });
    const music = events.filter((event): event is SequenceEvent => event.type !== 'tempo' && event.type !== 'bend');
    if (!music.some((event) => event.type === 'note')) continue;
    const { events: bent, pitchBendRange } = applyBends(events, music);
    tracks.push({ name: names[position]!, ...(percussion && { percussion }), ...(pitchBendRange !== DEFAULT_PITCH_BEND_RANGE && { pitchBendRange }), events: bent });
  }
  const withTempo = tempoMaps.filter((map) => map.tempo.length > 0);
  const leader = withTempo[0];
  // The driver starts each track with the tempo START_TEMPO. /slop
  const tempo = leader?.tempo[0]?.tick === 0 ? leader.tempo : [{ tick: 0, beatsPerMinute: START_TEMPO }, ...(leader?.tempo ?? [])];
  if (driftWarnings && leader) {
    for (const map of withTempo.slice(1)) {
      const drift = tempoDrift(tempo, map.tempo, Math.min(map.end, Math.max(...tempoMaps.map((other) => other.end))));
      if (drift > MAX_TEMPO_DRIFT) {
        // [COPY] [USER-FACING] /slop
        warnings.add(
          `${map.name}: the tempo changes are not the same as in ${leader.name}, and the notes of the two tracks move apart by up to ${drift.toFixed(2)} seconds. The sequence uses the tempo of ${leader.name}.`,
        );
      }
    }
  }
  return { ticksPerBeat: TICKS_PER_BEAT, tempo, tracks, ...(combined.loop && { loop: combined.loop }) };
}

/** The largest time, in seconds, that a track can move away from the tempo of the sequence with no warning. /slop */
const MAX_TEMPO_DRIFT = 0.05;

/**
 * The largest difference, in seconds, between the times of a tick with two tempo maps, from tick 0 to `end`. /slop
 * Between two tempo changes, the difference changes in one direction, so it is sufficient to compare the ticks of /slop
 * the changes. /slop
 */
function tempoDrift(a: TempoChange[], b: TempoChange[], end: number): number {
  const ticks = new Set([end]);
  for (const change of [...a, ...b]) {
    if (change.tick > end) continue;
    ticks.add(change.tick);
    if (change.rampLength) ticks.add(Math.min(change.tick + change.rampLength, end));
  }
  return Math.max(...[...ticks].map((tick) => Math.abs(secondsAt(a, tick) - secondsAt(b, tick))));
}

/**
 * The time of a tick in seconds. A ramp changes the beats per minute linearly to the new value, and the next change /slop
 * stops it, as in the MIDI writer. Before the first change, the tempo is START_TEMPO, as in the driver. /slop
 */
function secondsAt(tempo: TempoChange[], tick: number): number {
  const secondsPerTick = (beatsPerMinute: number) => 60 / beatsPerMinute / TICKS_PER_BEAT;
  let seconds = 0;
  let at = 0;
  let beatsPerMinute: number = START_TEMPO;
  for (const [index, change] of tempo.entries()) {
    if (change.tick >= tick) break;
    seconds += (change.tick - at) * secondsPerTick(beatsPerMinute);
    const next = Math.min(tempo[index + 1]?.tick ?? Infinity, tick);
    const rampEnd = Math.min(change.tick + (change.rampLength ?? 0), next);
    if (rampEnd > change.tick) {
      // The time of a linear ramp of the beats per minute, from `beatsPerMinute` at its start. /slop
      const slope = (change.beatsPerMinute - beatsPerMinute) / change.rampLength!;
      const to = beatsPerMinute + slope * (rampEnd - change.tick);
      seconds += slope === 0 ? (rampEnd - change.tick) * secondsPerTick(to) : (60 / TICKS_PER_BEAT) * (Math.log(to / beatsPerMinute) / slope);
      beatsPerMinute = rampEnd === change.tick + change.rampLength! ? change.beatsPerMinute : to;
    } else {
      beatsPerMinute = change.beatsPerMinute;
    }
    at = rampEnd;
  }
  return seconds + (tick - at) * secondsPerTick(beatsPerMinute);
}

/** The tempo changes of a track, without changes that do not change the tempo. /slop */
function tempoChanges(events: TrackEvent[]): TempoChange[] {
  const changes: TempoChange[] = [];
  let current: number | undefined;
  for (const event of events) {
    if (event.type !== 'tempo' || (event.beatsPerMinute === current && !event.rampLength)) continue;
    changes.push({ tick: event.tick, beatsPerMinute: event.beatsPerMinute, ...(event.rampLength !== undefined && { rampLength: event.rampLength }) });
    current = event.beatsPerMinute;
  }
  return changes;
}

/**
 * Gives all tracks the same loop if their loops have different lengths. In the driver, each track loops separately, so the /slop
 * music repeats after the least common multiple of the loop lengths. Each track gets its loop written out to that length. /slop
 * If the common loop would be more than MAX_LOOP_FACTOR times the longest loop, the tracks do not change, and /slop
 * combineTrackLoops gives a warning. /slop
 */
function alignLoops(tracks: TrackWithLoop<TrackEvent>[]): TrackWithLoop<TrackEvent>[] {
  const loops = tracks.flatMap((track) => (track.loop ? [track.loop] : []));
  const lengths = [...new Set(loops.map((loop) => loop.end - loop.start))];
  if (lengths.length < 2) return tracks;
  const common = lengths.reduce((a, b) => (a / greatestCommonDivisor(a, b)) * b);
  if (common > MAX_LOOP_FACTOR * Math.max(...lengths)) return tracks;
  const start = Math.max(...loops.map((loop) => loop.start));
  const loop = { start, end: start + common };
  return tracks.map((track) => {
    const own = track.loop;
    if (!own) return track;
    const length = own.end - own.start;
    const events = track.events.filter((event) => event.tick < own.end);
    const section = events.filter((event) => event.tick >= own.start);
    for (let shift = length; own.start + shift < loop.end; shift += length) {
      for (const event of section) if (event.tick + shift < loop.end) events.push({ ...event, tick: event.tick + shift });
    }
    return { events, loop };
  });
}

const MAX_LOOP_FACTOR = 8;

function greatestCommonDivisor(a: number, b: number): number {
  return b === 0 ? a : greatestCommonDivisor(b, a % b);
}

/**
 * Changes the bend events of a track into pitch bend events. The pitch bend range of the track is the largest bend, /slop
 * and at least the default range. The bends come before the other events at the same tick. /slop
 */
function applyBends(events: TrackEvent[], music: SequenceEvent[]): { events: SequenceEvent[]; pitchBendRange: number } {
  const bends = events.filter((event): event is BendEvent => event.type === 'bend');
  const largest = Math.max(0, ...bends.map((bend) => Math.abs(bend.semitones)));
  const pitchBendRange = Math.max(DEFAULT_PITCH_BEND_RANGE, Math.ceil(largest));
  const pitchBends: SequenceEvent[] = bends.map((bend) => ({
    type: 'pitchBend',
    tick: bend.tick,
    amount: bend.semitones / pitchBendRange,
    ...(bend.rampLength !== undefined && { rampLength: bend.rampLength }),
  }));
  return { events: [...pitchBends, ...music].sort((a, b) => a.tick - b.tick), pitchBendRange };
}

/** A counted loop: 0xE7 to 0xE8, or 0xE9 to 0xEA. /slop */
interface CountedLoop {
  /** The position after the loop start command. /slop */
  start: number;
  /** The tick of the loop start command. /slop */
  tick: number;
  /** The number of passes that are complete. The driver keeps it in one byte. /slop */
  passes: number;
  /** Added to the velocity of each note in the loop. It changes after each pass. /slop */
  velocity: number;
  /** Added to the pitch of each note in the loop, in 1/256 of a semitone. It changes after each pass. /slop */
  pitch: number;
}

interface SoundingNote {
  event: NoteEvent;
  /** The note byte of the data (without the coarse tune), as the driver keeps it for 0xE4. /slop */
  noteByte: number;
  /** True if the gate of the note is 0: the note does not stop until a later command stops it. /slop */
  tied: boolean;
  /** True if the note event is in the track. A note with velocity 0 is silent and has no event. /slop */
  audible: boolean;
}

interface PlayedTrack {
  melodic: TrackEvent[];
  drums: TrackEvent[];
  loop?: TrackLoop;
}

/** The loop of a track repeats forever. The track plays until a pass is the same as the pass before, or this number of passes. /slop */
const MAX_PASSES = 4;

/**
 * Plays one track as the driver does, and gives its events. /slop
 *
 * A note byte less than 0xD0 is a note: 0x00 to 0x47 are keys, 0x48 to 0x66 are drums, 0x67 is a drum whose number /slop
 * comes in the next byte. From 0x68, the byte is note + 0x68, and the note has the duration of the previous note. /slop
 * Then come the duration (if the note has one), the gate (only if the next byte is less than 0x80) and the velocity /slop
 * (the low 7 bits). If the gate is not there, the note has the gate of the previous note. /slop
 * The duration is the time to the next event. The gate is the part of the duration that the note sounds, in 1/128: /slop
 * the driver releases the note after (duration × gate) >> 7 ticks (at least 1), or at the last tick of the duration. /slop
 * N64MidiTool reads the gate as a number of ticks, which is not correct: for example, gate 0x40 is half the duration. /slop
 * Gate 0 does not release the note. Then the next note does not start again: only its pitch changes (legato). /slop
 *
 * A jump that repeats forever (0xEC, or 0xE8 or 0xEA with count 0) is the loop of the track. The track plays more /slop
 * passes until a pass is the same as the pass before. Then the loop is the earlier of the two passes. The passes /slop
 * before it stay written out. A pass can be different, for example if a note of the previous pass continues into it. /slop
 */
function playTrack(data: ByteReader, offset: number, dcRule: DcRule | undefined, name: string, warnings: WarningList): Result<PlayedTrack> {
  const cursor = data.cursor(offset);
  const melodic: TrackEvent[] = [];
  const drums: TrackEvent[] = [];
  let tick = 0;
  let duration: number | undefined;
  let gate: number | undefined;
  let program: number | undefined;
  let bank: number | undefined;
  let coarseTune = 0;
  let fineTune = 0;
  /** 0xE6: the speed of the portamento (0 = off). /slop */
  let portamentoSpeed = 0;
  /** 0xE5: each note starts this number of semitones away from its key and slides to it. /slop */
  let scoop: { delay: number; length: number; semitones: number } | undefined;
  let sounding: SoundingNote | undefined;
  /** The bend of the track now, in semitones, after all ramps. /slop */
  let bend = 0;
  /** The pitch of the last note, in 1/256 of a semitone, for the portamento. /slop */
  let lastPitch: number | undefined;
  const loops: [CountedLoop | undefined, CountedLoop | undefined] = [undefined, undefined];
  let masterStart = { position: offset, tick: 0 };
  let skip = { phase: 0, start: 0, after: 0 };
  /** The position where the loop of the track goes back to, and the tick where each pass of the loop starts. /slop */
  let repeat: { target: number; passes: number[] } | undefined;

  const both = (event: SequenceEvent) => {
    melodic.push(event);
    drums.push(event);
  };
  const control = (control: ControlName, value: number, rampLength?: number) => {
    both({ type: 'control', tick, control, value, ...(rampLength !== undefined && rampLength > 0 && { rampLength }) });
  };
  const setBend = (at: number, semitones: number, rampLength?: number) => {
    if (semitones === bend) return;
    melodic.push({ type: 'bend', tick: at, semitones, ...(rampLength !== undefined && { rampLength }) });
    bend = semitones;
  };
  const other = (command: number, size: number) => {
    const commandName = OTHER_COMMANDS[command as keyof typeof OTHER_COMMANDS];
    both({ type: 'formatSpecific', tick, format: konami.id, command, name: commandName, data: Uint8Array.from(cursor.slice(size)) });
  };
  /** The number of ticks that a note with this duration and gate sounds. Not for gate 0. /slop */
  const soundLength = (noteDuration: number, noteGate: number) => Math.max(1, Math.min((noteDuration * noteGate) >> 7, noteDuration - 1));
  const stopTied = () => {
    if (sounding?.tied) sounding.event.length = Math.max(1, tick - sounding.event.tick);
    sounding = undefined;
  };
  const loopOffsets = () => ({
    velocity: (loops[0]?.velocity ?? 0) + (loops[1]?.velocity ?? 0),
    pitch: (loops[0]?.pitch ?? 0) + (loops[1]?.pitch ?? 0),
  });
  /** 0xE4 directly after a note or a hold: the pitch slides to a key. The driver reads it together with the note. /slop */
  const slideAfter = (note: SoundingNote | undefined, start: number, staticBend: number) => {
    if (cursor.offset >= data.length || data.u8(cursor.offset) !== 0xe4) return;
    cursor.skip(1);
    const delay = cursor.u8();
    const length = cursor.u8();
    const targetKey = cursor.u8();
    if (portamentoSpeed !== 0 || scoop || !note) return;
    setBend(start + delay, staticBend + targetKey - note.noteByte, Math.max(length, 1));
  };
  /** Ends the track with its loop. Events at or after the end of the loop do not play, and notes stop at the loop end. /slop */
  const finish = (loop: TrackLoop): Result<PlayedTrack> => {
    const cut = (events: TrackEvent[]) => {
      const kept = events.filter((event) => event.tick < loop.end);
      for (const event of kept) if (event.type === 'note' && event.tick + event.length > loop.end) event.length = loop.end - event.tick;
      return kept;
    };
    return success({ melodic: cut(melodic), drums: cut(drums), loop });
  };
  /** Handles a jump that repeats forever. Gives the result of the track when it is complete. /slop */
  const jumpForever = (target: number, loopStart: number): Result<PlayedTrack> | undefined => {
    if (!repeat) repeat = { target, passes: [loopStart] };
    // [COPY] [USER-FACING] /slop
    else if (repeat.target !== target) return failure(`it has two loops that repeat forever, at ${hex(repeat.target)} and ${hex(target)}`);
    const passes = repeat.passes;
    // [COPY] [USER-FACING] /slop
    if (tick <= passes.at(-1)!) return failure('it has a loop that takes no time');
    passes.push(tick);
    const count = passes.length - 1;
    if (count >= 2) {
      const [a, b, c] = passes.slice(-3) as [number, number, number];
      if (sameRegion(melodic, a, b, c) && sameRegion(drums, a, b, c)) return finish({ start: a, end: b });
      if (count >= MAX_PASSES) {
        // [COPY] [USER-FACING] /slop
        warnings.add(`${name}: its loop does not repeat the same music after ${MAX_PASSES} passes. The MIDI file repeats pass ${MAX_PASSES}.`);
        return finish({ start: b, end: c });
      }
    }
    cursor.seek(target);
    return undefined;
  };

  for (let commands = 0; ; commands++) {
    // [COPY] [USER-FACING] /slop
    if (commands >= MAX_COMMANDS) return failure(`it runs more than ${MAX_COMMANDS} commands without an end`);
    const command = cursor.u8();
    if (command < 0xd0) {
      let noteByte = command >= REPEATED_DURATION ? command - REPEATED_DURATION : command;
      const drum = noteByte >= FIRST_DRUM_NOTE;
      if (noteByte === DRUM_NOTE_WITH_INDEX) noteByte = cursor.u8();
      if (command < REPEATED_DURATION) duration = cursor.u8();
      let byte = cursor.u8();
      if (byte < 0x80) {
        gate = byte;
        byte = cursor.u8();
      }
      // [COPY] [USER-FACING] /slop
      if (duration === undefined) return failure(`the note at ${hex(cursor.offset - 1)} has no duration`);
      if (gate === undefined) {
        // [COPY] [USER-FACING] /slop
        warnings.add(`${name}: the first note has no gate. The note does not stop until the next note (gate 0).`);
        gate = 0;
      }
      const offsets = loopOffsets();
      const velocity = Math.min(Math.max((byte & 0x7f) + offsets.velocity, 0), 0x7f);
      const length = gate === 0 ? duration : soundLength(duration, gate);
      if (drum) {
        stopTied();
        // [COPY] [USER-FACING] /slop
        if (noteByte < FIRST_DRUM_NOTE) return failure(`the drum at ${hex(cursor.offset - 1)} has the number ${hex(noteByte)}, which is not a drum`);
        if (velocity > 0) drums.push({ type: 'note', tick, length, key: Math.min(noteByte - FIRST_DRUM_NOTE + DRUM_KEY_BASE, 0x7f), velocity });
        lastPitch = undefined;
        tick += duration;
        continue;
      }

      let key = noteByte + coarseTune;
      if (key < 0 || key > 0x7f) {
        const octaves = key < 0 ? Math.ceil(-key / 12) : -Math.ceil((key - 0x7f) / 12);
        // [COPY] [USER-FACING] /slop
        warnings.add(`${name}: a note has the key ${key}, which is not a MIDI key. It moves ${Math.abs(octaves)} octaves ${octaves > 0 ? 'up' : 'down'}.`);
        key += octaves * 12;
      }
      const staticBend = (fineTune * 4 + offsets.pitch) / PITCH_UNIT;
      const pitch = key * PITCH_UNIT + fineTune * 4 + offsets.pitch;
      if (portamentoSpeed !== 0 && lastPitch !== undefined && lastPitch !== pitch) {
        // The driver moves the pitch a part of the remaining distance in each tick: (distance × speed) >> 8, at least 1. /slop
        // The steps stop when the distance is less than 1/64 of a semitone. /slop
        let current = lastPitch;
        setBend(tick, (current - key * PITCH_UNIT) / PITCH_UNIT);
        for (let step = 1; step < duration && current !== pitch; step++) {
          const distance = pitch - current;
          const move = Math.max(1, (Math.abs(distance) * portamentoSpeed) >> 8);
          current = distance > 0 ? Math.min(current + move, pitch) : Math.max(current - move, pitch);
          if (Math.abs(pitch - current) < 4) current = pitch;
          setBend(tick + step, (current - key * PITCH_UNIT) / PITCH_UNIT);
        }
      } else if (scoop) {
        setBend(tick, staticBend - scoop.semitones);
        setBend(tick + scoop.delay, staticBend, Math.max(scoop.length, 1));
      } else {
        setBend(tick, staticBend);
      }
      lastPitch = pitch;

      const previous = sounding;
      let note: SoundingNote;
      if (previous?.tied && previous.audible && previous.event.key === key) {
        // A tied note that goes on with the same key: the note only becomes longer. /slop
        note = { ...previous, tied: gate === 0 };
        note.event.length = tick - previous.event.tick + length;
      } else {
        const legato = previous?.tied === true && previous.audible;
        if (previous?.tied) previous.event.length = Math.max(1, tick - previous.event.tick);
        const event: NoteEvent = { type: 'note', tick, length, key, velocity, ...(legato && { legato: true }) };
        note = { event, noteByte, tied: gate === 0, audible: velocity > 0 };
        if (note.audible) melodic.push(event);
      }
      sounding = note;
      const start = tick;
      tick += duration;
      slideAfter(note, start, staticBend);
      continue;
    }

    if (END_COMMANDS.has(command)) {
      stopTied();
      return success({ melodic, drums });
    }
    switch (command) {
      case 0xd0: {
        const beatsPerMinute = cursor.u8();
        // [COPY] [USER-FACING] /slop
        if (beatsPerMinute === 0) warnings.add(`${name}: it sets the tempo 0, which stops the track in the game. The tempo does not change.`);
        else melodic.push({ type: 'tempo', tick, beatsPerMinute });
        break;
      }
      case 0xd1: {
        const rampLength = cursor.u8();
        const beatsPerMinute = cursor.u8();
        if (beatsPerMinute > 0) melodic.push({ type: 'tempo', tick, beatsPerMinute, ...(rampLength > 0 && { rampLength }) });
        break;
      }
      case 0xd2:
      case 0xd3:
      case 0xd4: {
        if (command !== 0xd2) control('volume', cursor.u8() >> 1);
        program = cursor.u8();
        melodic.push({ type: 'instrument', tick, program, ...(bank !== undefined && { bank }) });
        if (command === 0xd4) control('pan', cursor.u8() & 0x7f);
        break;
      }
      case 0xd5:
        control('volume', cursor.u8() >> 1);
        break;
      case 0xd6: {
        const rampLength = cursor.u8();
        control('volume', cursor.u8() >> 1, rampLength);
        break;
      }
      // The high bit of a pan keeps the pan when the instrument changes. Without it, the instrument sets its own pan. /slop
      case 0xdd:
        control('pan', cursor.u8() & 0x7f);
        break;
      case 0xde: {
        const rampLength = cursor.u8();
        control('pan', cursor.u8() & 0x7f, rampLength);
        break;
      }
      case 0xdf:
        coarseTune = cursor.s8();
        break;
      case 0xe0:
        fineTune = cursor.s8();
        break;
      case 0xe1: {
        // The depth (third byte) is in 1/128 of a semitone. /slop
        const depth = data.u8(cursor.offset + 2);
        other(command, 3);
        control('modulation', depth >> 1);
        break;
      }
      case 0xe4:
        // Without a note just before it, the driver skips this command. /slop
        cursor.skip(3);
        break;
      case 0xe5: {
        const delay = cursor.u8();
        const length = cursor.u8();
        const semitones = cursor.s8();
        scoop = semitones === 0 ? undefined : { delay, length, semitones };
        portamentoSpeed = 0;
        break;
      }
      case 0xe6:
        portamentoSpeed = cursor.u8();
        scoop = undefined;
        break;
      case 0xe7:
      case 0xe9:
        loops[command === 0xe7 ? 0 : 1] = { start: cursor.offset, tick, passes: 0, velocity: 0, pitch: 0 };
        break;
      case 0xe8:
      case 0xea: {
        const count = cursor.u8();
        const velocityStep = cursor.s8();
        const pitchStep = cursor.s8();
        const loop = loops[command === 0xe8 ? 0 : 1];
        if (!loop) {
          // [COPY] [USER-FACING] /slop
          warnings.add(`${name}: it has a loop end (${hex(command)}) without a loop start. The loop end does nothing.`);
          break;
        }
        loop.passes = (loop.passes + 1) & 0xff;
        if (count !== 0 && loop.passes === count) {
          loop.velocity = 0;
          loop.pitch = 0;
          break;
        }
        loop.velocity += velocityStep;
        loop.pitch += pitchStep * 8;
        if (count === 0) {
          const finished = jumpForever(loop.start, loop.tick);
          if (finished) return finished;
        } else {
          cursor.seek(loop.start);
        }
        break;
      }
      case 0xeb:
        masterStart = { position: cursor.offset, tick };
        break;
      case 0xec: {
        const finished = jumpForever(masterStart.position, masterStart.tick);
        if (finished) return finished;
        break;
      }
      case 0xed:
        skip = { phase: 0, start: cursor.offset, after: 0 };
        break;
      case 0xee:
        // The first pass plays to the second 0xEE and goes back. The second pass jumps from the first 0xEE to after the second. /slop
        if (skip.phase === 0) skip.phase = 1;
        else if (skip.phase === 1) {
          skip = { ...skip, phase: 2, after: cursor.offset };
          cursor.seek(skip.start);
        } else {
          skip.phase = 1;
          cursor.seek(skip.after);
        }
        break;
      case 0xef:
        control('reverb', Math.min(cursor.u8(), 0x7f));
        break;
      case 0xf0:
        bank = cursor.u8();
        break;
      case 0xf2:
        stopTied();
        tick += cursor.u8();
        break;
      case 0xf3: {
        const holdDuration = cursor.u8();
        const holdGate = cursor.u8();
        const start = tick;
        const held = sounding?.tied ? sounding : undefined;
        if (held) {
          held.tied = holdGate === 0;
          held.event.length = start - held.event.tick + (holdGate === 0 ? holdDuration : soundLength(holdDuration, holdGate));
        }
        tick += holdDuration;
        slideAfter(held, start, bend);
        break;
      }
      case DC: {
        const subCommand = dcRule?.kind === 'subCommands' && cursor.offset < data.length ? data.u8(cursor.offset) : undefined;
        const size = dcArgumentSize(dcRule, subCommand);
        if (size !== undefined) {
          other(command, size);
          break;
        }
        // With a wrong size, the next bytes are read as wrong notes and commands, so the track stops here. /slop
        // [COPY] [USER-FACING] /slop
        const unknown = subCommand === undefined ? 'the sound driver of this ROM is not known' : `the sub-command ${hex(subCommand)} is not known`;
        // [COPY] [USER-FACING] /slop
        warnings.add(`${name}: it has the command 0xDC, but ${unknown}, so the size of the command is not known. The track stops at tick ${tick}.`);
        stopTied();
        return success({ melodic, drums });
      }
      default:
        other(command, COMMAND_SIZES[command as keyof typeof COMMAND_SIZES]);
    }
  }
}

/**
 * True if the events from tick `b` to `c` are the same as the events from `a` to `b`, `b - a` ticks later. Then a MIDI /slop
 * loop from `a` to `b` plays the same as the game. /slop
 * An event that sets a value which is already set does not count: for example, a volume command at the start of the /slop
 * first pass that the second pass does not need. The two parts start with the values at `b`. Notes are compared up to /slop
 * the end of their part. /slop
 */
function sameRegion(events: TrackEvent[], a: number, b: number, c: number): boolean {
  if (c - b !== b - a) return false;
  const sorted = events.map((event, index) => ({ event, index })).sort((x, y) => x.event.tick - y.event.tick || x.index - y.index).map((item) => item.event);
  const state = new Map<string, string>();
  for (const event of sorted) {
    if (event.tick >= b) break;
    const setting = settingOf(event);
    if (setting) state.set(setting.key, setting.value);
  }
  const part = (from: number, to: number) => {
    const values = new Map(state);
    const shapes: string[] = [];
    for (const event of sorted) {
      if (event.tick < from || event.tick >= to) continue;
      const setting = settingOf(event);
      if (setting) {
        if (values.get(setting.key) === setting.value && !('rampLength' in event && event.rampLength)) continue;
        values.set(setting.key, setting.value);
      }
      const { tick, ...rest } = event;
      const shape = rest.type === 'note' ? { ...rest, length: Math.min(rest.length, to - tick) } : rest.type === 'formatSpecific' ? { ...rest, data: [...rest.data] } : rest;
      shapes.push(`${tick - from} ${JSON.stringify(shape)}`);
    }
    return shapes.join('\n');
  };
  return part(a, b) === part(b, c);
}

/** For an event that sets a value of the track, the name and the new value of the setting. /slop */
function settingOf(event: TrackEvent): { key: string; value: string } | undefined {
  switch (event.type) {
    case 'control':
      return { key: `control ${event.control}`, value: String(event.value) };
    case 'instrument':
      return { key: 'instrument', value: `${event.program} ${event.bank}` };
    case 'bend':
      return { key: 'bend', value: String(event.semitones) };
    case 'tempo':
      return { key: 'tempo', value: String(event.beatsPerMinute) };
    case 'formatSpecific':
      return { key: `format ${event.command}`, value: [...event.data].join(' ') };
    default:
      return undefined;
  }
}
