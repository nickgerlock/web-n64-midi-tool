import { ByteReader, hex } from '../bytes.ts';
import type { CompressionScheme } from '../compression/compression-scheme.ts';
import { success } from '../result.ts';
import type { Rom } from '../rom.ts';
import type { ScanOptions } from './scan.ts';
import type { Container, FoundSong, SongFinder } from './song-finder.ts';

export interface CompressedFilesOptions<P> extends ScanOptions {
  /** Finds the songs in one decompressed file. The default is `wholeFile()`. /slop */
  inner?: SongFinder<P>;
}

/**
 * Finds songs in the compressed files of a ROM. /slop
 * At each aligned position, the finder tries the probe of `scheme`. If the data decompresses, the inner finder looks /slop
 * for songs in the decompressed file. The positions of the songs are in the file, and each sequence has the file as /slop
 * its container. After a file with songs, the finder continues after the last compressed byte of the file. /slop
 * The probe of a scheme is usually a weak test, so the inner finder must make a strong test of the decompressed data. /slop
 */
export function compressedFiles<P = void>(scheme: CompressionScheme, options: CompressedFilesOptions<P> = {}): SongFinder<P> {
  const { alignment = 4, start = 0 } = options;
  if (!Number.isInteger(alignment) || alignment < 1) throw new RangeError(`The alignment must be a positive integer, not ${alignment}`);
  const probe = scheme.probe;
  if (!probe) throw new Error(`The compression scheme "${scheme.id}" has no probe, so its files cannot be found by a scan`);
  const inner = options.inner ?? (wholeFile() as SongFinder<P>);
  return {
    find(rom, format) {
      const end = Math.min(options.end ?? rom.bytes.length, rom.bytes.length);
      const songs: FoundSong<P>[] = [];
      const warnings: string[] = [];
      for (let at = Math.ceil(start / alignment) * alignment; at < end; at += alignment) {
        if (!probe(rom.reader, at)) continue;
        const decompressed = scheme.decompress(rom.bytes.subarray(at));
        if (!decompressed.ok) continue;
        const container: Container = { bytes: decompressed.value.bytes, description: `the ${scheme.id} file at ${hex(at)}` };
        const found = inner.find(asRom(rom, container.bytes), format);
        if (!found.ok || found.value.length === 0) continue;
        warnings.push(...found.warnings.map((warning) => `In ${container.description}: ${warning}`));
        for (const song of found.value) {
          const name = found.value.length === 1 ? `Song at ${hex(at)}` : `${song.name ?? 'Song'} in ${container.description}`;
          songs.push({ name, sequences: song.sequences.map((sequence) => ({ container, ...sequence })) });
        }
        at += Math.ceil(decompressed.value.compressedLength / alignment) * alignment - alignment;
      }
      return success(songs, warnings);
    },
  };
}

/** Finds one sequence that starts at the start of the data, if the probe of the format accepts it. /slop */
export function wholeFile(): SongFinder {
  return {
    find(rom, format) {
      if (!format.probe) throw new Error(`The format "${format.id}" has no probe, so it cannot be found in a file`);
      const probed = format.probe(rom.reader, 0);
      if (!probed) return success([]);
      const { length } = probed;
      return success([{ sequences: [{ offset: 0, ...(length !== undefined && { length }), params: undefined }] }]);
    },
  };
}

/** The inner finder reads a decompressed file as if the file is the ROM. The ROM header stays the same. /slop */
function asRom(rom: Rom, bytes: Uint8Array): Rom {
  return { ...rom, bytes, reader: new ByteReader(bytes) };
}
