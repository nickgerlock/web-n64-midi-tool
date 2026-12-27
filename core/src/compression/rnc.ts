import type { ByteReader } from '../bytes.ts';
import { failure, success, type Result } from '../result.ts';
import type { CompressionScheme } from './compression-scheme.ts';

/** "RNC" in ASCII. The fourth byte is the method (1 or 2). /slop */
const MAGIC = [0x52, 0x4e, 0x43];
const HEADER_SIZE = 18;
/** Files larger than this are not real RNC data. /slop */
const MAX_DECOMPRESSED_LENGTH = 16 * 1024 * 1024;

/**
 * Rob Northen Compression (RNC, "PRO-PACK"). Many games of the 1990s use it, for example A Bug's Life and Top Gear /slop
 * Rally 2. /slop
 *
 * Header (18 bytes): "RNC", u8 method (1 or 2), u32 decompressed length, u32 compressed length (after the header), /slop
 * u16 CRC of the decompressed data, u16 CRC of the compressed data, u8 leeway, u8 number of chunks. /slop
 * This decoder does not examine the CRCs. N64MidiTool does not examine them either. /slop
 */
export const rnc = {
  id: 'rnc',
  signatures: [{ bytes: MAGIC, offset: 0 }],
  probe(data: ByteReader, at: number) {
    const header = readHeader(data.bytes, at);
    return header ? { decompressedLength: header.decompressedLength } : null;
  },
  decompress(data) {
    const header = readHeader(data, 0);
    // [COPY] [USER-FACING] /slop
    if (!header) return failure('The data does not start with a valid RNC header.');
    const body = data.subarray(HEADER_SIZE, HEADER_SIZE + header.compressedLength);
    const decoded = header.method === 1 ? decodeMethod1(body, header) : decodeMethod2(body, header);
    if (!decoded.ok) return decoded;
    return success({ bytes: decoded.value, compressedLength: HEADER_SIZE + header.compressedLength });
  },
} satisfies CompressionScheme;

interface Header {
  method: 1 | 2;
  decompressedLength: number;
  compressedLength: number;
  chunks: number;
}

function readHeader(data: Uint8Array, at: number): Header | null {
  if (at + HEADER_SIZE > data.length) return null;
  for (let index = 0; index < MAGIC.length; index++) if (data[at + index] !== MAGIC[index]) return null;
  const method = data[at + 3];
  if (method !== 1 && method !== 2) return null;
  const word = (offset: number) => ((data[at + offset]! << 24) | (data[at + offset + 1]! << 16) | (data[at + offset + 2]! << 8) | data[at + offset + 3]!) >>> 0;
  const decompressedLength = word(4);
  const compressedLength = word(8);
  if (decompressedLength === 0 || decompressedLength > MAX_DECOMPRESSED_LENGTH || compressedLength === 0 || compressedLength > MAX_DECOMPRESSED_LENGTH) return null;
  return { method, decompressedLength, compressedLength, chunks: data[at + 17]! };
}

/** A copy of earlier output. Gives false if the copy starts before the start of the output. /slop */
function copyEarlier(output: Uint8Array, written: number, distance: number, count: number): boolean {
  if (distance > written || written + count > output.length) return false;
  for (let copied = 0; copied < count; copied++) output[written + copied] = output[written + copied - distance]!;
  return true;
}

/**
 * The bits of method 1. They are in 16-bit little-endian words, from the lowest bit. The literal bytes of the data are /slop
 * between the words: they start at the first byte after the current word. /slop
 */
class Method1Bits {
  readonly #data: Uint8Array;
  /** The position of the next word or literal byte. /slop */
  position = 0;
  #word = 0;
  #bitsLeft = 0;

  constructor(data: Uint8Array) {
    this.#data = data;
  }

  /** Bytes after the end of the data read as 0. The reader looks one word ahead, also at the end of the data. /slop */
  #nextWord(): number {
    return (this.#data[this.position] ?? 0) | ((this.#data[this.position + 1] ?? 0) << 8);
  }

