import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ByteReader } from '../src/bytes.ts';
import { williamsLzss } from '../src/compression/williams-lzss.ts';
import { expectSuccess } from './expect-success.ts';
import { williamsLzssCompress } from './williams-lzss-bytes.ts';

const decompress = (data: number[]) => williamsLzss.decompress(Uint8Array.from(data));

test('copies literals, then copies from the window, and stops at the end marker', () => {
  // Flags 0b0011: two literals, then a copy of 0 + 2 bytes from window position 1 (the first output byte), then the end. /slop
  const { value } = expectSuccess(decompress([0b0011, 0xaa, 0xbb, 0x00, 0x01, 0x00, 0x00, 0xcc]));
  assert.deepEqual([...value.bytes], [0xaa, 0xbb, 0xaa, 0xbb]);
  assert.equal(value.compressedLength, 7);
});

test('copies 0 bytes from the window positions that have no output yet', () => {
  const { value } = expectSuccess(decompress([0b0, 0x13, 0x00]));
  assert.deepEqual([...value.bytes], [0, 0, 0, 0, 0]);
});

test('gives the bytes back from compressed data with copies that overlap and wrap around the window', () => {
  const input = Array.from({ length: 20000 }, (_, index) => (index % 900 < 450 ? index % 11 : (index * 7919) % 253));
  const { value } = expectSuccess(williamsLzss.decompress(williamsLzssCompress(input)));
  assert.deepEqual([...value.bytes], input);
});

test('fails when the data stops inside a copy', () => {
  assert.equal(decompress([0b0, 0x13]).ok, false);
});

test('probe needs an end marker, and gives the decompressed length', () => {
  const data = new ByteReader(Uint8Array.from([0xff, ...williamsLzssCompress([1, 2, 3, 1, 2, 3])]));
  assert.deepEqual(williamsLzss.probe(data, 1), { decompressedLength: 6 });
  assert.equal(williamsLzss.probe(new ByteReader(Uint8Array.of(0xff, 1, 2, 3)), 0), null);
});
