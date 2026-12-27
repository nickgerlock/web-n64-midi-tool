import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupByInstrument } from '../src/group.ts';
import type { NoteEvent, Sequence, SequenceEvent, Track } from '../src/song.ts';
import { expectSuccess } from './expect-success.ts';

function note(tick: number, key = 60, length = 10, velocity = 100, extra: Partial<NoteEvent> = {}): NoteEvent {
  return { type: 'note', tick, length, key, velocity, ...extra };
}

function instrument(tick: number, program: number): SequenceEvent {
  return { type: 'instrument', tick, program };
}

function sequence(...tracks: (SequenceEvent[] | Track)[]): Sequence {
  return { ticksPerBeat: 48, tempo: [], tracks: tracks.map((track) => (Array.isArray(track) ? { events: track } : track)) };
}

const group = (input: Sequence) => expectSuccess(groupByInstrument(input)).value;
const names = (result: Sequence) => result.tracks.map((track) => track.name);
const notesOf = (track: Track) => track.events.filter((event) => event.type === 'note').map((event) => [event.tick, event.key]);

test('puts the notes of an instrument from all tracks on one track', () => {
  const result = group(sequence([instrument(0, 5), note(0, 60)], [instrument(0, 5), note(0, 64), note(20, 67)]));
  assert.deepEqual(names(result), ['Instrument 5']);
  assert.deepEqual(result.tracks[0]!.events, [instrument(0, 5), note(0, 60), note(0, 64), note(20, 67)]);
});

test('splits a track that changes its instrument', () => {
  const result = group(sequence([instrument(0, 5), note(0), instrument(10, 7), note(10), instrument(20, 5), note(20)]));
  assert.deepEqual(names(result), ['Instrument 5', 'Instrument 7']);
  assert.deepEqual(notesOf(result.tracks[0]!), [[0, 60], [20, 60]]);
  assert.deepEqual(notesOf(result.tracks[1]!), [[10, 60]]);
});

test('puts a doubled note on an extra track', () => {
  const result = group(sequence([instrument(0, 5), note(0), note(20)], [instrument(0, 5), note(0), note(20, 64)]));
  assert.deepEqual(names(result), ['Instrument 5', 'Instrument 5 (2)']);
  assert.deepEqual(notesOf(result.tracks[0]!), [[0, 60], [20, 60], [20, 64]]);
  assert.deepEqual(notesOf(result.tracks[1]!), [[0, 60]]);
});

test('keeps a pan that does not change during a note on the note when another note sounds with a different pan', () => {
  const result = group(
    sequence(
      [instrument(0, 5), { type: 'control', tick: 0, control: 'pan', value: 0 }, note(0, 60, 20)],
      [instrument(0, 5), { type: 'control', tick: 0, control: 'pan', value: 127 }, note(5, 64), note(40, 64)],
    ),
  );
  assert.deepEqual(names(result), ['Instrument 5']);
  assert.deepEqual(result.tracks[0]!.events, [
    instrument(0, 5),
    { type: 'control', tick: 0, control: 'pan', value: 0 },
    note(0, 60, 20),
    note(5, 64, 10, 100, { pan: 127 }),
    { type: 'control', tick: 40, control: 'pan', value: 127 },
    note(40, 64),
  ]);
});

test('puts notes with a different pitch bend that sound together on different tracks', () => {
  const bent: SequenceEvent = { type: 'pitchBend', tick: 0, amount: 0.5 };
  const result = group(sequence([instrument(0, 5), note(0, 60, 20)], [instrument(0, 5), bent, note(5, 64), note(40, 64)]));
  assert.deepEqual(names(result), ['Instrument 5', 'Instrument 5 (2)']);
  assert.deepEqual(notesOf(result.tracks[0]!), [[0, 60], [40, 64]]);
  assert.deepEqual(notesOf(result.tracks[1]!), [[5, 64]]);
});

test('puts drums with a different coarse tuning that sound together on different tracks', () => {
  const tuned: SequenceEvent = { type: 'coarseTune', tick: 0, semitones: 2 };
  const result = group(sequence({ percussion: true, events: [note(0, 36, 20)] }, { percussion: true, events: [tuned, note(5, 38)] }));
  assert.equal(result.tracks.length, 2);
  // A track writes the settings of a note at the start of the note. /slop
  assert.deepEqual(result.tracks[1]!.events.filter((event) => event.type === 'coarseTune'), [{ ...tuned, tick: 5 }]);
});

