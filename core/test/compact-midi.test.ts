import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ByteReader } from '../src/bytes.ts';
import { compactMidi, compactMidiWithTrackCount } from '../src/sequence-formats/compact-midi.ts';
import type { SequenceEvent } from '../src/song.ts';
import { countedSequenceBytes, END, sequenceBytes } from './compact-midi-bytes.ts';
import { expectSuccess } from './expect-success.ts';

function notes(events: SequenceEvent[]): [tick: number, key: number, length: number][] {
  return events.flatMap((event) => (event.type === 'note' ? [[event.tick, event.key, event.length] as [number, number, number]] : []));
}

test('reads notes, running status, controls, instruments, pitch bend and tempo', () => {
  const data = sequenceBytes([
    [
      0x00, 0xff, 0x51, 0x07, 0xa1, 0x20,
      0x00, 0xc0, 0x05,
      0x00, 0xb0, 0x07, 0x64,
      0x00, 0x0a, 0x40,
      0x00, 0x90, 0x3c, 0x64, 0x83, 0x60,
      0x83, 0x60, 0x3e, 0x50, 0x60,
      0x00, 0xe0, 0x00, 0x60,
      0x00, 0xb0, 0x40, 0x7f,
      ...END,
    ],
  ], 96);
  const { value: sequence, warnings } = expectSuccess(compactMidi.parse(data));
  assert.deepEqual(warnings, []);
  assert.equal(sequence.ticksPerBeat, 96);
  assert.deepEqual(sequence.tempo, [{ tick: 0, beatsPerMinute: 120 }]);
  assert.equal(sequence.loop, undefined);
  assert.deepEqual(sequence.tracks, [
    {
      events: [
        { type: 'instrument', tick: 0, program: 5 },
        { type: 'control', tick: 0, control: 'volume', value: 100 },
        { type: 'control', tick: 0, control: 'pan', value: 64 },
        { type: 'note', tick: 0, length: 480, key: 60, velocity: 100 },
        { type: 'note', tick: 480, length: 96, key: 62, velocity: 80 },
        { type: 'pitchBend', tick: 480, amount: 0.5 },
        { type: 'control', tick: 480, control: 'sustain', value: 127 },
      ],
    },
  ]);
});

test('reads each track in the header', () => {
  const data = sequenceBytes([
    [0x00, 0x90, 0x3c, 0x64, 0x10, ...END],
    [0x20, 0x91, 0x40, 0x64, 0x10, ...END],
  ]);
  const { value: sequence } = expectSuccess(compactMidi.parse(data));
  assert.deepEqual(sequence.tracks.map((track) => notes(track.events)), [[[0, 60, 16]], [[32, 64, 16]]]);
});

test('reads FE repeats as the bytes that they repeat, and FE FE as one FE byte', () => {
  const data = sequenceBytes([
    [
      0x00, 0x90, 0x3c, 0x64, 0x10,
      0x10, 0x3e, 0x64, 0x10,
      0xfe, 0x00, 0x04, 0x04,
      0x00, 0x40, 0x64, 0xfe, 0xfe, 0x00,
      ...END,
    ],
  ]);
  const { value: sequence } = expectSuccess(compactMidi.parse(data));
  assert.deepEqual(notes(sequence.tracks[0]!.events), [[0, 60, 16], [16, 62, 16], [32, 62, 16], [32, 64, 0x7e << 7]]);
});

test('plays a loop with the count N for N + 1 times', () => {
  const data = sequenceBytes([
    [
      0x00, 0xff, 0x2e, 0x00, 0xff,
      0x00, 0x90, 0x3c, 0x64, 0x10,
      0x10, 0xff, 0x2d, 0x02, 0x02, 0x00, 0x00, 0x00, 0x0e,
      ...END,
    ],
  ]);
  const { value: sequence } = expectSuccess(compactMidi.parse(data));
  assert.deepEqual(notes(sequence.tracks[0]!.events), [[0, 60, 16], [16, 60, 16], [32, 60, 16]]);
  assert.equal(sequence.loop, undefined);
});

