import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ByteReader } from '../src/bytes.ts';
import { isSngStart, SNG_START_LENGTH, sng } from '../src/sequence-formats/sng.ts';
import type { SequenceEvent, Track } from '../src/song.ts';
import { expectSuccess } from './expect-success.ts';
import { binarySng, hexenSng, oldSng } from './sng-bytes.ts';

function notes(events: SequenceEvent[]): [tick: number, key: number, length: number, velocity: number][] {
  return events.flatMap((event) => (event.type === 'note' ? [[event.tick, event.key, event.length, event.velocity] as [number, number, number, number]] : []));
}

test('reads notes, rests, instruments, controls and tempo', () => {
  const data = oldSng({
    tracks: [
      [
        0x85, 0x78,
        0x81, 0x05,
        0x9c, 0x80,
        0xa2, 0x20,
        0xa6, 0x64,
        0x30, 0x64, 0x18,
        0x60, 0x00, 0x0c,
        0x8d, 0xfe,
        0x30, 0x50, 0x81, 0x00,
        0x80,
      ],
    ],
  });
  const { value: sequence, warnings } = expectSuccess(sng.parse(data));
  assert.deepEqual(warnings, []);
  assert.equal(sequence.ticksPerBeat, 48);
  assert.deepEqual(sequence.tempo, [{ tick: 0, beatsPerMinute: 120 }]);
  assert.equal(sequence.loop, undefined);
  assert.deepEqual(sequence.tracks, [
    {
      events: [
        { type: 'control', tick: 0, control: 'pan', value: 64 },
        { type: 'control', tick: 0, control: 'reverb', value: 32 },
        { type: 'control', tick: 0, control: 'volume', value: 100 },
        { type: 'instrument', tick: 0, program: 5 },
        { type: 'note', tick: 0, length: 24, key: 60, velocity: 100 },
        { type: 'note', tick: 36, length: 256, key: 58, velocity: 80 },
      ],
    },
  ]);
});

test('uses fixed lengths and velocities', () => {
  const data = oldSng({
    tracks: [
      [
        0x8b, 0x10,
        0x30, 0x40,
        0x32, 0xc8,
        0x34,
        0x99, 0xac,
        0x36, 0x50, 0x08,
        0x9b, 0x22, 0x37, 0x08,
        0x99, 0x38, 0x11, 0x08,
        0x9a, 0x39, 0x08,
        0x80,
      ],
    ],
  });
  const { value: sequence } = expectSuccess(sng.parse(data));
  assert.deepEqual(notes(sequence.tracks[0]!.events), [
    [0, 60, 16, 64],
    [16, 62, 16, 72],
    [32, 64, 16, 72],
    [48, 66, 8, 80],
    [56, 67, 8, 34],
    [64, 68, 8, 17],
    [72, 69, 8, 34],
  ]);
});

test('makes notes shorter with a cutoff or an end release, but does not change the time to the next note', () => {
  const data = oldSng({
    tracks: [
      [0x86, 0x00, 0x04, 0x30, 0x64, 0x10, 0x87, 0x03, 0x30, 0x64, 0x10, 0x87, 0x20, 0x30, 0x64, 0x10, 0x86, 0x00, 0x00, 0x30, 0x64, 0x10, 0x80],
    ],
  });
  const { value: sequence } = expectSuccess(sng.parse(data));
  assert.deepEqual(notes(sequence.tracks[0]!.events), [
    [0, 60, 4, 100],
    [16, 60, 13, 100],
    [32, 60, 1, 100],
    [48, 60, 16, 100],
  ]);
});

test('treats notes with velocity 0 as rests', () => {
  const data = oldSng({ tracks: [[0x24, 0x00, 0x10, 0x30, 0x64, 0x10, 0x80]] });
  const { value: sequence } = expectSuccess(sng.parse(data));
  assert.deepEqual(notes(sequence.tracks[0]!.events), [[16, 60, 16, 100]]);
});

test('finds that 0x00 is the rest note when no note byte is 0x60 or more', () => {
  const data = oldSng({ tracks: [[0x00, 0x64, 0x10, 0x30, 0x64, 0x10, 0x80]] });
  const { value: sequence } = expectSuccess(sng.parse(data));
  assert.deepEqual(notes(sequence.tracks[0]!.events), [[16, 60, 16, 100]]);
});

test('finds that 0x60 is the rest note when a note byte is 0x60 or more, and then plays 0x00', () => {
  const data = oldSng({ tracks: [[0x00, 0x64, 0x10, 0x60, 0x64, 0x10, 0x30, 0x64, 0x10, 0x80]] });
  const { value: sequence } = expectSuccess(sng.parse(data));
  assert.deepEqual(notes(sequence.tracks[0]!.events), [
    [0, 12, 16, 100],
    [32, 60, 16, 100],
  ]);
});

