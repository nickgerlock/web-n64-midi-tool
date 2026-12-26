import { test } from 'node:test';
import assert from 'node:assert/strict';
import { racdymLz } from '../src/compression/racdym-lz.ts';
import { expectSuccess } from './expect-success.ts';

const decompress = (words: number[]) => racdymLz.decompress(new Uint8Array(words.flatMap((word) => [word >> 8, word & 0xff])));

test('copies literal words and earlier output', () => {
  // 0x3002: copy 3 bytes from 2 bytes back. /slop
  const { value } = expectSuccess(decompress([0x00aa, 0x00bb, 0x3002, 0x0018]));
  assert.deepEqual([...value.bytes], [0xaa, 0xbb, 0xaa, 0xbb, 0xaa, 0x18]);
  assert.equal(value.compressedLength, 8);
});

test('starts the file like the songs of Snowboard Kids 2', () => {
  // The start of an old SNG header with 24 tracks: 00000018 00000018 00000078. /slop
  const { value } = expectSuccess(decompress([0x0000, 0x2001, 0x0018, 0x7004, 0x0078]));
  assert.deepEqual([...value.bytes], [0, 0, 0, 0x18, 0, 0, 0, 0x18, 0, 0, 0, 0x78]);
});

test('ignores a last byte that is not a full word', () => {
  const { value } = expectSuccess(racdymLz.decompress(new Uint8Array([0x00, 0x11, 0x00])));
  assert.deepEqual([...value.bytes], [0x11]);
});

test('fails when a copy starts before the start of the output', () => {
  assert.equal(decompress([0x0011, 0x2002]).ok, false);
  assert.equal(decompress([0x0011, 0x2000]).ok, false);
});
