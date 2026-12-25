import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderProgram } from '../src/render-program.ts';
import { decodeSong } from '../src/decode.ts';
import { loadRom } from '../src/rom.ts';
import type { PlaybackEvent, PlaybackTick, SequenceEnvironment, SequenceInput, SequenceProgram } from '../src/sequence-formats/sequence-program.ts';
import type { ProgramSequenceFormat } from '../src/sequence-formats/sequence-format.ts';
import { expectSuccess } from './expect-success.ts';

/** A program that runs `play` once for each tick. /slop */
function program(
  play: (tick: number, environment: SequenceEnvironment) => Partial<PlaybackTick>,
  inputs: SequenceInput[] = [],
): SequenceProgram {
  return {
    ticksPerBeat: 48,
    inputs,
    start(environment) {
      let tick = 0;
      return {
        step: () => {
          const played = play(tick++, environment);
          return { events: [], finished: false, ...played };
        },
      };
    },
  };
}

const start: PlaybackEvent = { type: 'trackStart', track: 'a', name: 'Track A' };
const on = (note: number, key = 60): PlaybackEvent => ({ type: 'noteOn', track: 'a', note, key, velocity: 100 });
const off = (note: number): PlaybackEvent => ({ type: 'noteOff', note });
const notes = (sequence: { tracks: { events: { type: string }[] }[] }) =>
  sequence.tracks[0]!.events.filter((event) => event.type === 'note').map((event) => {
    const note = event as unknown as { tick: number; length: number; key: number };
    return [note.tick, note.length, note.key];
  });

test('records notes from note on and note off, with tracks and tempo', () => {
  const played = program((tick) => {
    if (tick === 0) return { events: [start, { type: 'tempo', beatsPerMinute: 90 }, on(1)] };
    if (tick === 3) return { events: [off(1), { type: 'trackEvent', track: 'a', event: { type: 'instrument', program: 7 } }, on(2, 64)] };
    if (tick === 10) return { events: [off(2)], finished: true };
    return {};
  });
  const { value, warnings } = expectSuccess(renderProgram(played));
  assert.deepEqual(warnings, []);
  assert.deepEqual(value.sequence, {
    ticksPerBeat: 48,
    tempo: [{ tick: 0, beatsPerMinute: 90 }],
    tracks: [
      {
        name: 'Track A',
        events: [
          { type: 'note', tick: 0, length: 3, key: 60, velocity: 100 },
          { type: 'instrument', tick: 3, program: 7 },
          { type: 'note', tick: 3, length: 7, key: 64, velocity: 100 },
        ],
      },
    ],
  });
});

/** An intro of 4 ticks, then a loop of 8 ticks with a note at its start. The state key is the place in the loop. /slop */
function introAndLoop(noteLength: number) {
  let id = 0;
  return program((tick) => {
    const events: PlaybackEvent[] = tick === 0 ? [start] : [];
    if (tick >= 4 && (tick - 4) % 8 === 0) events.push(on(++id));
    if (tick >= 4 + noteLength && (tick - 4 - noteLength) % 8 === 0) events.push(off(id - (noteLength >= 8 ? 1 : 0)));
    return { events, ...(tick >= 4 && { stateKey: String((tick - 4) % 8) }) };
  });
}

test('finds a loop where the state key repeats', () => {
  const { value } = expectSuccess(renderProgram(introAndLoop(2)));
  assert.deepEqual(value.sequence.loop, { start: 4, end: 12 });
});

test('gives a note that sounds over the loop end its full length', () => {
  const { value } = expectSuccess(renderProgram(introAndLoop(10)));
  assert.deepEqual(value.sequence.loop, { start: 4, end: 12 });
  assert.deepEqual(notes(value.sequence), [[4, 10, 60]]);
});

test('starts a loop one tick after the repeated state if the two ticks have different events', () => {
  // The state after tick 4 is the same as after tick 12, but only tick 12 has a note. /slop
  let id = 0;
  const played = program((tick) => {
    const events: PlaybackEvent[] = tick === 0 ? [start] : [];
    if (tick === 12) events.push(on(++id));
    if (tick === 13) events.push(off(id));
    return { events, ...(tick >= 4 && { stateKey: String((tick - 4) % 8) }) };
  });
  assert.deepEqual(expectSuccess(renderProgram(played)).value.sequence.loop, { start: 5, end: 13 });
});

