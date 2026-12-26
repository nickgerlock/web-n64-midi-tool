import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ByteReader } from '../src/bytes.ts';
import { writeMidi } from '../src/midi.ts';
import { findSongs } from '../src/decode.ts';
import { loadRom } from '../src/rom.ts';
import { standardMidi } from '../src/sequence-formats/standard-midi.ts';
import { scan } from '../src/song-finders/scan.ts';
import type { Sequence, SequenceEvent } from '../src/song.ts';
import { expectSuccess } from './expect-success.ts';
import { END_OF_TRACK, midiFileBytes, tag, u32 } from './standard-midi-bytes.ts';

function notes(events: SequenceEvent[]): [tick: number, key: number, length: number, velocity: number][] {
  return events.flatMap((event) => (event.type === 'note' ? [[event.tick, event.key, event.length, event.velocity] as [number, number, number, number]] : []));
}

test('reads a format 0 file: one track for each channel, notes from note-on and note-off, running status', () => {
  const data = midiFileBytes([
    [
      0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20,
      0x00, 0xc1, 0x05,
      0x00, 0x91, 0x3c, 0x64,
      0x00, 0x99, 0x24, 0x7f,
      0x10, 0x24, 0x00,
      0x50, 0x81, 0x3c, 0x40,
      0x00, 0x91, 0x3e, 0x50,
      0x60, 0x3e, 0x00,
      ...END_OF_TRACK,
    ],
  ], { format: 0 });
  const { value: sequence, warnings } = expectSuccess(standardMidi.parse(data));
  assert.deepEqual(warnings, []);
  assert.equal(sequence.ticksPerBeat, 96);
  assert.deepEqual(sequence.tempo, [{ tick: 0, beatsPerMinute: 120 }]);
  assert.equal(sequence.tracks.length, 2);
  const [melody, drums] = sequence.tracks;
  assert.equal(melody!.percussion, undefined);
  assert.deepEqual(melody!.events[0], { type: 'instrument', tick: 0, program: 5 });
  assert.deepEqual(notes(melody!.events), [[0, 60, 96, 100], [96, 62, 96, 80]]);
  assert.equal(drums!.percussion, true);
  assert.deepEqual(notes(drums!.events), [[0, 36, 16, 127]]);
});

test('reads a format 1 file: tempo and names from the chunks, and no track for the tempo chunk', () => {
  const data = midiFileBytes([
    [0x00, 0xff, 0x03, 0x04, ...tag('Song'), 0x00, 0xff, 0x51, 0x03, 0x0f, 0x42, 0x40, 0x83, 0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20, ...END_OF_TRACK],
    [0x00, 0xff, 0x03, 0x04, ...tag('Bass'), 0x00, 0x90, 0x30, 0x64, 0x60, 0x80, 0x30, 0x00, ...END_OF_TRACK],
  ], { division: 0x180 });
  const { value: sequence } = expectSuccess(standardMidi.parse(data));
  assert.equal(sequence.ticksPerBeat, 0x180);
  assert.deepEqual(sequence.tempo, [{ tick: 0, beatsPerMinute: 60 }, { tick: 384, beatsPerMinute: 120 }]);
  assert.deepEqual(sequence.tracks.map((track) => track.name), ['Bass']);
});

test('gives the channel in the name when a named chunk uses more than one channel', () => {
  const data = midiFileBytes([[0x00, 0xff, 0x03, 0x01, ...tag('A'), 0x00, 0x90, 0x30, 0x64, 0x00, 0x92, 0x30, 0x64, 0x10, 0x80, 0x30, 0x00, 0x00, 0x82, 0x30, 0x00, ...END_OF_TRACK]]);
  const { value: sequence } = expectSuccess(standardMidi.parse(data));
  assert.deepEqual(sequence.tracks.map((track) => track.name), ['A (channel 1)', 'A (channel 3)']);
});

test('stops notes on the same key in the order that they started', () => {
  const data = midiFileBytes([[0x00, 0x90, 0x3c, 0x64, 0x10, 0x3c, 0x50, 0x10, 0x3c, 0x00, 0x10, 0x3c, 0x00, ...END_OF_TRACK]]);
  const { value: sequence } = expectSuccess(standardMidi.parse(data));
  assert.deepEqual(notes(sequence.tracks[0]!.events), [[0, 60, 32, 100], [16, 60, 32, 80]]);
});

test('gives a note with no length 1 tick, and stops notes without a note-off at the end of the track', () => {
  const data = midiFileBytes([[0x00, 0x90, 0x3c, 0x64, 0x00, 0x3c, 0x00, 0x00, 0x3e, 0x64, 0x40, 0xff, 0x2f, 0x00]]);
  const { value: sequence, warnings } = expectSuccess(standardMidi.parse(data));
  assert.deepEqual(notes(sequence.tracks[0]!.events), [[0, 60, 1, 100], [0, 62, 64, 100]]);
  assert.match(warnings.join('\n'), /have no note-off/);
});

