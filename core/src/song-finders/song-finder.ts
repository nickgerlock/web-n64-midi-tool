import type { Result } from '../result.ts';
import type { Rom } from '../rom.ts';
import type { SequenceFormat } from '../sequence-formats/sequence-format.ts';

/** Data that holds sequences but is not directly in the ROM, for example the decompressed bytes of a compressed file. /slop */
export interface Container {
  bytes: Uint8Array;
  /** A description for messages, for example "the rare-zip file at 0xA62D40". /slop */
  description: string;
}

export interface FoundSequence<P = void> {
  /** The position of the sequence: in the ROM, or in `container` if it is set. /slop */
  offset: number;
  /** The number of bytes in the sequence, if the finder knows it. /slop */
  length?: number;
  params: P;
  container?: Container;
}

export interface FoundSong<P = void> {
  name?: string;
  /** True if the song has the sound effects of the game, not music. /slop */
  soundEffects?: boolean;
  /** The sequences of the song, in the order that they play. /slop */
  sequences: FoundSequence<P>[];
}

/** Finds the songs of one format in a ROM. /slop */
export interface SongFinder<P = void> {
  find(rom: Rom, format: SequenceFormat<P>): Result<FoundSong<P>[]>;
}
