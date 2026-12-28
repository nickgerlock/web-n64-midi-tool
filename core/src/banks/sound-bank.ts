import type { Result } from '../result.ts';
import { decodeSample, type EncodedSample, type SampleCodec } from './samples.ts';

/**
 * The instruments and samples of one game, in a form that does not depend on the sound driver of the game. /slop
 * A reader for each driver changes the data of the game into this form: times in seconds, levels as linear gain, /slop
 * pitch as sample rates, MIDI keys and cents. Exporters (for example SF2) and players use only this form. /slop
 * The form keeps all that the game stores. Only an exporter makes approximations, and it gives a warning for each. /slop
 *
 * The bank numbers and program numbers are the numbers that the MIDI files of the game use (InstrumentEvent.bank and /slop
 * InstrumentEvent.program), so the MIDI files and the sound font agree without a table. /slop
 */
export interface SoundFont {
  name: string;
  banks: Map<number, SoundBank>;
  /** How the driver changes MIDI values into gain. If you do not set it, the exporter uses the curves of its format. /slop */
  responses?: Responses;
}

/**
 * How the sound driver changes MIDI values (0 to 127) into gain. Each table has 128 values of linear gain. /slop
 * The game uses each curve one time: the MIDI writer writes the values of the sequence as they are, and the sound font /slop
 * (or the player) applies these curves. /slop
 */
export interface Responses {
  velocity?: readonly number[];
  /** For the channel volume (CC 7) and the expression (CC 11). /slop */
  volume?: readonly number[];
  /** The gain of the left and the right output for each pan value (0 is left, 64 is center, 127 is right). /slop */
  pan?: { left: readonly number[]; right: readonly number[] };
}

export interface SoundBank {
  /** The instruments, by program number. /slop */
  instruments: Map<number, Instrument>;
  /** The drums, by MIDI key. Each drum has its own sample, pitch and envelope. Used by: EAD. /slop */
  drums?: Map<number, Region>;
  /**
   * The sound effects, by the number that the game uses to play them. Used by: EAD (the sound effect list of a /slop
   * bank) and libultra (a bank of sound effects). /slop
   */
  soundEffects?: Region[];
}

export interface Instrument {
  /** The samples of the instrument, each for its range of keys and velocities. /slop */
  regions: Region[];
  /** Linear gain, 1 is the full level. /slop */
  gain?: number;
  /** 0 is left, 64 is center, 127 is right. /slop */
  pan?: number;
  /** The pitch bend range of the instrument, in cents. Used by: libultra. /slop */
  pitchBendRange?: number;
  vibrato?: Oscillator;
  tremolo?: Oscillator;
  extra?: FormatSpecificValues;
}

/** One sample of an instrument, with the keys and velocities that play it. /slop */
export interface Region {
  /** The MIDI keys that play this region (`low` to `high`, both included). /slop */
  keys: { low: number; high: number };
  /** The velocities that play this region (`low` to `high`, both included). If you do not set it, all velocities do. /slop */
  velocities?: { low: number; high: number };
  sample: Sample;
  /** The MIDI key at which the sample plays at its rate. /slop */
  rootKey: number;
  /** A change of pitch, in cents. /slop */
  detune?: number;
  /** Linear gain, 1 is the full level. /slop */
  gain?: number;
  /** 0 is left, 64 is center, 127 is right. /slop */
  pan?: number;
  /** The volume envelope. If you do not set it, the note plays at full level until its end, and then stops. /slop */
  envelope?: Envelope;
  extra?: FormatSpecificValues;
}

/**
 * A volume envelope: segments that each go from the level at their start to a new level. /slop
 * The note starts at level 0 with the first segment. /slop
 */
export interface Envelope {
  segments: EnvelopeSegment[];
  /** While the note is held, the level stays at the end of this segment (an index in `segments`). /slop */
  hold?: number;
  /**
   * After the last segment, the envelope continues with this segment (an index in `segments`), while the note is /slop
   * held. Used by: EAD. /slop
   */
  loop?: number;
  /** What happens when the note stops. Its level is 0. /slop */
  release: EnvelopeSegment;
}

/**
 * One segment of an envelope. Its length is a time, or a rate (the length then depends on the level at the start of /slop
 * the segment). /slop
 */
export type EnvelopeSegment = {
  /** The level at the end of the segment, as linear gain. /slop */
  level: number;
  /** How the level changes: in a straight line, or by the same factor in each period. /slop */
  curve: 'linear' | 'exponential';
} & (
  | { seconds: number }
  /** Used by: EAD (release). /slop */
  | { gainPerSecond: number }
);

/** A low-frequency oscillator that changes the pitch (vibrato) or the level (tremolo). /slop */
export interface Oscillator {
  waveform: 'sine' | 'triangle' | 'square' | 'sawtoothUp' | 'sawtoothDown';
  /** Hz. /slop */
  rate: number;
  /** Cents for vibrato, decibels for tremolo. /slop */
  depth: number;
  /** The time after the start of the note before the oscillator starts, in seconds. /slop */
  delay: number;
}

/**
 * Values that have no meaning in this form, for example the voice priority of a libultra instrument. Exporters do not /slop
 * use them. The reader gives a warning when it keeps a value that changes the sound. /slop
 */
export interface FormatSpecificValues {
  /** The id of the format, for example "libultra". /slop */
  format: string;
  values: Record<string, number | string | boolean>;
}

/**
 * One sample. Many regions can use the same sample, also in different banks. /slop
 * The sample decodes when you first use it, so that a list of instruments does not decode all samples of the game. /slop
 */
export interface Sample {
  /** An id that is the same each time the ROM is read, and different for each sample of the ROM. /slop */
  id: string;
  /** The sample rate, in Hz. It can have a fraction. /slop */
  rate: number;
  /** The number of samples. /slop */
  length: number;
  loop?: SampleLoop;
  /** The samples, as signed 16-bit values. /slop */
  decode(): Result<Int16Array>;
  /** Where the data of the sample is, for checks. Exporters and players do not use it. /slop */
  source?: SampleSource;
}

export interface SampleLoop {
  /** The first sample of the loop. /slop */
  start: number;
  /** The sample after the last sample of the loop. /slop */
  end: number;
  /** The number of times that the loop plays again. −1 is forever. /slop */
  count: number;
}

export interface SampleSource {
  codec: SampleCodec;
  /** For example "ROM 0x2EBDE0" or "the Yaz0 file at 0xA62D40, 0x1F0". /slop */
  position: string;
}

/**
 * Makes a sample that decodes `encoded` when you first use it, and keeps the result. /slop
 * `length` must be the number of samples that the decoder gives. /slop
 */
export function lazySample(fields: Omit<Sample, 'decode'>, encoded: EncodedSample): Sample {
  let decoded: Result<Int16Array> | undefined;
  return {
    ...fields,
    decode: () => (decoded ??= decodeSample(encoded)),
  };
}
