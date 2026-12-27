import { failure, success, type Result } from './result.ts';
import { renderProgram, type ProgramRenderOptions } from './render-program.ts';
import type { Rom } from './rom.ts';
import type { SequenceFormat } from './sequence-formats/sequence-format.ts';
import type { SequenceProgram } from './sequence-formats/sequence-program.ts';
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
 * If the format is a program format, decodeSong plays each sequence with `programOptions` and keeps what it plays. /slop
 * If one sequence cannot be read, the song fails. /slop
 */
export function decodeSong<P>(
  rom: Rom,
  found: FoundSong<P>,
  format: SequenceFormat<P>,
  programOptions: ProgramRenderOptions = {},
): Result<Song> {
  const warnings: string[] = [];
  const sequences: Sequence[] = [];
  // [COPY] [USER-FACING] /slop
  const label = (index: number) => (found.sequences.length > 1 ? `Sequence ${index + 1}: ` : '');
  for (const [index, sequence] of found.sequences.entries()) {
    const end = sequence.length === undefined ? undefined : sequence.offset + sequence.length;
    const data = (sequence.container?.bytes ?? rom.bytes).subarray(sequence.offset, end);
    const parsed = format.parse ? format.parse(data, sequence.params) : loadAndRender(format.load(data, sequence.params), programOptions);
    warnings.push(...parsed.warnings.map((warning) => label(index) + warning));
    if (!parsed.ok) return failure(label(index) + parsed.error, warnings);
    sequences.push(parsed.value);
  }
  return success({ ...(found.name !== undefined && { name: found.name }), sequences }, warnings);
}

function loadAndRender(loaded: Result<SequenceProgram>, options: ProgramRenderOptions): Result<Sequence> {
  if (!loaded.ok) return loaded;
  const rendered = renderProgram(loaded.value, options);
  const warnings = [...loaded.warnings, ...rendered.warnings];
  return rendered.ok ? success(rendered.value.sequence, warnings) : failure(rendered.error, warnings);
}
