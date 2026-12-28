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
  return driverTimeline(track, until).steps;
}

/** The timing of a track in the driver, for each tick from 0 to `until`. /slop */
interface Timeline {
  /** The step at which each tick starts. /slop */
  steps: Float64Array;
  /** The tempo (its high byte) in each tick. /slop */
  tempo: Uint8Array;
  /** The tempo at the end of the ramp in each tick, or the tempo if there is no ramp. /slop */
  goal: Uint8Array;
}

function driverTimeline(track: TempoTrack, until: number): Timeline {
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
  const tempos = new Uint8Array(until + 1);
  const goals = new Uint8Array(until + 1);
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
    const sliding = slideTicks !== 0;
    if (sliding) {
      slideTicks--;
      tempo = slideTicks !== 0 ? Math.min(Math.max(tempo + slideStep, 0x100), 0xff00) : slideTarget << 8;
    }
    tempos[tick] = tempo >> 8;
    goals[tick] = sliding ? slideTarget : tempo >> 8;
    do {
      step++;
      counter += tempo >> 8;
    } while (counter < 0x100);
    counter &= 0xff;
    steps[tick + 1] = step;
  }
  return { steps, tempo: tempos, goal: goals };
}

/** How a track plays in the tempo of the first track of its tempo group (see tempoRelation). /slop */
export interface TempoRelation {
  /** The number of ticks of the first track for one tick of this track: 2 if this track has half the tempo. /slop */
  scale: number;
}

/**
 * Finds if `track` can be in one MIDI file with `leader`, and how. The result is undefined if their tempos phase: /slop
 * then each needs its own file. /slop
 *
 * The check compares the tempos of the two tracks at each step of the driver. They can be in one file if: /slop
 * - Their tempos are the same, or one is a whole number of times the other (2, 3 or 4), for at least 99% of the /slop
 *   steps. In a ramp, the check compares the tempos at the end of the ramp, so a ramp 1 tick later is the same. /slop
 * - Or, with the same tempo, the two tracks are never more than a sixteenth note apart (for example, one tempo /slop
 *   change of 1 for a short part of the track). /slop
 * If both tracks loop, the distance between them must also be the same after each repeat of their common loop. /slop
 * Then the ticks of the track move to the ticks of the leader (see tickMapping), so all notes play at their correct /slop
 * times. /slop
 */
export function tempoRelation(leader: TempoTrack, track: TempoTrack): TempoRelation | undefined {
  // Tracks with the same tempo events and the same loop have the same timing. /slop
  const sameLoop = leader.loop?.start === track.loop?.start && leader.loop?.end === track.loop?.end;
  if (sameTempoEvents(leader, track) && (sameLoop || leader.tempo.length === 0)) return { scale: 1 };
  const span = commonSpan(leader, track);
  const a = driverTimeline(leader, span.leaderTicks);
  const b = driverTimeline(track, span.trackTicks);
  const lastStep = Math.min(span.leaderEnd(a.steps), span.trackEnd(b.steps));
  for (const { scale, faster, slower } of RATIOS) {
    const share = agreement(a, b, lastStep, faster, slower);
    const same = share >= MIN_AGREEMENT || (scale === 1 && tickDistance(a.steps, b.steps, lastStep) <= MAX_DRIFT);
    if (!same) continue;
    if (span.passes && !(scale === 1 ? span.passes(a.steps, b.steps) : share === 1)) return undefined;
    return { scale };
  }
  return undefined;
}

/** The share of the steps where the tempos must agree. /slop */
const MIN_AGREEMENT = 0.99;

/** The ticks of a sixteenth note in a Konami sequence (a beat has 48 ticks). /slop */
const MAX_DRIFT = 12;

/**
 * The tempo ratios that the check tries: the tempo of the track is the tempo of the leader × faster / slower, and /slop
 * `scale` is slower / faster. /slop
 */
