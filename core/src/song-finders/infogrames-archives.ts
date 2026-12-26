import type { Rom } from '../rom.ts';
import { magicPositions, type ArchiveFile } from './archive-files.ts';

const MAX_FILE_COUNT = 0x4000;
const STORED = 0;
const DEFLATE = 0x04000000;

/** Where the values are in the header and in each entry of the file table, in bytes. /slop */
interface ArchiveLayout {
  magic: readonly number[];
  headerSize: number;
  count: number;
  entrySize: number;
  decompressedLength: number;
  compressedLength: number;
  start: number;
  method: number;
}

/**
 * The two layouts. The magic words are "Burp" and "Hic!" in ASCII. In a "Hic!" archive, the 4 bytes after the magic /slop
 * word are FFFFFFFF, and the first value of each entry is possibly a hash of the file name. /slop
 */
const LAYOUTS = [
  { magic: [0x42, 0x75, 0x72, 0x70], headerSize: 8, count: 4, entrySize: 20, decompressedLength: 0, compressedLength: 4, start: 12, method: 16 },
  { magic: [0x48, 0x69, 0x63, 0x21], headerSize: 12, count: 8, entrySize: 24, decompressedLength: 4, compressedLength: 8, start: 16, method: 20 },
] as const satisfies readonly ArchiveLayout[];

/**
 * Reads the archives of some Infogrames games: "Burp" archives (Mission: Impossible, Worms Armageddon) and "Hic!" /slop
 * archives (Starshot: Space Circus Fever). The files of these games are raw DEFLATE data with no header, so only the /slop
 * file table shows where they are. Use it with `archiveFiles`. /slop
 *
 * Header: the magic word, then the number of files (u32). Then one entry for each file, with the decompressed length, /slop
 * the compressed length, a value that is usually 0, the position of the file from the start of the archive, and the /slop
 * method (0 for stored, 0x04000000 for DEFLATE). An entry with all values 0 is empty. /slop
 * An archive can contain other archives. They are found too, because the reader looks for each magic word in the ROM. /slop
 */
export function* infogramesArchiveFiles(rom: Rom): Iterable<ArchiveFile> {
  for (const layout of LAYOUTS) {
    for (const archive of magicPositions(rom.bytes, layout.magic)) yield* readEntries(rom, archive, layout);
  }
}

/** Reads the file table of an archive. Gives no entries if the table is not valid. /slop */
function readEntries(rom: Rom, archive: number, layout: ArchiveLayout): ArchiveFile[] {
  if (archive + layout.headerSize > rom.bytes.length) return [];
  const count = rom.reader.u32(archive + layout.count);
  const tableEnd = archive + layout.headerSize + count * layout.entrySize;
  if (count === 0 || count > MAX_FILE_COUNT || tableEnd > rom.bytes.length) return [];
  const entries: ArchiveFile[] = [];
  for (let index = 0; index < count; index++) {
    const at = archive + layout.headerSize + index * layout.entrySize;
    const decompressedLength = rom.reader.u32(at + layout.decompressedLength);
    const length = rom.reader.u32(at + layout.compressedLength);
    const start = archive + rom.reader.u32(at + layout.start);
    const method = rom.reader.u32(at + layout.method);
    if (length === 0 && decompressedLength === 0) continue;
    if (start < tableEnd || start + length > rom.bytes.length) return [];
    if (method !== STORED && method !== DEFLATE) return [];
    if (method === STORED && length !== decompressedLength) return [];
    entries.push({ start, length, decompressedLength, method: method === STORED ? 'stored' : 'deflate' });
  }
  return entries;
}
