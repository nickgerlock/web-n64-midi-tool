import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ByteReader } from '../src/bytes.ts';
import { rnc } from '../src/compression/rnc.ts';
import { expectSuccess } from './expect-success.ts';
import { rncMethod1, rncMethod2 } from './rnc-bytes.ts';

/** A complete Huffman code for 16 symbols: 4 bits each. /slop */
const EQUAL_LENGTHS = new Array<number>(16).fill(4);
/** A complete Huffman code for 16 symbols with different lengths (1, 2, 3, ... 15, 15). /slop */
const MIXED_LENGTHS = [...Array.from({ length: 15 }, (_, index) => index + 1), 15];

test('method 1: copies literal runs and earlier output', () => {
  const data = rncMethod1([
    {
      codeLengths: EQUAL_LENGTHS,
      pairs: [
        { literals: [1, 2, 3], distance: 3, length: 6 },
        { literals: [9], distance: 0, length: 0 },
      ],
    },
  ]);
  const { value } = expectSuccess(rnc.decompress(new Uint8Array(data)));
  assert.deepEqual([...value.bytes], [1, 2, 3, 1, 2, 3, 1, 2, 3, 9]);
  assert.equal(value.compressedLength, data.length);
});

test('method 1: reads codes of different lengths and keeps the tables of the previous chunk', () => {
  const literals = Array.from({ length: 300 }, (_, index) => index & 0xff);
  const data = rncMethod1([
    { codeLengths: MIXED_LENGTHS, pairs: [{ literals, distance: 300, length: 1000 }, { literals: [], distance: 0, length: 0 }] },
    { codeLengths: [], pairs: [{ literals: [7], distance: 1, length: 2 }, { literals: [8], distance: 0, length: 0 }] },
  ]);
  const { value } = expectSuccess(rnc.decompress(new Uint8Array(data)));
  assert.equal(value.bytes.length, 1304);
  // The copy repeats the 300 literals, so output byte 1290 is literal 1290 % 300 = 90. /slop
  assert.deepEqual([...value.bytes.subarray(1290)], [...literals.slice(90, 100), 7, 7, 7, 8]);
});

test('method 2: copies literals, copies of each length kind, and runs of literals', () => {
  const run = Array.from({ length: 16 }, (_, index) => 0x40 + index);
  const data = rncMethod2([
    { literals: [1, 2, 3, 4] },
    { distance: 4, length: 2 },
    { distance: 2, length: 3 },
    { distance: 1, length: 7 },
    { literals: run },
    { distance: 16, length: 20 },
  ]);
  const { value } = expectSuccess(rnc.decompress(new Uint8Array(data)));
  assert.deepEqual([...value.bytes], [1, 2, 3, 4, 1, 2, 1, 2, 1, ...new Array<number>(7).fill(1), ...run, ...run, ...run.slice(0, 4)]);
});

test('method 2: reads distances with high bits', () => {
  const literals = Array.from({ length: 4000 }, (_, index) => (index * 7) & 0xff);
  const items = [{ literals }, { distance: 300, length: 4 }, { distance: 1000, length: 5 }, { distance: 4000, length: 9 }];
  const { value } = expectSuccess(rnc.decompress(new Uint8Array(rncMethod2(items))));
  const expected = [...literals];
  for (const { distance, length } of items.slice(1) as { distance: number; length: number }[]) {
    for (let index = 0; index < length; index++) expected.push(expected[expected.length - distance]!);
  }
  assert.deepEqual([...value.bytes], expected);
});

test('fails when the data gives fewer bytes than the header', () => {
  const data = rncMethod2([{ literals: [1, 2, 3] }]);
  data[7] = 4;
  assert.equal(rnc.decompress(new Uint8Array(data)).ok, false);
});

test('recognizes an RNC header of method 1 or 2 and gives the decompressed length', () => {
  const data = rncMethod2([{ literals: [1, 2, 3] }]);
  assert.deepEqual(rnc.probe(new ByteReader(new Uint8Array(data)), 0), { decompressedLength: 3 });
  data[3] = 3;
  assert.equal(rnc.probe(new ByteReader(new Uint8Array(data)), 0), null);
});
