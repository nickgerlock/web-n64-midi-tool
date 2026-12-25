import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ByteReader } from '../src/bytes.ts';
import { yaz0 } from '../src/compression/yaz0.ts';
import { expectSuccess } from './expect-success.ts';
import { yaz0Literal } from './yaz0-bytes.ts';

const header = (length: number) => [0x59, 0x61, 0x7a, 0x30, 0, 0, length >> 8, length & 0xff, 0, 0, 0, 0, 0, 0, 0, 0];
const decompress = (data: number[]) => yaz0.decompress(new Uint8Array(data));

test('copies literal bytes', () => {
  const { value } = expectSuccess(decompress(yaz0Literal([1, 2, 3, 4, 5, 6, 7, 8, 9])));
  assert.deepEqual([...value.bytes], [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(value.compressedLength, 16 + 1 + 8 + 1 + 1);
});

test('copies earlier output with a count in the first byte', () => {
  // Code 0b11000000: two literals, then a copy of 3 bytes (0x1 + 2) from 2 bytes back (0x001 + 1). /slop
  const { value } = expectSuccess(decompress([...header(5), 0b11000000, 0xaa, 0xbb, 0x10, 0x01]));
  assert.deepEqual([...value.bytes], [0xaa, 0xbb, 0xaa, 0xbb, 0xaa]);
});

test('copies earlier output with a count in a third byte', () => {
  // A copy of 0x12 + 2 = 20 bytes from 1 byte back repeats the literal. /slop
  const { value } = expectSuccess(decompress([...header(21), 0b10000000, 0x07, 0x00, 0x00, 0x02]));
  assert.deepEqual([...value.bytes], new Array<number>(21).fill(7));
});

test('fails when the data stops before the output is complete', () => {
  assert.equal(decompress([...header(10), 0xff, 1, 2, 3]).ok, false);
});

test('fails when a copy starts before the start of the output', () => {
  assert.equal(decompress([...header(4), 0b00000000, 0x20, 0x00]).ok, false);
});

test('recognizes a Yaz0 header and gives the decompressed length', () => {
  const data = new ByteReader(new Uint8Array([0, 0, 0, 0, ...yaz0Literal([1, 2, 3])]));
  assert.deepEqual(yaz0.probe(data, 4), { decompressedLength: 3 });
  assert.equal(yaz0.probe(data, 0), null);
});
