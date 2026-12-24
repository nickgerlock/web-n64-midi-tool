import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderSong } from '../src/render.ts';
import type { Sequence, SequenceEvent } from '../src/song.ts';
import { expectSuccess } from './expect-success.ts';

function note(tick: number, length = 480, key = 60): SequenceEvent {
  return { type: 'note', tick, length, key, velocity: 100 };
}

function sequence(events: SequenceEvent[], extra: Partial<Sequence> = {}): Sequence {
  return { ticksPerBeat: 480, tempo: [], tracks: [{ events }], ...extra };
}

const ticks = (result: Sequence, track = 0) => result.tracks[track]!.events.map((event) => event.tick);

test('gives a song with one sequence and no loop unchanged', () => {
  const only = sequence([note(0), note(480)], { tempo: [{ tick: 0, beatsPerMinute: 90 }] });
  const { value: result, warnings } = expectSuccess(renderSong({ sequences: [only] }));
  assert.deepEqual(result, only);
  assert.deepEqual(warnings, []);
});

test('starts each sequence at the end of the previous one', () => {
  const intro = sequence([note(0), note(480)], { tempo: [{ tick: 0, beatsPerMinute: 100 }] });
  const main = sequence([note(0)], { tempo: [{ tick: 0, beatsPerMinute: 140 }] });
  const { value: result } = expectSuccess(renderSong({ sequences: [intro, main] }));
  assert.deepEqual(ticks(result), [0, 480, 960]);
  assert.deepEqual(result.tempo.map((change) => change.tick), [0, 960]);
});

test('continues tracks by their position, also when the sequences have different numbers of tracks', () => {
  const intro: Sequence = { ticksPerBeat: 480, tempo: [], tracks: [{ name: 'Lead', events: [note(0)] }] };
  const main: Sequence = { ticksPerBeat: 480, tempo: [], tracks: [{ events: [note(0, 480, 62)] }, { events: [note(0)] }] };
  const { value: result } = expectSuccess(renderSong({ sequences: [intro, main] }));
  assert.equal(result.tracks.length, 2);
  assert.equal(result.tracks[0]!.name, 'Lead');
  assert.deepEqual(ticks(result, 0), [0, 480]);
  assert.deepEqual(ticks(result, 1), [480]);
});

test('uses a tick resolution that both sequences fit into', () => {
  const intro = { ...sequence([note(0, 96)]), ticksPerBeat: 96 };
  const main = { ...sequence([note(0, 120)]), ticksPerBeat: 120 };
  const { value: result } = expectSuccess(renderSong({ sequences: [intro, main] }));
  assert.equal(result.ticksPerBeat, 480);
  assert.deepEqual(
    result.tracks[0]!.events.map((event) => [event.tick, (event as { length: number }).length]),
    [[0, 480], [480, 480]],
  );
});

test('changes pitch bends to the pitch bend range of the first sequence', () => {
  const intro: Sequence = { ticksPerBeat: 480, tempo: [], tracks: [{ pitchBendRange: 2, events: [note(0)] }] };
  const main: Sequence = {
    ticksPerBeat: 480,
    tempo: [],
    tracks: [{ pitchBendRange: 1, events: [{ type: 'pitchBend', tick: 0, amount: 1 }] }],
  };
  const { value: result } = expectSuccess(renderSong({ sequences: [intro, main] }));
  assert.deepEqual(result.tracks[0]!.events[1], { type: 'pitchBend', tick: 480, amount: 0.5 });
});

test('warns when the sequences do not agree about a track', () => {
  const intro: Sequence = { ticksPerBeat: 480, tempo: [], tracks: [{ name: 'Lead', events: [] }] };
  const main: Sequence = { ticksPerBeat: 480, tempo: [], tracks: [{ name: 'Drums', percussion: true, events: [] }] };
  const { warnings } = expectSuccess(renderSong({ sequences: [intro, main] }));
  assert.equal(warnings.length, 2);
});

test('ignores the loop of a sequence that is not the last, and warns', () => {
  const intro = sequence([note(0)], { loop: { start: 0 } });
  const main = sequence([note(0)]);
  const { value: result, warnings } = expectSuccess(renderSong({ sequences: [intro, main] }));
  assert.equal(result.loop, undefined);
  assert.match(warnings[0]!, /Sequence 1 has a loop, but it is not the last sequence/);
});

test('keeps the loop of the last sequence, at its place in the joined sequence', () => {
  const intro = sequence([note(0)]);
  const main = sequence([note(0), note(480)], { loop: { start: 0 } });
  const { value: result } = expectSuccess(renderSong({ sequences: [intro, main] }));
  assert.deepEqual(result.loop, { start: 480, end: 1440 });
});

test('writes out the loop section loopCount times, and keeps the loop on the last repetition', () => {
  const only = sequence([note(0), note(480, 480, 62), note(960, 480, 64)], { loop: { start: 480 } });
  const { value: result } = expectSuccess(renderSong({ sequences: [only] }, { loopCount: 3 }));
  assert.deepEqual(ticks(result), [0, 480, 960, 1440, 1920, 2400, 2880]);
  assert.deepEqual(result.loop, { start: 2400, end: 3360 });
});

test('repeats tempo changes in the loop section', () => {
  const only = sequence([note(0, 960)], { tempo: [{ tick: 0, beatsPerMinute: 120 }, { tick: 480, beatsPerMinute: 60 }], loop: { start: 0 } });
  const { value: result } = expectSuccess(renderSong({ sequences: [only] }, { loopCount: 2 }));
  assert.deepEqual(result.tempo.map((change) => change.tick), [0, 480, 960, 1440]);
});

test('leaves out the events after the loop end', () => {
  const only = sequence([note(0), note(480), note(960)], { loop: { start: 0, end: 960 } });
  const { value: result } = expectSuccess(renderSong({ sequences: [only] }, { loopCount: 2 }));
  assert.deepEqual(ticks(result), [0, 480, 960, 1440]);
});

test('an intro and a looping main part play the intro once', () => {
  const intro = sequence([note(0, 480, 48)]);
  const main = sequence([note(0, 480, 60), note(480, 480, 62)], { loop: { start: 0 } });
  const { value: result } = expectSuccess(renderSong({ sequences: [intro, main] }, { loopCount: 2 }));
  const keys = result.tracks[0]!.events.map((event) => (event as { key: number }).key);
  assert.deepEqual(keys, [48, 60, 62, 60, 62]);
  assert.deepEqual(result.loop, { start: 1440, end: 2400 });
});

test('does not change the song', () => {
  const intro = sequence([note(0)]);
  const main = sequence([note(0)], { loop: { start: 0 } });
  const song = { sequences: [intro, main] };
  const before = structuredClone(song);
  expectSuccess(renderSong(song, { loopCount: 3 }));
  assert.deepEqual(song, before);
});

test('refuses a loopCount below 1 and a song with no sequences', () => {
  assert.throws(() => renderSong({ sequences: [sequence([])] }, { loopCount: 0 }), RangeError);
  assert.throws(() => renderSong({ sequences: [] }), /at least one sequence/);
});
