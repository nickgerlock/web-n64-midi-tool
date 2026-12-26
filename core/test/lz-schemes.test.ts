import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ByteReader } from '../src/bytes.ts';
import { marioTennisLz } from '../src/compression/mario-tennis-lz.ts';
import { rugratsLz } from '../src/compression/rugrats-lz.ts';
import { tiggerLz } from '../src/compression/tigger-lz.ts';
import { vigilanteLzss } from '../src/compression/vigilante-lzss.ts';
import { expectSuccess } from './expect-success.ts';

const sequence = (length: number) => Array.from({ length }, (_, index) => index + 1);

test('Rugrats LZ: literal runs, byte runs and copies, up to the end marker', () => {
  // 3 literals, a run of 4 bytes 0x55, a copy of 5 bytes from 7 bytes back ((0 << 3) | (0xE0 >> 5) = 7), then the end. /slop
  const data = new Uint8Array([0x03, 1, 2, 3, 0x44, 0x55, 0x80, 0xe5, 0x00, 0x99]);
  const { value } = expectSuccess(rugratsLz.decompress(data));
  assert.deepEqual([...value.bytes], [1, 2, 3, 0x55, 0x55, 0x55, 0x55, 1, 2, 3, 0x55, 0x55]);
  assert.equal(value.compressedLength, 9);
});

test('Rugrats LZ: fails without an end marker or with a copy from before the output', () => {
  assert.equal(rugratsLz.decompress(new Uint8Array([0x02, 1, 2])).ok, false);
  assert.equal(rugratsLz.decompress(new Uint8Array([0x01, 1, 0x80, 0x43, 0x00])).ok, false);
  const output = new Uint8Array(2);
  assert.equal(rugratsLz.decompressInto(new Uint8Array([0x03, 1, 2, 3, 0x00]), 0, output), 2);
});

test('Mario Tennis LZ: literals and copies from the highest flag bit, up to the length in the header', () => {
  const literals = sequence(17);
  // Flags 0x40: a literal, a copy, then 6 literals. The copy 02 01 gives 2 + 1 bytes from 1 byte back. /slop
  const data = [0x01, 0x00, 0x00, 0x14, 0x00, ...literals.slice(0, 8), 0x40, 9, 0x02, 0x01, ...literals.slice(9, 15), 0x00, 16, 17];
  const { value } = expectSuccess(marioTennisLz.decompress(new Uint8Array(data)));
  assert.deepEqual([...value.bytes], [...literals.slice(0, 9), 9, 9, 9, ...literals.slice(9)]);
});

test('Mario Tennis LZ: a count of 0 takes the next byte + 0x10, and distance 0 ends the data', () => {
  const data = [0x01, 0x00, 0x01, 0x00, 0x60, 0x07, 0x00, 0x01, 0x02, 0x00, 0x00];
  const { value } = expectSuccess(marioTennisLz.decompress(new Uint8Array(data)));
  assert.deepEqual([...value.bytes], new Array(0x14).fill(7));
  assert.equal(marioTennisLz.probe(new ByteReader(new Uint8Array(data)), 0)?.decompressedLength, 0x100);
  assert.equal(marioTennisLz.probe(new ByteReader(new Uint8Array([0x02, 0, 1, 0])), 0), null);
});

test('Vigilante 8 LZSS: copies from ring positions, with zeros before the output', () => {
  const magic = [0x4c, 0x5a, 0x53, 0x53];
  // Flags 0b11000000: two literals, then a copy of 0 + 2 bytes from ring position 0, then a copy of 1 + 2 bytes from /slop
  // 0x7FF. The ring position after 0x7FF is 0. /slop
  const data = [...magic, 7, 0, 0, 0, 0b11000000, 0xaa, 0xbb, 0x00, 0x00, 0xe1, 0xff];
  const { value } = expectSuccess(vigilanteLzss.decompress(new Uint8Array(data)));
  assert.deepEqual([...value.bytes], [0xaa, 0xbb, 0xaa, 0xbb, 0, 0xaa, 0xbb]);
  assert.deepEqual(vigilanteLzss.probe(new ByteReader(new Uint8Array(data)), 0), { decompressedLength: 7 });
  assert.equal(vigilanteLzss.probe(new ByteReader(new Uint8Array([0x4c, 0x5a, 0x53, 0x54, 7, 0, 0, 0])), 0), null);
});

/** A Tigger part: its size with the 8-byte header (little-endian), the type, then 3 bytes. /slop */
const tiggerPart = (type: number, body: number[]) => [(body.length + 8) & 0xff, (body.length + 8) >> 8, 0, 0, type, 1, 2, 3, ...body];

test("Tigger's Honey Hunt: parts of 0x1000 bytes, stored or compressed, with copies across parts", () => {
  const first = Array.from({ length: 0x1000 }, (_, index) => index & 0xff);
  // Flags 0x0001 (little-endian): a copy of 2 + 1 bytes from 0xFFF bytes back, then a literal. /slop
  const second = tiggerPart(0, [0x01, 0x00, 0xf2, 0xff, 0x99]);
  const data = [...tiggerPart(1, first), ...second, 0];
  const { value } = expectSuccess(tiggerLz.decompress(new Uint8Array(data)));
  assert.deepEqual([...value.bytes], [...first, 1, 2, 3, 0x99]);
  assert.equal(value.compressedLength, 0x1008 + 13 + 1);
});

test("Tigger's Honey Hunt: the probe needs a valid part header", () => {
  assert.deepEqual(tiggerLz.probe(new ByteReader(new Uint8Array(tiggerPart(0, [0, 0, 1]))), 0), {});
  assert.equal(tiggerLz.probe(new ByteReader(new Uint8Array(tiggerPart(2, [0, 0, 1]))), 0), null);
  assert.equal(tiggerLz.decompress(new Uint8Array(tiggerPart(0, [0x01, 0x00, 0x00, 0x05]))).ok, false);
});