test('starts a loop at the repeated tick if its other events only set values that are already set', () => {
  let id = 0;
  const instrument: PlaybackEvent = { type: 'trackEvent', track: 'a', event: { type: 'instrument', program: 3 } };
  const played = program((tick) => {
    const events: PlaybackEvent[] = [];
    if (tick === 4) events.push(start, instrument, { type: 'tempo', beatsPerMinute: 100 });
    if (tick >= 4 && (tick - 4) % 8 === 0) events.push(off(id), on(++id));
    return { events, ...(tick >= 4 && { stateKey: String((tick - 4) % 8) }) };
  });
  const { sequence } = expectSuccess(renderProgram(played)).value;
  assert.deepEqual(sequence.loop, { start: 4, end: 12 });
  assert.deepEqual(notes(sequence), [[4, 8, 60]]);
});

test('closes the notes that sound when the playback stops', () => {
  const { value } = expectSuccess(renderProgram(program((tick) => (tick === 0 ? { events: [start, on(1)] } : { finished: tick === 5 }))));
  assert.deepEqual(notes(value.sequence), [[0, 6, 60]]);
});

const port: SequenceInput = { id: 'port', name: 'Port', defaultValue: 0, minimum: 0, maximum: 1 };

test('gives the inputs to the playback, and looks for a loop only after the last input change', () => {
  let id = 0;
  const played = program(
    (tick, environment) => {
      const events: PlaybackEvent[] = tick === 0 ? [start] : [];
      if (tick % 4 === 0) events.push(off(id), on(++id, 60 + environment.input('port')));
      return { events, stateKey: String(tick % 4) };
    },
    [port],
  );
  const { value } = expectSuccess(renderProgram(played, { inputChanges: [{ tick: 8, input: 'port', value: 1 }] }));
  assert.deepEqual(value.inputsRead, ['port']);
  assert.deepEqual(notes(value.sequence).map(([tick, , key]) => [tick, key]), [[0, 60], [4, 60], [8, 61]]);
  assert.deepEqual(value.sequence.loop, { start: 8, end: 12 });
});

test('does not accept a loop in which the playback took random numbers', () => {
  const played = program((tick, environment) => {
    if (tick % 4 === 0) environment.random();
    return { stateKey: String(tick % 4) };
  });
  const result = expectSuccess(renderProgram(played, { maxTicks: 100 }));
  assert.equal(result.value.sequence.loop, undefined);
  assert.deepEqual(result.warnings, ['The playback did not stop or repeat in 100 ticks, so the render stopped there.']);
});

test('gives the same random numbers for the same seed', () => {
  const keys = (seed: number) => {
    const values: number[] = [];
    renderProgram(
      program((tick, environment) => {
        values.push(environment.random());
        return { finished: tick === 3 };
      }),
      { randomSeed: seed },
    );
    return values;
  };
  assert.deepEqual(keys(5), keys(5));
  assert.notDeepEqual(keys(5), keys(6));
});

test('fails when an event is on a track that did not start', () => {
  const result = renderProgram(program(() => ({ events: [on(1)] })));
  assert.equal(result.ok, false);
});

test('throws for an input change of an input that the program does not have', () => {
  assert.throws(() => renderProgram(program(() => ({})), { inputChanges: [{ tick: 0, input: 'other', value: 0 }] }));
});

test('decodeSong plays a sequence of a program format', () => {
  const format: ProgramSequenceFormat = {
    id: 'test',
    load: () => ({ ok: true, warnings: [], value: program((tick) => (tick === 0 ? { events: [start, on(1)] } : { finished: tick === 1 })) }),
  };
  const bytes = new Uint8Array(0x1000);
  bytes.set([0x80, 0x37, 0x12, 0x40]);
  const song = expectSuccess(decodeSong(loadRom(bytes), { sequences: [{ offset: 0x800, params: undefined }] }, format));
  assert.deepEqual(notes(song.value.sequences[0]!), [[0, 2, 60]]);
});
