import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ByteReader } from '../src/bytes.ts';
import { konami, konamiLzSequenceFiles } from '../src/sequence-formats/konami.ts';
import type { NoteEvent, Sequence, Track } from '../src/song.ts';
import { expectSuccess } from './expect-success.ts';

const word = (value: number) => [value >> 8, value & 0xff];

/** Makes a sequence with a plain header: one offset for each track. Each track must end with 0xFF. /slop */
function plainSequence(tracks: number[][]): Uint8Array {
  let offset = tracks.length * 2;
  const header = tracks.flatMap((track) => {
    const start = offset;
    offset += track.length;
    return word(start);
  });
  return new Uint8Array([...header, ...tracks.flat()]);
}

/** Makes a sequence with a checked header: the offsets, the number of bytes after the header and their sum. /slop */
function checkedSequence(tracks: number[][]): Uint8Array {
  const headerSize = (tracks.length + 2) * 2;
  let offset = headerSize;
  const offsets = tracks.flatMap((track) => {
    const start = offset;
    offset += track.length;
    return word(start);
  });
  const body = tracks.flat();
  const sum = body.reduce((total, byte) => total + byte, 0) & 0xffff;
  return new Uint8Array([...offsets, ...word(body.length), ...word(sum), ...body]);
}

function parse(bytes: Uint8Array): Sequence {
  return expectSuccess(konami.parse(bytes, undefined)).value;
}

function track(sequence: Sequence, name: string): Track {
  const found = sequence.tracks.find((candidate) => candidate.name === name);
  assert.ok(found, `There is no track "${name}"`);
  return found;
}

function notes(sequence: Sequence, name: string): Omit<NoteEvent, 'type'>[] {
  return track(sequence, name).events.flatMap((event) => {
    if (event.type !== 'note') return [];
    const { type: _, ...note } = event;
    return [note];
  });
}

test('reads a note with a duration, a gate in 1/128 of the duration and a velocity', () => {
  // Key 0x30, duration 48, gate 64 (half), velocity 0x80 | 100. /slop
  const sequence = parse(plainSequence([[0xd0, 120, 0x30, 48, 64, 0x80 | 100, 0xff]]));
  assert.deepEqual(notes(sequence, 'Track 1'), [{ tick: 0, length: 24, key: 0x30, velocity: 100 }]);
  assert.deepEqual(sequence.tempo, [{ tick: 0, beatsPerMinute: 120 }]);
  assert.equal(sequence.ticksPerBeat, 48);
});

test('repeats the duration for a note from 0x68, and the gate when no gate byte comes', () => {
  // The second note is 0x68 + 0x32: duration 24 again. It has no gate byte (0xE4 is a velocity), so the gate is 127. /slop
  const sequence = parse(plainSequence([[0x30, 24, 127, 100, 0x68 + 0x32, 0xe4, 0xff]]));
  assert.deepEqual(notes(sequence, 'Track 1'), [
    { tick: 0, length: 23, key: 0x30, velocity: 100 },
    { tick: 24, length: 23, key: 0x32, velocity: 100 },
  ]);
});

test('ties a note with gate 0 into the next note', () => {
  // Gate 0: the same key continues the note, and another key is legato. A velocity from 0x80 tells that no gate comes. /slop
  const sequence = parse(plainSequence([[0x30, 24, 0, 100, 0x30, 24, 0x80 | 100, 0x34, 24, 127, 100, 0xff]]));
  assert.deepEqual(notes(sequence, 'Track 1'), [
    { tick: 0, length: 48, key: 0x30, velocity: 100 },
    { tick: 48, length: 23, key: 0x34, velocity: 100, legato: true },
  ]);
});

test('makes a tied note longer with 0xF3 and stops it with 0xF2', () => {
  const sequence = parse(plainSequence([[0x30, 24, 0, 100, 0xf3, 24, 64, 0x34, 24, 0, 100, 0xf2, 24, 0xff]]));
  assert.deepEqual(notes(sequence, 'Track 1'), [
    { tick: 0, length: 36, key: 0x30, velocity: 100 },
    { tick: 48, length: 24, key: 0x34, velocity: 100 },
  ]);
});

test('plays a counted loop and adds the velocity step after each pass', () => {
  // 0xE7, a note, 0xE8 with count 3 and velocity step -10: three passes. /slop
  const sequence = parse(plainSequence([[0xe7, 0x30, 12, 64, 100, 0xe8, 3, 0x100 - 10, 0, 0xff]]));
  assert.deepEqual(notes(sequence, 'Track 1').map((note) => [note.tick, note.velocity]), [[0, 100], [12, 90], [24, 80]]);
});

