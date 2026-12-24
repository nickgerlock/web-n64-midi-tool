import { failure, success, type Result } from './result.ts';
import type { Rom } from './rom.ts';
import type { SequenceFormat } from './sequence-formats/sequence-format.ts';
import type { FoundSong, SongFinder } from './song-finders/song-finder.ts';
import type { Sequence, Song } from './song.ts';

/** How a game stores its music: the format of its sequences, and how to find them. /slop */
export interface SequenceStorageProfile<P = void> {
  format: SequenceFormat<P>;
  finder: SongFinder<P>;
}

export function findSongs<P>(rom: Rom, profile: SequenceStorageProfile<P>): Result<FoundSong<P>[]> {
  return profile.finder.find(rom, profile.format);
}

/**
 * Reads the sequences of a found song from the ROM. /slop
 * If one sequence cannot be read, the song fails. /slop
 */
export function decodeSong<P>(rom: Rom, found: FoundSong<P>, format: SequenceFormat<P>): Result<Song> {
  const warnings: string[] = [];
  const sequences: Sequence[] = [];
  const label = (index: number) => (found.sequences.length > 1 ? `Sequence ${index + 1}: ` : '');
  for (const [index, sequence] of found.sequences.entries()) {
    const end = sequence.length === undefined ? undefined : sequence.offset + sequence.length;
    const parsed = format.parse(rom.bytes.subarray(sequence.offset, end), sequence.params);
    warnings.push(...parsed.warnings.map((warning) => label(index) + warning));
    if (!parsed.ok) return failure(label(index) + parsed.error, warnings);
    sequences.push(parsed.value);
  }
  return success({ ...(found.name !== undefined && { name: found.name }), sequences }, warnings);
}
