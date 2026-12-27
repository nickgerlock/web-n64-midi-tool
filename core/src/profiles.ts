import { hex } from './bytes.ts';
import { rawDeflate } from './compression/deflate.ts';
import { gzip } from './compression/gzip.ts';
import { hexenLzhuf } from './compression/hexen-lzhuf.ts';
import { lzo1x } from './compression/lzo1x.ts';
import { lzssZeroFill } from './compression/lzss.ts';
import { banjoTooieRareZip, rareZip } from './compression/rare-zip.ts';
import { marioTennisLz } from './compression/mario-tennis-lz.ts';
import { racdymLz } from './compression/racdym-lz.ts';
import { rnc } from './compression/rnc.ts';
import { rugratsLz } from './compression/rugrats-lz.ts';
import { tiggerLz } from './compression/tigger-lz.ts';
import { titus } from './compression/titus.ts';
import { vigilanteLzss } from './compression/vigilante-lzss.ts';
import { yay0 } from './compression/yay0.ts';
import { decodeSong, findSongs, type SequenceStorageProfile } from './decode.ts';
import type { ProgramRenderOptions } from './render-program.ts';
import { failure, success, type Result } from './result.ts';
import type { Rom } from './rom.ts';
import {
  COMPACT_MIDI_WITH_TRACK_COUNT_START_LENGTH,
  compactMidi,
  compactMidiWithTrackCount,
  isCompactMidiWithTrackCountStart,
} from './sequence-formats/compact-midi.ts';
import { eadFormat } from './sequence-formats/ead/ead.ts';
import { eadSequenceTable } from './sequence-formats/ead/tables.ts';
import { konami, konamiLzSequenceFiles } from './sequence-formats/konami.ts';
import { isSngStart, sng, SNG_START_LENGTH } from './sequence-formats/sng.ts';
import { standardMidi } from './sequence-formats/standard-midi.ts';
import { archiveFiles } from './song-finders/archive-files.ts';
import { compressedFiles, type StartTest } from './song-finders/compressed-files.ts';
import { infogramesArchiveFiles } from './song-finders/infogrames-archives.ts';
import { scan } from './song-finders/scan.ts';
import type { FoundSequence } from './song-finders/song-finder.ts';
import { wadLumpPositions } from './song-finders/wad-lumps.ts';
import { zipArchiveFiles } from './song-finders/zip-archives.ts';
import type { Song } from './song.ts';

/** A storage profile that the tool tries on each ROM. /slop */
export interface KnownProfile {
  id: string;
  /** For people, for example "Compact MIDI in Rare zip files". /slop */
  description: string;
  /** A slow profile runs only if no fast profile finds songs. /slop */
  slow: boolean;
  /** The id of the sequence format of the songs. /slop */
  formatId: string;
  find(rom: Rom): Result<KnownSong[]>;
}

/** A song that a known profile found. It keeps its format, so the caller does not need the types of the format. /slop */
export interface KnownSong {
  name: string;
  /** Where the sequences of the song are, for people. For example "0x1A2C00 (0x2F0 bytes)". /slop */
  location: string;
  soundEffects: boolean;
  decode(programOptions?: ProgramRenderOptions): Result<Song>;
  /** The bytes of each sequence, as the game stores them after decompression. Null for a sequence of unknown length. /slop */
  raw(): (Uint8Array | null)[];
}

function knownProfile<P>(id: string, description: string, profile: SequenceStorageProfile<P>, slow = false): KnownProfile {
  return {
    id,
    description,
    slow,
    formatId: profile.format.id,
    find(rom) {
      const found = findSongs(rom, profile);
      if (!found.ok) return found;
      const songs = found.value.map((song, index) => ({
        // [COPY] [USER-FACING] /slop
        name: song.name ?? `Song ${index + 1}`,
        location: song.sequences.map(describeLocation).join(', '),
        soundEffects: song.soundEffects ?? false,
        decode: (programOptions?: ProgramRenderOptions) => decodeSong(rom, song, profile.format, programOptions),
        raw: () => song.sequences.map((sequence) => rawBytes(rom, sequence)),
      }));
      return success(songs, found.warnings);
    },
  };
}

function rawBytes(rom: Rom, sequence: FoundSequence<unknown>): Uint8Array | null {
  if (sequence.length === undefined) return null;
  return (sequence.container?.bytes ?? rom.bytes).subarray(sequence.offset, sequence.offset + sequence.length);
}

function describeLocation(sequence: FoundSequence<unknown>): string {
  const length = sequence.length !== undefined ? ` (${hex(sequence.length)} bytes)` : '';
  // [COPY] [USER-FACING] /slop
  return `${hex(sequence.offset)}${length}${sequence.container ? ` in ${sequence.container.description}` : ''}`;
}

/**
 * The start test for Banjo-Tooie songs. The Banjo-Tooie header has no magic, so without the test the finder /slop
 * decompresses at each position where DEFLATE data can start. In some ROMs that are not Banjo-Tooie, this takes more /slop
 * than 10 seconds. /slop
 */