test('makes the loop of the sequence from a jump that repeats forever', () => {
  const sequence = parse(plainSequence([[0xd5, 0x80, 0x30, 12, 64, 100, 0xeb, 0x32, 12, 64, 100, 0xec, 0xff]]));
  assert.deepEqual(sequence.loop, { start: 12, end: 24 });
  assert.deepEqual(notes(sequence, 'Track 1').map((note) => note.tick), [0, 12]);
});

test('puts drums on their own percussion track', () => {
  // 0x48 is the first drum. 0x67 takes the number of the drum from the next byte. /slop
  const sequence = parse(plainSequence([[0x48, 12, 64, 100, 0x67, 0x50, 12, 0x80 | 100, 0x30, 12, 0x80 | 100, 0xff]]));
  assert.equal(track(sequence, 'Track 1 drums').percussion, true);
  assert.deepEqual(notes(sequence, 'Track 1 drums').map((note) => note.key), [36, 44]);
  assert.deepEqual(notes(sequence, 'Track 1').map((note) => note.key), [0x30]);
});

test('reads 0xDC with the size of the driver rule, and finds the sequence without the rule', () => {
  // With 2 bytes for 0xDC, a command (0xD5) comes after it. /slop
  const bytes = checkedSequence([[0xdc, 1, 0, 0xd5, 0x80, 0x30, 12, 64, 100, 0xff], [0x32, 12, 64, 100, 0xff]]);
  assert.deepEqual(konami.probe?.(new ByteReader(bytes), 0), { length: bytes.length });
  const sequence = expectSuccess(konami.parse(bytes, { dcRule: { kind: 'fixed', size: 2 } })).value;
  assert.deepEqual(notes(sequence, 'Track 1').map((note) => note.key), [0x30]);
  assert.deepEqual(notes(sequence, 'Track 2').map((note) => note.key), [0x32]);
});

test('reads 0xDC with the size of its sub-command', () => {
  const bytes = checkedSequence([[0xdc, 0x0d, 1, 0, 0x30, 12, 64, 100, 0xff]]);
  const sequence = expectSuccess(konami.parse(bytes, { dcRule: { kind: 'subCommands', sizes: { 0x0d: 3 } } })).value;
  assert.deepEqual(notes(sequence, 'Track 1').map((note) => note.key), [0x30]);
});

test('stops a track at 0xDC when the size is not known, and warns', () => {
  const bytes = checkedSequence([[0x31, 12, 64, 100, 0xdc, 1, 0, 0xd5, 0x80, 0x30, 12, 64, 100, 0xff], [0x32, 12, 64, 100, 0xff]]);
  const { value: sequence, warnings } = expectSuccess(konami.parse(bytes, undefined));
  assert.deepEqual(notes(sequence, 'Track 1').map((note) => note.key), [0x31]);
  assert.deepEqual(notes(sequence, 'Track 2').map((note) => note.key), [0x32]);
  assert.deepEqual(warnings, [
    'Track 1: it has the command 0xDC, but the sound driver of this ROM is not known, so the size of the command is not known. The track stops at tick 12.',
  ]);
  const subCommand = konami.parse(checkedSequence([[0xdc, 0x02, 0, 0xff]]), { dcRule: { kind: 'subCommands', sizes: { 0x0d: 3 } } });
  assert.match(expectSuccess(subCommand).warnings[0]!, /the sub-command 0x2 is not known/);
});

test('moves the key of the coarse tune and the fine tune to the pitch bend', () => {
  // 0xDF +2 semitones, 0xE0 +32 (1/2 semitone). /slop
  const sequence = parse(plainSequence([[0xdf, 2, 0xe0, 32, 0x30, 12, 64, 100, 0xff]]));
  const events = track(sequence, 'Track 1').events;
  assert.deepEqual(events.find((event) => event.type === 'pitchBend'), { type: 'pitchBend', tick: 0, amount: 0.25 });
  assert.equal(notes(sequence, 'Track 1')[0]?.key, 0x32);
});

test('does not recognize data that is not a sequence', () => {
  const probe = (bytes: number[]) => konami.probe?.(new ByteReader(new Uint8Array(bytes)), 0) ?? null;
  // A track that does not end just before the next track. /slop
  assert.equal(probe([0, 4, 0, 9, 0x30, 12, 100, 0xff, 0x30, 12, 100, 0xff]), null);
  // A note with duration 0. /slop
  assert.equal(probe([0, 2, 0x30, 0, 100, 0xff]), null);
  // A track without notes. /slop
  assert.equal(probe([0, 2, 0xf2, 12, 0xff]), null);
});

