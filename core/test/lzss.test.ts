import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lzss, lzssZeroFill } from '../src/compression/lzss.ts';
import { expectSuccess } from './expect-success.ts';

test('copies literal bytes and earlier output from its ring position', () => {
  // Flags 0b011: two literals (at ring positions 0xFEE and 0xFEF), then a copy of 0 + 3 bytes from 0xFEE. /slop
  const { value } = expectSuccess(lzss.decompress(new Uint8Array([0b011, 0xaa, 0xbb, 0xee, 0xf0])));
  assert.deepEqual([...value.bytes], [0xaa, 0xbb, 0xaa, 0xbb, 0xaa]);
  assert.equal(value.compressedLength, 5);
});

test('fills the ring before the output with spaces or zeros', () => {
  // A copy of 3 bytes from ring position 0x000. /slop
  const data = new Uint8Array([0b0, 0x00, 0x00]);
  assert.deepEqual([...expectSuccess(lzss.decompress(data)).value.bytes], [0x20, 0x20, 0x20]);
  assert.deepEqual([...expectSuccess(lzssZeroFill.decompress(data)).value.bytes], [0, 0, 0]);
});

test('reads 0 from the ring positions after 0xFEE before the output', () => {
  const { value } = expectSuccess(lzss.decompress(new Uint8Array([0b0, 0xff, 0xf0])));
  assert.deepEqual([...value.bytes], [0, 0x20, 0x20]);
});

test('stops at an incomplete copy at the end of the data', () => {
  const { value } = expectSuccess(lzss.decompress(new Uint8Array([0b01, 0x42, 0x00])));
  assert.deepEqual([...value.bytes], [0x42]);
});

test('decompressInto stops when the output is full, and can start inside the data', () => {
  const data = new Uint8Array([0x99, 0b011, 0xaa, 0xbb, 0xee, 0xf0]);
  const output = new Uint8Array(4);
  assert.equal(lzss.decompressInto!(data, 1, output), 4);
  assert.deepEqual([...output], [0xaa, 0xbb, 0xaa, 0xbb]);
});
