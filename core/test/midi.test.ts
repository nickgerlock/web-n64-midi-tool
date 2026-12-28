import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeMidi } from '../src/midi.ts';
import type { Sequence, SequenceEvent, Track } from '../src/song.ts';
import { expectSuccess } from './expect-success.ts';
import { musicEvents, readMidi } from './midi-reader.ts';

function sequence(tracks: Track[], extra: Partial<Sequence> = {}): Sequence {
  return { ticksPerBeat: 480, tempo: [], tracks, ...extra };
}

function track(events: SequenceEvent[], extra: Partial<Track> = {}): Track {
  return { events, ...extra };
}

function note(tick: number, length: number, key = 60, extra: object = {}): SequenceEvent {
  return { type: 'note', tick, length, key, velocity: 100, ...extra };
}

test('writes the exact bytes of an empty sequence', () => {
  const { value: bytes, warnings } = expectSuccess(writeMidi(sequence([])));
  assert.deepEqual(
    [...bytes],
    [
      ...[0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 1, 0x01, 0xe0],
      ...[0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 4, 0x00, 0xff, 0x2f, 0x00],
    ],
  );
  assert.deepEqual(warnings, []);
});

test('writes a header with one track more than the sequence', () => {
  const midi = readMidi(expectSuccess(writeMidi(sequence([track([]), track([])]))).value);
  assert.equal(midi.format, 1);
  assert.equal(midi.ticksPerBeat, 480);
  assert.equal(midi.tracks.length, 3);
});

test('writes a note as a note-on and a note-off', () => {
  const midi = readMidi(expectSuccess(writeMidi(sequence([track([note(0, 480)])]))).value);
  assert.deepEqual(musicEvents(midi.tracks[1]!), [
    { tick: 0, kind: 'noteOn', channel: 0, key: 60, velocity: 100 },
    { tick: 480, kind: 'noteOff', channel: 0, key: 60 },
  ]);
});

test('ends every track at the end of the sequence', () => {
  const midi = readMidi(expectSuccess(writeMidi(sequence([track([note(0, 100)]), track([note(0, 960)])]))).value);
  for (const events of midi.tracks) assert.deepEqual(events.at(-1), { tick: 960, kind: 'meta', type: 0x2f, data: [] });
});

test('writes tempo changes in the first track', () => {
  const midi = readMidi(expectSuccess(writeMidi(sequence([], { tempo: [{ tick: 0, beatsPerMinute: 120 }, { tick: 480, beatsPerMinute: 60 }] }))).value);
  const tempo = midi.tracks[0]!.filter((e) => e.kind === 'meta' && e.type === 0x51);
  assert.deepEqual(tempo, [
    { tick: 0, kind: 'meta', type: 0x51, data: [0x07, 0xa1, 0x20] },
    { tick: 480, kind: 'meta', type: 0x51, data: [0x0f, 0x42, 0x40] },
  ]);
});

test('writes a tempo ramp as steps', () => {
  const midi = readMidi(expectSuccess(writeMidi(sequence([], { tempo: [{ tick: 0, beatsPerMinute: 120 }, { tick: 480, beatsPerMinute: 60, rampLength: 480 }] }))).value);
  const tempo = midi.tracks[0]!.filter((e) => e.kind === 'meta' && e.type === 0x51);
  assert.equal(tempo.length, 1 + 33);
  assert.deepEqual(tempo.at(-1), { tick: 960, kind: 'meta', type: 0x51, data: [0x0f, 0x42, 0x40] });
});

test('marks the loop with loopStart and loopEnd markers', () => {
  const text = (name: string) => Array.from(name, (c) => c.charCodeAt(0));
  const midi = readMidi(expectSuccess(writeMidi(sequence([track([note(0, 960)])], { loop: { start: 480 } }))).value);
  const markers = midi.tracks[0]!.filter((e) => e.kind === 'meta' && e.type === 0x06);
  assert.deepEqual(markers, [
    { tick: 480, kind: 'meta', type: 0x06, data: text('loopStart') },
    { tick: 960, kind: 'meta', type: 0x06, data: text('loopEnd') },
  ]);
});

test('gives tracks their own channels, and does not use channel 10 for them', () => {
  const tracks = Array.from({ length: 11 }, () => track([note(0, 10)]));
  const midi = readMidi(expectSuccess(writeMidi(sequence(tracks))).value);
  const channels = midi.tracks.slice(1).map((events) => musicEvents(events)[0]!).map((e) => ('channel' in e ? e.channel : -1));
  assert.deepEqual(channels, [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11]);
});

