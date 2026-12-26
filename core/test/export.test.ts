import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { exportMidi } from '../src/export.ts';
import { findAllSongs } from '../src/profiles.ts';
import { loadRom } from '../src/rom.ts';
import type { Song } from '../src/song.ts';
import { END, sequenceBytes } from './compact-midi-bytes.ts';
import { expectSuccess } from './expect-success.ts';
import { readMidi } from './midi-reader.ts';

const song: Song = {
  sequences: [
    {
      ticksPerBeat: 48,
      tempo: [],
      tracks: [
        {
          events: [
            { type: 'control', tick: 0, control: 'sustain', value: 127 },
            { type: 'note', tick: 0, length: 10, key: 60, velocity: 100 },
            { type: 'control', tick: 40, control: 'sustain', value: 0 },
          ],
        },
      ],
    },
  ],
};

const sustainEvents = (midi: Uint8Array) =>
  readMidi(midi).tracks.flat().filter((event) => event.kind === 'control' && event.controller === 64).length;
const noteOffTicks = (midi: Uint8Array) => readMidi(midi).tracks.flat().filter((event) => event.kind === 'noteOff').map((event) => event.tick);

test('by default, the export makes the sustain pedal into note lengths', () => {
  const { midi } = expectSuccess(exportMidi(song)).value;
  assert.equal(sustainEvents(midi), 0);
  assert.deepEqual(noteOffTicks(midi), [40]);
});

test('with the controller option, the export writes the pedal as controller 64', () => {
  const { midi } = expectSuccess(exportMidi(song, { sustainPedal: 'controller' })).value;
  assert.equal(sustainEvents(midi), 2);
  assert.deepEqual(noteOffTicks(midi), [10]);
});

test('findAllSongs finds the songs of a ROM with the profile that knows their format', () => {
  const bytes = new Uint8Array(0x1000);
  bytes.set([0x80, 0x37, 0x12, 0x40]);
  bytes.set(sequenceBytes([[0x00, 0x90, 0x3c, 0x64, 0x10, ...END]]), 0x400);
  const found = expectSuccess(findAllSongs(loadRom(bytes))).value;
  assert.deepEqual(
    found.map((result) => [result.profile.id, result.songs.map((known) => known.location)]),
    [['compact-midi', ['0x400 (0x4C bytes)']]],
  );
  const decoded = expectSuccess(found[0]!.songs[0]!.decode()).value;
  assert.equal(decoded.sequences.length, 1);
});

test('findAllSongs leaves out a song that an earlier profile found with the same bytes, but keeps repeats in one profile', () => {
  const sequence = sequenceBytes([[0x00, 0x90, 0x3c, 0x64, 0x10, ...END]]);
  const bytes = new Uint8Array(0x1000);
  bytes.set([0x80, 0x37, 0x12, 0x40]);
  bytes.set(sequence, 0x400);
  bytes.set(sequence, 0x600);
  bytes.set([0x11, 0x72, ...deflateRawSync(sequence)], 0x800);
  const found = expectSuccess(findAllSongs(loadRom(bytes))).value;
  assert.deepEqual(
    found.map((result) => [result.profile.id, result.songs.length]),
    [['compact-midi', 2]],
  );
});

test('findAllSongs fails on a ROM where no profile finds songs', () => {
  const bytes = new Uint8Array(0x1000);
  bytes.set([0x80, 0x37, 0x12, 0x40]);
  assert.equal(findAllSongs(loadRom(bytes)).ok, false);
});
