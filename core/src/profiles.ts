import { hex } from './bytes.ts';
import { gzip } from './compression/gzip.ts';
import { banjoTooieRareZip, rareZip } from './compression/rare-zip.ts';
import { rnc } from './compression/rnc.ts';
import { titus } from './compression/titus.ts';
import { decodeSong, findSongs, type SequenceStorageProfile } from './decode.ts';
import type { ProgramRenderOptions } from './render-program.ts';
import { failure, success, type Result } from './result.ts';
import type { Rom } from './rom.ts';
import { compactMidi, compactMidiWithTrackCount } from './sequence-formats/compact-midi.ts';
import { eadFormat } from './sequence-formats/ead/ead.ts';
import { eadSequenceTable } from './sequence-formats/ead/tables.ts';
import { sng } from './sequence-formats/sng.ts';
import { standardMidi } from './sequence-formats/standard-midi.ts';
import { compressedFiles } from './song-finders/compressed-files.ts';
import { scan } from './song-finders/scan.ts';
import type { FoundSequence } from './song-finders/song-finder.ts';
import type { Song } from './song.ts';

/** A storage profile that the tool tries on each ROM. /slop */
export interface KnownProfile {
  id: string;
  /** For people, for example "Compact MIDI in Rare zip files". /slop */
  description: string;
  /** A slow profile runs only if no fast profile finds songs. /slop */
  slow: boolean;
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
    find(rom) {
      const found = findSongs(rom, profile);
      if (!found.ok) return found;
      const songs = found.value.map((song, index) => ({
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
  return `${hex(sequence.offset)}${length}${sequence.container ? ` in ${sequence.container.description}` : ''}`;
}

/**
 * The profiles that the tool tries on each ROM, in order. They do not use data about single games: each one finds /slop
 * its songs from the data. On the test ROMs, no profile finds songs in a game that uses another profile. /slop
 * The profiles for Titus files and RNC files are not yet checked on real games. /slop
 */
export const knownProfiles: readonly KnownProfile[] = [
  knownProfile('ead', 'EAD sequences (Nintendo EAD sound driver)', { format: eadFormat, finder: eadSequenceTable({ includeSoundEffects: true }) }),
  knownProfile('compact-midi', 'Compact MIDI (libultra)', { format: compactMidi, finder: scan() }),
  knownProfile('sng', 'SNG sequences', { format: sng, finder: scan() }),
  knownProfile('standard-midi', 'Standard MIDI files', { format: standardMidi, finder: scan({ alignment: 1 }) }),
  knownProfile('compact-midi-rare-zip', 'Compact MIDI in Rare zip files', { format: compactMidi, finder: compressedFiles(rareZip, { alignment: 2 }) }),
  knownProfile('compact-midi-gzip', 'Compact MIDI in gzip files', { format: compactMidi, finder: compressedFiles(gzip, { alignment: 2 }) }),
  knownProfile('standard-midi-titus', 'Standard MIDI in Titus files', { format: standardMidi, finder: compressedFiles(titus, { alignment: 2 }) }),
  knownProfile('compact-midi-rnc', 'Compact MIDI in RNC files', { format: compactMidi, finder: compressedFiles(rnc, { alignment: 2 }) }),
  knownProfile(
    'compact-midi-banjo-tooie',
    'Compact MIDI in Banjo-Tooie Rare zip files',
    { format: compactMidiWithTrackCount, finder: compressedFiles(banjoTooieRareZip, { alignment: 4 }) },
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
 * `onProfile` is called before each profile runs, for example to show progress. /slop
 */
export function findAllSongs(rom: Rom, onProfile?: (profile: KnownProfile) => void): Result<ProfileSongs[]> {
  const warnings: string[] = [];
  const results: ProfileSongs[] = [];
  const run = (profiles: readonly KnownProfile[]) => {
    for (const profile of profiles) {
      onProfile?.(profile);
      const found = profile.find(rom);
      if (!found.ok || found.value.length === 0) continue;
      warnings.push(...found.warnings.map((warning) => `${profile.description}: ${warning}`));
      results.push({ profile, songs: found.value });
    }
  };
  run(knownProfiles.filter((profile) => !profile.slow));
  if (results.length === 0) run(knownProfiles.filter((profile) => profile.slow));
  return results.length > 0 ? success(results, warnings) : failure('No known format found songs in this ROM.', warnings);
}