test('uses the counter of a loop end, not the count, as the libultra player does', () => {
  const loopWith = (count: number, counter: number) =>
    sequenceBytes([
      [
        0x00, 0xff, 0x2e, 0x00, 0xff,
        0x00, 0x90, 0x3c, 0x64, 0x10,
        0x10, 0xff, 0x2d, count, counter, 0x00, 0x00, 0x00, 0x0e,
        ...END,
      ],
    ]);
  const played = (count: number, counter: number) => notes(expectSuccess(compactMidi.parse(loopWith(count, counter))).value.tracks[0]!.events).length;
  assert.equal(played(0x00, 0x00), 1);
  assert.equal(played(0x05, 0x01), 2);
  assert.equal(played(0x01, 0x05), 6);
});

test('starts the counter of an inner loop again from its count when an outer loop plays it again', () => {
  const data = sequenceBytes([
    [
      0x00, 0xff, 0x2e, 0x00, 0xff,
      0x00, 0xff, 0x2e, 0x00, 0xff,
      0x00, 0x90, 0x3c, 0x64, 0x10,
      0x10, 0xff, 0x2d, 0x01, 0x02, 0x00, 0x00, 0x00, 0x0e,
      0x00, 0xff, 0x2d, 0x01, 0x01, 0x00, 0x00, 0x00, 0x1d,
      ...END,
    ],
  ]);
  const { value: sequence } = expectSuccess(compactMidi.parse(data));
  // The first pass plays the inner loop 3 times (its counter is 2). The second pass plays it 2 times (its count is 1). /slop
  assert.equal(notes(sequence.tracks[0]!.events).length, 5);
});

test('makes a loop that repeats forever into the loop of the sequence', () => {
  const data = sequenceBytes([
    [
      0x00, 0x90, 0x3c, 0x64, 0x10,
      0x10, 0xff, 0x2e, 0x00, 0xff,
      0x00, 0x90, 0x3e, 0x64, 0x10,
      0x10, 0xff, 0x2d, 0xff, 0xff, 0x00, 0x00, 0x00, 0x0e,
      ...END,
    ],
  ]);
  const { value: sequence } = expectSuccess(compactMidi.parse(data));
  assert.deepEqual(sequence.loop, { start: 16, end: 32 });
  assert.deepEqual(notes(sequence.tracks[0]!.events), [[0, 60, 16], [16, 62, 16]]);
});

test('reads the offset of a loop end without FE repeats', () => {
  const data = sequenceBytes([
    [0x00, 0xff, 0x2e, 0x00, 0xff, 0x10, 0xff, 0x2d, 0xff, 0xff, 0x00, 0x00, 0x00, 0xfe, ...END],
  ]);
  const { value: sequence } = expectSuccess(compactMidi.parse(data));
  assert.deepEqual(sequence.loop, { start: 0, end: 16 });
});

test('keeps unknown meta events, and gives a warning', () => {
  const data = sequenceBytes([[0x00, 0xff, 0x27, ...END]]);
  const { value: sequence, warnings } = expectSuccess(compactMidi.parse(data));
  assert.deepEqual(sequence.tracks[0]!.events, [
    { type: 'formatSpecific', tick: 0, format: 'compact-midi', command: 0xff, name: 'Meta event 0x27', data: Uint8Array.of(0x27) },
  ]);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /Track 1: it has the meta event 0x27/);
});

test('fails on data that is not compact MIDI', () => {
  const cases: [Uint8Array, RegExp][] = [
    [new Uint8Array(0x20), /too short/],
    [sequenceBytes([]), /no tracks/],
    [sequenceBytes([[0x00, 0xf0, ...END]]), /Track 1: the status 0xF0/],
    [sequenceBytes([[0x00, 0x3c, 0x64]]), /Track 1: the data byte 0x3C .* has no status/],
    [sequenceBytes([[0x00, 0x90, 0x3c, 0x64, 0x10]]), /Cannot read/],
  ];
  for (const [data, error] of cases) {
    const result = compactMidi.parse(data);
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, error);
  }
});