test('reads controls, bank select, pitch bend, and keeps the other events as format-specific events', () => {
  const data = midiFileBytes([
    [
      0x00, 0xb0, 0x07, 0x64,
      0x00, 0x0a, 0x20,
      0x00, 0x5b, 0x30,
      0x00, 0x00, 0x02,
      0x00, 0x20, 0x01,
      0x00, 0xc0, 0x05,
      0x00, 0xe0, 0x00, 0x60,
      0x00, 0xb0, 0x40, 0x7f,
      0x00, 0xd0, 0x10,
      0x00, 0xf0, 0x03, 0x41, 0x10, 0xf7,
      0x00, 0xff, 0x58, 0x04, 0x04, 0x02, 0x18, 0x08,
      0x00, 0x90, 0x3c, 0x64, 0x10, 0x3c, 0x00,
      ...END_OF_TRACK,
    ],
  ]);
  const { value: sequence, warnings } = expectSuccess(standardMidi.parse(data));
  assert.deepEqual(warnings, []);
  assert.deepEqual(sequence.tracks[0]!.events, [
    { type: 'control', tick: 0, control: 'volume', value: 100 },
    { type: 'control', tick: 0, control: 'pan', value: 32 },
    { type: 'control', tick: 0, control: 'reverb', value: 48 },
    { type: 'instrument', tick: 0, program: 128 + 5, bank: 2 },
    { type: 'pitchBend', tick: 0, amount: 0.5 },
    { type: 'control', tick: 0, control: 'sustain', value: 127 },
    { type: 'formatSpecific', tick: 0, format: 'standard-midi', command: 0xd0, name: 'Channel pressure', data: Uint8Array.of(0x10) },
    { type: 'note', tick: 0, length: 16, key: 60, velocity: 100 },
    { type: 'formatSpecific', tick: 0, format: 'standard-midi', command: 0xf0, name: 'System exclusive', data: Uint8Array.of(0x41, 0x10, 0xf7) },
    { type: 'formatSpecific', tick: 0, format: 'standard-midi', command: 0xff, name: 'Meta event 0x58', data: Uint8Array.of(0x58, 4, 2, 0x18, 8) },
  ]);
});

test('uses the pitch bend range of registered parameter 0, and gives the track one range', () => {
  const data = midiFileBytes([
    [
      0x00, 0xe0, 0x00, 0x60,
      0x10, 0xb0, 0x65, 0x00,
      0x00, 0x64, 0x00,
      0x00, 0x06, 0x0c,
      0x00, 0x26, 0x00,
      0x10, 0xe0, 0x00, 0x20,
      ...END_OF_TRACK,
    ],
  ]);
  const { value: sequence } = expectSuccess(standardMidi.parse(data));
  const track = sequence.tracks[0]!;
  assert.equal(track.pitchBendRange, 12);
  // Half of 2 semitones, then the same bend at 12 semitones (where the range changes), then -0.5 of 12 semitones. /slop
  assert.deepEqual(track.events.flatMap((event) => (event.type === 'pitchBend' ? [[event.tick, event.amount]] : [])), [[0, 1 / 12], [16, 0.5], [32, -0.5]]);
  assert.equal(track.events.length, 3);
});

test('reads the loop markers of the MIDI writer as the loop', () => {
  const marker = (text: string) => [0xff, 0x06, text.length, ...tag(text)];
  const data = midiFileBytes([[0x00, ...marker('loopStart'), 0x60, ...marker('loopEnd'), ...END_OF_TRACK], [0x00, 0x90, 0x3c, 0x64, 0x60, 0x3c, 0x00, ...END_OF_TRACK]]);
  assert.deepEqual(expectSuccess(standardMidi.parse(data)).value.loop, { start: 0, end: 96 });
});

test('gives the same sequence back from a file of the MIDI writer', () => {
  const sequence: Sequence = {
    ticksPerBeat: 48,
    tempo: [{ tick: 0, beatsPerMinute: 100 }, { tick: 96, beatsPerMinute: 150 }],
    loop: { start: 48, end: 192 },
    tracks: [
      {
        name: 'Lead',
        pitchBendRange: 12,
        events: [
          { type: 'instrument', tick: 0, program: 200, bank: 1 },
          { type: 'control', tick: 0, control: 'volume', value: 90 },
          { type: 'control', tick: 0, control: 'vibratoRate', value: 70 },
          { type: 'note', tick: 0, length: 48, key: 60, velocity: 100 },
          { type: 'pitchBend', tick: 60, amount: -1 },
          { type: 'note', tick: 48, length: 96, key: 64, velocity: 90 },
          { type: 'pitchBend', tick: 120, amount: 0 },
        ],
      },
      { name: 'Drums', percussion: true, events: [{ type: 'instrument', tick: 0, program: 3 }, { type: 'note', tick: 0, length: 12, key: 36, velocity: 127 }] },
    ],
  };
  const written = expectSuccess(writeMidi(sequence)).value;
  const { value: read, warnings } = expectSuccess(standardMidi.parse(written));
  assert.deepEqual(warnings, []);
  const sorted = (events: SequenceEvent[]) => [...events].sort((a, b) => a.tick - b.tick || a.type.localeCompare(b.type));
  assert.deepEqual({ ...read, tracks: read.tracks.map((track) => ({ ...track, events: sorted(track.events) })) }, {
    ...sequence,
    tracks: sequence.tracks.map((track) => ({ ...track, events: sorted(track.events) })),
  });
});

