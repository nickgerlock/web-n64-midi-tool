import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { decodeSong, findSongs } from '../src/decode.ts';
import type { CompressionScheme } from '../src/compression/compression-scheme.ts';
import { rareZip } from '../src/compression/rare-zip.ts';
import { success } from '../src/result.ts';
import { loadRom } from '../src/rom.ts';
import { compactMidi } from '../src/sequence-formats/compact-midi.ts';
import { isSngStart, SNG_START_LENGTH, sng } from '../src/sequence-formats/sng.ts';
import type { SequenceFormat } from '../src/sequence-formats/sequence-format.ts';
import { compressedFiles, wholeFile } from '../src/song-finders/compressed-files.ts';
import { scan } from '../src/song-finders/scan.ts';
import { END, sequenceBytes } from './compact-midi-bytes.ts';
import { expectSuccess } from './expect-success.ts';
import { oldSng } from './sng-bytes.ts';

const sequence = sequenceBytes([[0x00, 0x90, 0x3c, 0x64, 0x10, ...END]]);
const rareFile = (data: Uint8Array) => Uint8Array.from([0x11, 0x72, ...deflateRawSync(data)]);

/** A ROM with a compressed sequence at 0x400 and a compressed file that is not music at 0x800. /slop */
function makeRom() {
  const bytes = new Uint8Array(0x1000);
  bytes.set([0x80, 0x37, 0x12, 0x40]);
  bytes.set(rareFile(sequence), 0x400);
  bytes.set(rareFile(new TextEncoder().encode('not music '.repeat(20))), 0x800);
  return loadRom(bytes);
}

test('the finder finds sequences in compressed files and gives the file as their container', () => {
  const songs = expectSuccess(findSongs(makeRom(), { format: compactMidi, finder: compressedFiles(rareZip, { alignment: 2 }) })).value;
  assert.equal(songs.length, 1);
  const [found] = songs[0]!.sequences;
  assert.equal(songs[0]!.name, 'Song at 0x400');
  assert.equal(found!.offset, 0);
  assert.equal(found!.container!.description, 'the rare-zip file at 0x400');
  assert.deepEqual(found!.container!.bytes, sequence);
});

test('with signatures, the probe runs only at the aligned positions of a signature', () => {
  const probed: number[] = [];
  const signed: CompressionScheme = {
    id: 'signed',
    signatures: [{ bytes: [0x53, 0x47], offset: 2 }],
    probe(data, at) {
      probed.push(at);
      return data.u8(at + 2) === 0x53 && data.u8(at + 3) === 0x47 ? {} : null;
    },
    decompress: (data) => success({ bytes: data.slice(4, 4 + sequence.length), compressedLength: 4 + sequence.length }),
  };
  const bytes = new Uint8Array(0x1000);
  bytes.set([0x80, 0x37, 0x12, 0x40]);
  bytes.set([0x00, 0x00, 0x53, 0x47, ...sequence], 0x400);
  // A signature at an odd position, which the alignment of 2 does not allow. /slop
  bytes.set([0x53, 0x47], 0x803);
  const songs = expectSuccess(findSongs(loadRom(bytes), { format: compactMidi, finder: compressedFiles(signed, { alignment: 2 }) })).value;
  assert.deepEqual(songs.map((song) => song.name), ['Song at 0x400']);
  assert.deepEqual(probed, [0x400]);
});

test('decodeSong reads the sequence from its container', () => {
  const rom = makeRom();
  const [song] = expectSuccess(findSongs(rom, { format: compactMidi, finder: compressedFiles(rareZip, { alignment: 2 }) })).value;
  const { value } = expectSuccess(decodeSong(rom, song!, compactMidi));
  assert.deepEqual(value.sequences[0]!.tracks[0]!.events, [{ type: 'note', tick: 0, length: 16, key: 60, velocity: 100 }]);
});

test('an inner finder can find more than one song in a file', () => {
  const file = new Uint8Array(0x200);
  file.set(sequence, 0);
  file.set(sequence, 0x100);
  const bytes = new Uint8Array(0x1000);
  bytes.set([0x80, 0x37, 0x12, 0x40]);
  bytes.set(rareFile(file), 0x400);
  const songs = expectSuccess(findSongs(loadRom(bytes), { format: compactMidi, finder: compressedFiles(rareZip, { alignment: 2, inner: scan() }) })).value;
  assert.deepEqual(
    songs.map((song) => [song.name, song.sequences[0]!.offset]),
    [
      ['Song at 0x0 in the rare-zip file at 0x400', 0],
      ['Song at 0x100 in the rare-zip file at 0x400', 0x100],
    ],
  );
});