test('probe finds a sequence and gives its length', () => {
  const sequence = sequenceBytes([[0x00, 0x90, 0x3c, 0x64, 0x10, ...END], [0x00, 0x91, 0x40, 0x64, 0x10, ...END]]);
  const data = new Uint8Array(8 + sequence.length + 16);
  data.set(sequence, 8);
  const reader = new ByteReader(data);
  assert.deepEqual(compactMidi.probe!(reader, 8), { length: sequence.length });
  assert.equal(compactMidi.probe!(reader, 0), null);
  assert.equal(compactMidi.probe!(reader, 12), null);
  assert.equal(compactMidi.probe!(reader, data.length - 0x20), null);
});

test('probe does not find a header whose tracks do not start after the header', () => {
  const data = sequenceBytes([[0x00, 0x90, 0x3c, 0x64, 0x10, ...END]]);
  new DataView(data.buffer).setUint32(0, 0x48);
  assert.equal(compactMidi.probe!(new ByteReader(data), 0), null);
});

test('takes the loop start from the position that the loop end goes back to', () => {
  // A second loop start comes just before the loop end, as in a Banjo-Kazooie song. The loop end goes back 0x13 bytes, /slop
  // to the position after the first loop start. /slop
  const data = sequenceBytes([
    [
      0x00, 0xff, 0x2e, 0x00, 0xff,
      0x00, 0x90, 0x3c, 0x64, 0x10,
      0x10, 0xff, 0x2e, 0x01, 0xff,
      0x00, 0xff, 0x2d, 0xff, 0xff, 0x00, 0x00, 0x00, 0x13,
      ...END,
    ],
  ]);
  const { value: sequence, warnings } = expectSuccess(compactMidi.parse(data));
  assert.deepEqual(sequence.loop, { start: 0, end: 16 });
  assert.deepEqual(warnings, []);
});

test('does not make a loop with no length, and gives a warning', () => {
  const data = sequenceBytes([[0x00, 0xff, 0x2e, 0x00, 0xff, 0x00, 0xff, 0x2d, 0xff, 0xff, 0x00, 0x00, 0x00, 0x09, 0x00, 0x90, 0x3c, 0x64, 0x10, ...END]]);
  const { value: sequence, warnings } = expectSuccess(compactMidi.parse(data));
  assert.equal(sequence.loop, undefined);
  assert.deepEqual(notes(sequence.tracks[0]!.events), [[0, 60, 16]]);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /loop with no length at tick 0/);
});

test('reads a header with a track count, with more than 16 tracks and empty tracks', () => {
  const tracks = Array.from({ length: 20 }, (_, index) => (index === 3 ? [] : [0x00, 0x90, 0x30 + index, 0x64, 0x10, ...END]));
  const data = countedSequenceBytes(tracks);
  const { value: sequence } = expectSuccess(compactMidiWithTrackCount.parse(data));
  assert.equal(sequence.ticksPerBeat, 384);
  assert.equal(sequence.tracks.length, 19);
  assert.deepEqual(notes(sequence.tracks[19 - 1]!.events), [[0, 0x30 + 19, 16]]);
  assert.deepEqual(compactMidiWithTrackCount.probe!(new ByteReader(data), 0), { length: data.length });
});

test('the probe of the track count header refuses data that has another header', () => {
  const counted = countedSequenceBytes([[0x00, 0x90, 0x3c, 0x64, 0x10, ...END]]);
  const libultra = sequenceBytes([[0x00, 0x90, 0x3c, 0x64, 0x10, ...END]]);
  assert.equal(compactMidiWithTrackCount.probe!(new ByteReader(libultra), 0), null);
  assert.equal(compactMidi.probe!(new ByteReader(counted), 0), null);
  // A track count of 0, and a count that is too large. /slop
  assert.equal(compactMidiWithTrackCount.probe!(new ByteReader(Uint8Array.of(0, 0, 1, 0x80, 0, 0, 0, 0, 0, 0, 0, 0)), 0), null);
  assert.equal(compactMidiWithTrackCount.probe!(new ByteReader(Uint8Array.of(0, 0, 1, 0x80, 0, 0, 1, 0, 0, 0, 0, 0)), 0), null);
});
