import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lzo1x } from '../src/compression/lzo1x.ts';
import { expectSuccess } from './expect-success.ts';

const STOP = [0x11, 0x00, 0x00];
const decompress = (data: number[]) => lzo1x.decompress(new Uint8Array(data));
const text = (value: string) => [...value].map((character) => character.charCodeAt(0));

test('copies a first run of literals', () => {
  const { value } = expectSuccess(decompress([17 + 5, ...text('abcde'), ...STOP]));
  assert.deepEqual([...value.bytes], text('abcde'));
  assert.equal(value.compressedLength, 9);
});

test('copies a short match, then the literals that its instruction gives', () => {
  // 0x4D: a match of (2) + 1 = 3 bytes, at a distance of (3) + (0 << 3) + 1 = 4, then 1 literal. /slop
  // 0x04 after a match: a match of 2 bytes, at a distance of (1) + (0 << 2) + 1 = 2. /slop
  const { value } = expectSuccess(decompress([17 + 4, ...text('abcd'), 0x4d, 0x00, ...text('x'), 0x04, 0x00, ...STOP]));
  assert.deepEqual(String.fromCharCode(...value.bytes), 'abcdabcxcx');
});

test('copies a match with a count in its instruction and a 14-bit distance', () => {
  // 0x23: a match of 3 + 2 = 5 bytes. The two bytes give a distance of (1 << 6) + (0x0c >> 2) + 1 = 68. /slop
  const literals = Array.from({ length: 68 }, (_, index) => index);
  const { value } = expectSuccess(decompress([17 + 68, ...literals, 0x23, 0x0c, 0x01, ...STOP]));
  assert.deepEqual([...value.bytes], [...literals, 0, 1, 2, 3, 4]);
});

test('reads extended counts and the 3-byte match after a run of literals', () => {
  // A run of 0x803 literals: 0, then seven 0 bytes (7 × 255), then 248 (15 + 248 + 1785 + 3 = 2051). /slop
  const literals = Array.from({ length: 0x803 }, (_, index) => index & 0xff);
  // 0x00 directly after a run: a match of 3 bytes, at a distance of 0x800 + 1. /slop
  const data = [0x00, 0, 0, 0, 0, 0, 0, 0, 248, ...literals, 0x00, 0x00, ...STOP];
  const { value } = expectSuccess(decompress(data));
  assert.equal(value.bytes.length, 0x806);
  assert.deepEqual([...value.bytes.subarray(0x803)], [0x02, 0x03, 0x04]);
});

test('fails when the data has no stop instruction', () => {
  assert.equal(decompress([17 + 3, 1, 2, 3]).ok, false);
});

test('fails when a match starts before the start of the output', () => {
  assert.equal(decompress([17 + 4, 1, 2, 3, 4, 0x4c, 0x10, ...STOP]).ok, false);
});

test('decompressInto stops when the output is full, and gives the bytes before an error', () => {
  const output = new Uint8Array(3);
  assert.equal(lzo1x.decompressInto!(new Uint8Array([17 + 5, ...text('abcde'), ...STOP]), 0, output), 3);
  assert.deepEqual(output, new Uint8Array(text('abc')));
  // No stop instruction after the literals. /slop
  assert.equal(lzo1x.decompressInto!(new Uint8Array([17 + 2, ...text('ab')]), 0, new Uint8Array(10)), 2);
});
