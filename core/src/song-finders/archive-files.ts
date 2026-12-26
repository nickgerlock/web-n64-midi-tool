import { inflate } from '../compression/deflate.ts';
import { success } from '../result.ts';
import type { Rom } from '../rom.ts';
import { findInFile, wholeFile } from './compressed-files.ts';
import type { FoundSong, SongFinder } from './song-finder.ts';

/** Larger files are not songs, so the finder does not decompress them. N64MidiTool uses a buffer of 0x50000 bytes. /slop */
const MAX_SONG_FILE_LENGTH = 0x50000;

/** One file in the file table of an archive. /slop */
export interface ArchiveFile {
  start: number;
  /** The number of bytes in the ROM. /slop */
  length: number;
  decompressedLength: number;
  method: 'stored' | 'deflate';
}

export interface ArchiveFilesOptions<P> {
  /** Finds the songs in one file of an archive. The default is `wholeFile()`. /slop */
  inner?: SongFinder<P>;
}

/**
 * Finds songs in the files of archives. `list` reads the file tables of the archives in a ROM. /slop
 * `kind` names the archive in messages, for example "zip". /slop
 * The finder decompresses each file of SNG size or less one time, also if more entries point to it. /slop
 */
export function archiveFiles<P = void>(kind: string, list: (rom: Rom) => Iterable<ArchiveFile>, options: ArchiveFilesOptions<P> = {}): SongFinder<P> {
  const inner = options.inner ?? (wholeFile() as SongFinder<P>);
  return {
    find(rom, format) {
      const files = new Map<number, ArchiveFile>();
      for (const file of list(rom)) if (file.decompressedLength <= MAX_SONG_FILE_LENGTH) files.set(file.start, file);
      const songs: FoundSong<P>[] = [];
      const warnings: string[] = [];
      for (const file of [...files.values()].sort((first, second) => first.start - second.start)) {
        const bytes = decompress(rom, file);
        if (bytes) findInFile(rom, format, inner, kind, file.start, bytes, songs, warnings);
      }
      return success(songs, warnings);
    },
  };
}

function decompress(rom: Rom, file: ArchiveFile): Uint8Array | null {
  const data = rom.bytes.subarray(file.start, file.start + file.length);
  if (file.method === 'stored') return data.length === file.decompressedLength ? data.slice() : null;
  const inflated = inflate(data, { expectedLength: file.decompressedLength, maxOutputLength: file.decompressedLength });
  return inflated.ok ? inflated.value.bytes : null;
}

/**
 * Gives each position of `magic` in the ROM. /slop
 */
export function* magicPositions(bytes: Uint8Array, magic: readonly number[]): Iterable<number> {
  for (let at = bytes.indexOf(magic[0]!); at >= 0; at = bytes.indexOf(magic[0]!, at + 1)) {
    if (magic.every((byte, index) => bytes[at + index] === byte)) yield at;
  }
}