test('reads SMPTE times with a fixed tempo of 60 beats per minute', () => {
  const data = midiFileBytes([[0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20, 0x00, 0x90, 0x3c, 0x64, 0x19, 0x3c, 0x00, ...END_OF_TRACK]], { division: 0xe728 });
  const { value: sequence, warnings } = expectSuccess(standardMidi.parse(data));
  assert.equal(sequence.ticksPerBeat, 25 * 40);
  assert.deepEqual(sequence.tempo, [{ tick: 0, beatsPerMinute: 60 }]);
  assert.match(warnings[0]!, /SMPTE/);
});

test('fails on format 2, on a data byte with no status, and on a track that goes past the end', () => {
  assert.equal(standardMidi.parse(midiFileBytes([END_OF_TRACK], { format: 2 })).ok, false);
  assert.equal(standardMidi.parse(midiFileBytes([[0x00, 0x3c, 0x64, ...END_OF_TRACK]])).ok, false);
  assert.equal(standardMidi.parse(midiFileBytes([[0x00, 0x90, 0x3c]])).ok, false);
});

test('probe gives the length to the end of the last track chunk, and skips chunks that are not tracks', () => {
  const file = midiFileBytes([[0x00, 0x90, 0x3c, 0x64, 0x10, 0x3c, 0x00, ...END_OF_TRACK]]);
  const alien = [...tag('XFIH'), ...u32(2), 0xaa, 0xbb];
  const withAlien = Uint8Array.from([...file.subarray(0, 14), ...alien, ...file.subarray(14)]);
  const data = new ByteReader(Uint8Array.from([0, 0, 0, ...withAlien, 0, 0]));
  assert.deepEqual(standardMidi.probe!(data, 3), { length: withAlien.length });
  assert.equal(standardMidi.probe!(data, 0), null);
  assert.equal(standardMidi.probe!(new ByteReader(file.subarray(0, file.length - 1)), 0), null);
  const notChunk = Uint8Array.from([...file.subarray(0, 14), 0x00, 0x01, 0x02, 0x03, ...u32(0)]);
  assert.equal(standardMidi.probe!(new ByteReader(notChunk), 0), null);
});

test('reads a track chunk with a length that is too short to its end-of-track event', () => {
  const events = [0x00, 0x90, 0x3c, 0x64, 0x10, 0x3c, 0x00, 0x00, 0xc0, 0x05, 0x00, 0x90, 0x3e, 0x50, 0x20, 0x3e, 0x00, ...END_OF_TRACK];
  const file = midiFileBytes([events], { format: 0 });
  // Make the length of the chunk 9 bytes too short: it then stops in the middle of the second note. /slop
  file.set(u32(events.length - 9), 18);
  const data = new ByteReader(Uint8Array.from([...file, ...tag('MThd')]));
  assert.deepEqual(standardMidi.probe!(data, 0), { length: file.length });
  const { value: sequence, warnings } = expectSuccess(standardMidi.parse(file));
  assert.deepEqual(warnings, ['Track chunk 1: its length is 9 bytes too short. The reader reads the events to the end-of-track event.']);
  assert.deepEqual(notes(sequence.tracks[0]!.events), [[0, 60, 16, 100], [16, 62, 32, 80]]);
});

test('a scan with alignment 1 finds files at all positions', () => {
  const file = midiFileBytes([[0x00, 0x90, 0x3c, 0x64, 0x10, 0x3c, 0x00, ...END_OF_TRACK]]);
  const bytes = new Uint8Array(0x400);
  bytes.set([0x80, 0x37, 0x12, 0x40]);
  bytes.set(file, 0x101);
  bytes.set(file, 0x101 + file.length);
  bytes.set(tag('MThd'), 0x300);
  const songs = expectSuccess(findSongs(loadRom(bytes), { format: standardMidi, finder: scan({ alignment: 1 }) })).value;
  assert.deepEqual(songs.map((song) => song.sequences[0]), [
    { offset: 0x101, length: file.length, params: undefined },
    { offset: 0x101 + file.length, length: file.length, params: undefined },
  ]);
});
