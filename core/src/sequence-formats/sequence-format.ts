import type { ByteReader } from '../bytes.ts';
import type { Result } from '../result.ts';
import type { Sequence } from '../song.ts';

export interface SequenceProbeResult {
  /** The number of bytes in the sequence, if the format can find it from the data. /slop */
  length?: number;
}

/**
 * One kind of sequence data: how to recognize it, and how to change it into a Sequence. /slop
 * `P` is the data that the format needs in addition to the bytes, for example a RAM address. Most formats need none. /slop
 */
export interface SequenceFormat<P = void> {
  id: string;
  /**
   * Finds out if a sequence of this format starts at `at`. If not, gives null. /slop
   * A format that cannot recognize its data from the bytes alone does not have this method. /slop
   */
  probe?(data: ByteReader, at: number): SequenceProbeResult | null;
  /** Changes the bytes of one sequence into a Sequence. `data` starts at the start of the sequence. /slop */
  parse(data: Uint8Array, params: P): Result<Sequence>;
}