  /** The next 16 bits, without reading them. /slop */
  peek(): number {
    return (this.#word | (this.#nextWord() << this.#bitsLeft)) & 0xffff;
  }

  read(count: number): number {
    if (count <= this.#bitsLeft) {
      const value = this.#word & ((1 << count) - 1);
      this.#word >>>= count;
      this.#bitsLeft -= count;
      return value;
    }
    const value = (this.#word | (this.#nextWord() << this.#bitsLeft)) & ((1 << count) - 1);
    const fromNext = count - this.#bitsLeft;
    this.#word = this.#nextWord() >>> fromNext;
    this.#bitsLeft = 16 - fromNext;
    this.position += 2;
    return value;
  }

  /** Reads literal bytes. The current word keeps its bits. /slop */
  bytes(count: number): Uint8Array | undefined {
    if (this.position + count > this.#data.length) return undefined;
    const bytes = this.#data.subarray(this.position, this.position + count);
    this.position += count;
    return bytes;
  }
}

interface HuffmanCode {
  mask: number;
  /** The code, with its bits in the order that the stream gives them (lowest bit first). /slop */
  code: number;
  length: number;
  symbol: number;
}

/**
 * Reads a Huffman table: a 5-bit number of symbols, then a 4-bit code length for each symbol (0: the symbol has no code). /slop
 * The codes are canonical: shorter codes come first, and codes of the same length are in the order of their symbols. /slop
 * A table with no symbols keeps the codes of the previous table. /slop
 */
function readHuffmanTable(bits: Method1Bits, previous: HuffmanCode[]): HuffmanCode[] {
  const symbolCount = bits.read(5);
  if (symbolCount === 0) return previous;
  const lengths = Array.from({ length: symbolCount }, () => bits.read(4));
  const codes: HuffmanCode[] = [];
  let next = 0;
  for (let length = 1; length <= 16; length++) {
    for (let symbol = 0; symbol < symbolCount; symbol++) {
      if (lengths[symbol] !== length) continue;
      const code = next >>> (16 - length);
      let reversed = 0;
      for (let bit = 0; bit < length; bit++) reversed |= ((code >> bit) & 1) << (length - bit - 1);
      codes.push({ mask: (1 << length) - 1, code: reversed, length, symbol });
      next += 1 << (16 - length);
    }
  }
  return codes;
}

/** Reads a value: a Huffman symbol `s`. Symbols 0 and 1 are the values 0 and 1. Other symbols give s − 1 more bits. /slop */
function readValue(bits: Method1Bits, table: HuffmanCode[]): number | undefined {
  const peeked = bits.peek();
  const entry = table.find((candidate) => (peeked & candidate.mask) === candidate.code);
  if (!entry) return undefined;
  bits.read(entry.length);
  if (entry.symbol < 2) return entry.symbol;
  const extraBits = entry.symbol - 1;
  return bits.read(extraBits) | (1 << extraBits);
}

/**
 * Method 1. After 2 bits that we do not use, each chunk has three Huffman tables (literal run lengths, distances, copy /slop
 * lengths) and a 16-bit number of items. Each item is a run of literal bytes, then (except in the last item of the /slop
 * chunk) a copy of earlier output: distance + 1 bytes back, copy length + 2 bytes. /slop
 */
function decodeMethod1(data: Uint8Array, header: Header): Result<Uint8Array> {
  const output = new Uint8Array(header.decompressedLength);
  const bits = new Method1Bits(data);
  let written = 0;
  let literalTable: HuffmanCode[] = [];
  let distanceTable: HuffmanCode[] = [];
  let lengthTable: HuffmanCode[] = [];
  const bad = (what: string) => failure<never>(`The RNC data has ${what}, at compressed byte ${bits.position}.`);
  bits.read(2);
  // As in N64MidiTool, a chunk count of 0 gives 256 chunks. /slop
  for (let chunk = 0; chunk < (header.chunks || 256); chunk++) {
    literalTable = readHuffmanTable(bits, literalTable);
    distanceTable = readHuffmanTable(bits, distanceTable);
    lengthTable = readHuffmanTable(bits, lengthTable);
    const items = bits.read(16) || 0x10000;
    for (let item = 0; item < items; item++) {
      const literals = readValue(bits, literalTable);
      if (literals === undefined) return bad('a code that is not in its Huffman table');
      if (literals > 0) {
        const bytes = bits.bytes(literals);
        if (!bytes || written + literals > output.length) return bad('a run of literal bytes that is too long');
        output.set(bytes, written);
        written += literals;
      }
      if (item === items - 1) break;
      const distance = readValue(bits, distanceTable);
      const length = readValue(bits, lengthTable);
      if (distance === undefined || length === undefined) return bad('a code that is not in its Huffman table');
      if (!copyEarlier(output, written, distance + 1, length + 2)) return bad('a copy that is not in the output');
      written += length + 2;
    }
  }
  // [COPY] [USER-FACING] /slop
  if (written !== output.length) return failure(`The RNC data gives ${written} bytes, but its header gives ${output.length} bytes.`);
  return success(output);
}

/** The bits of method 2. They are in bytes, from the highest bit. Other bytes of the data are between them. /slop */
class Method2Bits {
  readonly #data: Uint8Array;
  position = 0;
  #byte = 0;
  #bitsLeft = 0;

  constructor(data: Uint8Array) {
    this.#data = data;
  }

  bit(): number {
    if (this.#bitsLeft === 0) {
      this.#byte = this.byte();
      this.#bitsLeft = 8;
    }
    this.#bitsLeft--;
    return (this.#byte >> this.#bitsLeft) & 1;
  }

  /** Bytes after the end of the data read as 0. The decoder then stops, because the data is at its end. /slop */
  byte(): number {
    return this.#data[this.position++] ?? 0;
  }

  get atEnd(): boolean {
    return this.position >= this.#data.length;
  }
}

/** A distance of method 2: 0 to 4 high bits from a short code, then a low byte. The distance is 1 more than the value. /slop */
function readMethod2Distance(bits: Method2Bits): number {
  let high = 0;
  if (bits.bit()) {
    high = bits.bit();
    if (bits.bit()) {
      high = high * 2 + 4 + bits.bit();
      if (!bits.bit()) high = high * 2 + bits.bit();
    } else if (high === 0) {
      high = bits.bit() + 2;
    }
  }
  return (high << 8) + bits.byte() + 1;
}

/**
 * Method 2. After 2 bits that we do not use, each item starts with a bit. /slop
 * - 0: one literal byte. /slop
 * - 1, 0: a copy of 4 to 8 bytes (with its distance), or a run of 12 to 72 literal bytes. /slop
 * - 1, 1, 0: a copy of 2 bytes, with a distance of one byte + 1. /slop
 * - 1, 1, 1, 0: a copy of 3 bytes. /slop
 * - 1, 1, 1, 1: a byte + 8 gives the copy length. A byte of 0 ends the chunk, and one bit follows. /slop
 */
function decodeMethod2(data: Uint8Array, header: Header): Result<Uint8Array> {
  const output = new Uint8Array(header.decompressedLength);
  const bits = new Method2Bits(data);
  let written = 0;
  const literals = (count: number) => {
    for (let index = 0; index < count && written < output.length; index++) output[written++] = bits.byte();
  };
  bits.bit();
  bits.bit();
  while (written < output.length && !bits.atEnd) {
    if (!bits.bit()) {
      literals(1);
      continue;
    }
    let length = 2;
    let distance: number;
    if (!bits.bit()) {
      length = 4 + bits.bit();
      if (bits.bit()) {
        length = (length - 1) * 2 + bits.bit();
        if (length === 9) {
          const count = (bits.bit() << 3) | (bits.bit() << 2) | (bits.bit() << 1) | bits.bit();
          literals((count + 3) * 4);
          continue;
        }
      }
      distance = readMethod2Distance(bits);
    } else if (bits.bit()) {
      if (bits.bit()) {
        length = bits.byte() + 8;
        if (length === 8) {
          bits.bit();
          continue;
        }
      } else {
        length = 3;
      }
      distance = readMethod2Distance(bits);
    } else {
      distance = bits.byte() + 1;
    }
    const count = Math.min(length, output.length - written);
    if (!copyEarlier(output, written, distance, count)) {
      // [COPY] [USER-FACING] /slop
      return failure(`The RNC data has a copy that is not in the output, at compressed byte ${bits.position}.`);
    }
    written += count;
  }
  // [COPY] [USER-FACING] /slop
  if (written !== output.length) return failure(`The RNC data gives ${written} bytes, but its header gives ${output.length} bytes.`);
  return success(output);
}
