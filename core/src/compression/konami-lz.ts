import type { ByteReader } from '../bytes.ts';
import { failure, success, type Result } from '../result.ts';
import type { CompressionScheme, Decompressed } from './compression-scheme.ts';

/** Files larger than this are not real data of this scheme. /slop */
const MAX_COMPRESSED_LENGTH = 0x1000000;
const HEADER_SIZE = 4;

/**
 * The LZ compression of many Konami N64 games (for example Castlevania, Hybrid Heaven and Nagano Winter Olympics '98). /slop
 * N64MidiTool calls it "Nagano" (CNaganoDecoder, by Zoinkity). /slop
 *
 * The file starts with a u32. Its low 28 bits are the number of bytes in the file, with this header. Its high 4 bits /slop
 * are a width. If the width is not 0, (width + 1) blocks follow, each with its own u32 header, and their outputs are /slop
 * joined. N64MidiTool reads such blocks, but no music file that we know uses them. /slop
 * After the header, each command starts with one byte `c`: /slop
 * - 0x00 to 0x7F: copy earlier output. With the next byte `d`, the distance back is ((c << 8) | d) & 0x3FF, and the /slop
 *   count is (c >> 2) + 2. /slop
 * - 0x80 to 0x9F: copy the next (c & 0x1F) bytes to the output. /slop
 * - 0xA0 to 0xDF: write the next byte (c & 0x1F) + 2 times. /slop
 * - 0xE0 to 0xFE: write (c & 0x1F) + 2 zero bytes. /slop
 * - 0xFF: write (next byte + 2) zero bytes. /slop
 * The data stops at the end that the header gives. /slop
 */
export const konamiLz = {
  id: 'konami-lz',
  probe(data: ByteReader, at: number) {
    if (at + HEADER_SIZE + 2 > data.length) return null;
    const header = data.u32(at);
    const length = header & 0xfffffff;
    if (header >>> 28 !== 0 || length <= HEADER_SIZE + 1 || length > MAX_COMPRESSED_LENGTH || at + length > data.length) return null;
    // The first command cannot copy earlier output, because there is no output yet. /slop
    return data.u8(at + HEADER_SIZE) < 0x80 ? null : {};
  },
  decompress(data) {
    return decode(data, Infinity);
  },
} satisfies CompressionScheme;

/**
 * Decompresses only the start of the data: at least `count` bytes, or all bytes if the file is shorter. /slop
 * Use it for a fast test of the decompressed data, before the full decompression. Gives null if the data is not valid. /slop
 */
export function decompressKonamiLzStart(data: Uint8Array, count: number): Uint8Array | null {
  const decoded = decode(data, count);
  return decoded.ok ? decoded.value.bytes : null;
}

/** Decompresses the data. It stops when the output has `limit` bytes or more. /slop */
function decode(data: Uint8Array, limit: number): Result<Decompressed> {
  const output: number[] = [];
  let position = 0;
  const readHeader = () => {
    if (position + HEADER_SIZE > data.length) return null;
    const word = ((data[position]! << 24) | (data[position + 1]! << 16) | (data[position + 2]! << 8) | data[position + 3]!) >>> 0;
    return { width: word >>> 28, length: word & 0xfffffff };
  };
  const first = readHeader();
  // [COPY] [USER-FACING] /slop
  if (!first) return failure('The data is too short for a Konami LZ header.');
  const blockCount = first.width === 0 ? 1 : first.width + 1;
  if (first.width !== 0) position += HEADER_SIZE;
  for (let block = 0; block < blockCount; block++) {
    const header = readHeader();
    // [COPY] [USER-FACING] /slop
    if (!header || header.length < HEADER_SIZE) return failure(`Block ${block + 1} of the Konami LZ data has no valid header.`);
    const end = position + header.length;
    // [COPY] [USER-FACING] /slop
    if (end > data.length || header.length > MAX_COMPRESSED_LENGTH) return failure(`Block ${block + 1} of the Konami LZ data continues after the end of the data.`);
    position += HEADER_SIZE;
    while (position < end) {
      if (output.length >= limit) return success({ bytes: Uint8Array.from(output), compressedLength: position });
      const command = data[position++]!;
      if (command < 0x80) {
        // [COPY] [USER-FACING] /slop
        if (position >= end) return failure('The Konami LZ data stops in a copy command.');
        const distance = ((command << 8) | data[position++]!) & 0x3ff;
        if (distance === 0 || distance > output.length) {
          // [COPY] [USER-FACING] /slop
          return failure(`The Konami LZ data copies from a position that is not in the output, at output byte ${output.length}.`);
        }
        // The copy goes byte by byte, because the source and the target can overlap. /slop
        for (let copied = 0; copied < (command >> 2) + 2; copied++) output.push(output[output.length - distance]!);
      } else if (command < 0xa0) {
        const count = command & 0x1f;
        // [COPY] [USER-FACING] /slop
        if (position + count > end) return failure('The Konami LZ data stops in a literal command.');
        for (let copied = 0; copied < count; copied++) output.push(data[position++]!);
      } else if (command < 0xe0) {
        // [COPY] [USER-FACING] /slop
        if (position >= end) return failure('The Konami LZ data stops in a repeat command.');
        const value = data[position++]!;
        for (let copied = 0; copied < (command & 0x1f) + 2; copied++) output.push(value);
      } else {
        let count = (command & 0x1f) + 2;
        if (command === 0xff) {
          // [COPY] [USER-FACING] /slop
          if (position >= end) return failure('The Konami LZ data stops in a zero command.');
          count = data[position++]! + 2;
        }
        for (let copied = 0; copied < count; copied++) output.push(0);
      }
    }
  }
  return success({ bytes: Uint8Array.from(output), compressedLength: position });
}
