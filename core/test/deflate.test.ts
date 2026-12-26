import assert from 'node:assert/strict';
import { test } from 'node:test';
import { constants, deflateRawSync, type ZlibOptions } from 'node:zlib';
import { inflate, isPossibleDeflateStart, rawDeflate } from '../src/compression/deflate.ts';
import { expectSuccess } from './expect-success.ts';

/** Bytes from a fixed seed, so that each test run uses the same data. /slop */
function seededBytes(length: number, seed: number, alphabet = 256): Uint8Array {
  const bytes = new Uint8Array(length);
  let state = seed >>> 0 || 1;
  for (let index = 0; index < length; index++) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    bytes[index] = (state >>> 0) % alphabet;
  }
  return bytes;
}

/** Text with many repeats, as in real files. /slop */
function repetitiveText(length: number, seed: number): Uint8Array {
  const words = ['note', 'track', 'tempo', 'loop', 'Banjo', 'Kazooie', 'GoldenEye', '\n', ' ', 'MIDI'];
  const choices = seededBytes(length, seed, words.length);
  const text = Array.from(choices, (choice) => words[choice]).join('');
  return new TextEncoder().encode(text).subarray(0, length);
}

function roundTrip(input: Uint8Array, options: ZlibOptions = {}): void {
  const compressed = new Uint8Array(deflateRawSync(input, options));
  const { value } = expectSuccess(inflate(compressed));
  assert.deepEqual(value.bytes, input);
  assert.equal(value.compressedLength, compressed.length);
}

/** Writes bits, first bit in the lowest place of each byte, as DEFLATE does. /slop */
class BitWriter {
  readonly bytes: number[] = [];
  #bitCount = 0;
  write(value: number, count: number): this {
    for (let bit = 0; bit < count; bit++, this.#bitCount++) {
      if (this.#bitCount % 8 === 0) this.bytes.push(0);
      this.bytes[this.bytes.length - 1]! |= ((value >> bit) & 1) << (this.#bitCount % 8);
    }
    return this;
  }
  /** Writes a Huffman code, with its first bit (the highest bit of the code) first. /slop */
  code(value: number, length: number): this {
    for (let bit = length - 1; bit >= 0; bit--) this.write((value >> bit) & 1, 1);
    return this;
  }
}

/** The start of a final dynamic block with 257 literal/length codes, 1 distance code and 19 code length codes. /slop */
function dynamicHeader(codeLengthLengths: number[]): BitWriter {
  const writer = new BitWriter().write(1, 1).write(2, 2).write(0, 5).write(0, 5).write(15, 4);
  for (const length of codeLengthLengths) writer.write(length, 3);
  return writer;
}

/** The start of a final block with fixed Huffman codes. /slop */
const fixedBlock = () => new BitWriter().write(1, 1).write(1, 2);
/** The fixed code of a literal byte (0 to 143: 8 bits from 0x30). /slop */
const fixedLiteral = (writer: BitWriter, byte: number) => writer.code(0x30 + byte, 8);
/** The fixed codes 256 to 279 have 7 bits, from 0. /slop */
const fixedShortCode = (writer: BitWriter, symbol: number) => writer.code(symbol - 256, 7);

/** The value of the bits 1 and 2 of the first byte: the type of the first block. /slop */
const firstBlockType = (compressed: Uint8Array) => (compressed[0]! >> 1) & 3;

test('inflates stored blocks', () => {
  const input = seededBytes(1000, 1);
  const compressed = new Uint8Array(deflateRawSync(input, { level: 0 }));
  assert.equal(firstBlockType(compressed), 0);
  roundTrip(input, { level: 0 });
});

test('inflates many stored blocks, each of the largest size', () => {
  roundTrip(seededBytes(200_000, 2), { level: 0 });
});

test('inflates fixed Huffman blocks', () => {
  const input = repetitiveText(5000, 3);
  const compressed = new Uint8Array(deflateRawSync(input, { strategy: constants.Z_FIXED }));
  assert.equal(firstBlockType(compressed), 1);
  roundTrip(input, { strategy: constants.Z_FIXED });
});

test('inflates dynamic Huffman blocks', () => {
  const input = repetitiveText(20_000, 4);
  const compressed = new Uint8Array(deflateRawSync(input));
  assert.equal(firstBlockType(compressed), 2);
  roundTrip(input);
});

test('inflates data with many blocks of different types', () => {
  // Random bytes give stored blocks. Text gives Huffman blocks. A small memLevel makes small blocks. /slop
  const parts = [repetitiveText(30_000, 5), seededBytes(40_000, 6), repetitiveText(30_000, 7), seededBytes(10_000, 8, 4)];
  const input = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    input.set(part, at);
    at += part.length;
  }
  roundTrip(input, { memLevel: 1 });
});

test('inflates copies that overlap their own output, and copies from far back', () => {
  roundTrip(new Uint8Array(100_000).fill(0x55));
  const unit = seededBytes(30_000, 9);
  const twice = new Uint8Array(60_000);
  twice.set(unit);
  twice.set(unit, 30_000);
  roundTrip(twice, { level: 9 });
});

test('inflates the output of all compression levels, strategies and window sizes', () => {
  const input = new Uint8Array([...repetitiveText(6000, 10), ...seededBytes(3000, 11, 16)]);
  const strategies = [constants.Z_DEFAULT_STRATEGY, constants.Z_FILTERED, constants.Z_HUFFMAN_ONLY, constants.Z_RLE, constants.Z_FIXED];
  for (let level = 0; level <= 9; level++) {
    for (const strategy of strategies) roundTrip(input, { level, strategy });
  }
  for (let windowBits = 9; windowBits <= 15; windowBits++) roundTrip(input, { windowBits });
});

test('inflates empty data and single bytes', () => {
  roundTrip(new Uint8Array(0));
  roundTrip(new Uint8Array(0), { level: 0 });
  for (let byte = 0; byte < 256; byte += 51) roundTrip(Uint8Array.of(byte));
});

test('inflates a fixed block that is written by hand', () => {
  // "a", then a copy of 3 bytes (length code 257) from 1 byte back (distance code 0), then the end of the block. /slop
  const writer = fixedBlock();
  fixedLiteral(writer, 0x61);
  fixedShortCode(writer, 257).code(0, 5);
  fixedShortCode(writer, 256);
  const { value } = expectSuccess(inflate(Uint8Array.from(writer.bytes)));
  assert.deepEqual([...value.bytes], [0x61, 0x61, 0x61, 0x61]);
  assert.equal(value.compressedLength, writer.bytes.length);
});

test('stops after the final block, and gives the number of bytes that it used', () => {
  const compressed = new Uint8Array(deflateRawSync(repetitiveText(3000, 12)));
  const withMore = new Uint8Array([...compressed, 0xaa, 0xaa, 0xaa, 0xaa]);
  const { value } = expectSuccess(inflate(withMore));
  assert.equal(value.compressedLength, compressed.length);
  assert.deepEqual(value.bytes, repetitiveText(3000, 12));
});

test('gives the same result with a correct or an incorrect expected length', () => {
  const input = repetitiveText(10_000, 13);
  const compressed = new Uint8Array(deflateRawSync(input));
  for (const expectedLength of [1, input.length, input.length * 10]) {
    assert.deepEqual(expectSuccess(inflate(compressed, { expectedLength })).value.bytes, input);
  }
});

test('fails when the output is larger than the maximum', () => {
  const compressed = new Uint8Array(deflateRawSync(new Uint8Array(10_000)));
  assert.equal(inflate(compressed, { maxOutputLength: 10_000 }).ok, true);
  const result = inflate(compressed, { maxOutputLength: 9999 });
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /larger than the maximum/);
});

