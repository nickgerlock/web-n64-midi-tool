import { DEFAULT_PITCH_BEND_RANGE, sequenceEnd, type Sequence, type SequenceEvent, type Song, type TempoChange, type Track } from './song.ts';
import { success, type Result } from './result.ts';
import { WarningList } from './warnings.ts';

export interface RenderSongOptions {
  /** The number of times that the loop section plays. The default is 1. /slop */
  loopCount?: number;
}

/**
 * Makes one timeline from a song. /slop
 * First, the renderer joins the sequences of the song, one after the other. /slop
 * Then it writes out the loop of the last sequence `loopCount` times. /slop
 * The renderer does not change the song. /slop
 * The warnings tell where the result is not fully the same as the song. /slop
 */
export function renderSong(song: Song, options: RenderSongOptions = {}): Result<Sequence> {
  const loopCount = options.loopCount ?? 1;
  if (!Number.isInteger(loopCount) || loopCount < 1) {
    throw new RangeError(`loopCount must be an integer of 1 or more, not ${loopCount}`);
  }
  if (song.sequences.length === 0) throw new Error('A song must have at least one sequence');

  const warnings = new WarningList();
  const joined = joinSequences(song.sequences, warnings);
  return success(writeOutLoop(joined, loopCount), warnings.list());
}

/**
 * Joins sequences into one sequence. Each sequence starts at the end of the previous sequence. /slop
 * Track 1 of each sequence continues track 1 of the result, track 2 continues track 2, and so on. /slop
 * Only the loop of the last sequence stays. A loop in an earlier sequence would never let the next sequence play. /slop
 */
function joinSequences(sequences: Sequence[], warnings: WarningList): Sequence {
  const ticksPerBeat = sequences.reduce((result, sequence) => leastCommonMultiple(result, sequence.ticksPerBeat), 1);
  const tempo: TempoChange[] = [];
  const tracks: Track[] = [];
  let loop: Sequence['loop'];
  let offset = 0;

  sequences.forEach((sequence, index) => {
    const scale = ticksPerBeat / sequence.ticksPerBeat;
    const toJoinedTick = (tick: number) => offset + tick * scale;
    const isLast = index === sequences.length - 1;

    if (sequence.loop && !isLast) {
      // [COPY] [USER-FACING] /slop
      warnings.add(`Sequence ${index + 1} has a loop, but it is not the last sequence, so the renderer ignored the loop.`);
    }
    if (sequence.loop && isLast) {
      loop = {
        start: toJoinedTick(sequence.loop.start),
        ...(sequence.loop.end !== undefined && { end: toJoinedTick(sequence.loop.end) }),
      };
    }

    for (const change of sequence.tempo) {
      tempo.push({ ...change, tick: toJoinedTick(change.tick), ...scaledRamp(change.rampLength, scale) });
    }

    sequence.tracks.forEach((track, trackIndex) => {
      const target = (tracks[trackIndex] ??= { ...withoutEvents(track), events: [] });
      if (track.name !== undefined && target.name !== undefined && track.name !== target.name) {
        // [COPY] [USER-FACING] /slop
        warnings.add(`Track ${trackIndex + 1} has the name "${target.name}" in one sequence and "${track.name}" in another.`);
      }
      if (target.name === undefined && track.name !== undefined) target.name = track.name;
      if ((track.percussion ?? false) !== (target.percussion ?? false)) {
        // [COPY] [USER-FACING] /slop
        warnings.add(`Track ${trackIndex + 1} is a percussion track in some sequences but not in others.`);
      }
      const bendScale = (track.pitchBendRange ?? DEFAULT_PITCH_BEND_RANGE) / (target.pitchBendRange ?? DEFAULT_PITCH_BEND_RANGE);
      for (const event of track.events) target.events.push(shiftEvent(event, toJoinedTick, scale, bendScale));
    });

    offset += sequenceEnd(sequence) * scale;
  });

  return { ticksPerBeat, tempo, tracks, ...(loop && { loop }) };
}

/**
 * Writes out the loop section `loopCount` times, one after the other. The events after the loop end are not included. /slop
 * In the game, the music goes back to the loop start before it gets to them. /slop
 * The result has a loop on the last repetition, so that a player can continue to loop it. /slop
 */
function writeOutLoop(sequence: Sequence, loopCount: number): Sequence {
  if (!sequence.loop) return sequence;
  const start = sequence.loop.start;
  const end = sequence.loop.end ?? sequenceEnd(sequence);
  const length = end - start;

  function repeat<T extends { tick: number }>(events: T[]): T[] {
    const result = events.filter((event) => event.tick < start);
    const section = events.filter((event) => event.tick >= start && event.tick < end);
    for (let pass = 0; pass < loopCount; pass++) {
      for (const event of section) result.push({ ...event, tick: event.tick + pass * length });
    }
    return result;
  }

  return {
    ticksPerBeat: sequence.ticksPerBeat,
    tempo: repeat(sequence.tempo),
    tracks: sequence.tracks.map((track) => ({ ...track, events: repeat(track.events) })),
    loop: { start: start + (loopCount - 1) * length, end: start + loopCount * length },
  };
}

/**
 * Gives a copy of an event, moved to its place in the joined sequence. /slop
 * Lengths change with the tick scale. A pitch bend changes to the pitch bend range of the joined track. /slop
 */
function shiftEvent(event: SequenceEvent, toJoinedTick: (tick: number) => number, scale: number, bendScale: number): SequenceEvent {
  const tick = toJoinedTick(event.tick);
  switch (event.type) {
    case 'note':
      return { ...event, tick, length: event.length * scale };
    case 'control':
      return { ...event, tick, ...scaledRamp(event.rampLength, scale) };
    case 'pitchBend':
      return { ...event, tick, amount: event.amount * bendScale, ...scaledRamp(event.rampLength, scale) };
    case 'instrument':
    case 'coarseTune':
    case 'formatSpecific':
      return { ...event, tick };
  }
}

function scaledRamp(rampLength: number | undefined, scale: number): { rampLength?: number } {
  return rampLength === undefined ? {} : { rampLength: rampLength * scale };
}

function withoutEvents({ events: _events, ...rest }: Track): Omit<Track, 'events'> {
  return rest;
}

function leastCommonMultiple(a: number, b: number): number {
  let x = a;
  let y = b;
  while (y !== 0) [x, y] = [y, x % y];
  return (a / x) * b;
}