test('puts percussion tracks on channel 10', () => {
  const midi = readMidi(expectSuccess(writeMidi(sequence([track([note(0, 10)], { percussion: true }), track([note(0, 10)])]))).value);
  assert.equal((musicEvents(midi.tracks[1]!)[0] as { channel: number }).channel, 9);
  assert.equal((musicEvents(midi.tracks[2]!)[0] as { channel: number }).channel, 0);
});

test('warns when tracks must share channels', () => {
  const { warnings } = expectSuccess(writeMidi(sequence(Array.from({ length: 16 }, () => track([])))));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /16 tracks need a channel, but MIDI has only 15/);
});

test('puts the other percussion tracks on free channels, and makes them drum channels with a GS message', () => {
  const drums = () => track([note(0, 10)], { percussion: true });
  const { value, warnings } = expectSuccess(writeMidi(sequence([drums(), track([note(0, 10)]), drums()])));
  assert.deepEqual(warnings, []);
  const midi = readMidi(value);
  const channels = midi.tracks.slice(1).map((events) => (musicEvents(events).find((e) => e.kind === 'noteOn') as { channel: number }).channel);
  assert.deepEqual(channels, [9, 0, 1]);
  assert.deepEqual(midi.tracks[1]!.filter((e) => e.kind === 'sysex'), []);
  // Channel 2 (number 1) is part 2. The checksum makes the sum of the address, the data and the checksum a multiple of 128. /slop
  assert.deepEqual(midi.tracks[3]!.filter((e) => e.kind === 'sysex'), [{ tick: 0, kind: 'sysex', data: [0x41, 0x10, 0x42, 0x12, 0x40, 0x12, 0x15, 0x01, 0x18, 0xf7] }]);
});

test('warns when percussion tracks share channel 10 because no other channel is free', () => {
  const tracks = [...Array.from({ length: 14 }, () => track([])), ...Array.from({ length: 3 }, () => track([], { percussion: true }))];
  const { warnings } = expectSuccess(writeMidi(sequence(tracks)));
  assert.deepEqual(warnings, ['2 percussion tracks share channel 10, because no other channel is free. They can change the controls of each other.']);
});

test('stops a note before the next note on the same key starts at the same tick', () => {
  const midi = readMidi(expectSuccess(writeMidi(sequence([track([note(0, 480), note(480, 480)])]))).value);
  assert.deepEqual(
    musicEvents(midi.tracks[1]!).map((e) => `${e.tick} ${e.kind}`),
    ['0 noteOn', '480 noteOff', '480 noteOn', '960 noteOff'],
  );
});

test('stops an overlapped note early, and warns', () => {
  const { value: bytes, warnings } = expectSuccess(writeMidi(sequence([track([note(0, 960), note(480, 480)])])));
  assert.deepEqual(
    musicEvents(readMidi(bytes).tracks[1]!).map((e) => `${e.tick} ${e.kind}`),
    ['0 noteOn', '480 noteOff', '480 noteOn', '960 noteOff'],
  );
  assert.match(warnings[0]!, /^Track 1: some notes overlapped a later note on the same key/);
});

test('leaves out notes that cannot be written, and warns', () => {
  const { value: bytes, warnings } = expectSuccess(writeMidi(sequence([track([note(0, 10, 60.5), note(0, 0, 60), note(0, 10, 61)])])));
  assert.equal(musicEvents(readMidi(bytes).tracks[1]!).length, 2);
  assert.equal(warnings.length, 2);
});

test('moves notes outside the MIDI key range by whole octaves, and warns', () => {
  const { value: bytes, warnings } = expectSuccess(writeMidi(sequence([track([note(0, 10, -2), note(20, 10, 138)])])));
  assert.deepEqual(
    musicEvents(readMidi(bytes).tracks[1]!).filter((event) => event.kind === 'noteOn').map((event) => (event as { key: number }).key),
    [10, 126],
  );
  assert.deepEqual(warnings, ['Track 1: some notes had keys that were not from 0 to 127, so the writer moved them by whole octaves into that range.']);
});

