import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ByteReader } from '../src/bytes.ts';
import { titus } from '../src/compression/titus.ts';
import { expectSuccess } from './expect-success.ts';
import { titusCompress } from './titus-bytes.ts';

/** A header for `length` decompressed bytes, then the stream. /slop */
const withHeader = (length: number, stream: number[]) =>
  Uint8Array.from([0, 0, 0, 0, 0x9d, 0x89, 0x64, 0x6c, 0, 0, 0, 0, 0, 0, length >> 16, length & 0xff, (length >> 8) & 0xff, ...stream]);

test('copies literal bytes, and reads the next bit word immediately after the last bit of a word', () => {
  // The 16th bit of the first word is a literal. The next word comes after that bit, before the 16th literal byte. /slop
  const literals = Array.from({ length: 17 }, (_, index) => index + 1);
  const data = withHeader(17, [0xff, 0xff, ...literals.slice(0, 15), 0x01, 0x00, ...literals.slice(15)]);
  const { value } = expectSuccess(titus.decompress(data));
  assert.deepEqual([...value.bytes], literals);
  assert.equal(value.compressedLength, data.length);
});

test('copies 2 bytes from up to 0x100 bytes back', () => {
  // Bits 1 1 (two literals), 0 0 (copy 2), then 0 (high -1). The byte 0xFE gives the distance 0x100 - 0xFE = 2. /slop
  const { value } = expectSuccess(titus.decompress(withHeader(4, [0b00011, 0x00, 0xaa, 0xbb, 0xfe])));
  assert.deepEqual([...value.bytes], [0xaa, 0xbb, 0xaa, 0xbb]);
});

test('copies 3 or more bytes, with overlap', () => {
  // Bits 1 (literal), 0 1 (long copy), 1 (F), 1 (end of high code: high -1), 0 0 0 0 1 1 (count 7 + 1 = 8). /slop
  const { value } = expectSuccess(titus.decompress(withHeader(9, [0b10000011101, 0b0, 0x07, 0xff])));
  assert.deepEqual([...value.bytes], new Array<number>(9).fill(7));
});

test('gives the bytes back from compressed data with all kinds of copies', () => {
  const input = Array.from({ length: 12000 }, (_, index) => (index % 700 < 350 ? index % 13 : (index * 7919) % 251));
  const { value } = expectSuccess(titus.decompress(titusCompress(input)));
  assert.deepEqual([...value.bytes], input);
});

test('fails when a copy starts before the output, and when the data stops early', () => {
  assert.equal(titus.decompress(withHeader(2, [0b00, 0x00, 0xfe])).ok, false);
  assert.equal(titus.decompress(withHeader(3, [0xff, 0xff, 1, 2])).ok, false);
  assert.equal(titus.decompress(Uint8Array.of(1, 2, 3)).ok, false);
});

test('recognizes the header and gives the decompressed length', () => {
  const data = new ByteReader(Uint8Array.from([0, 0, ...titusCompress([1, 2, 3, 1, 2, 3])]));
  assert.deepEqual(titus.probe(data, 2), { decompressedLength: 6 });
  assert.equal(titus.probe(data, 0), null);
});
