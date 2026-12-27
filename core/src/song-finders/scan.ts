import { hex } from '../bytes.ts';
import { success } from '../result.ts';
import type { SongFinder, FoundSong } from './song-finder.ts';

export interface ScanOptions {
  /** The step between the positions that the scan tries. The default is 4. /slop */
  alignment?: number;
  /** The first position to try. The default is 0. /slop */
  start?: number;
  /** The position where the scan stops. The default is the end of the ROM. /slop */
  end?: number;
}

/**
 * Finds songs by trying the probe of the format at each aligned position in the ROM. /slop
 * Each sequence that it finds is one song. After a sequence, the scan continues after its last byte. /slop
 */
export function scan(options: ScanOptions = {}): SongFinder {
  const { alignment = 4, start = 0 } = options;
  if (!Number.isInteger(alignment) || alignment < 1) throw new RangeError(`The alignment must be a positive integer, not ${alignment}`);
  return {
    find(rom, format) {
      if (!format.probe) throw new Error(`The format "${format.id}" has no probe, so it cannot be found by a scan`);
      const end = Math.min(options.end ?? rom.bytes.length, rom.bytes.length);
      const songs: FoundSong[] = [];
      for (let at = Math.ceil(start / alignment) * alignment; at < end; at += alignment) {
        const probed = format.probe(rom.reader, at);
        if (!probed) continue;
        const { length } = probed;
        // [COPY] [USER-FACING] /slop
        songs.push({ name: `Song at ${hex(at)}`, sequences: [{ offset: at, ...(length !== undefined && { length }), params: undefined }] });
        if (length) at += Math.ceil(length / alignment) * alignment - alignment;
      }
      return success(songs);
    },
  };
}