const compactMidiWithTrackCountStart = {
  length: COMPACT_MIDI_WITH_TRACK_COUNT_START_LENGTH,
  accepts: isCompactMidiWithTrackCountStart,
} as const satisfies StartTest;

/** The largest position of an SNG sequence in a file for `nearSngStart`. /slop */
const NEAR_START_LENGTH = 0x40;

/**
 * The start test for binary SNG sequences in compressed files with no header. The magic word of the binary header /slop
 * has the bytes 02 15, and the compressed data has them as literal bytes. /slop
 */
const binarySngStart = { length: SNG_START_LENGTH, accepts: isSngStart, anchors: [{ bytes: [0x02, 0x15], before: 16 }] } as const satisfies StartTest;
/**
 * The start test for binary and old SNG sequences. The old header has the byte 0x18 (the position of its track /slop
 * table) as a literal byte near the start. This byte is frequent in ROMs, so this test is slower. /slop
 */
const anySngStart = { ...binarySngStart, anchors: [...binarySngStart.anchors, { bytes: [0x18], before: 16 }] } as const satisfies StartTest;

/**
 * The start test for old SNG sequences in compressed files of 16-bit words, where a literal byte is the word 00xx. /slop
 * The position of the track table (0x18) is a literal near the start. /slop
 */
const oldSngStartInWords = { length: SNG_START_LENGTH, accepts: isSngStart, anchors: [{ bytes: [0x00, 0x18], before: 16 }] } as const satisfies StartTest;

/**
 * The start test for files that have an SNG sequence at the start, or after a short index at the start (for example /slop
 * Charlie Blast's Territory, with the index of its 9 songs before the first song). /slop
 */
const nearSngStart = {
  length: NEAR_START_LENGTH + SNG_START_LENGTH,
  accepts: (start) => {
    for (let offset = 0; offset <= NEAR_START_LENGTH; offset += 4) if (isSngStart(start.subarray(offset))) return true;
    return false;
  },
} as const satisfies StartTest;

/**
 * The profiles that the tool tries on each ROM, in order. They do not use data about single games: each one finds /slop
 * its songs from the data. On the test ROMs, no profile finds songs in a game that uses another profile. /slop
 * The profiles for Titus files and RNC files are not yet checked on real games. /slop
 */
export const knownProfiles: readonly KnownProfile[] = [
  // [COPY] [USER-FACING] /slop
  knownProfile('ead', 'EAD sequences (Nintendo EAD sound driver)', { format: eadFormat, finder: eadSequenceTable({ includeSoundEffects: true }) }),
  knownProfile('compact-midi', 'Compact MIDI (libultra)', { format: compactMidi, finder: scan() }),
  knownProfile('sng', 'SNG sequences', { format: sng, finder: scan() }),
  knownProfile('standard-midi', 'Standard MIDI files', { format: standardMidi, finder: scan({ alignment: 1 }) }),
  knownProfile('konami', 'Konami sequences in Konami LZ files', { format: konami, finder: compressedFiles(konamiLzSequenceFiles, { alignment: 16 }) }),
  knownProfile('compact-midi-rare-zip', 'Compact MIDI in Rare zip files', { format: compactMidi, finder: compressedFiles(rareZip, { alignment: 2 }) }),
  knownProfile('compact-midi-gzip', 'Compact MIDI in gzip files', { format: compactMidi, finder: compressedFiles(gzip, { alignment: 2 }) }),
  knownProfile('standard-midi-titus', 'Standard MIDI in Titus files', { format: standardMidi, finder: compressedFiles(titus, { alignment: 2 }) }),
  knownProfile('compact-midi-rnc', 'Compact MIDI in RNC files', { format: compactMidi, finder: compressedFiles(rnc, { alignment: 2 }) }),
  knownProfile('sng-rnc', 'SNG sequences in RNC files', { format: sng, finder: compressedFiles(rnc, { alignment: 2, inner: scan() }) }),
  knownProfile('sng-lzss', 'SNG sequences in LZSS files', { format: sng, finder: compressedFiles(lzssZeroFill, { alignment: 2, startTest: anySngStart }) }),
  knownProfile('sng-lzo1x', 'SNG sequences in LZO1X files', { format: sng, finder: compressedFiles(lzo1x, { alignment: 1, startTest: binarySngStart }) }),
  knownProfile('sng-rugrats-lz', 'SNG sequences in Rugrats LZ files', { format: sng, finder: compressedFiles(rugratsLz, { alignment: 2, startTest: binarySngStart }) }),
  knownProfile('sng-mario-tennis-lz', 'SNG sequences in Mario Tennis LZ files', { format: sng, finder: compressedFiles(marioTennisLz, { alignment: 2, startTest: binarySngStart }) }),
  knownProfile('sng-vigilante-lzss', 'SNG sequences in Vigilante 8 LZSS files', { format: sng, finder: compressedFiles(vigilanteLzss, { alignment: 2 }) }),
  knownProfile('sng-tigger-lz', "SNG sequences in Tigger's Honey Hunt files", { format: sng, finder: compressedFiles(tiggerLz, { alignment: 2, startTest: binarySngStart }) }),
  knownProfile('sng-infogrames', 'SNG sequences in Infogrames archives', { format: sng, finder: archiveFiles('Infogrames archive', infogramesArchiveFiles) }),
  knownProfile('sng-zip', 'SNG sequences in zip archives', { format: sng, finder: archiveFiles('zip', zipArchiveFiles) }),
  knownProfile('sng-racdym-lz', 'SNG sequences in Racdym LZ files', { format: sng, finder: compressedFiles(racdymLz, { alignment: 2, startTest: oldSngStartInWords }) }),
  knownProfile('sng-hexen-lzhuf', 'SNG sequences in Hexen LZHUF lumps', { format: sng, finder: compressedFiles(hexenLzhuf, { startTest: { length: SNG_START_LENGTH, accepts: isSngStart }, positions: wadLumpPositions }) }),
  knownProfile('sng-yay0', 'SNG sequences in Yay0 files', { format: sng, finder: compressedFiles(yay0) }),
  knownProfile(
    'sng-deflate',
    'SNG sequences in raw DEFLATE files',
    { format: sng, finder: compressedFiles(rawDeflate, { alignment: 16, startTest: nearSngStart, inner: scan() }) },
    true,
  ),
  knownProfile(
    'compact-midi-banjo-tooie',
    'Compact MIDI in Banjo-Tooie Rare zip files',
    {
      format: compactMidiWithTrackCount,
      finder: compressedFiles(banjoTooieRareZip, { alignment: 4, startTest: compactMidiWithTrackCountStart, fileDecompression: 'decompress' }),
    },
    true,
  ),
];