const RATIOS = [
  { scale: 1, faster: 1, slower: 1 },
  { scale: 2, faster: 1, slower: 2 },
  { scale: 3, faster: 1, slower: 3 },
  { scale: 4, faster: 1, slower: 4 },
  { scale: 1 / 2, faster: 2, slower: 1 },
  { scale: 1 / 3, faster: 3, slower: 1 },
  { scale: 1 / 4, faster: 4, slower: 1 },
] as const;

/** The part of two tracks that the check compares, and the check of their common loop if both loop. /slop */
interface Span {
  leaderTicks: number;
  trackTicks: number;
  leaderEnd: (steps: Float64Array) => number;
  trackEnd: (steps: Float64Array) => number;
  passes?: (leaderSteps: Float64Array, trackSteps: Float64Array) => boolean;
}

function commonSpan(leader: TempoTrack, track: TempoTrack): Span {
  if (leader.loop && track.loop) {
    const lengths = [leader.loop.end - leader.loop.start, track.loop.end - track.loop.start];
    const common = (lengths[0]! / greatestCommonDivisor(lengths[0]!, lengths[1]!)) * lengths[1]!;
    // A common loop that is very long is not useful: then compare a number of passes of the longer loop. /slop
    const period = Math.min(common, MAX_COMMON_LOOP_FACTOR * Math.max(...lengths));
    const start = Math.max(leader.loop.start, track.loop.start);
    const until = start + 3 * period;
    const passes = (leaderSteps: Float64Array, trackSteps: Float64Array) => {
      const distance = (tick: number) => leaderSteps[tick]! - trackSteps[tick]!;
      return Math.abs(distance(start + 3 * period) - distance(start + period)) <= COUNTER_TOLERANCE;
    };
    const end = (steps: Float64Array) => steps[until]!;
    return { leaderTicks: until, trackTicks: until, leaderEnd: end, trackEnd: end, passes };
  }
  // A looped track plays until the other track ends. /slop
  const ticks = (self: TempoTrack, other: TempoTrack) => (self.loop ? Math.max(self.loop.end, other.end) * 4 : self.end);
  const end = (self: TempoTrack) => (steps: Float64Array) => (self.loop ? steps[steps.length - 1]! : steps[self.end]!);
  return { leaderTicks: ticks(leader, track), trackTicks: ticks(track, leader), leaderEnd: end(leader), trackEnd: end(track) };
}

/** The number of steps by which two tracks can be apart on each pass because of the remainders of the counters. /slop */
const COUNTER_TOLERANCE = 2;

/** If the common loop of two tracks is longer than this number of times their longer loop, the check uses fewer passes. /slop */
const MAX_COMMON_LOOP_FACTOR = 64;

/** The largest number of ticks between two tracks at the same step, until `lastStep`. /slop */
function tickDistance(leaderSteps: Float64Array, trackSteps: Float64Array, lastStep: number): number {
  let largest = 0;
  // The last tick of the track that starts at or before the step of the tick of the leader. /slop
  let trackTick = 0;
  for (let tick = 0; tick < leaderSteps.length && leaderSteps[tick]! <= lastStep; tick++) {
    while (trackTick + 1 < trackSteps.length && trackSteps[trackTick + 1]! <= leaderSteps[tick]!) trackTick++;
    largest = Math.max(largest, Math.abs(tick - trackTick));
  }
  return largest;
}

/**
 * The share of the steps until `lastStep` where the tempo of the track is the tempo of the leader × faster / slower. /slop
 * The check stops early, with the share so far, when the share cannot get to MIN_AGREEMENT. /slop
 */