test('a scheme without a probe and a format without a probe cannot be used', () => {
  const noProbe: CompressionScheme = { id: 'test', decompress: () => assert.fail('not used') };
  assert.throws(() => compressedFiles(noProbe), /has no probe/);
  const format: SequenceFormat = { id: 'test', parse: () => assert.fail('not used') };
  assert.throws(() => wholeFile().find(makeRom(), format), /has no probe/);
});

/** A test scheme: "ST", a u16 length, then the bytes. It counts the calls of decompressInto. /slop */
function storedScheme() {
  const calls = { count: 0 };
  const scheme: CompressionScheme = {
    id: 'stored',
    decompress: () => {
      throw new Error('not used');
    },
    decompressInto(data, at, output) {
      calls.count++;
      if (data[at] !== 0x53 || data[at + 1] !== 0x54) return 0;
      const length = Math.min((data[at + 2]! << 8) | data[at + 3]!, output.length, data.length - at - 4);
      output.set(data.subarray(at + 4, at + 4 + length));
      return length;
    },
  };
  return { scheme, calls };
}

const stored = (data: Uint8Array) => [0x53, 0x54, data.length >> 8, data.length & 0xff, ...data];
const song = oldSng({ tracks: [[0x30, 0x64, 0x10, 0x80]] });
const sngStart = { length: SNG_START_LENGTH, accepts: isSngStart };

function sngRom() {
  const bytes = new Uint8Array(0x2000);
  bytes.set([0x80, 0x37, 0x12, 0x40]);
  bytes.set(stored(song), 0x1000);
  bytes.set(stored(new Uint8Array(0x40).fill(7)), 0x1800);
  return loadRom(bytes);
}

test('with a start test, the finder decompresses the full file only where the start is an SNG header', () => {
  const { scheme } = storedScheme();
  const songs = expectSuccess(findSongs(sngRom(), { format: sng, finder: compressedFiles(scheme, { alignment: 4, startTest: sngStart }) })).value;
  assert.deepEqual(
    songs.map((found) => found.name),
    ['Song at 0x1000'],
  );
  assert.deepEqual(songs[0]!.sequences[0]!.container!.bytes.subarray(0, song.length), song);
});

test('with anchors, the finder tries only the positions before the anchor bytes', () => {
  const { scheme, calls } = storedScheme();
  // The song has 1 track, so its first bytes are 00 00 00 01 00 00 00 18, and 00 18 is 10 bytes after the file start. /slop
  const startTest = { ...sngStart, anchors: [{ bytes: [0x00, 0x18], before: 12 }] };
  const songs = expectSuccess(findSongs(sngRom(), { format: sng, finder: compressedFiles(scheme, { alignment: 4, startTest }) })).value;
  assert.equal(songs.length, 1);
  assert.ok(calls.count < 20, `${calls.count} calls`);
});

test('with a positions function, the finder tries only those positions', () => {
  const { scheme, calls } = storedScheme();
  const finder = compressedFiles(scheme, { startTest: sngStart, positions: () => [0x1800, 0x1000] });
  const songs = expectSuccess(findSongs(sngRom(), { format: sng, finder })).value;
  assert.equal(songs.length, 1);
  assert.equal(calls.count, 3);
});

test("with 'decompress', the finder uses the scheme to decompress a file that passes the start test, and gives a short file to the test", () => {
  const short = sequenceBytes([[0x00, 0x90, 0x3c, 0x64, 0x10, ...END]]);
  const bytes = new Uint8Array(0x1000);
  bytes.set([0x80, 0x37, 0x12, 0x40]);
  bytes.set(rareFile(short), 0x400);
  const startLengths: number[] = [];
  const scheme: CompressionScheme = {
    ...rareZip,
    decompressInto(data, at, output) {
      const decompressed = rareZip.decompress(data.subarray(at));
      if (!decompressed.ok) return 0;
      const count = Math.min(decompressed.value.bytes.length, output.length);
      output.set(decompressed.value.bytes.subarray(0, count));
      return count;
    },
  };
  const startTest = {
    length: 0x1000,
    accepts: (start: Uint8Array) => {
      startLengths.push(start.length);
      return start.length > 0;
    },
  };
  const finder = compressedFiles(scheme, { startTest, fileDecompression: 'decompress' });
  const songs = expectSuccess(findSongs(loadRom(bytes), { format: compactMidi, finder })).value;
  assert.deepEqual(
    songs.map((found) => [found.name, found.sequences[0]!.container!.description]),
    [['Song at 0x400', 'the rare-zip file at 0x400']],
  );
  assert.ok(startLengths.includes(short.length));
});
