import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeSong, findSongs } from '../src/decode.ts';
import { loadRom } from '../src/rom.ts';
import { compactMidi } from '../src/sequence-formats/compact-midi.ts';
import type { SequenceFormat } from '../src/sequence-formats/sequence-format.ts';
import { scan } from '../src/song-finders/scan.ts';
import { END, sequenceBytes } from './compact-midi-bytes.ts';
import { expectSuccess } from './expect-success.ts';

const first = sequenceBytes([[0x00, 0x90, 0x3c, 0x64, 0x10, ...END]]);
const second = sequenceBytes([[0x00, 0x90, 0x40, 0x64, 0x10, ...END], [0x00, 0x91, 0x43, 0x64, 0x10, ...END]]);

/** A ROM with the two sequences at 0x400 and 0x800, and bytes that are not music around them. /slop */
function makeRom() {
  const bytes = new Uint8Array(0x1000);
  bytes.set([0x80, 0x37, 0x12, 0x40]);
  for (let i = 0x40; i < bytes.length; i++) bytes[i] = (i * 37) & 0xff;
  bytes.set(first, 0x400);
  bytes.set(second, 0x800);
  return loadRom(bytes);
}

test('scan finds each sequence as one song, and gives its length', () => {
  const songs = expectSuccess(findSongs(makeRom(), { format: compactMidi, finder: scan() })).value;
  assert.deepEqual(songs, [
    { name: 'Song at 0x400', sequences: [{ offset: 0x400, length: first.length, params: undefined }] },
    { name: 'Song at 0x800', sequences: [{ offset: 0x800, length: second.length, params: undefined }] },
  ]);
});

test('scan uses the alignment, start and end', () => {
  const offsets = (options: Parameters<typeof scan>[0]) =>
    expectSuccess(scan(options).find(makeRom(), compactMidi)).value.map((song) => song.sequences[0]!.offset);
  assert.deepEqual(offsets({ start: 0x401 }), [0x800]);
  assert.deepEqual(offsets({ end: 0x800 }), [0x400]);
  assert.deepEqual(offsets({ alignment: 0x300 }), []);
  assert.deepEqual(offsets({ alignment: 0x400 }), [0x400, 0x800]);
});

test('scan does not try the positions inside a sequence that it found', () => {
  const tried: number[] = [];
  const format: SequenceFormat = {
    id: 'test',
    probe: (_data, at) => (tried.push(at), at === 8 ? { length: 10 } : null),
    parse: () => assert.fail('not used'),
  };
  scan({ end: 32 }).find(makeRom(), format);
  assert.deepEqual(tried, [0, 4, 8, 20, 24, 28]);
});

test('scan refuses a format without a probe, and an alignment that is not valid', () => {
  const format: SequenceFormat = { id: 'test', parse: () => assert.fail('not used') };
  assert.throws(() => scan().find(makeRom(), format), /has no probe/);
  assert.throws(() => scan({ alignment: 0 }), RangeError);
});

test('decodeSong reads the sequences of a found song', () => {
  const rom = makeRom();
  const songs = expectSuccess(findSongs(rom, { format: compactMidi, finder: scan() })).value;
  const { value: song, warnings } = expectSuccess(decodeSong(rom, songs[1]!, compactMidi));
  assert.deepEqual(warnings, []);
  assert.equal(song.name, 'Song at 0x800');
  assert.equal(song.sequences.length, 1);
  assert.deepEqual(song.sequences[0]!.tracks.map((track) => track.events.length), [1, 1]);
});

test('decodeSong fails when a sequence cannot be read, and tells which one', () => {
  const rom = makeRom();
  const result = decodeSong(rom, { sequences: [{ offset: 0x400, params: undefined }, { offset: 0x20, params: undefined }] }, compactMidi);
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /^Sequence 2: /);
});
