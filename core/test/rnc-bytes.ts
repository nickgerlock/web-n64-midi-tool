/** One item of RNC data: literal bytes, or a copy of earlier output. /slop */
export type RncItem = { literals: number[] } | { distance: number; length: number };

function header(method: number, decompressedLength: number, body: number[], chunks: number): number[] {
  const word = (value: number) => [value >>> 24, (value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
  return [0x52, 0x4e, 0x43, method, ...word(decompressedLength), ...word(body.length), 0, 0, 0, 0, 0, chunks, ...body];
}

function outputLength(items: RncItem[]): number {
  return items.reduce((total, item) => total + ('literals' in item ? item.literals.length : item.length), 0);
}

/**
 * Makes RNC method 1 data. Each chunk has one list of Huffman code lengths (16 symbols, 1 to 15 bits each, a /slop
 * complete code) that the three tables of the chunk use. An empty list writes tables with no symbols, so that the /slop
 * decoder keeps the tables of the previous chunk. /slop
 * Each chunk is a list of pairs: literal bytes, then a copy. The copy of the last pair of a chunk is not written. /slop
 */
export function rncMethod1(chunks: { codeLengths: number[]; pairs: { literals: number[]; distance: number; length: number }[] }[]): number[] {
  const bytes: number[] = [];
  /** The position of the word that gets the next bits. /slop */
  let wordAt = -1;
  let bitsInWord = 16;
  const bits = (value: number, count: number) => {
    for (let bit = 0; bit < count; bit++) {
      if (bitsInWord === 16) {
        wordAt = bytes.length;
        bytes.push(0, 0);
        bitsInWord = 0;
      }
      if ((value >> bit) & 1) bytes[wordAt + (bitsInWord >> 3)]! |= 1 << (bitsInWord & 7);
      bitsInWord++;
    }
  };
  let codes: { code: number; length: number }[] = [];
  const value = (number: number) => {
    const symbol = number < 2 ? number : 32 - Math.clz32(number);
    const { code, length } = codes[symbol]!;
    for (let bit = length - 1; bit >= 0; bit--) bits((code >> bit) & 1, 1);
    if (symbol >= 2) bits(number - (1 << (symbol - 1)), symbol - 1);
  };

  bits(0, 2);
  let decompressedLength = 0;
  for (const chunk of chunks) {
    if (chunk.codeLengths.length > 0) codes = canonicalCodes(chunk.codeLengths);
    for (let table = 0; table < 3; table++) {
      bits(chunk.codeLengths.length, 5);
      for (const length of chunk.codeLengths) bits(length, 4);
    }
    bits(chunk.pairs.length, 16);
    for (const [index, pair] of chunk.pairs.entries()) {
      value(pair.literals.length);
      bytes.push(...pair.literals);
      decompressedLength += pair.literals.length;
      if (index === chunk.pairs.length - 1) continue;
      value(pair.distance - 1);
      value(pair.length - 2);
      decompressedLength += pair.length;
    }
  }
  return header(1, decompressedLength, bytes, chunks.length);
}

/** The codes of a canonical Huffman code, highest bit first, as the RNC decoder makes them. /slop */
function canonicalCodes(lengths: number[]): { code: number; length: number }[] {
  const codes: { code: number; length: number }[] = [];
  let next = 0;
  for (let length = 1; length <= 16; length++) {
    for (const [symbol, symbolLength] of lengths.entries()) {
      if (symbolLength !== length) continue;
      codes[symbol] = { code: next >>> (16 - length), length };
      next += 1 << (16 - length);
    }
  }
  return codes;
}

/**
 * Makes RNC method 2 data with one chunk. Copies have lengths of 2 to 263 bytes, and distances of 1 to 4096 bytes /slop
 * (1 to 256 for a length of 2). Runs of literals are written one byte at a time, except for runs of 12 to 72 bytes /slop
 * whose length is a multiple of 4, which use the run item. /slop
 */
export function rncMethod2(items: RncItem[]): number[] {
  const bytes: number[] = [];
  let bitByteAt = -1;
  let bitsInByte = 8;
  const bit = (value: number) => {
    if (bitsInByte === 8) {
      bitByteAt = bytes.length;
      bytes.push(0);
      bitsInByte = 0;
    }
    if (value) bytes[bitByteAt]! |= 0x80 >> bitsInByte;
    bitsInByte++;
  };
  const bitList = (...values: number[]) => values.forEach(bit);
  const distance = (value: number) => {
    const high = (value - 1) >> 8;
    if (high === 0) bitList(0);
    else if (high === 1) bitList(1, 1, 0);
    else if (high <= 3) bitList(1, 0, 0, high - 2);
    else if (high <= 7) bitList(1, (high - 4) >> 1, 1, (high - 4) & 1, 1);
    else bitList(1, (high - 8) >> 2, 1, ((high - 8) >> 1) & 1, 0, high & 1);
    bytes.push((value - 1) & 0xff);
  };

  bitList(0, 0);
  for (const item of items) {
    if ('literals' in item) {
      const { literals } = item;
      if (literals.length >= 12 && literals.length <= 72 && literals.length % 4 === 0) {
        const count = literals.length / 4 - 3;
        bitList(1, 0, 1, 1, 1, (count >> 3) & 1, (count >> 2) & 1, (count >> 1) & 1, count & 1);
        bytes.push(...literals);
      } else {
        for (const literal of literals) {
          bit(0);
          bytes.push(literal);
        }
      }
      continue;
    }
    const { length } = item;
    if (length === 2) {
      bitList(1, 1, 0);
      bytes.push(item.distance - 1);
      continue;
    }
    if (length === 3) bitList(1, 1, 1, 0);
    else if (length === 4) bitList(1, 0, 0, 0);
    else if (length === 5) bitList(1, 0, 1, 0);
    else if (length === 6 || length === 7) bitList(1, 0, 0, 1, length - 6);
    else if (length === 8) bitList(1, 0, 1, 1, 0);
    else {
      bitList(1, 1, 1, 1);
      bytes.push(length - 8);
    }
    distance(item.distance);
  }
  // The end of the chunk: a copy length byte of 0, then one bit. /slop
  bitList(1, 1, 1, 1);
  bytes.push(0);
  bit(0);
  return header(2, outputLength(items), bytes, 1);
}
