import { failure, success, type Result } from '../result.ts';
import type { CompressionScheme, Decompressed } from './compression-scheme.ts';

export interface InflateOptions {
  /** The inflater stops with a failure if the output becomes larger than this. The default is 64 MiB. /slop */
  maxOutputLength?: number;
  /** The output length, if the caller knows it. The inflater then allocates the output one time. /slop */
  expectedLength?: number;
}

const DEFAULT_MAX_OUTPUT_LENGTH = 64 * 1024 * 1024;
/**
 * The largest first output buffer when the caller does not give the expected length. The data can be much longer /slop
 * than the compressed stream (for example, the rest of a ROM), so a buffer from the data length can be too large. /slop
 */
const MAX_FIRST_CAPACITY = 4 * 1024;
const MAX_CODE_LENGTH = 15;
const END_OF_BLOCK = 256;
const MAX_LITERAL_LENGTH_CODES = 286;
const MAX_DISTANCE_CODES = 30;
/** The order of the code lengths of the code length alphabet in a dynamic block header (RFC 1951, 3.2.7). /slop */
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15] as const;
/** For the length codes 257 to 285: the smallest length, and the number of extra bits. /slop */
const LENGTH_BASES = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258] as const;
const LENGTH_EXTRA_BITS = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0] as const;
/** For the distance codes 0 to 29: the smallest distance, and the number of extra bits. /slop */
const DISTANCE_BASES = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
] as const;
const DISTANCE_EXTRA_BITS = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13] as const;

/**
 * Decompresses raw DEFLATE data (RFC 1951), with no zlib or gzip wrapper. /slop
 * The data must start at the first block. The inflater stops after the final block. Bytes after it are not read. /slop
 * `compressedLength` in the result is the number of bytes up to and including the byte with the last bit of the final block. /slop
 */
export function inflate(data: Uint8Array, options: InflateOptions = {}): Result<Decompressed> {
  const maxOutputLength = options.maxOutputLength ?? DEFAULT_MAX_OUTPUT_LENGTH;
  const inflater = new Inflater(data, new Output(options.expectedLength ?? Math.min(data.length * 4, MAX_FIRST_CAPACITY), maxOutputLength));
  try {
    return success(inflater.run());
  } catch (error) {
    if (error instanceof DeflateDataError) return failure(error.message);
    throw error;
  }
}

/** The longest copy of DEFLATE. /slop */
const MAX_COPY_LENGTH = 258;

/**
 * Raw DEFLATE data, with no header, as a compression scheme. Gex 3 and Charlie Blast's Territory use it. /slop
 * The probe is `isPossibleDeflateStart`, a weak test, so a scan must also test the decompressed data. /slop
 */
export const rawDeflate = {
  id: 'deflate',
  probe(data, at) {
    return isPossibleDeflateStart(data.bytes, at) ? {} : null;
  },
  decompress(data) {
    return inflate(data);
  },
  decompressInto(data, at, output) {
    // The output can become larger than `output` by one copy before the inflater stops. /slop
    const inflater = new Inflater(data.subarray(at), new Output(Math.min(output.length, MAX_FIRST_CAPACITY), output.length + MAX_COPY_LENGTH, true));
    const bytes = inflater.runUntilFull();
    const count = Math.min(bytes.length, output.length);
    output.set(bytes.subarray(0, count));
    return count;
  },
} satisfies CompressionScheme;

/**
 * A fast test of the first block header of raw DEFLATE data at `at`. It gives false if the data cannot be DEFLATE data. /slop
 * It does not decode the data, so a true result does not mean that the data is valid. /slop
 * A scan can use it before `inflate`, because most data that is not DEFLATE data fails this test. /slop
 *
 * - Stored block: the length must agree with its complement. /slop
 * - Fixed block: the first code must not be a copy, because there is no earlier output. /slop
 * - Dynamic block: the code counts must be in range, and the code length code must be complete. /slop
 */
