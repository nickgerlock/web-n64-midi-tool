import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ByteReader } from '../src/bytes.ts';
import { decompressKonamiLzStart, konamiLz } from '../src/compression/konami-lz.ts';
import { expectSuccess } from './expect-success.ts';

/** Makes a Konami LZ file from its commands. The header gives the length of the file. /slop */
function konamiLzData(commands: number[]): number[] {
  const length = commands.length + 4;
  return [length >>> 24, (length >> 16) & 0xff, (length >> 8) & 0xff, length & 0xff, ...commands];
}

test('reads literal, repeat, zero and copy commands', () => {
  // 2 literals, 3 times 0x07, 2 zeros, (0xFF 0x01) 3 zeros, then a copy of 3 bytes from 7 bytes back. /slop
  const data = konamiLzData([0x82, 0xaa, 0xbb, 0xa1, 0x07, 0xe0, 0xff, 0x01, 0x04, 0x07]);
  const { value } = expectSuccess(konamiLz.decompress(new Uint8Array(data)));
  assert.deepEqual([...value.bytes], [0xaa, 0xbb, 7, 7, 7, 0, 0, 0, 0, 0, 7, 7, 0]);
  assert.equal(value.compressedLength, data.length);
});

test('copies byte by byte when the copy overlaps its output', () => {
  const { value } = expectSuccess(konamiLz.decompress(new Uint8Array(konamiLzData([0x81, 0x05, 0x08, 0x01]))));
  assert.deepEqual([...value.bytes], new Array<number>(5).fill(5));
});

test('fails when a copy starts before the start of the output', () => {
  assert.equal(konamiLz.decompress(new Uint8Array(konamiLzData([0x81, 0x05, 0x00, 0x02]))).ok, false);
});

test('fails when the header gives more bytes than the data has', () => {
  const data = konamiLzData([0x81, 0x05]);
  assert.equal(konamiLz.decompress(new Uint8Array(data.slice(0, -1))).ok, false);
});

test('recognizes a header with a valid length and a first command that does not copy', () => {
  const data = new ByteReader(new Uint8Array([0, 0, 0, 0, ...konamiLzData([0x81, 0x05, 0x08, 0x01])]));
  assert.deepEqual(konamiLz.probe(data, 4), {});
  assert.equal(konamiLz.probe(data, 0), null);
  assert.equal(konamiLz.probe(new ByteReader(new Uint8Array(konamiLzData([0x08, 0x01, 0x81, 0x05]))), 0), null);
});

test('decompresses only the start of the data when asked', () => {
  const data = new Uint8Array(konamiLzData([0x82, 1, 2, 0x82, 3, 4, 0x82, 5, 6]));
  assert.deepEqual([...(decompressKonamiLzStart(data, 3) ?? [])], [1, 2, 3, 4]);
});
