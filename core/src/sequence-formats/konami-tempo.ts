import type { TempoChange } from '../song.ts';
import type { TrackLoop } from './track-loops.ts';

/**
 * The timing of the Konami driver, from the decompilation of Goemon's Great Adventure (trkUpdate in src/sndtrack.c /slop
 * and sndCmdTempo in src/sndcmd.c). /slop
 *
 * Each track has its own tempo, in 1/256 units: the byte of 0xD0 is the high byte. On each step of the driver, the /slop
 * track adds the high byte of its tempo to its counter. When the counter gets to 256, the track goes forward 1 tick, /slop
 * and the counter keeps the remainder. Thus the tracks of a sequence have the same timing only if their tempos are the /slop
 * same. A track starts with the tempo 0x80 and the counter 0x80. /slop
 */
export const START_TEMPO = 0x80;

/** The tempo commands of one track, and its loop, as the reader found them. /slop */
export interface TempoTrack {
  /** The tempo events in the order of the track. A ramp (0xD1) has a `rampLength`. /slop */
  tempo: TempoChange[];
  /** The loop of the track. The tempo events from its start to its end repeat after it. /slop */
  loop?: TrackLoop;
  /** The tick after the last event of the track, if it does not loop. /slop */
  end: number;
}

/**
 * Gives the step of the driver at which each tick from 0 to `until` starts. The step of tick 0 is 0. /slop
 * Tempo events after the end of the loop of the track are the events of the loop again. /slop
 */
export function driverSteps(track: TempoTrack, until: number): Float64Array {
  const atTick = new Map<number, TempoChange[]>();
  const add = (tick: number, change: TempoChange) => {
    if (tick > until) return;
    const list = atTick.get(tick);
    if (list) list.push(change);
    else atTick.set(tick, [change]);
  };
  const { loop } = track;
  for (const change of track.tempo) {
    if (loop && change.tick >= loop.end) continue;
    add(change.tick, change);
    if (loop && change.tick >= loop.start) {
      for (let tick = change.tick + (loop.end - loop.start); tick <= until; tick += loop.end - loop.start) add(tick, change);
    }
  }

  const steps = new Float64Array(until + 1);
  let tempo = START_TEMPO << 8;
  let counter = 0x80;
  let slideTicks = 0;
  let slideTarget = 0;
  let slideStep = 0;
  let step = 0;
  for (let tick = 0; tick < until; tick++) {
    for (const change of atTick.get(tick) ?? []) {
      if (change.rampLength) {
        slideTicks = change.rampLength;
        slideTarget = change.beatsPerMinute;
        // The driver divides as C does: it removes the fraction. /slop
        slideStep = Math.trunc(((slideTarget << 8) - tempo) / slideTicks);
      } else {
        tempo = change.beatsPerMinute << 8;
        slideTicks = 0;
      }
    }
    if (slideTicks !== 0) {
      slideTicks--;
      tempo = slideTicks !== 0 ? Math.min(Math.max(tempo + slideStep, 0x100), 0xff00) : slideTarget << 8;
    }
    do {
      step++;
      counter += tempo >> 8;
    } while (counter < 0x100);
    counter &= 0xff;
    steps[tick + 1] = step;
  }
  return steps;
}

/** The number of steps by which two tracks can be apart on each pass because of the remainders of the counters. /slop */
const COUNTER_TOLERANCE = 2;

/**
 * True if two tracks have the same tempos in the game, so that they can be in one MIDI file. /slop
 *
 * Tracks with different tempo changes can still be the same: for example, a tempo change 2 ticks later moves the /slop
 * notes of one track a little, and then the tracks continue together (they drift). The tracks are not the same if /slop
 * they move apart again and again (they phase): /slop
 * - If both tracks loop, they phase if the distance between them, in steps of the driver, is different after each /slop
 *   repeat of their common loop. /slop
 * - Otherwise, they phase if their tempos are different at the end of the part where both play: the last beat of /slop
 *   that part takes a different number of steps. /slop
 */
export function sameTempo(a: TempoTrack, b: TempoTrack): boolean {
  if (a.tempo.length === 0 && b.tempo.length === 0) return true;
  if (a.loop && b.loop) {
    const lengths = [a.loop.end - a.loop.start, b.loop.end - b.loop.start];
    const common = (lengths[0]! / greatestCommonDivisor(lengths[0]!, lengths[1]!)) * lengths[1]!;
    // A common loop that is very long is not useful: then compare a number of passes of the longer loop. /slop
    const period = common <= MAX_COMMON_LOOP_FACTOR * Math.max(...lengths) ? common : MAX_COMMON_LOOP_FACTOR * Math.max(...lengths);
    const start = Math.max(a.loop.start, b.loop.start);
    const until = start + 3 * period;
    const stepsA = driverSteps(a, until);
    const stepsB = driverSteps(b, until);
    const distance = (tick: number) => stepsA[tick]! - stepsB[tick]!;
    return Math.abs(distance(start + 3 * period) - distance(start + period)) <= COUNTER_TOLERANCE;
  }
  const end = Math.min(a.loop ? Infinity : a.end, b.loop ? Infinity : b.end);
  if (end <= 0) return true;
  // The steps of one tick change a little with the remainder of the counter, so compare the steps of the last beat. /slop
  const stepsA = driverSteps(a, end);
  const stepsB = driverSteps(b, end);
  const from = Math.max(0, end - BEAT);
  return Math.abs(stepsA[end]! - stepsA[from]! - (stepsB[end]! - stepsB[from]!)) <= 1;
}

/** The ticks of a beat in a Konami sequence. /slop */
const BEAT = 48;

/** If the common loop of two tracks is longer than this number of times their longer loop, the check uses fewer passes. /slop */
const MAX_COMMON_LOOP_FACTOR = 64;

/**
 * Puts tracks into groups with the same tempo (see sameTempo). Each group starts with the first track that is not in /slop
 * an earlier group. A track goes into the first group whose first track has the same tempo. /slop
 */
export function tempoGroups(tracks: TempoTrack[]): number[][] {
  const groups: number[][] = [];
  for (const [index, track] of tracks.entries()) {
    const group = groups.find((members) => sameTempo(tracks[members[0]!]!, track));
    if (group) group.push(index);
    else groups.push([index]);
  }
  return groups;
}

function greatestCommonDivisor(a: number, b: number): number {
  return b === 0 ? a : greatestCommonDivisor(b, a % b);
}
