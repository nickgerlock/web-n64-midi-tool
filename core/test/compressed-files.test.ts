import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { decodeSong, findSongs } from '../src/decode.ts';
import type { CompressionScheme } from '../src/compression/compression-scheme.ts';
import { rareZip } from '../src/compression/rare-zip.ts';
import { loadRom } from '../src/rom.ts';
import { compactMidi } from '../src/sequence-formats/compact-midi.ts';
import type { SequenceFormat } from '../src/sequence-formats/sequence-format.ts';
import { compressedFiles, wholeFile } from '../src/song-finders/compressed-files.ts';
import { scan } from '../src/song-finders/scan.ts';
import { END, sequenceBytes } from './compact-midi-bytes.ts';
import { expectSuccess } from './expect-success.ts';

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
