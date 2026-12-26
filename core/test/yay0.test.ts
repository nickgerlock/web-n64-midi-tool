import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ByteReader } from '../src/bytes.ts';
import { yay0 } from '../src/compression/yay0.ts';
import { expectSuccess } from './expect-success.ts';

const word = (value: number) => [value >>> 24, (value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];

/** Makes Yay0 data from its three parts. The code bits are one 32-bit word. /slop */
function yay0Data(length: number, codeBits: number, pairs: number[], literals: number[]): number[] {
  return [0x59, 0x61, 0x79, 0x30, ...word(length), ...word(20), ...word(20 + pairs.length), ...word(codeBits), ...pairs, ...literals];
}

test('reads the code bits, the copy pairs and the literal bytes from their own parts', () => {
  // Bits 1, 1, 0: two literals, then a copy of 3 bytes (0x1 + 2) from 2 bytes back (0x001 + 1). /slop
  const data = yay0Data(5, 0b110 << 29, [0x10, 0x01], [0xaa, 0xbb]);
  const { value } = expectSuccess(yay0.decompress(new Uint8Array(data)));
  assert.deepEqual([...value.bytes], [0xaa, 0xbb, 0xaa, 0xbb, 0xaa]);
  assert.equal(value.compressedLength, data.length);
});

test('takes the long count of a copy from the literal bytes', () => {
  // Bits 1, 0: a literal, then a copy of 0x02 + 0x12 = 20 bytes from 1 byte back. /slop
  const { value } = expectSuccess(yay0.decompress(new Uint8Array(yay0Data(21, 0b10 << 30, [0x00, 0x00], [0x07, 0x02]))));
  assert.deepEqual([...value.bytes], new Array<number>(21).fill(7));
});

test('fails when the data stops before the output is complete', () => {
  assert.equal(yay0.decompress(new Uint8Array(yay0Data(10, 0xffffffff, [], [1, 2, 3]))).ok, false);
});

test('fails when a copy starts before the start of the output', () => {
  assert.equal(yay0.decompress(new Uint8Array(yay0Data(4, 0, [0x20, 0x00], []))).ok, false);
});

test('recognizes a Yay0 header and gives the decompressed length', () => {
  const data = new ByteReader(new Uint8Array([0, 0, 0, 0, ...yay0Data(3, 0xe0000000, [], [1, 2, 3])]));
  assert.deepEqual(yay0.probe(data, 4), { decompressedLength: 3 });
  assert.equal(yay0.probe(data, 0), null);
});

test('does not recognize a header whose parts are not in order', () => {
  const data = [0x59, 0x61, 0x79, 0x30, ...word(3), ...word(24), ...word(20), 0, 0, 0, 0, 0, 0, 0, 0];
  assert.equal(yay0.probe(new ByteReader(new Uint8Array(data)), 0), null);
});