test('plays note bytes from 0x61 when the rest note is 0x60', () => {
  const data = oldSng({ tracks: [[0x00, 0x64, 0x10, 0x60, 0x64, 0x10, 0x61, 0x64, 0x10, 0x80]] });
  const { value: sequence } = expectSuccess(sng.parse(data));
  assert.deepEqual(notes(sequence.tracks[0]!.events), [
    [0, 12, 16, 100],
    [32, 109, 16, 100],
  ]);
});

test('plays note bytes from 0x60 when the rest note is 0x00', () => {
  const data = oldSng({ tracks: [[0x00, 0x64, 0x10, 0x70, 0x64, 0x10, 0x80]] });
  const { value: sequence } = expectSuccess(sng.parse(data, { restNote: 0x00 }));
  assert.deepEqual(notes(sequence.tracks[0]!.events), [[16, 124, 16, 100]]);
});

test('reads a length byte for the next note after 0x8C, also when the length is fixed', () => {
  const data = oldSng({ tracks: [[0x8b, 0x10, 0x30, 0x64, 0x8c, 0x30, 0x64, 0x20, 0x30, 0x64, 0x80]] });
  const { value: sequence } = expectSuccess(sng.parse(data));
  assert.deepEqual(notes(sequence.tracks[0]!.events), [
    [0, 60, 16, 100],
    [16, 60, 32, 100],
    [48, 60, 16, 100],
  ]);
});

test('gives a track one pitch bend range, and changes each range change (0xA8) into a pitch bend', () => {
  const data = oldSng({
    tracks: [[0xa8, 0x0c, 0x30, 0x64, 0x30, 0xa8, 0x18, 0x30, 0x64, 0x30, 0xa8, 0x00, 0x30, 0x64, 0x30, 0x80]],
    // Value 0x60 for 0x7f + 2 ticks: half of the range upward. /slop
    pitchBend: [[0xe0, 0x7f]],
  });
  const { value: sequence } = expectSuccess(sng.parse(data));
  const track = sequence.tracks[0]!;
  assert.equal(track.pitchBendRange, 24);
  assert.deepEqual(
    track.events.filter((event) => event.type === 'pitchBend'),
    [
      { type: 'pitchBend', tick: 0, amount: 0.25 },
      { type: 'pitchBend', tick: 48, amount: 0.5 },
      { type: 'pitchBend', tick: 96, amount: 0 },
    ],
  );
});

test('gives no pitch bends when the pitch bend range is 0', () => {
  const data = oldSng({ tracks: [[0xa8, 0x00, 0x30, 0x64, 0x30, 0x80]], pitchBend: [[0xe0, 0x7f]] });
  const { value: sequence } = expectSuccess(sng.parse(data));
  const track = sequence.tracks[0]!;
  assert.equal(track.pitchBendRange, undefined);
  assert.deepEqual(track.events.filter((event) => event.type === 'pitchBend'), []);
});

test('makes the loops of the tracks into one loop of the sequence', () => {
  const data = oldSng({
    tracks: [
      [0x30, 0x64, 0x10, 0x95, 0xff, 0x32, 0x64, 0x20, 0x96],
      [0x30, 0x64, 0x08, 0x95, 0xff, 0x34, 0x64, 0x20, 0x96],
    ],
  });
  const { value: sequence, warnings } = expectSuccess(sng.parse(data));
  assert.deepEqual(warnings, []);
  assert.deepEqual(sequence.loop, { start: 16, end: 48 });
  assert.deepEqual(notes(sequence.tracks[1]!.events), [[0, 60, 8, 100], [8, 64, 32, 100], [40, 64, 32, 100]]);
});

test('makes volume and pitch bend streams into events where the value changes', () => {
  const data = oldSng({
    tracks: [[0x30, 0x64, 0x30, 0x80]],
    volume: [[0x7f, 0x7f, 0xe4, 0x02, 0x50]],
    pitchBend: [[0xc0, 0x80, 0x10, 0x60]],
  });
  const { value: sequence } = expectSuccess(sng.parse(data));
  assert.deepEqual(sequence.tracks[0]!.events, [
    { type: 'control', tick: 0, control: 'volume', value: 127 },
    { type: 'instrument', tick: 0, program: 0 },
    { type: 'note', tick: 0, length: 48, key: 60, velocity: 100 },
    { type: 'control', tick: 2, control: 'volume', value: 100 },
    { type: 'control', tick: 6, control: 'volume', value: 80 },
    { type: 'pitchBend', tick: 18, amount: 0.5 },
  ]);
});