test('moves a melodic track by whole octaves into the key range, and tunes the channel back with RPN 2', () => {
  // An octave doubling below key 0, as in Hexen: the two notes must stay on different keys. /slop
  const { value: bytes, warnings } = expectSuccess(writeMidi(sequence([track([note(0, 10, -4), note(0, 10, 8)])])));
  const events = readMidi(bytes).tracks[1]!.filter((e) => e.kind !== 'meta');
  assert.deepEqual(
    events.filter((e) => e.kind === 'control').map((e) => (e.kind === 'control' ? [e.tick, e.controller, e.value] : [])),
    [
      // RPN 2 (coarse tuning): 64 - 12. /slop
      [0, 101, 0], [0, 100, 2], [0, 6, 52], [0, 38, 0], [0, 101, 127], [0, 100, 127],
      // RPN 0 (pitch bend range): 2 semitones. /slop
      [0, 101, 0], [0, 100, 0], [0, 6, 2], [0, 38, 0], [0, 101, 127], [0, 100, 127],
    ],
  );
  assert.deepEqual(events.filter((e) => e.kind === 'noteOn').map((e) => (e as { key: number }).key), [8, 20]);
  assert.deepEqual(warnings, [
    'Track 1: its keys go from -4 to 8, but MIDI keys go from 0 to 127. Thus the keys move 1 octave up, and the channel is tuned 1 octave down (RPN 2), so that the notes sound as in the game. A synthesizer that ignores RPN 2 plays them 1 octave too high.',
  ]);
});

test('adds the octaves of the move to the coarse tune changes of the track', () => {
  const events: SequenceEvent[] = [note(0, 10, 130), { type: 'coarseTune', tick: 0, semitones: 2 }, note(20, 10, 60)];
  const midi = readMidi(expectSuccess(writeMidi(sequence([track(events)]))).value);
  const dataEntries = midi.tracks[1]!.filter((e) => e.kind === 'control' && e.controller === 6).map((e) => (e as { value: number }).value);
  // The keys move 1 octave down, so the coarse tuning is 64 + 2 + 12. Then the pitch bend range (2). /slop
  assert.deepEqual(dataEntries, [64 + 2 + 12, 2]);
});

test('moves each note of a percussion track by itself, because a key selects a drum', () => {
  const { value: bytes, warnings } = expectSuccess(writeMidi(sequence([track([note(0, 10, -2), note(20, 10, 40)], { percussion: true })])));
  assert.deepEqual(musicEvents(readMidi(bytes).tracks[1]!).filter((e) => e.kind === 'noteOn').map((e) => (e as { key: number }).key), [10, 40]);
  assert.deepEqual(warnings, ['Track 1: some notes had keys that were not from 0 to 127, so the writer moved them by whole octaves into that range.']);
});

test('changes a velocity of 0 to 1', () => {
  const { value: bytes, warnings } = expectSuccess(writeMidi(sequence([track([note(0, 10, 60, { velocity: 0 })])])));
  assert.deepEqual(musicEvents(readMidi(bytes).tracks[1]!)[0], { tick: 0, kind: 'noteOn', channel: 0, key: 60, velocity: 1 });
  assert.match(warnings[0]!, /velocity/);
});

test('writes instruments, with banks and with numbers above 127', () => {
  const midi = readMidi(
    expectSuccess(writeMidi(sequence([track([
      { type: 'instrument', tick: 0, program: 5 },
      { type: 'instrument', tick: 10, program: 3, bank: 2 },
      { type: 'instrument', tick: 20, program: 130 },
    ])]))).value,
  );
  assert.deepEqual(musicEvents(midi.tracks[1]!), [
    { tick: 0, kind: 'program', channel: 0, program: 5 },
    { tick: 10, kind: 'control', channel: 0, controller: 0, value: 2 },
    { tick: 10, kind: 'control', channel: 0, controller: 32, value: 0 },
    { tick: 10, kind: 'program', channel: 0, program: 3 },
    { tick: 20, kind: 'control', channel: 0, controller: 0, value: 0 },
    { tick: 20, kind: 'control', channel: 0, controller: 32, value: 1 },
    { tick: 20, kind: 'program', channel: 0, program: 2 },
  ]);
});

test('starts each track with its pitch bend range', () => {
  const midi = readMidi(expectSuccess(writeMidi(sequence([track([], { pitchBendRange: 12 }), track([])]))).value);
  const range = (events: typeof midi.tracks[number]) =>
    events.filter((e) => e.kind === 'control').map((e) => (e as { controller: number; value: number }))
      .map((e) => [e.controller, e.value]);
  assert.deepEqual(range(midi.tracks[1]!), [[101, 0], [100, 0], [6, 12], [38, 0], [101, 127], [100, 127]]);
  assert.deepEqual(range(midi.tracks[2]!)[2], [6, 2]);
});

