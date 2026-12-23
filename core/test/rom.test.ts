import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadRom, type RomHeader } from '../src/rom.ts';

function makeZ64(): Uint8Array {
  const bytes = new Uint8Array(0x80);
  const view = new DataView(bytes.buffer);
  view.setUint32(0x00, 0x80371240);
  view.setUint32(0x08, 0x80246000);
  view.setUint32(0x10, 0x635a2bff);
  view.setUint32(0x14, 0x8b022326);
  bytes.set(new TextEncoder().encode('SUPER MARIO 64      '), 0x20);
  bytes.set(new TextEncoder().encode('NSME'), 0x3b);
  bytes[0x3f] = 0;
  bytes[0x40] = 0xab;
  bytes[0x41] = 0xcd;
  return bytes;
}

function swapGroups(bytes: Uint8Array, size: number): Uint8Array {
  const out = new Uint8Array(bytes.length);
  for (let group = 0; group < bytes.length; group += size) {
    for (let i = 0; i < size; i++) out[group + i] = bytes[group + size - 1 - i]!;
  }
  return out;
}

const expectedHeader = {
  title: 'SUPER MARIO 64',
  gameCode: 'NSME',
  region: 'E',
  version: 0,
  crc1: 0x635a2bff,
  crc2: 0x8b022326,
  entryPoint: 0x80246000,
} as const satisfies RomHeader;

test('reads the header of a z64 ROM', () => {
  const rom = loadRom(makeZ64());
  assert.equal(rom.originalOrder, 'z64');
  assert.deepEqual(rom.header, expectedHeader);
});

test('uses a z64 file without a copy', () => {
  const file = makeZ64();
  assert.equal(loadRom(file).bytes, file);
});

test('changes a v64 ROM to big-endian order', () => {
  const z64 = makeZ64();
  const rom = loadRom(swapGroups(z64, 2));
  assert.equal(rom.originalOrder, 'v64');
  assert.deepEqual(rom.header, expectedHeader);
  assert.deepEqual(rom.bytes, z64);
});

test('changes an n64 ROM to big-endian order', () => {
  const z64 = makeZ64();
  const rom = loadRom(swapGroups(z64, 4));
  assert.equal(rom.originalOrder, 'n64');
  assert.deepEqual(rom.header, expectedHeader);
  assert.deepEqual(rom.bytes, z64);
});

test('does not change the file it is given', () => {
  const file = swapGroups(makeZ64(), 2);
  const before = file.slice();
  loadRom(file);
  assert.deepEqual(file, before);
});

test('the reader reads the big-endian bytes', () => {
  const rom = loadRom(swapGroups(makeZ64(), 4));
  assert.equal(rom.reader.u16(0x40), 0xabcd);
});

test('decodes half-width katakana in the title', () => {
  const file = makeZ64();
  file.fill(0x20, 0x20, 0x34);
  file.set([0xb1, 0xb2, 0xb3], 0x20);
  assert.equal(loadRom(file).header.title, 'ｱｲｳ');
});

test('refuses a file that is too short for a header', () => {
  assert.throws(() => loadRom(new Uint8Array(0x3f)), /not an N64 ROM: it has only 63 bytes/);
});

test('refuses a file with an unknown start', () => {
  const file = makeZ64();
  file.set([0x12, 0x34, 0x56, 0x78], 0);
  assert.throws(() => loadRom(file), /it starts with 12 34 56 78/);
});

test('refuses a byte-swapped file whose length does not fit its byte order', () => {
  const odd = new Uint8Array(0x41);
  odd.set(swapGroups(makeZ64(), 2).subarray(0, 0x40));
  assert.throws(() => loadRom(odd), /v64 ROM has 0x41 bytes, which is not a multiple of 2/);
});