test('puts drum notes on a percussion track, with a key for each entry of the drum table', () => {
  const data = binarySng({
    instruments: [40, 41, 42],
    master: [0x85, 0x64, 0x80],
    drums: [0, 0x01, 0, 0, 0x20, 0x24, 0, 0x02, 0, 0, 0xc0, 0x26],
    tracks: [[0x81, 0x00, 0xa6, 0x50, 0x30, 0x64, 0x10, 0x9e, 0x00, 0x00, 0x64, 0x10, 0x01, 0x64, 0x10, 0x9f, 0x30, 0x64, 0x10, 0x80]],
  });
  // This song has no rests. Without the parameter, the parser would find that 0x00 is the rest note. /slop
  const { value: sequence, warnings } = expectSuccess(sng.parse(data, { restNote: 0x60 }));
  assert.deepEqual(warnings, []);
  assert.deepEqual(sequence.tempo, [{ tick: 0, beatsPerMinute: 100 }]);
  // The volume (0xA6) applies to the channel, so it is also on the percussion track. The pan of each drum is from its /slop
  // entry. The instrument, the key and the envelope of the entry are for the drum kit. /slop
  // The last drum leaves its instrument (index 2, so 42) and its pan on the channel, so the note at tick 48 uses them. /slop
  assert.deepEqual(sequence.tracks, [
    {
      events: [
        { type: 'control', tick: 0, control: 'volume', value: 0x50 },
        { type: 'instrument', tick: 0, program: 40 },
        { type: 'note', tick: 0, length: 16, key: 60, velocity: 100 },
        { type: 'control', tick: 48, control: 'pan', value: 96 },
        { type: 'instrument', tick: 48, program: 42 },
        { type: 'note', tick: 48, length: 16, key: 60, velocity: 100 },
      ],
    },
    {
      percussion: true,
      events: [
        { type: 'control', tick: 0, control: 'volume', value: 0x50 },
        { type: 'note', tick: 16, length: 16, key: 36, velocity: 100, pan: 16 },
        { type: 'note', tick: 32, length: 16, key: 37, velocity: 100, pan: 96 },
        { type: 'control', tick: 48, control: 'pan', value: 96 },
      ],
    },
  ]);
});

test('lets a command of the track replace the instrument and the pan of a drum', () => {
  const data = binarySng({
    instruments: [40, 41],
    master: [0x85, 0x64, 0x80],
    drums: [0, 0x01, 0, 0, 0x20, 0x24],
    tracks: [[0x81, 0x00, 0x9c, 0x80, 0x9e, 0x00, 0x00, 0x64, 0x10, 0x9f, 0x81, 0x00, 0x9c, 0x80, 0x30, 0x64, 0x10, 0x80]],
  });
  const { value: sequence } = expectSuccess(sng.parse(data, { restNote: 0x60 }));
  assert.deepEqual(sequence.tracks[0]!.events, [
    { type: 'control', tick: 0, control: 'pan', value: 64 },
    { type: 'control', tick: 16, control: 'pan', value: 64 },
    { type: 'instrument', tick: 16, program: 40 },
    { type: 'note', tick: 16, length: 16, key: 60, velocity: 100 },
  ]);
});

test('puts the transpose of a drum on its percussion track as a coarse tune, and writes it again at the loop start', () => {
  const data = binarySng({
    instruments: [40],
    master: [0x85, 0x64, 0x80],
    drums: [0, 0x00, 0, 0, 0x80, 0x24],
    tracks: [[0x8d, 0x03, 0x30, 0x64, 0x10, 0x9e, 0x00, 0x00, 0x64, 0x10, 0x95, 0xff, 0x00, 0x64, 0x10, 0x96]],
  });
  const { value: sequence, warnings } = expectSuccess(sng.parse(data, { restNote: 0x60 }));
  assert.deepEqual(warnings, []);
  const tunes = (track: Track) => track.events.filter((event) => event.type === 'coarseTune');
  assert.deepEqual(tunes(sequence.tracks[0]!), []);
  assert.deepEqual(notes(sequence.tracks[0]!.events), [[0, 63, 16, 100]]);
  assert.deepEqual(tunes(sequence.tracks[1]!), [
    { type: 'coarseTune', tick: 16, semitones: 3 },
    { type: 'coarseTune', tick: 32, semitones: 3 },
  ]);
});

test('gives a track with only drum notes only a percussion track', () => {
  const data = binarySng({
    instruments: [40],
    master: [0x85, 0x64, 0x80],
    drums: [0, 0x00, 0, 0, 0x80, 0x24],
    tracks: [[0x9e, 0x00, 0x00, 0x64, 0x10, 0x80]],
  });
  const { value: sequence } = expectSuccess(sng.parse(data, { restNote: 0x60 }));
  assert.deepEqual(sequence.tracks, [{ percussion: true, events: [{ type: 'note', tick: 0, length: 16, key: 36, velocity: 100, pan: 64 }] }]);
});