export function isPossibleDeflateStart(data: Uint8Array, at: number): boolean {
  if (at + 2 > data.length) return false;
  // The first 32 bits, first bit in the lowest place. Bytes after the data are 0. /slop
  const bits = ((data[at]! | (data[at + 1]! << 8) | ((data[at + 2] ?? 0) << 16) | ((data[at + 3] ?? 0) << 24)) >>> 0);
  const type = (bits >>> 1) & 3;
  if (type === 3) return false;
  if (type === 0) {
    // The stored block header starts at the next byte. /slop
    if (at + 5 > data.length) return false;
    const length = data[at + 1]! | (data[at + 2]! << 8);
    const complement = data[at + 3]! | (data[at + 4]! << 8);
    return (length ^ 0xffff) === complement;
  }
  if (type === 1) {
    // The fixed codes 257 to 279 are 7-bit codes from 0000001 to 0010111. Codes from 11000000 are 280 to 287. /slop
    const first7 = reverseBits((bits >>> 3) & 0x7f, 7);
    if (first7 >= 1 && first7 <= 0x17) return false;
    const first8 = reverseBits((bits >>> 3) & 0xff, 8);
    return first8 < 0xc0 || first8 > 0xc7;
  }
  const literalLengthCount = ((bits >>> 3) & 0x1f) + 257;
  const distanceCount = ((bits >>> 8) & 0x1f) + 1;
  const codeLengthCount = ((bits >>> 13) & 0xf) + 4;
  if (literalLengthCount > MAX_LITERAL_LENGTH_CODES || distanceCount > MAX_DISTANCE_CODES) return false;
  // The code length code lengths start at bit 17: 3 bits for each code. /slop
  if (at + Math.ceil((17 + codeLengthCount * 3) / 8) > data.length) return false;
  const counts = new Int32Array(8);
  for (let index = 0; index < codeLengthCount; index++) {
    const bit = 17 + index * 3;
    const byte = at + (bit >> 3);
    const pair = data[byte]! | ((data[byte + 1] ?? 0) << 8);
    counts[(pair >> (bit & 7)) & 7]!++;
  }
  let left = 1;
  for (let length = 1; length < 8; length++) {
    left = (left << 1) - counts[length]!;
    if (left < 0) return false;
  }
  return left === 0;
}

/**
 * A problem in the compressed data. The inflater throws it inside, and `inflate` changes it into a failure. /slop
 * It is not an Error, because an Error records the stack. A scan tries many positions that are not DEFLATE data, /slop
 * and each failure must be fast. /slop
 */
class DeflateDataError {
  readonly message: string;
  constructor(message: string) {
    this.message = message;
  }
}

/** The signal of a full output, for `rawDeflate.decompressInto`. /slop */
const OUTPUT_FULL = Symbol('output full');

/**
 * A Huffman code as a lookup table. The index is the next `bits` bits of the input, first bit in the lowest place. /slop
 * Each entry is (symbol << 4) | code length. An entry of 0 is a bit pattern that is not a code. /slop
 */
interface HuffmanTable {
  lookup: Int32Array;
  bits: number;
}

/**
 * Makes the lookup table of a canonical Huffman code from the code length of each symbol (RFC 1951, 3.2.2). /slop
 * A code length of 0 means that the symbol is not used. /slop
 * A set of codes that is not complete is accepted only if `allowSingleCode` is set and it has one code of length 1. /slop
 * zlib accepts the same sets. An encoder makes these for a block that uses only one distance. /slop
 */
