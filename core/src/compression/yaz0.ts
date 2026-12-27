import { failure, success } from '../result.ts';
import type { CompressionScheme } from './compression-scheme.ts';

/** "Yaz0" in ASCII. /slop */
const MAGIC = [0x59, 0x61, 0x7a, 0x30];
const HEADER_SIZE = 16;
/** Files larger than this are not real Yaz0 data. The largest file in the test ROMs is about 1.3 MB. /slop */
const MAX_DECOMPRESSED_LENGTH = 64 * 1024 * 1024;

/**
 * Yaz0, the compression of Nintendo EAD games (for example Ocarina of Time and Majora's Mask). /slop
 *
 * Header (16 bytes): "Yaz0", u32 decompressed length, 8 bytes that are 0. /slop
 * Then groups: a code byte, then 8 items, one for each bit of the code byte, from the highest bit. /slop
 * - Bit 1: copy the next byte to the output. /slop
 * - Bit 0: copy earlier output. Two bytes `ab cd` give the distance back: 0xbcd + 1. If `a` is not 0, the count is /slop
 *   a + 2. If `a` is 0, a third byte gives the count: that byte + 0x12. /slop
 * The data stops when the output has the decompressed length. /slop
 */
export const yaz0 = {
  id: 'yaz0',
  signatures: [{ bytes: MAGIC, offset: 0 }],
  probe(data, at) {
    if (at + HEADER_SIZE > data.length) return null;
    for (let index = 0; index < MAGIC.length; index++) if (data.u8(at + index) !== MAGIC[index]) return null;
    const decompressedLength = data.u32(at + 4);
    if (decompressedLength === 0 || decompressedLength > MAX_DECOMPRESSED_LENGTH) return null;
    return { decompressedLength };
  },
  decompress(data) {
    // [COPY] [USER-FACING] /slop
    if (data.length < HEADER_SIZE || MAGIC.some((byte, index) => data[index] !== byte)) return failure('The data does not start with a Yaz0 header.');
    const length = ((data[4]! << 24) | (data[5]! << 16) | (data[6]! << 8) | data[7]!) >>> 0;
    // [COPY] [USER-FACING] /slop
    if (length > MAX_DECOMPRESSED_LENGTH) return failure(`The Yaz0 header gives a decompressed length of ${length} bytes, which is too large.`);
    const output = new Uint8Array(length);
    let read = HEADER_SIZE;
    let written = 0;
    let code = 0;
    let bitsLeft = 0;
    const truncated = () => failure<never>(`The Yaz0 data stops after ${read} bytes, before the output has ${length} bytes.`);

    while (written < length) {
      if (bitsLeft === 0) {
        if (read >= data.length) return truncated();
        code = data[read++]!;
        bitsLeft = 8;
      }
      bitsLeft--;
      if (code & (1 << bitsLeft)) {
        if (read >= data.length) return truncated();
        output[written++] = data[read++]!;
        continue;
      }
      if (read + 2 > data.length) return truncated();
      const first = data[read++]!;
      const second = data[read++]!;
      const distance = (((first & 0x0f) << 8) | second) + 1;
      let count = first >> 4;
      if (count === 0) {
        if (read >= data.length) return truncated();
        count = data[read++]! + 0x12;
      } else {
        count += 2;
      }
      // [COPY] [USER-FACING] /slop
      if (distance > written) return failure(`The Yaz0 data copies from before the start of the output, at output byte ${written}.`);
      // The copy goes byte by byte, because the source and the target can overlap. /slop
      for (let copied = 0; copied < count && written < length; copied++, written++) output[written] = output[written - distance]!;
    }
    return success({ bytes: output, compressedLength: read });
  },
} satisfies CompressionScheme;
