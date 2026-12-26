import { decodeInto, decompressWith, type DecodeEnd } from './decoder.ts';
import type { CompressionScheme } from './compression-scheme.ts';

const HEADER_SIZE = 4;
const RING_SIZE = 0x1000;
/** The longest copy, and the number of ring positions after the first output byte (LZHUF calls it F). /slop */
const LOOKAHEAD = 128;
/** The shortest copy is THRESHOLD + 1 bytes. /slop */
const THRESHOLD = 2;
/** The byte in the ring before the output. /slop */
const FILL = 0x20;
/** The number of symbols: 256 bytes and the copy lengths. /slop */
const SYMBOL_COUNT = 256 + LOOKAHEAD - THRESHOLD;
/** The number of nodes of the Huffman tree. The leaves are SYMBOL_COUNT nodes, and son[] gives T + symbol for a leaf. /slop */
export const T = SYMBOL_COUNT * 2 - 1;
export const ROOT = T - 1;
/** When the root has this frequency, the tree is made again with half frequencies. /slop */
const MAX_FREQUENCY = 0x8000;
/** Files larger than this are not real data. N64MidiTool uses an output buffer of 0x50000 bytes. /slop */
const MAX_DECOMPRESSED_LENGTH = 0x100000;
/** Smaller files are not songs. The probe rejects them, because zeros pass it in all other cases. /slop */
const MIN_DECOMPRESSED_LENGTH = 0x20;

/**
 * The high 6 bits of a copy position, from the first 8 bits of the position code (LZHUF.C by Haruyasu Yoshizaki). /slop
 * Each group of `count` codes has the same value. /slop
 */
const POSITION_HIGH_GROUPS = [
  { count: 32, first: 0x00, step: 0 },
  { count: 48, first: 0x01, step: 16 },
  { count: 64, first: 0x04, step: 8 },
  { count: 48, first: 0x0c, step: 4 },
  { count: 48, first: 0x18, step: 2 },
  { count: 16, first: 0x30, step: 1 },
] as const;
/** The number of bits of each position code, from its first 8 bits. /slop */
const POSITION_BIT_GROUPS = [
  { count: 32, bits: 3 },
  { count: 48, bits: 4 },
  { count: 64, bits: 5 },
  { count: 48, bits: 6 },
  { count: 48, bits: 7 },
  { count: 16, bits: 8 },
] as const;

const positionHigh = new Uint8Array(256);
const positionBits = new Uint8Array(256);
{
  let code = 0;
  for (const { count, first, step } of POSITION_HIGH_GROUPS) {
    for (let index = 0; index < count; index++, code++) positionHigh[code] = step === 0 ? first : first + Math.floor(index / step);
  }
  code = 0;
  for (const { count, bits } of POSITION_BIT_GROUPS) positionBits.fill(bits, code, (code += count));
}

/**
 * The LZHUF compression of Hexen. N64MidiTool calls its decoder "HexenDecoder". /slop
 * It is LZHUF (Haruyasu Yoshizaki, 1988): LZSS with a 4 KiB ring, and an adaptive Huffman code for the bytes and the /slop
 * copy lengths. Hexen uses copies of up to 128 bytes, and reads the bits of each byte from the lowest bit. /slop
 *
 * Header (4 bytes): the decompressed length (u32). /slop
 * Then symbols of the Huffman code. A symbol less than 256 is a byte for the output. A symbol s from 256 is a copy /slop
 * of s - 253 bytes. Its position code follows: 8 bits, then more bits as positionBits tells. The copy starts that /slop
 * number of bytes + 1 before the next ring position. /slop
 * The ring starts with spaces (0x20), and the first output byte goes to ring position 0x1000 - 128. /slop
 * The data stops when the output has the decompressed length. /slop
 */
export const hexenLzhuf = {
  id: 'hexen-lzhuf',
  probe(data, at) {
    if (at + HEADER_SIZE > data.length) return null;
    const decompressedLength = data.u32(at);
    return decompressedLength >= MIN_DECOMPRESSED_LENGTH && decompressedLength <= MAX_DECOMPRESSED_LENGTH ? { decompressedLength } : null;
  },
  decompress(data) {
    return decompressWith(decode, data, 'Hexen LZHUF', MAX_DECOMPRESSED_LENGTH);
  },
  decompressInto: decodeInto(decode),
} satisfies CompressionScheme;

/** The adaptive Huffman tree, as in LZHUF.C. The tests use it to encode data. /slop */
export class HuffmanTree {
  /** The frequency of each node. freq[T] is -1, an end marker for the search in `update`. /slop */
  readonly freq = new Int32Array(T + 1);
  /** The parent of each node, and at T + symbol, the parent of the leaf of each symbol. /slop */
  readonly parent = new Int32Array(T + SYMBOL_COUNT);
  /** The first child of each node (the second child is the next node), or T + symbol for a leaf. /slop */
  readonly son = new Int32Array(T);