test('gives a track the largest pitch bend range of its notes, and changes the bends to that range', () => {
  const result = group(
    sequence(
      { pitchBendRange: 12, events: [instrument(0, 5), { type: 'pitchBend', tick: 0, amount: 0.5 }, note(0)] },
      [instrument(0, 5), { type: 'pitchBend', tick: 0, amount: 1 }, note(20)],
    ),
  );
  const track = result.tracks[0]!;
  assert.equal(track.pitchBendRange, 12);
  assert.deepEqual(
    track.events.filter((event) => event.type === 'pitchBend'),
    [
      { type: 'pitchBend', tick: 0, amount: 0.5 },
      { type: 'pitchBend', tick: 20, amount: 2 / 12 },
    ],
  );
});

test('sets a control back to its start value for a note from a track that did not set it', () => {
  const result = group(sequence([instrument(0, 5), { type: 'control', tick: 0, control: 'reverb', value: 90 }, note(0)], [instrument(0, 5), note(20)]));
  assert.deepEqual(
    result.tracks[0]!.events.filter((event) => event.type === 'control'),
    [
      { type: 'control', tick: 0, control: 'reverb', value: 90 },
      { type: 'control', tick: 20, control: 'reverb', value: 40 },
    ],
  );
});

test('puts echoes on their own tracks, one for each delay', () => {
  const ticks = [0, 48, 96, 144, 192, 240, 288, 336];
  const result = group(
    sequence(
      [instrument(0, 5), ...ticks.map((tick) => note(tick, 60, 10, 120))],
      [instrument(0, 5), ...ticks.map((tick) => note(tick + 24, 60, 10, 75))],
      [instrument(0, 5), ...ticks.map((tick) => note(tick + 36, 60, 10, 70))],
    ),
  );
  assert.deepEqual(names(result), ['Instrument 5', 'Instrument 5 (echo, 24 ticks later)', 'Instrument 5 (echo, 36 ticks later)']);
  assert.deepEqual(result.tracks.map((track) => notesOf(track).length), [8, 8, 8]);
});

test('takes a copy with the same velocity as an echo when the volume of its track is lower', () => {
  const ticks = [0, 48, 96, 144, 192, 240, 288, 336];
  const result = group(
    sequence(
      [instrument(0, 5), { type: 'control', tick: 0, control: 'volume', value: 111 }, ...ticks.map((tick) => note(tick))],
      [instrument(0, 5), { type: 'control', tick: 0, control: 'volume', value: 80 }, ...ticks.map((tick) => note(tick + 6))],
    ),
  );
  assert.deepEqual(names(result), ['Instrument 5', 'Instrument 5 (echo, 6 ticks later)']);
});

test('does not take copies at the same level as echoes', () => {
  const ticks = [0, 48, 96, 144, 192, 240, 288, 336];
  const result = group(
    sequence([instrument(0, 5), ...ticks.map((tick) => note(tick))], [instrument(0, 5), ...ticks.map((tick) => note(tick + 24))]),
  );
  assert.deepEqual(names(result), ['Instrument 5']);
});

test('keeps percussion tracks apart from melodic tracks with the same instrument', () => {
  const result = group(sequence({ percussion: true, events: [instrument(0, 5), note(0, 36)] }, [instrument(0, 5), note(0, 60)]));
  assert.deepEqual(names(result), ['Percussion: Instrument 5', 'Instrument 5']);
  assert.equal(result.tracks[0]!.percussion, true);
});

test('does not keep tracks without notes or format-specific events', () => {
  const result = group(
    sequence(
      [{ type: 'formatSpecific', tick: 0, format: 'sng', command: 0x8a, data: new Uint8Array(0) }],
      [instrument(0, 5), { type: 'formatSpecific', tick: 0, format: 'sng', command: 0x8a, data: new Uint8Array(0) }, note(0)],
    ),
  );
  assert.deepEqual(result.tracks, [{ name: 'Instrument 5', events: [instrument(0, 5), note(0)] }]);
});
