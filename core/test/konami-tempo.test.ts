import assert from 'node:assert/strict';
import test from 'node:test';
import { driverSteps, tempoGroups, tempoRelation, tickMapping } from '../src/sequence-formats/konami-tempo.ts';

test('counts the steps of the driver for each tick, from the start counter 0x80', () => {
  // Tempo 0x80: the counter goes up by 0x80 on each step. The first tick takes 1 step, then each tick takes 2. /slop
  assert.deepEqual([...driverSteps({ tempo: [], end: 3 }, 3)], [0, 1, 3, 5]);
  // Tempo 0xC0 from tick 0: 0x80 + 0xC0 = 0x140 after 1 step (remainder 0x40), then 0x100 after 1 step, and so on. /slop
  assert.deepEqual([...driverSteps({ tempo: [{ tick: 0, beatsPerMinute: 0xc0 }], end: 4 }, 4)], [0, 1, 2, 4, 5]);
});

test('repeats the tempo changes of the loop after its end', () => {
  const at = (tick: number, tempo: number) => ({ tick, beatsPerMinute: tempo });
  const looped = driverSteps({ tempo: [at(0, 0x90), at(1, 0x80), at(2, 0xff)], loop: { start: 1, end: 3 }, end: 3 }, 7);
  const written = driverSteps({ tempo: [at(0, 0x90), at(1, 0x80), at(2, 0xff), at(3, 0x80), at(4, 0xff), at(5, 0x80), at(6, 0xff)], end: 7 }, 7);
  assert.deepEqual([...looped], [...written]);
});

test('ramps the tempo as the driver does', () => {
  // 0xD1 over 2 ticks to 0xC0: the step is (0xC000 - 0x8000) / 2 = 0x2000. Tick 0 gets 0xA0, tick 1 gets 0xC0. /slop
  const ramp = driverSteps({ tempo: [{ tick: 0, beatsPerMinute: 0xc0, rampLength: 2 }], end: 3 }, 3);
  const fixed = driverSteps({ tempo: [{ tick: 0, beatsPerMinute: 0xa0 }, { tick: 1, beatsPerMinute: 0xc0 }], end: 3 }, 3);
  assert.deepEqual([...ramp], [...fixed]);
});

test('finds drift and phase', () => {
  const at = (tempo: number, tick = 0) => ({ tick, beatsPerMinute: tempo });
  const scale = (a: Parameters<typeof tempoRelation>[0], b: Parameters<typeof tempoRelation>[1]) => tempoRelation(a, b)?.scale;
  // A tempo change 1 tick later only drifts. /slop
  assert.equal(scale({ tempo: [at(120), at(100, 48)], end: 400 }, { tempo: [at(120), at(100, 49)], end: 400 }), 1);
  // A track that slows down at the end and stops at the slow tempo phases. /slop
  assert.equal(scale({ tempo: [at(120)], end: 400 }, { tempo: [at(120), at(40, 300)], end: 400 }), undefined);
  // Two tempos that are near but not the same phase. /slop
  assert.equal(scale({ tempo: [at(126)], end: 400 }, { tempo: [at(140)], end: 400 }), undefined);
  // A track without tempo changes plays at 0x80. /slop
  assert.equal(scale({ tempo: [], end: 400 }, { tempo: [at(0x80)], end: 400 }), 1);
  assert.equal(scale({ tempo: [], loop: { start: 0, end: 96 }, end: 96 }, { tempo: [at(112)], loop: { start: 0, end: 96 }, end: 96 }), undefined);
  // Loops of 48 and 96 ticks with the same tempo come together again on each pass of 96 ticks. /slop
  assert.equal(scale({ tempo: [at(100)], loop: { start: 0, end: 48 }, end: 48 }, { tempo: [at(100)], loop: { start: 0, end: 96 }, end: 96 }), 1);
  // A tempo of 127 in place of 126 for 4 beats moves the tracks apart by less than a sixteenth note, so they drift. /slop
  assert.deepEqual(tempoRelation({ tempo: [at(126)], end: 400 }, { tempo: [at(127), at(126, 192)], end: 400 }), { scale: 1 });
});

test('finds tempos that are a whole number of times the other tempo', () => {
  const at = (tempo: number, tick = 0) => ({ tick, beatsPerMinute: tempo });
  assert.deepEqual(tempoRelation({ tempo: [at(100)], end: 400 }, { tempo: [at(50)], end: 200 }), { scale: 2 });
  assert.deepEqual(tempoRelation({ tempo: [at(50)], end: 200 }, { tempo: [at(100)], end: 400 }), { scale: 1 / 2 });
  assert.equal(tempoRelation({ tempo: [at(100)], end: 400 }, { tempo: [at(75)], end: 300 }), undefined);
  // A loop of 48 ticks at half the tempo of a loop of 96 ticks. /slop
  assert.deepEqual(tempoRelation({ tempo: [at(100)], loop: { start: 0, end: 96 }, end: 96 }, { tempo: [at(50)], loop: { start: 0, end: 48 }, end: 48 }), { scale: 2 });
  assert.deepEqual(
    tempoGroups([{ tempo: [at(100)], end: 400 }, { tempo: [at(60)], end: 400 }, { tempo: [at(50)], end: 200 }]),
    [
      { members: [0, 2], relations: [{ scale: 1 }, { scale: 2 }] },
      { members: [1], relations: [{ scale: 1 }] },
    ],
  );
});

test('stretches the ticks of a track at half the tempo, also in its loop', () => {
  const at = (tempo: number, tick = 0) => ({ tick, beatsPerMinute: tempo });
  const mapping = tickMapping({ tempo: [at(50)], loop: { start: 24, end: 48 }, end: 48 }, { tempo: [at(100)], end: 400 }, 2);
  // Before the loop, the mapping follows the steps of the driver. Both tracks start with the counter at 0x80, which /slop
  // moves the ticks of the slower track a little: tick 12 of the track plays with tick 23 of the leader. /slop
  assert.deepEqual([0, 12, 24, 36, 48].map(mapping), [0, 23, 48, 72, 96]);
});
