import { failure, success } from '../result.ts';
import type { CompressionScheme } from './compression-scheme.ts';
import { inflate, isPossibleDeflateStart } from './deflate.ts';

const ID1 = 0x1f;
const ID2 = 0x8b;
const METHOD_DEFLATE = 8;
const FIXED_HEADER_SIZE = 10;
const TRAILER_SIZE = 8;
const FLAGS = {
  headerCrc: 0x02,
  extra: 0x04,
  name: 0x08,
  comment: 0x10,
} as const satisfies Record<string, number>;
/** The flag bits 5 to 7 are reserved. They must be 0 (RFC 1952, 2.3.1.2). /slop */
const RESERVED_FLAGS = 0xe0;

/**
 * gzip (RFC 1952): a header, raw DEFLATE data, then the CRC-32 and the length of the decompressed data. /slop
 * Donkey Kong 64 keeps its music in gzip members, one after the other. /slop
 *
 * Header (10 bytes): 1F 8B, 08 (DEFLATE), flags, 4 bytes of time, extra flags, operating system. /slop
 * Then optional fields, as the flags tell: extra data (u16 length, low byte first), name and comment (each ends /slop
 * with a 0 byte), and a 16-bit CRC of the header. The trailer values have the low byte first. /slop
 */
export const gzip = {
  id: 'gzip',
  signatures: [{ bytes: [ID1, ID2, METHOD_DEFLATE], offset: 0 }],
  probe(data, at) {
    if (at + FIXED_HEADER_SIZE + TRAILER_SIZE > data.length) return null;
    if (data.u8(at) !== ID1 || data.u8(at + 1) !== ID2 || data.u8(at + 2) !== METHOD_DEFLATE) return null;
    const flags = data.u8(at + 3);
    if (flags & RESERVED_FLAGS) return null;
    // Only a header with no optional fields lets the probe find the DEFLATE data without reading the fields. /slop
    if (flags === 0 && !isPossibleDeflateStart(data.bytes, at + FIXED_HEADER_SIZE)) return null;
    return {};
  },
  decompress(data) {
    // [COPY] [USER-FACING] /slop
    if (data.length < FIXED_HEADER_SIZE || data[0] !== ID1 || data[1] !== ID2) return failure('The data does not start with a gzip header.');
    if (data[2] !== METHOD_DEFLATE) return failure(`The gzip header gives the compression method ${data[2]}. Only 8 (DEFLATE) is known.`);
    const flags = data[3]!;
    // [COPY] [USER-FACING] /slop
    if (flags & RESERVED_FLAGS) return failure('The gzip header has reserved flags that are set.');

    let position = FIXED_HEADER_SIZE;
    const skipZeroTerminated = () => {
      while (position < data.length && data[position] !== 0) position++;
      position++;
    };
    if (flags & FLAGS.extra) {
      // [COPY] [USER-FACING] /slop
      if (position + 2 > data.length) return failure('The gzip header stops in its extra field.');
      position += 2 + (data[position]! | (data[position + 1]! << 8));
    }
    if (flags & FLAGS.name) skipZeroTerminated();
    if (flags & FLAGS.comment) skipZeroTerminated();
    if (flags & FLAGS.headerCrc) position += 2;
    // [COPY] [USER-FACING] /slop
    if (position > data.length) return failure('The gzip header is longer than the data.');

    const inflated = inflate(data.subarray(position));
    // [COPY] [USER-FACING] /slop
    if (!inflated.ok) return failure(`The gzip data is not valid: ${inflated.error}`);
    const { bytes } = inflated.value;
    const trailer = position + inflated.value.compressedLength;
    // [COPY] [USER-FACING] /slop
    if (trailer + TRAILER_SIZE > data.length) return failure('The gzip data stops before its trailer.');
    const expectedCrc = readU32LittleEndian(data, trailer);
    const expectedLength = readU32LittleEndian(data, trailer + 4);
    // [COPY] [USER-FACING] /slop
    if (crc32(bytes) !== expectedCrc) return failure('The CRC-32 of the decompressed gzip data does not agree with the trailer.');
    // The trailer gives the length modulo 2^32. /slop
    if (bytes.length % 2 ** 32 !== expectedLength) {
      // [COPY] [USER-FACING] /slop
      return failure(`The gzip trailer gives a length of ${expectedLength} bytes, but the data gives ${bytes.length} bytes.`);
    }
    return success({ bytes, compressedLength: trailer + TRAILER_SIZE });
  },
} satisfies CompressionScheme;

function readU32LittleEndian(data: Uint8Array, at: number): number {
  return (data[at]! | (data[at + 1]! << 8) | (data[at + 2]! << 16) | (data[at + 3]! << 24)) >>> 0;
}

let crcTable: Uint32Array | undefined;

/** The CRC-32 of gzip, zlib and PNG (polynomial 0xEDB88320, in the reflected form). /slop */
export function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let index = 0; index < 256; index++) {
      let value = index;
      for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
      crcTable[index] = value >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let index = 0; index < bytes.length; index++) crc = crcTable[(crc ^ bytes[index]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
