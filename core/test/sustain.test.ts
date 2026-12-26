import assert from 'node:assert/strict';
import { test } from 'node:test';
import { groupByInstrument } from '../src/group.ts';
import type { NoteEvent, Sequence, SequenceEvent } from '../src/song.ts';
import { extendSustainedNotes, sustainedEnd } from '../src/sustain.ts';
import { expectSuccess } from './expect-success.ts';

const note = (tick: number, length: number, key = 60): NoteEvent => ({ type: 'note', tick, length, key, velocity: 100 });
const pedal = (tick: number, value: number): SequenceEvent => ({ type: 'control', tick, control: 'sustain', value });
const sequence = (...tracks: SequenceEvent[][]): Sequence => ({ ticksPerBeat: 48, tempo: [], tracks: tracks.map((events) => ({ events })) });
const lengths = (events: SequenceEvent[]) => events.filter((event) => event.type === 'note').map((event) => [event.tick, event.length]);

test('a note that ends while the pedal is down plays until the pedal goes up', () => {
  const changes = [{ tick: 0, value: 127 }, { tick: 50, value: 0 }];
  assert.equal(sustainedEnd(10, changes, 100), 50);
  assert.equal(sustainedEnd(60, changes, 100), 60);
});

test('only a value above 63 holds a note, and a change at the end of the note does not apply', () => {
  assert.equal(sustainedEnd(10, [{ tick: 0, value: 63 }, { tick: 50, value: 0 }], 100), 10);
  assert.equal(sustainedEnd(10, [{ tick: 0, value: 64 }, { tick: 50, value: 0 }], 100), 50);
  assert.equal(sustainedEnd(10, [{ tick: 10, value: 127 }, { tick: 50, value: 0 }], 100), 10);
});

test('a pedal that does not go up holds the note until the end of the sequence', () => {
  assert.equal(sustainedEnd(10, [{ tick: 5, value: 127 }], 100), 100);
});

test('extendSustainedNotes makes the pedal into note lengths and removes the pedal events', () => {
  const input = sequence([pedal(0, 127), note(0, 10), note(20, 10, 62), pedal(40, 0), note(50, 10, 64)]);
  const [track] = extendSustainedNotes(input).tracks;
  assert.deepEqual(lengths(track!.events), [[0, 40], [20, 20], [50, 10]]);
  assert.equal(track!.events.some((event) => event.type === 'control'), false);
});

test('grouping does not put a held note on a channel with a note that the pedal does not hold', () => {
  const held = [{ type: 'instrument', tick: 0, program: 1 } as SequenceEvent, pedal(0, 127), note(0, 10), pedal(100, 0)];
  const free = [{ type: 'instrument', tick: 0, program: 1 } as SequenceEvent, note(50, 10, 64)];
  assert.equal(expectSuccess(groupByInstrument(sequence(held, free))).value.tracks.length, 2);
  const later = [{ type: 'instrument', tick: 0, program: 1 } as SequenceEvent, note(150, 10, 64)];
  assert.equal(expectSuccess(groupByInstrument(sequence(held, later))).value.tracks.length, 1);
});