  constructor() {
    const { freq, parent, son } = this;
    for (let symbol = 0; symbol < SYMBOL_COUNT; symbol++) {
      freq[symbol] = 1;
      son[symbol] = symbol + T;
      parent[symbol + T] = symbol;
    }
    for (let node = SYMBOL_COUNT, child = 0; node < T; node++, child += 2) {
      freq[node] = freq[child]! + freq[child + 1]!;
      son[node] = child;
      parent[child] = node;
      parent[child + 1] = node;
    }
    freq[T] = -1;
    parent[ROOT] = 0;
  }

  /** Adds 1 to the frequency of a symbol, and moves nodes so that the frequencies stay in order. /slop */
  update(symbol: number): void {
    const { freq, parent, son } = this;
    if (freq[ROOT] === MAX_FREQUENCY) this.#rebuild();
    let node = parent[symbol + T]!;
    do {
      const frequency = ++freq[node]!;
      let other = node + 1;
      if (freq[other]! >= 0 && freq[other]! < frequency) {
        while (freq[other + 1]! >= 0 && freq[other + 1]! < frequency) other++;
        freq[node] = freq[other]!;
        freq[other] = frequency;
        const first = son[node]!;
        parent[first] = other;
        if (first < T) parent[first + 1] = other;
        const second = son[other]!;
        son[other] = first;
        parent[second] = node;
        if (second < T) parent[second + 1] = node;
        son[node] = second;
      } else {
        other = node;
      }
      node = parent[other]!;
    } while (node !== 0);
  }

  /** Makes the tree again with half frequencies. /slop */
  #rebuild(): void {
    const { freq, parent, son } = this;
    let leaf = 0;
    for (let node = 0; node < T; node++) {
      if (son[node]! < T) continue;
      freq[leaf] = (freq[node]! + 1) >> 1;
      son[leaf] = son[node]!;
      leaf++;
    }
    for (let node = SYMBOL_COUNT, child = 0; node < T; node++, child += 2) {
      const frequency = freq[child]! + freq[child + 1]!;
      let position = node - 1;
      while (frequency < freq[position]!) position--;
      position++;
      freq.copyWithin(position + 1, position, node);
      freq[position] = frequency;
      son.copyWithin(position + 1, position, node);
      son[position] = child;
    }
    for (let node = 0; node < T; node++) {
      const child = son[node]!;
      parent[child] = node;
      if (child < T) parent[child + 1] = node;
    }
  }
}

function decode(data: Uint8Array, at: number, output: Uint8Array, end: DecodeEnd): number {
  if (at + HEADER_SIZE > data.length) {
    end.error = 'the data is shorter than the header';
    return 0;
  }
  const length = ((data[at]! << 24) | (data[at + 1]! << 16) | (data[at + 2]! << 8) | data[at + 3]!) >>> 0;
  const last = Math.min(length, output.length);
  const tree = new HuffmanTree();
  let read = at + HEADER_SIZE;
  let bitPosition = 0;
  /** Reads `count` bits (8 or less), first bit in the lowest place. Bytes after the data are 0. /slop */
  const bits = (count: number) => {
    let value = data[read] ?? 0;
    if (bitPosition + count >= 8) {
      read++;
      value |= (data[read] ?? 0) << 8;
    }
    value >>= bitPosition;
    bitPosition = (bitPosition + count) & 7;
    return value & ((1 << count) - 1);
  };
  /** The ring position of output byte i is (ringStart + i) & 0xFFF. /slop */
  const ringStart = RING_SIZE - LOOKAHEAD;

  let written = 0;
  while (written < last) {
    if (read >= data.length) {
      end.error = 'the data stops before the output has its length';
      break;
    }
    let node = tree.son[ROOT]!;
    while (node < T) node = tree.son[node + bits(1)]!;
    const symbol = node - T;
    tree.update(symbol);
    if (symbol < 256) {
      output[written++] = symbol;
      continue;
    }
    const code = bits(8);
    const extraBits = positionBits[code]! - 2;
    const distance = (positionHigh[code]! << 6) | (((code << extraBits) | bits(extraBits)) & 0x3f);
    let source = (ringStart + written - distance - 1) & (RING_SIZE - 1);
    const copyEnd = Math.min(written + symbol - (0xff - THRESHOLD), last);
    for (; written < copyEnd; written++) {
      const index = written - 1 - ((ringStart + written - 1 - source) & (RING_SIZE - 1));
      output[written] = index >= 0 ? output[index]! : FILL;
      source = (source + 1) & (RING_SIZE - 1);
    }
  }
  end.read = read + (bitPosition > 0 ? 1 : 0);
  return written;
}