test('writes a coarse tune change as RPN 2, with 64 for no change, before the note at the same tick', () => {
  const events: SequenceEvent[] = [{ type: 'coarseTune', tick: 480, semitones: -3 }, note(480, 10)];
  const midi = readMidi(expectSuccess(writeMidi(sequence([track(events, { percussion: true })]))).value);
  const atTick = midi.tracks[1]!.filter((e) => e.tick === 480 && e.kind !== 'meta').map((e) => (e.kind === 'control' ? [e.controller, e.value] : e.kind));
  assert.deepEqual(atTick, [[101, 0], [100, 2], [6, 61], [38, 0], [101, 127], [100, 127], 'noteOn']);
});

test('writes pitch bends as 14-bit values', () => {
  const bends = [-1, 0, 1].map((amount, i): SequenceEvent => ({ type: 'pitchBend', tick: i, amount }));
  const midi = readMidi(expectSuccess(writeMidi(sequence([track(bends)]))).value);
  assert.deepEqual(musicEvents(midi.tracks[1]!).map((e) => (e as { value: number }).value), [0, 8192, 16383]);
});

test('writes a glide as a pitch bend ramp before the note', () => {
  const ticksPerBeat = 32;
  const glide = note(0, 64, 62, { glide: { fromKey: 60, length: 4 } });
  const midi = readMidi(expectSuccess(writeMidi(sequence([track([glide], { pitchBendRange: 2 })], { ticksPerBeat }))).value);
  assert.deepEqual(
    musicEvents(midi.tracks[1]!).slice(0, 6),
    [
      { tick: 0, kind: 'pitchBend', channel: 0, value: 0 },
      { tick: 0, kind: 'noteOn', channel: 0, key: 62, velocity: 100 },
      { tick: 1, kind: 'pitchBend', channel: 0, value: 2048 },
      { tick: 2, kind: 'pitchBend', channel: 0, value: 4096 },
      { tick: 3, kind: 'pitchBend', channel: 0, value: 6144 },
      { tick: 4, kind: 'pitchBend', channel: 0, value: 8192 },
    ],
  );
});

test('adds a glide to the pitch bend of the track', () => {
  const events: SequenceEvent[] = [{ type: 'pitchBend', tick: 0, amount: 0.5 }, note(10, 100, 60, { glide: { fromKey: 61, length: 1 } })];
  const midi = readMidi(expectSuccess(writeMidi(sequence([track(events, { pitchBendRange: 2 })], { ticksPerBeat: 1 }))).value);
  const bends = musicEvents(midi.tracks[1]!).filter((event) => event.kind === 'pitchBend');
  // The track bends 1 semitone; the glide adds 1 semitone, and then goes back to 0. /slop
  assert.deepEqual(bends.map((event) => [event.tick, (event as { value: number }).value]), [[0, 12287], [10, 16383], [11, 12287]]);
});

test('uses a larger pitch bend range if a glide needs it', () => {
  const glide = note(0, 100, 72, { glide: { fromKey: 60, length: 10 } });
  const midi = readMidi(expectSuccess(writeMidi(sequence([track([glide], { pitchBendRange: 2 })]))).value);
  const range = midi.tracks[1]!.find((event) => event.kind === 'control' && event.controller === 6);
  assert.deepEqual(range, { tick: 0, kind: 'control', channel: 0, controller: 6, value: 12 });
  assert.deepEqual(musicEvents(midi.tracks[1]!)[0], { tick: 0, kind: 'pitchBend', channel: 0, value: 0 });
});

test('stops a glide when the next note starts', () => {
  const events = [note(0, 10, 62, { glide: { fromKey: 60, length: 100 } }), note(10, 10, 64)];
  const midi = readMidi(expectSuccess(writeMidi(sequence([track(events, { pitchBendRange: 2 })], { ticksPerBeat: 1 }))).value);
  const bends = musicEvents(midi.tracks[1]!).filter((event) => event.kind === 'pitchBend');
  assert.deepEqual(bends.at(-1), { tick: 10, kind: 'pitchBend', channel: 0, value: 8192 });
});

test('writes legato notes with the legato controller, and starts each one before the previous note stops', () => {
  const events = [note(0, 10, 60), note(10, 10, 62, { legato: true }), note(20, 10, 64)];
  const midi = readMidi(expectSuccess(writeMidi(sequence([track(events)]))).value);
  assert.deepEqual(
    musicEvents(midi.tracks[1]!).map((event) => [event.tick, event.kind, 'key' in event ? event.key : (event as { value: number }).value]),
    [
      [0, 'noteOn', 60],
      [10, 'control', 127],
      [10, 'noteOn', 62],
      [10, 'noteOff', 60],
      [20, 'noteOff', 62],
      [20, 'control', 0],
      [20, 'noteOn', 64],
      [30, 'noteOff', 64],
    ],
  );
});

