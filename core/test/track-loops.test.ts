import assert from 'node:assert/strict';
import { test } from 'node:test';
import { combineTrackLoops, type TrackWithLoop } from '../src/sequence-formats/track-loops.ts';
import { WarningList } from '../src/warnings.ts';

const NAMES = ['Track 1', 'Track 2', 'Track 3'];

function ticks(...values: number[]) {
  return values.map((tick) => ({ tick }));
}

function combine(tracks: TrackWithLoop<{ tick: number }>[]) {
  const warnings = new WarningList();
  const result = combineTrackLoops(tracks, NAMES, warnings);
  return { loop: result.loop, ticks: result.events.map((events) => events.map((event) => event.tick)), warnings: warnings.list() };
}

test('does not change tracks that do not loop', () => {
  assert.deepEqual(combine([{ events: ticks(0, 10, 50) }]), { loop: undefined, ticks: [[0, 10, 50]], warnings: [] });
});

test('removes the events at and after the end of a loop', () => {
  const result = combine([{ events: ticks(0, 10, 20, 30), loop: { start: 0, end: 20 } }]);
  assert.deepEqual(result, { loop: { start: 0, end: 20 }, ticks: [[0, 10]], warnings: [] });
});

test('writes out a shorter loop until the end of the sequence loop', () => {
  const result = combine([
    { events: ticks(0, 40), loop: { start: 0, end: 80 } },
    { events: ticks(0, 5, 10), loop: { start: 0, end: 20 } },
    { events: ticks(0, 30) },
  ]);
  assert.deepEqual(result, {
    loop: { start: 0, end: 80 },
    ticks: [[0, 40], [0, 5, 10, 20, 25, 30, 40, 45, 50, 60, 65, 70], [0, 30]],
    warnings: [],
  });
});

test('uses the loop that ends last, and the loop that most tracks use if more than one ends then', () => {
  const result = combine([
    { events: ticks(0, 15), loop: { start: 10, end: 30 } },
    { events: ticks(0, 15), loop: { start: 10, end: 30 } },
    { events: ticks(0, 5), loop: { start: 0, end: 30 } },
  ]);
  assert.deepEqual(result.loop, { start: 10, end: 30 });
  assert.deepEqual(result.ticks[2], [0, 5]);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0]!, /^Track 3: its loop \(ticks 0 to 30\)/);
});

test('gives a warning when a loop does not fit evenly in the sequence loop', () => {
  const result = combine([
    { events: ticks(0), loop: { start: 0, end: 100 } },
    { events: ticks(0, 30), loop: { start: 0, end: 30 } },
    { events: ticks(0, 60), loop: { start: 50, end: 100 } },
  ]);
  assert.deepEqual(result.ticks[1], [0, 30, 60, 90]);
  assert.deepEqual(result.ticks[2], [0, 60]);
  assert.deepEqual(result.warnings, [
    'Track 2: its loop (ticks 0 to 30) does not fit evenly in the loop of the sequence (ticks 0 to 100). When the sequence loop repeats, this track can sound different from the game.',
    'Track 3: its loop (ticks 50 to 100) does not fit evenly in the loop of the sequence (ticks 0 to 100). When the sequence loop repeats, this track can sound different from the game.',
  ]);
});
