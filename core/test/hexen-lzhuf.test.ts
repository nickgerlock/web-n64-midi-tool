import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ByteReader } from '../src/bytes.ts';
import { HuffmanTree, ROOT, T, hexenLzhuf } from '../src/compression/hexen-lzhuf.ts';
import { expectSuccess } from './expect-success.ts';

type Item = number | { copy: number; distance: number };

/**
 * Encodes items with the Hexen LZHUF code: bytes, and copies of 3 bytes or more from up to 63 bytes back. /slop
 * The bits go into each byte from the lowest bit. /slop
 */
function encode(length: number, items: Item[]): Uint8Array {
  const bits: number[] = [];
  const put = (value: number, count: number) => {
    for (let index = 0; index < count; index++) bits.push((value >> index) & 1);
  };
  const tree = new HuffmanTree();
  const putSymbol = (symbol: number) => {
    const path: number[] = [];
    for (let node = tree.parent[symbol + T]!; node !== ROOT; node = tree.parent[node]!) path.unshift(node & 1);
    for (const bit of path) put(bit, 1);
    tree.update(symbol);
  };
  for (const item of items) {
    if (typeof item === 'number') {
      putSymbol(item);
      continue;
    }
    putSymbol(item.copy + 253);
    // Codes 0 to 31 have 3 bits: 8 bits, then 1 more bit. The distance is ((code << 1) | bit) & 0x3F. /slop
    const position = item.distance - 1;
    put(position >> 1, 8);
    put(position & 1, 1);
  }
  const bytes = [length >>> 24, (length >> 16) & 0xff, (length >> 8) & 0xff, length & 0xff];
  for (let at = 0; at < bits.length; at += 8) bytes.push(bits.slice(at, at + 8).reduce((byte, bit, index) => byte | (bit << index), 0));
  return Uint8Array.from(bytes);
}

const text = [...'the music of the game is in lumps'].map((character) => character.charCodeAt(0));

test('decodes bytes that the adaptive Huffman code gives', () => {
  const { value } = expectSuccess(hexenLzhuf.decompress(encode(text.length, text)));
  assert.deepEqual([...value.bytes], text);
});

test('copies earlier output, also where the copy and its source overlap', () => {
  const data = encode(9, [0x10, 0x20, { copy: 7, distance: 2 }]);
  const { value } = expectSuccess(hexenLzhuf.decompress(data));
  assert.deepEqual([...value.bytes], [0x10, 0x20, 0x10, 0x20, 0x10, 0x20, 0x10, 0x20, 0x10]);
});

test('gives spaces for a copy from before the start of the output', () => {
  const { value } = expectSuccess(hexenLzhuf.decompress(encode(4, [0x41, { copy: 3, distance: 3 }])));
  assert.deepEqual([...value.bytes], [0x41, 0x20, 0x20, 0x41]);
});

test('decompressInto stops when the output is full', () => {
  const output = new Uint8Array(5);
  assert.equal(hexenLzhuf.decompressInto(encode(text.length, text), 0, output), 5);
  assert.deepEqual([...output], text.slice(0, 5));
});

test('fails when the data stops before the output has its length', () => {
  const data = encode(text.length, text);
  assert.equal(hexenLzhuf.decompress(data.subarray(0, 8)).ok, false);
});

test('the probe accepts only lengths that a file can have', () => {
  assert.deepEqual(hexenLzhuf.probe(new ByteReader(Uint8Array.from([0, 0, 0x10, 0])), 0), { decompressedLength: 0x1000 });
  assert.equal(hexenLzhuf.probe(new ByteReader(Uint8Array.from([0, 0, 0, 0])), 0), null);
  assert.equal(hexenLzhuf.probe(new ByteReader(Uint8Array.from([0x10, 0, 0, 0])), 0), null);
});