test('writes controls with their MIDI controller numbers', () => {
  const names = ['volume', 'pan', 'expression', 'reverb', 'chorus', 'modulation'] as const;
  const controls = names.map((control, i): SequenceEvent => ({ type: 'control', tick: i, control, value: 50 }));
  const midi = readMidi(expectSuccess(writeMidi(sequence([track(controls)]))).value);
  assert.deepEqual(musicEvents(midi.tracks[1]!).map((e) => (e as { controller: number }).controller), [7, 10, 11, 91, 93, 1]);
});

test('writes a control ramp as one step for each value', () => {
  const midi = readMidi(
    expectSuccess(writeMidi(sequence([track([
      { type: 'control', tick: 0, control: 'volume', value: 0 },
      { type: 'control', tick: 0, control: 'volume', value: 127, rampLength: 480 },
    ])]))).value,
  );
  const values = musicEvents(midi.tracks[1]!).map((e) => [e.tick, (e as { value: number }).value]);
  assert.deepEqual(values.slice(0, 2), [[0, 0], [0, 0]]);
  assert.deepEqual(values.at(-1), [479, 127]);
  assert.equal(values.length, 2 + 127);
});

test('stops a ramp at the next event of the same control', () => {
  const midi = readMidi(
    expectSuccess(writeMidi(sequence([track([
      { type: 'control', tick: 0, control: 'volume', value: 127, rampLength: 1000 },
      { type: 'control', tick: 100, control: 'volume', value: 10 },
    ])]))).value,
  );
  const events = musicEvents(midi.tracks[1]!);
  assert.ok(events.slice(0, -1).every((e) => e.tick < 100));
  assert.deepEqual(events.at(-1), { tick: 100, kind: 'control', channel: 0, controller: 7, value: 10 });
});

test('writes the pan of a note, then goes back to the pan of the track', () => {
  const midi = readMidi(
    expectSuccess(writeMidi(sequence([track([
      { type: 'control', tick: 0, control: 'pan', value: 64 },
      note(0, 100, 60, { pan: 0 }),
      note(200, 100, 62),
    ])]))).value,
  );
  assert.deepEqual(musicEvents(midi.tracks[1]!).map((e) => `${e.tick} ${e.kind} ${'value' in e ? e.value : ''}`.trim()), [
    '0 control 64',
    '0 control 0',
    '0 noteOn',
    '100 noteOff',
    '100 control 64',
    '200 noteOn',
    '300 noteOff',
  ]);
});

test('warns when notes with different pans play at the same time', () => {
  const { warnings } = expectSuccess(writeMidi(sequence([track([note(0, 100, 60, { pan: 0 }), note(50, 100, 62, { pan: 127 })])])));
  assert.ok(warnings.some((w) => /different pan or volume play at the same time/.test(w)));
});

test('changes control values that are not valid, and warns', () => {
  const { value: bytes, warnings } = expectSuccess(writeMidi(sequence([track([{ type: 'control', tick: 0, control: 'volume', value: 200 }])])));
  assert.deepEqual(musicEvents(readMidi(bytes).tracks[1]!)[0], { tick: 0, kind: 'control', channel: 0, controller: 7, value: 127 });
  assert.match(warnings[0]!, /volume values/);
});

test('does not write format-specific events', () => {
  const event: SequenceEvent = { type: 'formatSpecific', tick: 0, format: 'test', command: 1, data: new Uint8Array() };
  const midi = readMidi(expectSuccess(writeMidi(sequence([track([event])]))).value);
  assert.deepEqual(musicEvents(midi.tracks[1]!), []);
});

test('writes the track name', () => {
  const midi = readMidi(expectSuccess(writeMidi(sequence([track([], { name: 'Bass' })]))).value);
  assert.deepEqual(midi.tracks[1]![0], { tick: 0, kind: 'meta', type: 0x03, data: [0x42, 0x61, 0x73, 0x73] });
});

test('divides all times if there are too many ticks per beat, and warns', () => {
  const { value: bytes, warnings } = expectSuccess(writeMidi({ ticksPerBeat: 0x10000, tempo: [], tracks: [track([note(0, 0x10000)])] }));
  const midi = readMidi(bytes);
  assert.equal(midi.ticksPerBeat, 0x5555);
  assert.equal(musicEvents(midi.tracks[1]!)[1]!.tick, 0x5555);
  assert.match(warnings[0]!, /divided all times by 3/);
});
