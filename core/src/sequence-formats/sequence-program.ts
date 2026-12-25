import type { ControlEvent, FormatSpecificEvent, Glide, InstrumentEvent, PitchBendEvent } from '../song.ts';

/**
 * A sequence that is a program, as in the sound driver of the game. What it plays can change with inputs that the game /slop
 * sets while it plays, and with random numbers. /slop
 */
export interface SequenceProgram {
  ticksPerBeat: number;
  /** The values that the game can change while the sequence plays. /slop */
  inputs: SequenceInput[];
  start(environment: SequenceEnvironment): SequencePlayback;
}

/** A value that the game can change while a sequence plays. /slop */
export interface SequenceInput {
  /** An id that is different for each input of the program, for example "io:sequence:3". /slop */
  id: string;
  /** A name for people, for example "Sequence port 3". /slop */
  name: string;
  defaultValue: number;
  minimum: number;
  maximum: number;
}

/** A change of an input at a tick. /slop */
export interface SequenceInputChange {
  tick: number;
  input: string;
  value: number;
}

/** What a playback can read from outside the program. /slop */
export interface SequenceEnvironment {
  /** The current value of an input. A playback reads it each time that the program reads the input. /slop */
  input(id: string): number;
  /** A number from 0 up to (but not including) 1. The numbers come from a seed, so each run gives the same numbers. /slop */
  random(): number;
}

/** One run of a program. /slop */
export interface SequencePlayback {
  /** Plays the next tick and gives what happened in it. The first call plays tick 0. /slop */
  step(): PlaybackTick;
}

export interface PlaybackTick {
  /** The events of this tick, in order. /slop */
  events: PlaybackEvent[];
  /**
   * A key for the full state of the playback after this tick. The format gives a key only at ticks where a loop can /slop
   * start. If two ticks have the same key, and the inputs and random numbers are the same, the same events come after /slop
   * the two ticks. /slop
   */
  stateKey?: string;
  /** True if the playback has stopped. Then the program does not play more ticks. /slop */
  finished: boolean;
  /** Problems in the data that did not stop the playback. /slop */
  warnings?: string[];
  /** If set, the playback cannot continue because of a problem in its data. /slop */
  error?: string;
}

/** One event of a playback. The tick of the event is the tick of the PlaybackTick. /slop */
export type PlaybackEvent = TrackStart | PlaybackTempo | NoteOn | NoteOff | PlaybackTrackEvent;

/** Starts a track. A track must start before it has events. /slop */
export interface TrackStart {
  type: 'trackStart';
  /** An id that is different for each track of the playback. /slop */
  track: string;
  name?: string;
  percussion?: boolean;
  /** The pitch bend range, in semitones. /slop */
  pitchBendRange?: number;
}

export interface PlaybackTempo {
  type: 'tempo';
  beatsPerMinute: number;
  rampLength?: number;
}

export interface NoteOn {
  type: 'noteOn';
  track: string;
  /** An id that is different for each note that sounds. NoteOff uses it. /slop */
  note: number;
  key: number;
  velocity: number;
  pan?: number;
  volume?: number;
  /** See NoteEvent.legato. /slop */
  legato?: boolean;
  /** See NoteEvent.glide. /slop */
  glide?: Glide;
}

export interface NoteOff {
  type: 'noteOff';
  note: number;
}

/** An event of the model that is not a note, on a track. /slop */
export interface PlaybackTrackEvent {
  type: 'trackEvent';
  track: string;
  event: WithoutTick<InstrumentEvent | ControlEvent | PitchBendEvent | FormatSpecificEvent>;
}

type WithoutTick<E> = E extends unknown ? Omit<E, 'tick'> : never;
