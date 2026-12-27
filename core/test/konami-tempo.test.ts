import assert from 'node:assert/strict';
import test from 'node:test';
import { driverSteps, sameTempo, tempoGroups } from '../src/sequence-formats/konami-tempo.ts';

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
  // A tempo change 1 tick later only drifts. /slop
  assert.equal(sameTempo({ tempo: [at(120), at(100, 48)], end: 400 }, { tempo: [at(120), at(100, 49)], end: 400 }), true);
  // A track that slows down at the end and stops at the slow tempo phases. /slop
  assert.equal(sameTempo({ tempo: [at(120)], end: 400 }, { tempo: [at(120), at(40, 300)], end: 400 }), false);
  // A track without tempo changes plays at 0x80. /slop
  assert.equal(sameTempo({ tempo: [], end: 400 }, { tempo: [at(0x80)], end: 400 }), true);
  assert.equal(sameTempo({ tempo: [], loop: { start: 0, end: 96 }, end: 96 }, { tempo: [at(112)], loop: { start: 0, end: 96 }, end: 96 }), false);
  // Loops of 48 and 96 ticks with the same tempo come together again on each pass of 96 ticks. /slop
  assert.equal(sameTempo({ tempo: [at(100)], loop: { start: 0, end: 48 }, end: 48 }, { tempo: [at(100)], loop: { start: 0, end: 96 }, end: 96 }), true);
  // A tempo of 126 in place of 127 for 4 beats moves the tracks apart by less than a beat, so they only drift. /slop
  assert.equal(sameTempo({ tempo: [at(126)], end: 400 }, { tempo: [at(127), at(126, 192)], end: 400 }), true);
  assert.deepEqual(tempoGroups([{ tempo: [at(100)], end: 400 }, { tempo: [at(50)], end: 400 }, { tempo: [at(100)], end: 400 }]), [[0, 2], [1]]);
});
