import type { ByteReader } from '../bytes.ts';
import type { Result } from '../result.ts';
import type { Sequence } from '../song.ts';
import type { SequenceProgram } from './sequence-program.ts';

export interface SequenceProbeResult {
  /** The number of bytes in the sequence, if the format can find it from the data. /slop */
  length?: number;
}

/**
 * One kind of sequence data: how to recognize it, and how to read it. /slop
 * `P` is the data that the format needs in addition to the bytes, for example a RAM address. Most formats need none. /slop
 * A static format gives a Sequence. A program format gives a SequenceProgram, which a renderer must play. /slop
 */
export type SequenceFormat<P = void> = StaticSequenceFormat<P> | ProgramSequenceFormat<P>;

interface SequenceFormatBase {
  id: string;
  /**
   * Finds out if a sequence of this format starts at `at`. If not, gives null. /slop
   * A format that cannot recognize its data from the bytes alone does not have this method. /slop
   */
  probe?(data: ByteReader, at: number): SequenceProbeResult | null;
}

/** A format whose data is a fixed list of events. /slop */
export interface StaticSequenceFormat<P = void> extends SequenceFormatBase {
  /** Changes the bytes of one sequence into a Sequence. `data` starts at the start of the sequence. /slop */
  parse(data: Uint8Array, params: P): Result<Sequence>;
  load?: never;
}

/** A format whose data is a program, as in the sound driver of the game. /slop */
export interface ProgramSequenceFormat<P = void> extends SequenceFormatBase {
  /** Reads the bytes of one sequence as a program. `data` starts at the start of the sequence. /slop */
  load(data: Uint8Array, params: P): Result<SequenceProgram>;
  parse?: never;
}
