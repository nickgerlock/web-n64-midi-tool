import type { ByteReader } from '../bytes.ts';
import { failure, success } from '../result.ts';
import type { CompressionScheme } from './compression-scheme.ts';

/** "FLA2" in ASCII. /slop */
const MAGIC = [0x46, 0x4c, 0x41, 0x32];
const HEADER_SIZE = 8;
/** Files larger than this are not real FLA2 data. /slop */
const MAX_DECOMPRESSED_LENGTH = 16 * 1024 * 1024;
/** The size of the window of earlier output. Positions before the start of the output read as 0. /slop */
const WINDOW_SIZE = 0x1000;

/**
 * FLA2, the compression of Glover 2. /slop
 *
 * Header (8 bytes): "FLA2", then the decompressed length as a little-endian u32. /slop
 * Then groups: a flag byte, then 8 items, one for each bit of the flag byte, from the highest bit. /slop
 * - Bit 0: copy the next byte to the output. /slop
 * - Bit 1: two bytes `ab cd`. If `ab` is 0, the data ends. Otherwise, copy b + 2 bytes of earlier output, from 0xacd /slop
 *   bytes back (0 means 0x1000 bytes back). /slop
 * The data also stops when the output has the decompressed length. /slop
 */
export const fla2 = {
  id: 'fla2',
  probe(data: ByteReader, at: number) {
    const length = readLength(data.bytes, at);
    return length === null ? null : { decompressedLength: length };
  },
  decompress(data) {
    const length = readLength(data, 0);
    // [COPY] [USER-FACING] /slop
    if (length === null) return failure('The data does not start with a valid FLA2 header.');
    const output = new Uint8Array(length);
    let read = HEADER_SIZE;
    let written = 0;
    let flags = 0;
    let bitsLeft = 0;
    const truncated = () => failure<never>(`The FLA2 data stops after ${read} bytes, before its end.`);

    while (written < length) {
      if (bitsLeft === 0) {
        if (read >= data.length) return truncated();
        flags = data[read++]!;
        bitsLeft = 8;
      }
      bitsLeft--;
      if (!((flags >> bitsLeft) & 1)) {
        if (read >= data.length) return truncated();
        output[written++] = data[read++]!;
        continue;
      }
      if (read >= data.length) return truncated();
      const first = data[read++]!;
      if (first === 0) break;
      if (read >= data.length) return truncated();
      const distance = (((first & 0xf0) << 4) | data[read++]!) || WINDOW_SIZE;
      const count = (first & 0x0f) + 2;
      for (let copied = 0; copied < count && written < length; copied++, written++) {
        output[written] = written >= distance ? output[written - distance]! : 0;
      }
    }
    return success({ bytes: output.slice(0, written), compressedLength: read });
  },
} satisfies CompressionScheme;

function readLength(data: Uint8Array, at: number): number | null {
  if (at + HEADER_SIZE > data.length) return null;
  for (let index = 0; index < MAGIC.length; index++) if (data[at + index] !== MAGIC[index]) return null;
  const length = (data[at + 4]! | (data[at + 5]! << 8) | (data[at + 6]! << 16) | (data[at + 7]! << 24)) >>> 0;
  return length === 0 || length > MAX_DECOMPRESSED_LENGTH ? null : length;
}