function buildHuffmanTable(lengths: ArrayLike<number>, allowSingleCode: boolean, name: string): HuffmanTable {
  const counts = new Int32Array(MAX_CODE_LENGTH + 1);
  let longest = 0;
  let used = 0;
  for (let symbol = 0; symbol < lengths.length; symbol++) {
    const length = lengths[symbol]!;
    if (length === 0) continue;
    counts[length]!++;
    used++;
    if (length > longest) longest = length;
  }

  let left = 1;
  for (let length = 1; length <= MAX_CODE_LENGTH; length++) {
    left = (left << 1) - counts[length]!;
    // [COPY] [USER-FACING] /slop
    if (left < 0) throw new DeflateDataError(`The ${name} code has more codes than its code lengths permit.`);
  }
  if (left > 0 && !(allowSingleCode && used <= 1 && longest <= 1)) {
    // [COPY] [USER-FACING] /slop
    throw new DeflateDataError(`The ${name} code is not complete.`);
  }

  const bits = Math.max(longest, 1);
  const lookup = new Int32Array(1 << bits);
  const nextCode = new Int32Array(MAX_CODE_LENGTH + 2);
  let code = 0;
  for (let length = 1; length <= MAX_CODE_LENGTH; length++) {
    code = (code + counts[length - 1]!) << 1;
    nextCode[length] = code;
  }
  for (let symbol = 0; symbol < lengths.length; symbol++) {
    const length = lengths[symbol]!;
    if (length === 0) continue;
    const reversed = reverseBits(nextCode[length]!++, length);
    const entry = (symbol << 4) | length;
    for (let index = reversed; index < lookup.length; index += 1 << length) lookup[index] = entry;
  }
  return { lookup, bits };
}

function reverseBits(value: number, count: number): number {
  let reversed = 0;
  for (let bit = 0; bit < count; bit++) {
    reversed = (reversed << 1) | (value & 1);
    value >>>= 1;
  }
  return reversed;
}

let fixedTables: { literalLength: HuffmanTable; distance: HuffmanTable } | undefined;

/** The codes of a block with fixed Huffman codes (RFC 1951, 3.2.6). /slop */
function getFixedTables() {
  if (!fixedTables) {
    const literalLengths = new Uint8Array(288);
    literalLengths.fill(8, 0, 144);
    literalLengths.fill(9, 144, 256);
    literalLengths.fill(7, 256, 280);
    literalLengths.fill(8, 280, 288);
    // The fixed code has 32 distance codes. The codes 30 and 31 are in the code, but data that uses them is not valid. /slop
    fixedTables = {
      literalLength: buildHuffmanTable(literalLengths, false, 'fixed literal/length'),
      distance: buildHuffmanTable(new Uint8Array(32).fill(5), false, 'fixed distance'),
    };
  }
  return fixedTables;
}

/** The decompressed bytes. The buffer becomes larger when necessary, up to the maximum length. /slop */
class Output {
  bytes: Uint8Array;
  length = 0;
  readonly #maxLength: number;
  /** If true, a full output stops the inflater with OUTPUT_FULL, which is not an error. /slop */
  readonly #stopWhenFull: boolean;

  constructor(initialCapacity: number, maxLength: number, stopWhenFull = false) {
    this.bytes = new Uint8Array(Math.max(1, Math.min(initialCapacity, maxLength)));
    this.#maxLength = maxLength;
    this.#stopWhenFull = stopWhenFull;
  }