function agreement(leader: Timeline, track: Timeline, lastStep: number, faster: number, slower: number): number {
  if (lastStep <= 0) return 1;
  const maxDifferent = (1 - MIN_AGREEMENT) * lastStep;
  let same = 0;
  let step = 0;
  let leaderTick = 0;
  let trackTick = 0;
  while (step < lastStep) {
    const leaderNext = leaderTick + 1 < leader.steps.length ? leader.steps[leaderTick + 1]! : Infinity;
    const trackNext = trackTick + 1 < track.steps.length ? track.steps[trackTick + 1]! : Infinity;
    const next = Math.min(leaderNext, trackNext, lastStep);
    if (track.tempo[trackTick]! * slower === leader.tempo[leaderTick]! * faster || track.goal[trackTick]! * slower === leader.goal[leaderTick]! * faster) {
      same += next - step;
    }
    step = next;
    if (step - same > maxDifferent) return same / lastStep;
    if (leaderNext === step) leaderTick++;
    if (trackNext === step) trackTick++;
  }
  return same / lastStep;
}

/** A tempo group: its first track (the leader) is its first member. /slop */
export interface TempoGroup {
  members: number[];
  /** How each member plays in the tempo of the leader, in the order of `members`. /slop */
  relations: TempoRelation[];
}

/**
 * Puts tracks into groups that can be in one MIDI file (see tempoRelation). Each group starts with the first track /slop
 * that is not in an earlier group. A track goes into the first group whose first track it can play with. /slop
 */
export function tempoGroups(tracks: TempoTrack[]): TempoGroup[] {
  const groups: TempoGroup[] = [];
  for (const [index, track] of tracks.entries()) {
    let placed = false;
    for (const group of groups) {
      const relation = tempoRelation(tracks[group.members[0]!]!, track);
      if (!relation) continue;
      group.members.push(index);
      group.relations.push(relation);
      placed = true;
      break;
    }
    if (!placed) groups.push({ members: [index], relations: [{ scale: 1 }] });
  }
  return groups;
}

function greatestCommonDivisor(a: number, b: number): number {
  return b === 0 ? a : greatestCommonDivisor(b, a % b);
}

/**
 * Gives a function that changes a tick of `track` into the tick of `leader` that plays at the same time in the game. /slop
 * Use it for tracks of one tempo group (see tempoRelation): then the notes of the track play at their correct times with /slop
 * the tempo of the leader. /slop
 *
 * Before the loop of the track, the function uses the steps of the driver for each tick, with fractions between /slop
 * ticks, and rounds the result. From the start of the loop, it multiplies the ticks after the start of the loop by /slop
 * `scale` (see TempoRelation), and adds them to the tick of the start of the loop. Then each pass of the loop is the /slop
 * same. /slop
 */
export function tickMapping(track: TempoTrack, leader: TempoTrack, scale = 1): (tick: number) => number {
  if (scale === 1 && sameTempoEvents(track, leader)) return (tick) => tick;
  const horizon = (track.loop?.end ?? track.end) + 1;
  const steps = driverSteps(track, horizon);
  let leaderSteps = driverSteps(leader, horizon);
  while (leaderSteps[leaderSteps.length - 1]! < steps[horizon]!) leaderSteps = driverSteps(leader, leaderSteps.length * 2);
  const exact = (tick: number): number => {
    const target = steps[Math.min(Math.max(tick, 0), horizon)]!;
    let low = 0;
    let high = leaderSteps.length - 1;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (leaderSteps[middle]! <= target) low = middle;
      else high = middle;
    }
    const span = leaderSteps[high]! - leaderSteps[low]!;
    return low + (span > 0 ? (target - leaderSteps[low]!) / span : 0);
  };
  const { loop } = track;
  const loopStart = loop ? Math.round(exact(loop.start)) : 0;
  return (tick) => (loop && tick >= loop.start ? loopStart + Math.round((tick - loop.start) * scale) : Math.round(exact(tick)));
}

function sameTempoEvents(a: TempoTrack, b: TempoTrack): boolean {
  return (
    a.tempo.length === b.tempo.length &&
    a.tempo.every((change, index) => {
      const other = b.tempo[index]!;
      return change.tick === other.tick && change.beatsPerMinute === other.beatsPerMinute && change.rampLength === other.rampLength;
    })
  );
}
