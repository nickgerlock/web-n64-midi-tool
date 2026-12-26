import { sequenceEnd, type ControlEvent, type Sequence, type SequenceEvent } from './song.ts';

/** A sustain value above this holds the notes, as in the libultra player. /slop */
const PEDAL_UP_MAXIMUM = 63;

/** How a MIDI file gives the sustain pedal. /slop */
export type SustainPedalOutput = 'controller' | 'extendNotes';

export interface PedalChange {
  tick: number;
  value: number;
}

/**
 * The tick where a note stops when the sustain pedal holds it: the first pedal release after the end of the note. /slop
 * The pedal holds the note if the last change before the end of the note pushes the pedal down. A change at the same /slop
 * tick as the end does not apply, because the MIDI writer writes the note-off first. /slop
 * If the pedal does not go up again, the note stops at `limit`. /slop
 * `changes` must be in order of tick. /slop
 */
export function sustainedEnd(end: number, changes: readonly PedalChange[], limit: number): number {
  let held = false;
  for (const change of changes) {
    if (change.tick < end) held = change.value > PEDAL_UP_MAXIMUM;
    else if (!held) return end;
    else if (change.value <= PEDAL_UP_MAXIMUM) return change.tick;
  }
  return held ? Math.max(end, limit) : end;
}

/**
 * Makes the sustain pedal into note lengths: each note that the pedal holds plays until the pedal goes up. /slop
 * The result has no sustain events. A note that the pedal holds can now overlap a later note on the same key. /slop
 */
export function extendSustainedNotes(sequence: Sequence): Sequence {
  const limit = sequenceEnd(sequence);
  return {
    ...sequence,
    tracks: sequence.tracks.map((track) => {
      const changes = pedalChanges(track.events);
      if (changes.length === 0) return track;
      const events = track.events.flatMap((event): SequenceEvent[] => {
        if (event.type === 'control' && event.control === 'sustain') return [];
        if (event.type !== 'note') return [event];
        const end = sustainedEnd(event.tick + event.length, changes, limit);
        return [{ ...event, length: end - event.tick }];
      });
      return { ...track, events };
    }),
  };
}

/** The sustain changes of a track, in order of tick. /slop */
export function pedalChanges(events: readonly SequenceEvent[]): PedalChange[] {
  return events
    .filter((event): event is ControlEvent => event.type === 'control' && event.control === 'sustain')
    .map((event) => ({ tick: event.tick, value: event.value }))
    .sort((a, b) => a.tick - b.tick);
}