test('fails when the data stops before the final block ends', () => {
  const compressed = new Uint8Array(deflateRawSync(repetitiveText(5000, 14)));
  for (const length of [0, 1, 10, compressed.length - 1]) {
    const result = inflate(compressed.subarray(0, length));
    assert.equal(result.ok, false, `length ${length}`);
    if (!result.ok) assert.match(result.error, /stops/);
  }
  const stored = new Uint8Array(deflateRawSync(seededBytes(100, 15), { level: 0 }));
  assert.equal(inflate(stored.subarray(0, stored.length - 1)).ok, false);
});

test('fails on a block of type 3', () => {
  const result = inflate(Uint8Array.of(0b111, 0, 0, 0));
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /block type 3/);
});

test('fails when the length of a stored block does not agree with its complement', () => {
  assert.equal(expectSuccess(inflate(Uint8Array.of(1, 2, 0, 0xfd, 0xff, 7, 8))).value.bytes.length, 2);
  const result = inflate(Uint8Array.of(1, 2, 0, 0xfc, 0xff, 7, 8));
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /complement/);
});

test('fails when a copy goes back before the start of the output', () => {
  const writer = fixedBlock();
  fixedShortCode(writer, 257).code(0, 5);
  const result = inflate(Uint8Array.from(writer.bytes));
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /copies from/);
});

test('fails on the fixed distance codes 30 and 31, and on the length codes 286 and 287', () => {
  for (const distanceCode of [30, 31]) {
    const writer = fixedBlock();
    fixedLiteral(writer, 0x61);
    fixedShortCode(writer, 257).code(distanceCode, 5);
    const result = inflate(Uint8Array.from(writer.bytes));
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, new RegExp(`distance code ${distanceCode}`));
  }
  for (const lengthCode of [286, 287]) {
    // The fixed codes 280 to 287 have 8 bits, from 0xC0. /slop
    const result = inflate(Uint8Array.from(fixedBlock().code(0xc0 + lengthCode - 280, 8).bytes));
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, new RegExp(`length code ${lengthCode}`));
  }
});

