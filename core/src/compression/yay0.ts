import type { ByteReader } from '../bytes.ts';
import { failure, success } from '../result.ts';
import type { CompressionScheme } from './compression-scheme.ts';

/** "Yay0" in ASCII. /slop */
const MAGIC = [0x59, 0x61, 0x79, 0x30];
const HEADER_SIZE = 16;
/** Files larger than this are not real Yay0 data. /slop */
const MAX_DECOMPRESSED_LENGTH = 64 * 1024 * 1024;

/**
 * Yay0, a compression of Nintendo games (for example Pokémon Stadium and Super Mario 64). It is the same as Yaz0, but /slop
 * the code bits, the copy pairs and the literal bytes are in three separate parts of the file. /slop
 *
 * Header (16 bytes): "Yay0", u32 decompressed length, u32 position of the copy pairs, u32 position of the literal bytes. /slop
 * The positions count from the start of the header. The code bits start after the header, in 32-bit words. /slop
 * For each code bit, from the highest bit: /slop
 * - Bit 1: copy the next literal byte to the output. /slop
 * - Bit 0: copy earlier output. The next copy pair `ab cd` gives the distance back: 0xbcd + 1. If `a` is not 0, the /slop
 *   count is a + 2. If `a` is 0, the next literal byte gives the count: that byte + 0x12. /slop
 * The data stops when the output has the decompressed length. /slop
 */
export const yay0 = {
  id: 'yay0',
  signatures: [{ bytes: MAGIC, offset: 0 }],
  probe(data: ByteReader, at: number) {
    const header = readHeader(data.bytes, at);
    return header ? { decompressedLength: header.decompressedLength } : null;
  },
  decompress(data) {
    const header = readHeader(data, 0);
    // [COPY] [USER-FACING] /slop
    if (!header) return failure('The data does not start with a valid Yay0 header.');
    const { decompressedLength: length, pairs: pairsStart, literals: literalsStart } = header;
    const output = new Uint8Array(length);
    let codes = HEADER_SIZE;
    let pairs = pairsStart;
    let literals = literalsStart;
    let written = 0;
    let code = 0;
    let bitsLeft = 0;
    const truncated = () => failure<never>(`The Yay0 data stops before the output has ${length} bytes.`);

    while (written < length) {
      if (bitsLeft === 0) {
        if (codes + 4 > data.length) return truncated();
        code = ((data[codes]! << 24) | (data[codes + 1]! << 16) | (data[codes + 2]! << 8) | data[codes + 3]!) >>> 0;
        codes += 4;
        bitsLeft = 32;
      }
      bitsLeft--;
      if ((code >>> bitsLeft) & 1) {
        if (literals >= data.length) return truncated();
        output[written++] = data[literals++]!;
        continue;
      }
      if (pairs + 2 > data.length) return truncated();
      const first = data[pairs++]!;
      const second = data[pairs++]!;
      const distance = (((first & 0x0f) << 8) | second) + 1;
      let count = first >> 4;
      if (count === 0) {
        if (literals >= data.length) return truncated();
        count = data[literals++]! + 0x12;
      } else {
        count += 2;
      }
      // [COPY] [USER-FACING] /slop
      if (distance > written) return failure(`The Yay0 data copies from before the start of the output, at output byte ${written}.`);
      // The copy goes byte by byte, because the source and the target can overlap. /slop
      for (let copied = 0; copied < count && written < length; copied++, written++) output[written] = output[written - distance]!;
    }
    return success({ bytes: output, compressedLength: Math.max(codes, pairs, literals) });
  },
} satisfies CompressionScheme;

interface Header {
  decompressedLength: number;
  pairs: number;
  literals: number;
}

function readHeader(data: Uint8Array, at: number): Header | null {
  if (at + HEADER_SIZE > data.length) return null;
  for (let index = 0; index < MAGIC.length; index++) if (data[at + index] !== MAGIC[index]) return null;
  const word = (offset: number) => ((data[at + offset]! << 24) | (data[at + offset + 1]! << 16) | (data[at + offset + 2]! << 8) | data[at + offset + 3]!) >>> 0;
  const decompressedLength = word(4);
  const pairs = word(8);
  const literals = word(12);
  if (decompressedLength === 0 || decompressedLength > MAX_DECOMPRESSED_LENGTH) return null;
  // The code bits come first, then the copy pairs, then the literal bytes. /slop
  if (pairs < HEADER_SIZE || literals < pairs || literals > MAX_DECOMPRESSED_LENGTH) return null;
  return { decompressedLength, pairs, literals };
}
