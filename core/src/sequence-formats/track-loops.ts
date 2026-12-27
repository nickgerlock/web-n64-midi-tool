import type { WarningList } from '../warnings.ts';

export interface TrackLoop {
  start: number;
  end: number;
}

export interface TrackWithLoop<T extends { tick: number }> {
  events: T[];
  /** A loop that repeats forever. /slop */
  loop?: TrackLoop;
}

/**
 * Makes one loop for a sequence whose tracks loop separately, as in many N64 formats. /slop
 *
 * The loop of the sequence is the loop that ends last. If more than one loop ends at that tick, it is the loop that most tracks use. /slop
 * Each track that has a different loop gets its repeats written out until the end of the sequence loop. /slop
 * Events at or after the end of a loop are removed, because they do not play. /slop
 * `names` gives the name of each track for warnings. /slop
 */
export function combineTrackLoops<T extends { tick: number }>(
  tracks: TrackWithLoop<T>[],
  names: string[],
  warnings: WarningList,
): { events: T[][]; loop?: TrackLoop } {
  const loop = sequenceLoop(tracks.flatMap((track) => (track.loop ? [track.loop] : [])));
  if (!loop) return { events: tracks.map((track) => track.events) };

  const events = tracks.map((track, index) => {
    const own = track.loop;
    if (!own) return track.events;
    const played = track.events.filter((event) => event.tick < own.end);
    if (own.start === loop.start && own.end === loop.end) return played;

    const length = own.end - own.start;
    if (own.start > loop.start || (loop.end - loop.start) % length !== 0) {
      // [COPY] [USER-FACING] /slop
      warnings.add(
        `${names[index]}: its loop (ticks ${own.start} to ${own.end}) does not fit evenly in the loop of the sequence (ticks ${loop.start} to ${loop.end}). ` +
          'When the sequence loop repeats, this track can sound different from the game.',
      );
    }
    const section = played.filter((event) => event.tick >= own.start);
    for (let shift = length; own.start + shift < loop.end; shift += length) {
      for (const event of section) {
        const tick = event.tick + shift;
        if (tick >= loop.end) break;
        played.push({ ...event, tick });
      }
    }
    return played;
  });
  return { events, loop };
}

function sequenceLoop(loops: TrackLoop[]): TrackLoop | undefined {
  const end = Math.max(...loops.map((loop) => loop.end));
  const uses = new Map<number, number>();
  for (const loop of loops) if (loop.end === end) uses.set(loop.start, (uses.get(loop.start) ?? 0) + 1);
  let best: TrackLoop | undefined;
  let bestUses = 0;
  for (const [start, count] of uses) {
    if (count > bestUses || (count === bestUses && best && start < best.start)) {
      best = { start, end };
      bestUses = count;
    }
  }
  return best;
}
