import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { ByteReader } from '../src/bytes.ts';
import { banjoTooieRareZip, rareZip } from '../src/compression/rare-zip.ts';
import { expectSuccess } from './expect-success.ts';

const content = new TextEncoder().encode('Rare zip is raw DEFLATE after a short header. '.repeat(30));
const deflated = [...deflateRawSync(content)];
const u32 = (value: number) => [value >>> 24, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];

const goldenEye = [0x11, 0x72, ...deflated];
const banjoKazooie = [0x11, 0x72, ...u32(content.length), ...deflated];
const perfectDark = [0x11, 0x73, (content.length >> 16) & 0xff, (content.length >> 8) & 0xff, content.length & 0xff, ...deflated];
const banjoTooie = [(Math.ceil(content.length / 16) >> 8) & 0xff, Math.ceil(content.length / 16) & 0xff, ...deflated];

test('decompresses the headers of GoldenEye 007, Banjo-Kazooie and Perfect Dark', () => {
  for (const data of [goldenEye, banjoKazooie, perfectDark]) {
    const { value } = expectSuccess(rareZip.decompress(Uint8Array.from([...data, 0xaa, 0xaa])));
    assert.deepEqual(value.bytes, content);
    assert.equal(value.compressedLength, data.length);
  }
});

test('decompresses the header of Banjo-Tooie', () => {
  const { value } = expectSuccess(banjoTooieRareZip.decompress(Uint8Array.from([...banjoTooie, 0xaa])));
  assert.deepEqual(value.bytes, content);
  assert.equal(value.compressedLength, banjoTooie.length);
});

test('fails when the length in the header does not agree with the data', () => {
  const wrongLength = [0x11, 0x72, ...u32(content.length + 1), ...deflated];
  assert.equal(rareZip.decompress(Uint8Array.from(wrongLength)).ok, false);
  const wrongUnits = [0, Math.ceil(content.length / 16) + 1, ...deflated];
  assert.equal(banjoTooieRareZip.decompress(Uint8Array.from(wrongUnits)).ok, false);
});

test('the probes give the decompressed length if the header has it', () => {
  const probe = (data: number[]) => rareZip.probe(new ByteReader(Uint8Array.from(data)), 0);
  assert.deepEqual(probe(goldenEye), {});
  assert.deepEqual(probe(banjoKazooie), { decompressedLength: content.length });
  assert.deepEqual(probe(perfectDark), { decompressedLength: content.length });
  assert.equal(probe([0x11, 0x74, ...deflated]), null);
  assert.equal(probe([0x11, 0x72, 0x07, 0, 0]), null);
  assert.deepEqual(banjoTooieRareZip.probe(new ByteReader(Uint8Array.from(banjoTooie)), 0), {});
  assert.equal(banjoTooieRareZip.probe(new ByteReader(Uint8Array.from([0, 0, ...deflated])), 0), null);
});
