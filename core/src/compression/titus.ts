import { failure, success } from '../result.ts';
import type { CompressionScheme } from './compression-scheme.ts';

/** The bytes 4 to 7 of the header. The meaning of bytes 0 to 3, 8, 0xC and 0xD is not known. /slop */
const MAGIC = [0x9d, 0x89, 0x64, 0x6c];
const HEADER_SIZE = 0x11;
/** Files larger than this are not real data. N64MidiTool uses an output buffer of 0x50000 bytes for most schemes. /slop */
const MAX_DECOMPRESSED_LENGTH = 16 * 1024 * 1024;

/**
 * The LZ compression of Titus games (for example Superman, Roadsters and Virtual Chess 64). /slop
 * Zoinkity found the scheme. N64MidiTool calls its decoder "SupermanDecoder". /slop
 *
 * Header (0x11 bytes): bytes 4 to 7 are 9D 89 64 6C. Bytes 9 to 0xB give the compressed length and bytes 0xE to 0x10 /slop
 * give the decompressed length, each in the byte order 2, 0, 1 (byte 0 is the lowest). /slop
 *
 * Then a stream of bits and bytes. The bits come from 16-bit little-endian words, from the lowest bit. The decoder /slop
 * reads the next word immediately after it uses the last bit of a word, before the next byte. /slop
 * - Bit 1: copy the next byte to the output. /slop
 * - Bits 0 0: copy 2 bytes. A byte B gives the low 8 bits of the distance back. Then bit 0: the distance is 0x100 - B. /slop
 *   Bit 1, then 3 bits N: the distance is (9 - N) * 0x100 - B. /slop
 * - Bits 0 1: copy 3 or more bytes. A byte gives the low 8 bits of the distance, and a variable number of bits give /slop
 *   the high bits (see `readLongCopyHigh`). Then a variable number of bits give the count (see `readLongCopyCount`). /slop
 * The data stops when the output has the decompressed length. /slop
 */
export const titus = {
  id: 'titus',
  signatures: [{ bytes: MAGIC, offset: 4 }],
  probe(data, at) {
    if (at + HEADER_SIZE > data.length) return null;
    for (let index = 0; index < MAGIC.length; index++) if (data.u8(at + 4 + index) !== MAGIC[index]) return null;
    const decompressedLength = readLength(data.bytes, at + 0xe);
    if (decompressedLength === 0 || decompressedLength > MAX_DECOMPRESSED_LENGTH) return null;
    return { decompressedLength };
  },
  decompress(data) {
    // [COPY] [USER-FACING] /slop
    if (data.length < HEADER_SIZE || MAGIC.some((byte, index) => data[4 + index] !== byte)) return failure('The data does not start with a Titus header.');
    const length = readLength(data, 0xe);
    // [COPY] [USER-FACING] /slop
    if (length > MAX_DECOMPRESSED_LENGTH) return failure(`The Titus header gives a decompressed length of ${length} bytes, which is too large.`);
    const output = new Uint8Array(length);
    const input = new BitInput(data, HEADER_SIZE);
    let written = 0;

    try {
      while (written < length) {
        if (input.bit()) {
          output[written++] = input.byte();
          continue;
        }
        const isLong = input.bit();
        const low = input.byte();
        const high = isLong ? readLongCopyHigh(input) : input.bit() ? (input.bits(3) - 8) - 1 : -1;
        const count = isLong ? readLongCopyCount(input) : 2;
        const distance = -(high * 0x100 + low);
        // [COPY] [USER-FACING] /slop
        if (distance > written) return failure(`The Titus data copies from before the start of the output, at output byte ${written}.`);
        // The copy goes byte by byte, because the source and the target can overlap. /slop
        for (let copied = 0; copied < count && written < length; copied++, written++) output[written] = output[written - distance]!;
      }
    } catch (error) {
      // [COPY] [USER-FACING] /slop
      if (error instanceof RangeError) return failure(`The Titus data stops after ${data.length} bytes, before the output has ${length} bytes.`);
      throw error;
    }
    return success({ bytes: output, compressedLength: input.position });
  },
} satisfies CompressionScheme;

/** A length of 3 bytes in the byte order 2, 0, 1. /slop */
function readLength(bytes: Uint8Array, at: number): number {
  return (bytes[at]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 1]!;
}

/**
 * The high bits of the distance of a copy of 3 or more bytes, as a negative number from -32 to -1. /slop
 * One bit F gives -2 + F. Then bit 1 ends the code. Bit 0 starts a code of up to 3 more pairs: in each pair, bit 1 /slop
 * ends the code, and bit 0 adds one more bit B at the low end (value * 2 + B). After K pairs, the decoder subtracts /slop
 * 2 ^ (K + 1). /slop
 */
function readLongCopyHigh(input: BitInput): number {
  let high = -2 + input.bit();
  if (input.bit()) return high;
  let offset = 2;
  for (let pair = 0; pair < 3; pair++) {
    if (input.bit()) break;
    high = high * 2 + input.bit();
    offset *= 2;
  }
  return high - offset;
}

/**
 * The count of a copy of 3 or more bytes: bit 1 gives 3, 0 1 gives 4, 0 0 1 gives 5, 0 0 0 1 gives 6, /slop
 * 0 0 0 0 1 and one bit B give 7 + B, 0 0 0 0 0 1 and one byte give the byte + 0x11, and 0 0 0 0 0 0 and 3 bits N give /slop
 * N + 9. /slop
 */
function readLongCopyCount(input: BitInput): number {
  for (let count = 3; count <= 6; count++) if (input.bit()) return count;
  if (input.bit()) return 7 + input.bit();
  if (input.bit()) return input.byte() + 0x11;
  return input.bits(3) + 9;
}

/** Reads the bits and bytes of the stream. A read past the end of the data throws a RangeError. /slop */
class BitInput {
  readonly #data: Uint8Array;
  #position: number;
  #word = 0;
  #bitsLeft = 0;

  constructor(data: Uint8Array, position: number) {
    this.#data = data;
    this.#position = position;
    this.#refill();
  }

  /** The position after the last byte that the input read. /slop */
  get position(): number {
    return this.#position;
  }

  bit(): number {
    // [COPY] [USER-FACING] /slop
    if (this.#bitsLeft === 0) throw new RangeError('The bit stream stops');
    const value = this.#word & 1;
    this.#word >>= 1;
    this.#bitsLeft--;
    if (this.#bitsLeft === 0) this.#refill();
    return value;
  }

  /** Reads `count` bits, the first bit as the highest. /slop */
  bits(count: number): number {
    let value = 0;
    for (let index = 0; index < count; index++) value = (value << 1) | this.bit();
    return value;
  }

  byte(): number {
    // [COPY] [USER-FACING] /slop
    if (this.#position >= this.#data.length) throw new RangeError('The byte stream stops');
    return this.#data[this.#position++]!;
  }

  /** If the data has less than 2 bytes, the next bit read fails. The last word is often not complete. /slop */
  #refill(): void {
    if (this.#position + 2 > this.#data.length) return;
    this.#word = this.#data[this.#position]! | (this.#data[this.#position + 1]! << 8);
    this.#position += 2;
    this.#bitsLeft = 16;
  }
}