  /** Makes sure that `count` more bytes fit. /slop */
  reserve(count: number): void {
    const needed = this.length + count;
    if (needed <= this.bytes.length) return;
    if (needed > this.#maxLength && this.#stopWhenFull) throw OUTPUT_FULL;
    // [COPY] [USER-FACING] /slop
    if (needed > this.#maxLength) throw new DeflateDataError(`The output is larger than the maximum of ${this.#maxLength} bytes.`);
    const larger = new Uint8Array(Math.min(Math.max(needed, this.bytes.length * 2), this.#maxLength));
    larger.set(this.bytes.subarray(0, this.length));
    this.bytes = larger;
  }

  toBytes(): Uint8Array {
    return this.length === this.bytes.length ? this.bytes : this.bytes.slice(0, this.length);
  }
}

class Inflater {
  readonly #data: Uint8Array;
  readonly #output: Output;
  #position = 0;
  /** Bits that the inflater read from the data but did not use yet. The next bit is in the lowest place. /slop */
  #bitBuffer = 0;
  #bitCount = 0;

  constructor(data: Uint8Array, output: Output) {
    this.#data = data;
    this.#output = output;
  }

  /** Inflates until the end of the data, an error, or a full output. Gives the bytes that it wrote. /slop */
  runUntilFull(): Uint8Array {
    try {
      this.run();
    } catch (error) {
      if (error !== OUTPUT_FULL && !(error instanceof DeflateDataError)) throw error;
    }
    return this.#output.bytes.subarray(0, this.#output.length);
  }

  run(): Decompressed {
    let final = false;
    while (!final) {
      final = this.#bits(1) === 1;
      const type = this.#bits(2);
      if (type === 0) this.#storedBlock();
      else if (type === 1) this.#huffmanBlock(getFixedTables().literalLength, getFixedTables().distance);
      else if (type === 2) this.#dynamicBlock();
      // [COPY] [USER-FACING] /slop
      else throw new DeflateDataError(`A block at byte ${this.#bytePosition()} has the block type 3, which is not valid.`);
    }
    return { bytes: this.#output.toBytes(), compressedLength: this.#position - (this.#bitCount >> 3) };
  }

  /** The position of the byte that holds the next bit. /slop */
  #bytePosition(): number {
    return this.#position - Math.ceil(this.#bitCount / 8);
  }

  /** Adds bytes to the bit buffer until it has `count` bits, or the data has no more bytes. /slop */
  #fill(count: number): void {
    while (this.#bitCount < count && this.#position < this.#data.length) {
      this.#bitBuffer |= this.#data[this.#position++]! << this.#bitCount;
      this.#bitCount += 8;
    }
  }

  /** Reads `count` bits (0 to 16) as a number. The first bit is the lowest bit of the number (RFC 1951, 3.1.1). /slop */
  #bits(count: number): number {
    this.#fill(count);
    if (this.#bitCount < count) throw this.#truncated();
    const value = this.#bitBuffer & ((1 << count) - 1);
    this.#bitBuffer >>>= count;
    this.#bitCount -= count;
    return value;
  }

  #symbol(table: HuffmanTable, name: string): number {
    this.#fill(table.bits);
    const entry = table.lookup[this.#bitBuffer & ((1 << table.bits) - 1)]!;
    const length = entry & 15;
    // [COPY] [USER-FACING] /slop
    if (length === 0) throw new DeflateDataError(`The data near byte ${this.#bytePosition()} has a bit pattern that is not a ${name} code.`);
    if (length > this.#bitCount) throw this.#truncated();
    this.#bitBuffer >>>= length;
    this.#bitCount -= length;
    return entry >>> 4;
  }

  #truncated(): DeflateDataError {
    return new DeflateDataError(`The data stops after ${this.#data.length} bytes, before the end of the final block.`);
  }

  /** A block with no compression (RFC 1951, 3.2.4). The block starts at the next byte boundary. /slop */
  #storedBlock(): void {
    this.#bitBuffer >>>= this.#bitCount & 7;
    this.#bitCount -= this.#bitCount & 7;
    // Give back the whole bytes that are still in the bit buffer, so that the reads below start at the correct byte. /slop
    this.#position -= this.#bitCount >> 3;
    this.#bitBuffer = 0;
    this.#bitCount = 0;

    if (this.#position + 4 > this.#data.length) throw this.#truncated();
    const at = this.#position;
    const length = this.#data[at]! | (this.#data[at + 1]! << 8);
    const complement = this.#data[at + 2]! | (this.#data[at + 3]! << 8);
    if ((length ^ 0xffff) !== complement) {
      // [COPY] [USER-FACING] /slop
      throw new DeflateDataError(`The stored block at byte ${at} has a length (${length}) that does not agree with its complement.`);
    }
    this.#position += 4;
    if (this.#position + length > this.#data.length) throw this.#truncated();
    this.#output.reserve(length);
    this.#output.bytes.set(this.#data.subarray(this.#position, this.#position + length), this.#output.length);
    this.#output.length += length;
    this.#position += length;
  }

  /** A block with Huffman codes that the block header gives (RFC 1951, 3.2.7). /slop */
  #dynamicBlock(): void {
    const literalLengthCount = this.#bits(5) + 257;
    const distanceCount = this.#bits(5) + 1;
    const codeLengthCount = this.#bits(4) + 4;
    if (literalLengthCount > MAX_LITERAL_LENGTH_CODES || distanceCount > MAX_DISTANCE_CODES) {
      // [COPY] [USER-FACING] /slop
      throw new DeflateDataError(`A dynamic block has ${literalLengthCount} literal/length codes and ${distanceCount} distance codes, which is too many.`);
    }

    const codeLengthLengths = new Uint8Array(CODE_LENGTH_ORDER.length);
    for (let index = 0; index < codeLengthCount; index++) codeLengthLengths[CODE_LENGTH_ORDER[index]!] = this.#bits(3);
    const codeLengthTable = buildHuffmanTable(codeLengthLengths, false, 'code length');

    // The code lengths of both codes are one list. A repeat can continue from the first code into the second. /slop
    const lengths = new Uint8Array(literalLengthCount + distanceCount);
    let index = 0;
    while (index < lengths.length) {
      const symbol = this.#symbol(codeLengthTable, 'code length');
      if (symbol < 16) {
        lengths[index++] = symbol;
        continue;
      }
      let value = 0;
      let count: number;
      if (symbol === 16) {
        // [COPY] [USER-FACING] /slop
        if (index === 0) throw new DeflateDataError('A dynamic block repeats the previous code length, but there is no previous code length.');
        value = lengths[index - 1]!;
        count = 3 + this.#bits(2);
      } else if (symbol === 17) {
        count = 3 + this.#bits(3);
      } else {
        count = 11 + this.#bits(7);
      }
      // [COPY] [USER-FACING] /slop
      if (index + count > lengths.length) throw new DeflateDataError('A dynamic block has more code lengths than its header gives.');
      lengths.fill(value, index, index + count);
      index += count;
    }

    const literalLengths = lengths.subarray(0, literalLengthCount);
    // [COPY] [USER-FACING] /slop
    if (literalLengths[END_OF_BLOCK] === 0) throw new DeflateDataError('A dynamic block has no code for the end of the block.');
    this.#huffmanBlock(
      buildHuffmanTable(literalLengths, true, 'literal/length'),
      buildHuffmanTable(lengths.subarray(literalLengthCount), true, 'distance'),
    );
  }

  /** The compressed data of a block with Huffman codes (RFC 1951, 3.2.5). /slop */
  #huffmanBlock(literalLengthTable: HuffmanTable, distanceTable: HuffmanTable): void {
    const output = this.#output;
    for (;;) {
      const symbol = this.#symbol(literalLengthTable, 'literal/length');
      if (symbol < 256) {
        output.reserve(1);
        output.bytes[output.length++] = symbol;
        continue;
      }
      if (symbol === END_OF_BLOCK) return;

      const lengthCode = symbol - 257;
      // [COPY] [USER-FACING] /slop
      if (lengthCode >= LENGTH_BASES.length) throw new DeflateDataError(`The data has the length code ${symbol}, which is not valid.`);
      const length = LENGTH_BASES[lengthCode]! + this.#bits(LENGTH_EXTRA_BITS[lengthCode]!);
      const distanceCode = this.#symbol(distanceTable, 'distance');
      // [COPY] [USER-FACING] /slop
      if (distanceCode >= DISTANCE_BASES.length) throw new DeflateDataError(`The data has the distance code ${distanceCode}, which is not valid.`);
      const distance = DISTANCE_BASES[distanceCode]! + this.#bits(DISTANCE_EXTRA_BITS[distanceCode]!);
      if (distance > output.length) {
        // [COPY] [USER-FACING] /slop
        throw new DeflateDataError(`The data copies from ${distance} bytes back, but the output has only ${output.length} bytes.`);
      }

      output.reserve(length);
      const bytes = output.bytes;
      let from = output.length - distance;
      // The copy goes byte by byte, because the source and the target can overlap. /slop
      for (let copied = 0; copied < length; copied++) bytes[output.length++] = bytes[from++]!;
    }
  }
}