/** The songs that one profile found. /slop */
export interface ProfileSongs {
  profile: KnownProfile;
  songs: KnownSong[];
}

/**
 * Tries the known profiles on a ROM, and gives each profile that finds songs. /slop
 * The slow profiles run only if no fast profile finds songs. /slop
 * A profile that fails gives no warning, because most profiles fail on most ROMs (for example, the ROM has no EAD /slop
 * sequence table). Only the warnings of the profiles that find songs stay. /slop
 * A song is left out if a profile before it found a song with the same format and the same bytes. For example, Mia /slop
 * Hamm Soccer 64 has its 87 songs also in LZO1X files, and the SNG scan finds them without decompression. /slop
 * `onProfile` is called before each profile runs, for example to show progress. /slop
 */
export function findAllSongs(rom: Rom, onProfile?: (profile: KnownProfile) => void): Result<ProfileSongs[]> {
  const warnings: string[] = [];
  const results: ProfileSongs[] = [];
  const seen = new SeenSongs();
  const run = (profiles: readonly KnownProfile[]) => {
    for (const profile of profiles) {
      onProfile?.(profile);
      const found = profile.find(rom);
      if (!found.ok) continue;
      const songs = found.value.filter((song) => !seen.has(profile.formatId, song.raw()));
      for (const song of songs) seen.add(profile.formatId, song.raw());
      if (songs.length === 0) continue;
      // [COPY] [USER-FACING] /slop
      warnings.push(...found.warnings.map((warning) => `${profile.description}: ${warning}`));
      results.push({ profile, songs });
    }
  };
  run(knownProfiles.filter((profile) => !profile.slow));
  if (results.length === 0) run(knownProfiles.filter((profile) => profile.slow));
  // [COPY] [USER-FACING] /slop
  return results.length > 0 ? success(results, warnings) : failure('No known format found songs in this ROM.', warnings);
}

/** The bytes of the songs that the profiles found, to find songs that an earlier profile already found. /slop */
class SeenSongs {
  readonly #songs = new Map<string, Uint8Array[][]>();

  /** True if a song with the format and the same bytes was added. A sequence of unknown length is never the same. /slop */
  has(formatId: string, sequences: (Uint8Array | null)[]): boolean {
    const key = songKey(formatId, sequences);
    return key !== null && (this.#songs.get(key)?.some((other) => other.every((bytes, index) => equalBytes(bytes, sequences[index]!))) ?? false);
  }

  add(formatId: string, sequences: (Uint8Array | null)[]): void {
    const key = songKey(formatId, sequences);
    if (key === null) return;
    const list = this.#songs.get(key);
    if (list) list.push(sequences as Uint8Array[]);
    else this.#songs.set(key, [sequences as Uint8Array[]]);
  }
}

function songKey(formatId: string, sequences: (Uint8Array | null)[]): string | null {
  if (sequences.some((bytes) => bytes === null)) return null;
  return `${formatId}:${sequences.map((bytes) => `${bytes!.length}-${fnv1a(bytes!)}`).join(',')}`;
}

/** The 32-bit FNV-1a hash of the bytes. /slop */
function fnv1a(bytes: Uint8Array): number {
  let hash = 0x811c9dc5;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  return hash;
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}