test('recognizes a Konami LZ file only if it starts with a sequence header', () => {
  const file = (header: number[]) => new ByteReader(new Uint8Array([0, 0, 0, 4 + 1 + header.length, 0x80 | header.length, ...header]));
  assert.deepEqual(konamiLzSequenceFiles.probe?.(file([0, 4, 0, 9]), 0), {});
  assert.equal(konamiLzSequenceFiles.probe?.(file([0, 3, 0, 9]), 0), null);
  assert.equal(konamiLzSequenceFiles.probe?.(file([0, 8, 0, 4, 0, 0, 0, 0]), 0), null);
});

test('keeps tracks in one sequence if their tempos only drift, and splits tracks whose tempos phase', () => {
  const firstTrack = [0xd0, 120, 0x30, 48, 127, 100, 0xd0, 100, 0x30, 192, 127, 100, 0xff];
  // The tempo change is 1 tick later than in Track 1. Then the tracks continue with the same tempo. /slop
  const oneTickLater = [0xd0, 120, 0x30, 49, 127, 100, 0xd0, 100, 0x30, 191, 127, 100, 0xff];
  const near = expectSuccess(konami.parse(plainSequence([firstTrack, oneTickLater]), undefined));
  assert.deepEqual(near.warnings, []);
  assert.equal(near.value.tempoParts, undefined);
  assert.deepEqual(near.value.tempo, [
    { tick: 0, beatsPerMinute: 120 },
    { tick: 48, beatsPerMinute: 100 },
  ]);
  const slow = [0xd0, 70, 0x30, 192, 127, 100, 0xff];
  const far = expectSuccess(konami.parse(plainSequence([[0xd0, 120, 0x30, 192, 127, 100, 0xff], slow]), undefined));
  assert.deepEqual(far.warnings, []);
  assert.deepEqual(
    far.value.tempoParts?.map((part) => ({ tempo: part.tempo, tracks: part.tracks.map((track) => track.name) })),
    [
      { tempo: [{ tick: 0, beatsPerMinute: 120 }], tracks: ['Track 1'] },
      { tempo: [{ tick: 0, beatsPerMinute: 70 }], tracks: ['Track 2'] },
    ],
  );
  assert.deepEqual(far.value.tracks.map((track) => track.name), ['Track 1', 'Track 2']);
});

test('splits looped tracks whose loops move apart on each pass', () => {
  // Both loops are 48 ticks long, but Track 2 plays them at a different tempo. /slop
  const looped = (tempo: number) => [0xd0, tempo, 0xeb, 0x30, 48, 127, 100, 0xec, 0xff];
  const same = expectSuccess(konami.parse(plainSequence([looped(100), looped(100)]), undefined));
  assert.equal(same.value.tempoParts, undefined);
  const phasing = expectSuccess(konami.parse(plainSequence([looped(100), looped(101)]), undefined));
  assert.equal(phasing.value.tempoParts?.length, 2);
});

test('starts the tempo at 128, as the driver does, when a track sets no tempo at tick 0', () => {
  const sequence = parse(plainSequence([[0x30, 48, 127, 100, 0xd0, 100, 0x30, 48, 127, 100, 0xff]]));
  assert.deepEqual(sequence.tempo, [
    { tick: 0, beatsPerMinute: 128 },
    { tick: 48, beatsPerMinute: 100 },
  ]);
});

test('stretches the notes of a track at half the tempo to the ticks of the first track of its tempo part', () => {
  // Track 2 is written at half the ticks: 48 ticks at tempo 50 take as long as 96 ticks at tempo 100. /slop
  const first = [0xd0, 100, 0x30, 96, 127, 100, 0x30, 96, 127, 100, 0xff];
  const halfTime = [0xd0, 50, 0x32, 48, 127, 100, 0x32, 48, 127, 100, 0xff];
  const parsed = expectSuccess(konami.parse(plainSequence([first, halfTime]), undefined));
  assert.equal(parsed.value.tempoParts, undefined);
  assert.deepEqual(notes(parsed.value, 'Track 2').map((note) => [note.tick, note.length]), [[0, 94], [96, 93]]);
  assert.deepEqual(parsed.warnings, [
    'Track 2: in the game, its tempo is 1/2 of the tempo of Track 1. Its notes are stretched to the ticks of Track 1, so that they play at their correct times.',
  ]);
});

test('splits a track that plays at half the tempo for only a part of the song', () => {
  const first = [0xd0, 100, 0x30, 96, 127, 100, 0xd0, 64, 0x30, 48, 127, 100, 0xff];
  const halfTime = [0xd0, 50, 0x32, 48, 127, 100, 0xd0, 64, 0x32, 48, 127, 100, 0xff];
  assert.equal(parse(plainSequence([first, halfTime])).tempoParts?.length, 2);
});