test('keeps other commands as format-specific events', () => {
  const data = oldSng({ tracks: [[0x88, 0x01, 0x02, 0x03, 0x8a, 0x80]] });
  const { value: sequence, warnings } = expectSuccess(sng.parse(data));
  assert.deepEqual(warnings, []);
  assert.deepEqual(sequence.tracks[0]!.events, [
    { type: 'formatSpecific', tick: 0, format: 'sng', command: 0x88, name: 'Vibrato up', data: Uint8Array.of(1, 2, 3) },
    { type: 'formatSpecific', tick: 0, format: 'sng', command: 0x8a, name: 'Vibrato off', data: new Uint8Array(0) },
  ]);
});

test('keeps the master track when it has commands other than tempo', () => {
  const data = binarySng({ instruments: [], master: [0x85, 0x64, 0xaa, 0x01, 0x80], tracks: [[0x30, 0x64, 0x10, 0x80]] });
  const { value: sequence } = expectSuccess(sng.parse(data));
  assert.equal(sequence.tracks.length, 2);
  assert.deepEqual(sequence.tracks[0]!.events, [
    { type: 'formatSpecific', tick: 0, format: 'sng', command: 0xaa, name: 'Master effect', data: Uint8Array.of(1) },
  ]);
});

test('fails on data that is not SNG', () => {
  const unknown = oldSng({ tracks: [[0x30, 0x64, 0x10, 0xff, 0x80]] });
  const cases: [Uint8Array, RegExp][] = [
    [new Uint8Array(0x40), /not start with a known SNG header/],
    [unknown, /Track 1: the command 0xFF at .* is not known/],
    [oldSng({ tracks: [[0x30, 0x64, 0x10]] }).subarray(0, 0x41), /Cannot read/],
  ];
  for (const [data, error] of cases) {
    const result = sng.parse(data);
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, error);
  }
});

test('probe finds a sequence, and gives the length to the end of its last track', () => {
  const sequence = oldSng({ tracks: [[0x30, 0x64, 0x10, 0x80], [0x32, 0x64, 0x10, 0x80]] });
  const data = new Uint8Array(8 + sequence.length + 0x40);
  data.set(sequence, 8);
  const reader = new ByteReader(data);
  assert.deepEqual(sng.probe!(reader, 8), { length: 0x38 });
  assert.equal(sng.probe!(reader, 0), null);
  assert.equal(sng.probe!(reader, 12), null);
});

test('probe does not find a header with no tracks', () => {
  const data = oldSng({ tracks: [[0x30, 0x64, 0x10, 0x80], [0x32, 0x64, 0x10, 0x80]] });
  data.fill(0, 0x18, 0x20);
  assert.equal(sng.probe!(new ByteReader(data), 0), null);
});

test('probe does not find a header whose tables are not in their places', () => {
  const data = oldSng({ tracks: [[0x30, 0x64, 0x10, 0x80]] });
  new DataView(data.buffer).setUint32(8, 0x20);
  assert.equal(sng.probe!(new ByteReader(data), 0), null);
});

test('reads the hexen header, and uses 0x00 as the rest note in it', () => {
  const data = hexenSng({ tracks: [[0x80], [0x00, 0x64, 0x10, 0x30, 0x64, 0x10, 0x80]], volume: [undefined, [0x40]] });
  const { value: sequence } = expectSuccess(sng.parse(data));
  assert.deepEqual(notes(sequence.tracks.flatMap((track) => track.events)), [[16, 60, 16, 100]]);
});

test('isSngStart accepts the start of each header variant', () => {
  const start = (data: Uint8Array) => isSngStart(data.subarray(0, SNG_START_LENGTH));
  assert.equal(start(oldSng({ tracks: [[0x80], [0x80]] })), true);
  assert.equal(start(hexenSng({ tracks: [[0x80], [0x80]] })), true);
  assert.equal(start(binarySng({ tracks: [[0x80]], instruments: [0], master: [0x80] })), true);
});

test('isSngStart refuses other data', () => {
  const start = (data: Uint8Array) => isSngStart(data.subarray(0, SNG_START_LENGTH));
  assert.equal(start(new Uint8Array(SNG_START_LENGTH)), false);
  const tooManyTracks = oldSng({ tracks: [[0x80]] });
  tooManyTracks[3] = 0x41;
  assert.equal(start(tooManyTracks), false);
  const wrongTable = oldSng({ tracks: [[0x80], [0x80]] });
  wrongTable[0xb] = wrongTable[0xb]! + 4;
  assert.equal(start(wrongTable), false);
});
