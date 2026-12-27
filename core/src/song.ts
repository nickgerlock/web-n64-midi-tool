// Represents complete piece of music -- what a person typically would call a "song".
export interface Song {
  name?: string;
  /** The sequences of the song, in the order that they play. /slop */
  sequences: Sequence[];
}

export type Sequence = {
  ticksPerBeat: number;
  tempo: TempoChange[];
  tracks: Track[];
  loop?: {
    start: number;
    end?: number;
  };
  /**
   * Groups of the tracks that have different tempos in the game. Each part is a sequence with its own tempo and loop, /slop
   * and all parts start at the same time. The sequence itself has all tracks, with the tempo of the first part. /slop
   */
  tempoParts?: Sequence[];
}

export interface TempoChange {
  tick: number;
  beatsPerMinute: number;
  rampLength?: number;
}

export interface Track {
  name?: string;
  percussion?: boolean;
  /** The pitch bend range, in semitones. If you do not set it, the range is DEFAULT_PITCH_BEND_RANGE. /slop */
  pitchBendRange?: number;
  events: SequenceEvent[];
}

/** One event on a track. The `type` field shows the kind of event. /slop */
export type SequenceEvent = NoteEvent | InstrumentEvent | ControlEvent | PitchBendEvent | CoarseTuneEvent | FormatSpecificEvent;

/** One note. /slop */
export interface NoteEvent {
  type: 'note';
  tick: number;
  /** The number of ticks that the note plays. /slop */
  length: number;
  /** The pitch, as a MIDI note number (0 to 127). 60 is middle C. /slop */
  key: number;
  /** How strongly the note plays (1 to 127). /slop */
  velocity: number;
  /** The pan of this note only (0 to 127, 64 is center). If you do not set it, the note uses the pan of the track. /slop */
  pan?: number;
  /** The volume of this note only (0 to 127). If you do not set it, the note uses the volume of the track. /slop */
  volume?: number;
  /**
   * True if the note continues the previous note of the track without a new attack: only the pitch changes. /slop
   * The previous note must end where this note starts. /slop
   */
  legato?: boolean;
  /** If set, the pitch starts at `fromKey` and moves to `key` in `length` ticks (portamento). /slop */
  glide?: Glide;
}

export interface Glide {
  /** The MIDI note number where the pitch starts. /slop */
  fromKey: number;
  /** The number of ticks that the pitch takes to get to the key of the note. /slop */
  length: number;
}

/** A change of instrument. /slop */
export interface InstrumentEvent {
  type: 'instrument';
  tick: number;
  /** The instrument number in the sound bank of the game. /slop */
  program: number;
  /** The sound bank number, if the format has more than one bank. /slop */
  bank?: number;
}

/**
 * The controls that a ControlEvent can change. Each control has the same /slop
 * meaning as in MIDI: /slop
 *
 * - `volume`: the volume of the track. /slop
 * - `pan`: the position between left and right (64 is center). /slop
 * - `expression`: a second volume. Use it if the format has two volumes, for /slop
 *   example a track volume and a channel volume. /slop
 * - `reverb`: the quantity of reverb effect. /slop
 * - `chorus`: the quantity of chorus effect. /slop
 * - `modulation`: the quantity (depth) of vibrato. /slop
 * - `vibratoRate`: the speed of vibrato (64 is the default speed of the instrument). /slop
 * - `vibratoDelay`: the time before vibrato starts in a note (64 is the default time of the instrument). /slop
 */
export type ControlName = 'volume' | 'pan' | 'expression' | 'reverb' | 'chorus' | 'modulation' | 'vibratoRate' | 'vibratoDelay' | 'sustain';

/** The value of a control before the first change on its track. These are the General MIDI start values. /slop */
export const CONTROL_DEFAULTS = {
  volume: 100,
  pan: 64,
  expression: 127,
  reverb: 40,
  chorus: 0,
  modulation: 0,
  vibratoRate: 64,
  vibratoDelay: 64,
  sustain: 0,
} as const satisfies Record<ControlName, number>;

/** The pitch bend range of a track that does not set one, in semitones. /slop */
export const DEFAULT_PITCH_BEND_RANGE = 2;

/** A change of one control on a track. /slop */
export interface ControlEvent {
  type: 'control';
  tick: number;
  control: ControlName;
  /** The new value (0 to 127). /slop */
  value: number;
  /**
   * If you set this value, the control changes gradually to the new value /slop
   * over this number of ticks. If you do not set it, the control changes /slop
   * immediately. /slop
   */
  rampLength?: number;
}

/** A change of pitch bend on a track. /slop */
export interface PitchBendEvent {
  type: 'pitchBend';
  tick: number;
  /**
   * The new pitch bend, from -1 to 1. The value 1 is the full pitchBendRange of /slop
   * the track upward, -1 is the full range downward, and 0 is no bend. /slop
   */
  amount: number;
  /**
   * If you set this value, the pitch bend changes gradually to the new value /slop
   * over this number of ticks. If you do not set it, the pitch bend changes /slop
   * immediately. /slop
   */
  rampLength?: number;
}

/**
 * A change of the tuning of the full channel, in semitones (MIDI RPN 2, "channel coarse tuning"). All notes of the /slop
 * channel sound this number of semitones higher, also on a percussion track, where a key selects a drum and cannot /slop
 * change its pitch. Before the first change, the value is 0. /slop
 */
export interface CoarseTuneEvent {
  type: 'coarseTune';
  tick: number;
  /** The change of pitch, from -64 to 63 semitones. /slop */
  semitones: number;
}

/**
 * A command that this model cannot show. The format parser keeps the command /slop
 * here for debugging. The MIDI writer does not use these events. /slop
 */
export interface FormatSpecificEvent {
  type: 'formatSpecific';
  tick: number;
  /** The id of the format, for example "sng". /slop */
  format: string;
  /** The command number in the data of the format. /slop */
  command: number;
  /** A name for the command, if the format parser knows one. /slop */
  name?: string;
  /** The bytes of the command after the command number. /slop */
  data: Uint8Array;
}

/**
 * The tick where a sequence ends: its loop end, or the tick where its last event stops, if that is later. /slop
 * The last event of a note stops at the end of the note. A ramp stops at the end of the ramp. /slop
 */
export function sequenceEnd(sequence: Sequence): number {
  let end = sequence.loop?.end ?? 0;
  for (const change of sequence.tempo) end = Math.max(end, change.tick + (change.rampLength ?? 0));
  for (const track of sequence.tracks) {
    for (const event of track.events) {
      const length = event.type === 'note' ? event.length : 'rampLength' in event ? (event.rampLength ?? 0) : 0;
      end = Math.max(end, event.tick + length);
    }
  }
  return end;
}
