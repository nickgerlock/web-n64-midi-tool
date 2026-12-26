import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ByteReader } from '../src/bytes.ts';
import { fla2 } from '../src/compression/fla2.ts';
import { expectSuccess } from './expect-success.ts';

const header = (length: number) => [0x46, 0x4c, 0x41, 0x32, length & 0xff, (length >> 8) & 0xff, (length >> 16) & 0xff, length >>> 24];
const decompress = (data: number[]) => fla2.decompress(new Uint8Array(data));

test('copies literal bytes and earlier output', () => {
  // Flags 0b00100000: two literals, then a copy of 0x1 + 2 = 3 bytes from 0x002 bytes back. /slop
  const { value } = expectSuccess(decompress([...header(5), 0b00100000, 0xaa, 0xbb, 0x01, 0x02]));
  assert.deepEqual([...value.bytes], [0xaa, 0xbb, 0xaa, 0xbb, 0xaa]);
});

test('reads 0 before the start of the output', () => {
  const { value } = expectSuccess(decompress([...header(4), 0b01000000, 0x11, 0x02, 0x05]));
  assert.deepEqual([...value.bytes], [0x11, 0x00, 0x00, 0x00]);
});

test('stops at an end marker before the decompressed length', () => {
  const { value } = expectSuccess(decompress([...header(100), 0b01000000, 0x11, 0x00]));
  assert.deepEqual([...value.bytes], [0x11]);
  assert.equal(value.compressedLength, 11);
});

test('fails when the data stops before its end', () => {
  assert.equal(decompress([...header(10), 0x00, 1, 2]).ok, false);
});

test('recognizes an FLA2 header and gives the decompressed length', () => {
  const data = new ByteReader(new Uint8Array([0, 0, 0, 0, ...header(0x1234), 0]));
  assert.deepEqual(fla2.probe(data, 4), { decompressedLength: 0x1234 });
  assert.equal(fla2.probe(data, 0), null);
});
