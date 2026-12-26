import type { Rom } from '../rom.ts';
import { magicPositions, type ArchiveFile } from './archive-files.ts';

/** "PK", 3, 4: the signature of a local file header. /slop */
const LOCAL_HEADER_MAGIC = [0x50, 0x4b, 0x03, 0x04] as const;
const LOCAL_HEADER_SIZE = 30;
const STORED = 0;
const DEFLATE = 8;
/** If this flag is set, the sizes are after the data, and the local header does not give them. /slop */
const DATA_DESCRIPTOR_FLAG = 0x8;

/**
 * Reads the local file headers of zip archives (PKWARE APPNOTE.TXT, 4.3.7). V-Rally Edition 99 keeps its files in a zip /slop
 * archive. Use it with `archiveFiles`. /slop
 * Local header (30 bytes, little-endian): the signature, version, flags, method, time, date, CRC-32, compressed size, /slop
 * decompressed size, name length, extra length. Then the name, the extra field and the data. /slop
 * The reader does not examine the CRC-32. /slop
 */
export function* zipArchiveFiles(rom: Rom): Iterable<ArchiveFile> {
  const bytes = rom.bytes;
  const u16 = (at: number) => bytes[at]! | (bytes[at + 1]! << 8);
  const u32 = (at: number) => (u16(at) | (u16(at + 2) << 16)) >>> 0;
  for (const at of magicPositions(bytes, LOCAL_HEADER_MAGIC)) {
    if (at + LOCAL_HEADER_SIZE > bytes.length) continue;
    const flags = u16(at + 6);
    const method = u16(at + 8);
    const length = u32(at + 18);
    const decompressedLength = u32(at + 22);
    const start = at + LOCAL_HEADER_SIZE + u16(at + 26) + u16(at + 28);
    if (flags & DATA_DESCRIPTOR_FLAG || (method !== STORED && method !== DEFLATE) || decompressedLength === 0) continue;
    if (start + length > bytes.length) continue;
    yield { start, length, decompressedLength, method: method === STORED ? 'stored' : 'deflate' };
  }
}
