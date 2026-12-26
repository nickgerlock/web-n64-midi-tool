import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crc32 as nodeCrc32, gzipSync } from 'node:zlib';
import { ByteReader } from '../src/bytes.ts';
import { crc32, gzip } from '../src/compression/gzip.ts';
import { expectSuccess } from './expect-success.ts';

const text = new TextEncoder().encode('Donkey Kong 64 keeps its music in gzip members. '.repeat(40));

test('decompresses a gzip member, and gives the length with the trailer', () => {
  const member = new Uint8Array(gzipSync(text));
  const withMore = new Uint8Array([...member, 0x1f, 0x8b, 0x08, 0x00]);
  const { value } = expectSuccess(gzip.decompress(withMore));
  assert.deepEqual(value.bytes, text);
  assert.equal(value.compressedLength, member.length);
});

test('skips the optional header fields', () => {
  const deflated = new Uint8Array(gzipSync(text)).subarray(10);
  // Flags: extra field (2 bytes), name, comment and header CRC. /slop
  const header = [0x1f, 0x8b, 0x08, 0x04 | 0x08 | 0x10 | 0x02, 0, 0, 0, 0, 0, 3, 2, 0, 0xaa, 0xbb, 0x61, 0x00, 0x62, 0x00, 0x12, 0x34];
  const { value } = expectSuccess(gzip.decompress(new Uint8Array([...header, ...deflated])));
  assert.deepEqual(value.bytes, text);
});

test('fails when the CRC or the length in the trailer is not correct', () => {
  const member = new Uint8Array(gzipSync(text));
  const badCrc = member.slice();
  badCrc[member.length - 8]! ^= 1;
  assert.match((gzip.decompress(badCrc) as { error: string }).error, /CRC-32/);
  const badLength = member.slice();
  badLength[member.length - 4]! ^= 1;
  assert.match((gzip.decompress(badLength) as { error: string }).error, /length/);
  assert.equal(gzip.decompress(member.subarray(0, member.length - 2)).ok, false);
});

test('recognizes a gzip header', () => {
  const member = new Uint8Array(gzipSync(text));
  const data = new ByteReader(new Uint8Array([0, 0, ...member]));
  assert.deepEqual(gzip.probe(data, 2), {});
  assert.equal(gzip.probe(data, 0), null);
  const reserved = member.slice();
  reserved[3] = 0x20;
  assert.equal(gzip.probe(new ByteReader(reserved), 0), null);
});

test('crc32 gives the same values as zlib', () => {
  for (const bytes of [new Uint8Array(0), Uint8Array.of(0), text]) assert.equal(crc32(bytes), nodeCrc32(bytes));
});
