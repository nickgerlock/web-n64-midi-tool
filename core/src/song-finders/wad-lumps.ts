import type { Rom } from '../rom.ts';
import { magicPositions } from './archive-files.ts';

const HEADER_SIZE = 12;
const ENTRY_SIZE = 16;
const MAX_LUMP_COUNT = 0x10000;
/** "IWAD" and "PWAD" in ASCII. /slop */
const MAGICS = [
  [0x49, 0x57, 0x41, 0x44],
  [0x50, 0x57, 0x41, 0x44],
] as const;

/**
 * Gives the position of each lump of the WAD files (the archives of the Doom engine) in a ROM, for the `positions` /slop
 * option of `compressedFiles`. Hexen keeps its music in compressed lumps. /slop
 * Header (12 bytes): "IWAD" or "PWAD", the number of lumps, and the position of the directory from the start of the WAD. /slop
 * Each directory entry (16 bytes): the position of the lump from the start of the WAD, its size, and its name (8 bytes). /slop
 * The N64 games store the numbers in big-endian order. A WAD whose directory is not in the ROM is ignored. /slop
 */
export function* wadLumpPositions(rom: Rom): Iterable<number> {
  const positions = new Set<number>();
  for (const magic of MAGICS) {
    for (const wad of magicPositions(rom.bytes, magic)) {
      if (wad + HEADER_SIZE > rom.bytes.length) continue;
      const count = rom.reader.u32(wad + 4);
      const directory = wad + rom.reader.u32(wad + 8);
      if (count === 0 || count > MAX_LUMP_COUNT || directory + count * ENTRY_SIZE > rom.bytes.length) continue;
      for (let index = 0; index < count; index++) {
        const entry = directory + index * ENTRY_SIZE;
        const start = wad + rom.reader.u32(entry);
        if (rom.reader.u32(entry + 4) > 0 && start < rom.bytes.length) positions.add(start);
      }
    }
  }
  yield* [...positions].sort((first, second) => first - second);
}
