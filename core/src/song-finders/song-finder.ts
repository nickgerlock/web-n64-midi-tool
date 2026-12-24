import type { Result } from '../result.ts';
import type { Rom } from '../rom.ts';
import type { SequenceFormat } from '../sequence-formats/sequence-format.ts';

export interface FoundSequence<P = void> {
  /** The position of the sequence in the ROM. /slop */
  offset: number;
  /** The number of bytes in the sequence, if the finder knows it. /slop */
  length?: number;
  params: P;
}

export interface FoundSong<P = void> {
  name?: string;
  /** The sequences of the song, in the order that they play. /slop */
  sequences: FoundSequence<P>[];
}

/** Finds the songs of one format in a ROM. /slop */
export interface SongFinder<P = void> {
  find(rom: Rom, format: SequenceFormat<P>): Result<FoundSong<P>[]>;
}
