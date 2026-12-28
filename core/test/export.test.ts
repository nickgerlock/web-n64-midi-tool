import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { exportMidi, exportMidiFiles, tempoPartsInfo } from '../src/export.ts';
import { findAllSongs } from '../src/profiles.ts';
import { loadRom } from '../src/rom.ts';
import type { Sequence, Song } from '../src/song.ts';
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

test('gives one MIDI file for each tempo part, or one file with a warning', () => {
  const part = (name: string, beatsPerMinute: number): Sequence => ({
    ticksPerBeat: 48,
    tempo: [{ tick: 0, beatsPerMinute }],
    tracks: [{ name, events: [{ type: 'note', tick: 0, length: 48, key: 60, velocity: 100 }] }],
  });
  const first = part('Track 1', 120);
  const second = part('Track 2', 60);
  const parted: Song = { sequences: [{ ...first, tracks: [...first.tracks, ...second.tracks], tempoParts: [first, second] }] };

  const files = expectSuccess(exportMidiFiles(parted));
  assert.deepEqual(files.value.map((file) => file.tempoPart), [{ number: 1, count: 2 }, { number: 2, count: 2 }]);
  assert.deepEqual(files.value.map((file) => file.sequence.tempo[0]?.beatsPerMinute), [120, 60]);
  assert.deepEqual(files.warnings, []);

  const one = expectSuccess(exportMidiFiles(parted, { tempoParts: 'oneFile' }));
  assert.equal(one.value.length, 1);
  assert.equal(one.value[0]!.tempoPart, undefined);
  assert.deepEqual(one.warnings, [
    'Some tracks have a different tempo in the game: Track 2. This file uses the tempo of Track 1, so the other tracks do not play at their correct times.',
  ]);
});

test('gives the tempo and the tracks of each tempo part in the info text', () => {
  const sequence = (names: string[], tempo: Sequence['tempo']): Sequence => ({ ticksPerBeat: 48, tempo, tracks: names.map((name) => ({ name, events: [] })) });
  const info = tempoPartsInfo([
    { name: 'Song (tempo part 1 of 2).mid', sequence: sequence(['Track 1', 'Track 2'], [{ tick: 0, beatsPerMinute: 128 }]) },
    { name: 'Song (tempo part 2 of 2).mid', sequence: sequence(['Track 3'], [{ tick: 0, beatsPerMinute: 100 }, { tick: 96, beatsPerMinute: 90.5, rampLength: 48 }]) },
  ], ['Track 3: a warning.']);
  assert.equal(
    info,
    [
      'The tracks of this song have different tempos in the game, so each tempo has its own MIDI file.',
      'Start all files at the same time to hear the music as in the game.',
      '',
      'Song (tempo part 1 of 2).mid',
      '  Tempo: 128 BPM',
      '  Tracks:',
      '    Track 1',
      '    Track 2',
      '',
      'Song (tempo part 2 of 2).mid',
      '  Tempo: 100 BPM at the start, then it changes (from 90.5 BPM to 100 BPM)',
      '  Tracks:',
      '    Track 3',
      '',
      'Notes about the conversion (what Nick64 changed, and what is not as in the game):',
      '  - Track 3: a warning.',
      '',
    ].join('\n'),
  );
});