test('fails on dynamic block headers that are not valid', () => {
  const error = (bytes: number[]) => {
    const result = inflate(Uint8Array.from(bytes));
    assert.equal(result.ok, false);
    return result.ok ? '' : result.error;
  };
  // Too many codes: 287 literal/length codes. /slop
  assert.match(error(new BitWriter().write(1, 1).write(2, 2).write(30, 5).write(0, 5).write(0, 4).write(0, 12).bytes), /too many/);
  // Three code length codes of length 1 are more than the lengths permit. /slop
  assert.match(error(dynamicHeader([1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]).bytes), /more codes than/);
  // One code length code of length 2 is not complete. /slop
  assert.match(error(dynamicHeader([2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]).bytes), /not complete/);
  // The code length codes 0 and 16 have the length 1, so 16 is the code 1. The first code length is a repeat. /slop
  assert.match(error(dynamicHeader([1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]).code(1, 1).write(0, 2).bytes), /no previous code length/);
  // The code length codes 8 and 18 have the length 1, so 18 is the code 1. 2 x 138 zeros are more than 258 code lengths. /slop
  assert.match(error(dynamicHeader([0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]).code(1, 1).write(127, 7).code(1, 1).write(127, 7).bytes), /more code lengths/);
});

test('fails when a dynamic block has no code for the end of the block', () => {
  // Code length codes: 0 and 1 have the length 1 (0 is code 0, 1 is code 1). /slop
  // Code lengths: symbols 0 and 1 have length 1, symbols 2 to 257 have length 0. /slop
  const writer = dynamicHeader([0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0]);
  writer.code(1, 1).code(1, 1);
  for (let symbol = 2; symbol < 258; symbol++) writer.code(0, 1);
  const result = inflate(Uint8Array.from(writer.bytes));
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /no code for the end of the block/);
});

test('accepts a distance code with only one code, as zlib makes', () => {
  // A single byte repeated gives a block with one distance code (distance 1). /slop
  roundTrip(new Uint8Array(300).fill(7), { strategy: constants.Z_RLE });
});

test('fails on random data, and does not throw', () => {
  let failures = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const result = inflate(seededBytes(64, seed));
    if (!result.ok) failures++;
  }
  assert.ok(failures > 250);
});

test('isPossibleDeflateStart accepts the start of real DEFLATE data of all block types', () => {
  const inputs: [Uint8Array, ZlibOptions][] = [
    [seededBytes(500, 16), { level: 0 }],
    [repetitiveText(500, 17), { strategy: constants.Z_FIXED }],
    [repetitiveText(5000, 18), {}],
    [new Uint8Array(0), {}],
  ];
  for (const [input, options] of inputs) {
    const compressed = new Uint8Array(deflateRawSync(input, options));
    assert.equal(isPossibleDeflateStart(compressed, 0), true);
    assert.equal(isPossibleDeflateStart(Uint8Array.from([0xaa, ...compressed]), 1), true);
  }
});

test('isPossibleDeflateStart refuses block type 3, bad stored lengths, a first copy and bad code length codes', () => {
  assert.equal(isPossibleDeflateStart(Uint8Array.of(0b110, 0, 0, 0, 0), 0), false);
  assert.equal(isPossibleDeflateStart(Uint8Array.of(1, 2, 0, 0xfc, 0xff), 0), false);
  assert.equal(isPossibleDeflateStart(Uint8Array.from(fixedShortCode(fixedBlock(), 257).bytes), 0), false);
  assert.equal(isPossibleDeflateStart(Uint8Array.from(dynamicHeader([1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]).bytes), 0), false);
  assert.equal(isPossibleDeflateStart(Uint8Array.of(1), 0), false);
  // Most random data is refused. /slop
  let accepted = 0;
  for (let seed = 1; seed <= 1000; seed++) if (isPossibleDeflateStart(seededBytes(16, seed), 0)) accepted++;
  assert.ok(accepted < 400, `accepted ${accepted}`);
});

test('rawDeflate.decompressInto gives the first bytes of the output only', () => {
  const data = Uint8Array.from({ length: 5000 }, (_, index) => (index * 7) & 0xff);
  const compressed = new Uint8Array([0xff, ...deflateRawSync(data)]);
  const output = new Uint8Array(24);
  assert.equal(rawDeflate.decompressInto!(compressed, 1, output), 24);
  assert.deepEqual(output, data.subarray(0, 24));
  assert.equal(rawDeflate.decompressInto!(compressed, 1, new Uint8Array(10000)), 5000);
});

test('rawDeflate.decompressInto gives 0 bytes for data that is not DEFLATE', () => {
  assert.equal(rawDeflate.decompressInto!(new Uint8Array([0xff, 0xff, 0xff, 0xff]), 0, new Uint8Array(24)), 0);
});
