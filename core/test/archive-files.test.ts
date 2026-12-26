import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { findSongs } from '../src/decode.ts';
import { loadRom } from '../src/rom.ts';
import { sng } from '../src/sequence-formats/sng.ts';
import { archiveFiles } from '../src/song-finders/archive-files.ts';
import { infogramesArchiveFiles } from '../src/song-finders/infogrames-archives.ts';
import { wadLumpPositions } from '../src/song-finders/wad-lumps.ts';
import { zipArchiveFiles } from '../src/song-finders/zip-archives.ts';
import { expectSuccess } from './expect-success.ts';
import { oldSng } from './sng-bytes.ts';

const song = oldSng({ tracks: [[0x30, 0x64, 0x10, 0x80]] });
const compressed = deflateRawSync(song);
const u32 = (value: number) => [value >>> 24, (value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
const littleU16 = (value: number) => [value & 0xff, value >> 8];
const littleU32 = (value: number) => [...littleU16(value & 0xffff), ...littleU16(value >>> 16)];

function romWith(at: number, data: number[]) {
  const bytes = new Uint8Array(0x2000);
  bytes.set([0x80, 0x37, 0x12, 0x40]);
  bytes.set(data, at);
  return loadRom(bytes);
}

test('reads a Burp archive, with stored and DEFLATE files, and finds the songs in them', () => {
  // Header, 2 entries of 20 bytes, then the files at 0x30 and 0x30 + the compressed length. /slop
  const second = 0x30 + compressed.length;
  const archive = [
    ...[0x42, 0x75, 0x72, 0x70], ...u32(2),
    ...u32(song.length), ...u32(compressed.length), ...u32(0), ...u32(0x30), ...u32(0x04000000),
    ...u32(song.length), ...u32(song.length), ...u32(0), ...u32(second), ...u32(0),
  ];
  const data = [...archive, ...new Array(0x30 - archive.length).fill(0), ...compressed, ...song];
  const rom = romWith(0x1000, data);
  assert.deepEqual(
    [...infogramesArchiveFiles(rom)],
    [
      { start: 0x1030, length: compressed.length, decompressedLength: song.length, method: 'deflate' },
      { start: 0x1000 + second, length: song.length, decompressedLength: song.length, method: 'stored' },
    ],
  );
  const songs = expectSuccess(findSongs(rom, { format: sng, finder: archiveFiles('Infogrames archive', infogramesArchiveFiles) })).value;
  assert.deepEqual(
    songs.map((found) => found.sequences[0]!.container!.description),
    ['the Infogrames archive file at 0x1030', `the Infogrames archive file at 0x${(0x1000 + second).toString(16).toUpperCase()}`],
  );
});

test('skips the empty entries of a Hic! archive, and refuses a table with a bad method', () => {
  const header = [0x48, 0x69, 0x63, 0x21, ...u32(0xffffffff), ...u32(2)];
  const empty = new Array(24).fill(0);
  const entry = (method: number) => [...u32(0x1234), ...u32(song.length), ...u32(compressed.length), ...u32(0), ...u32(0x40), ...u32(method)];
  const files = (method: number) => [...infogramesArchiveFiles(romWith(0x800, [...header, ...empty, ...entry(method), ...new Array(4).fill(0), ...compressed]))];
  assert.deepEqual(files(0x04000000), [{ start: 0x840, length: compressed.length, decompressedLength: song.length, method: 'deflate' }]);
  assert.deepEqual(files(7), []);
});

test('reads the local headers of a zip archive', () => {
  const name = [0x61, 0x2e, 0x62, 0x69, 0x6e];
  const header = [0x50, 0x4b, 0x03, 0x04, ...littleU16(20), ...littleU16(0), ...littleU16(8), ...littleU32(0), ...littleU32(0)];
  const local = [...header, ...littleU32(compressed.length), ...littleU32(song.length), ...littleU16(name.length), ...littleU16(0), ...name];
  const rom = romWith(0x400, [...local, ...compressed]);
  assert.deepEqual([...zipArchiveFiles(rom)], [{ start: 0x400 + 30 + name.length, length: compressed.length, decompressedLength: song.length, method: 'deflate' }]);
  const songs = expectSuccess(findSongs(rom, { format: sng, finder: archiveFiles('zip', zipArchiveFiles) })).value;
  assert.equal(songs.length, 1);
});

test('gives the positions of the lumps of a WAD file', () => {
  // 2 lumps at 0x10 and 0x20 from the WAD, then the directory at 0x30. A lump of size 0 is a marker. /slop
  const wad = [0x49, 0x57, 0x41, 0x44, ...u32(3), ...u32(0x30), ...new Array(0x24).fill(0)];
  const entry = (offset: number, size: number) => [...u32(offset), ...u32(size), ...new Array(8).fill(0x41)];
  const rom = romWith(0x1000, [...wad, ...entry(0x20, 4), ...entry(0x10, 4), ...entry(0, 0)]);
  assert.deepEqual([...wadLumpPositions(rom)], [0x1010, 0x1020]);
});

test('ignores a WAD whose directory is not in the ROM', () => {
  const rom = romWith(0x1000, [0x49, 0x57, 0x41, 0x44, ...u32(3), ...u32(0x100000)]);
  assert.deepEqual([...wadLumpPositions(rom)], []);
});
