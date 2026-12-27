import { failure, success, type Result } from '../result.ts';
import type { CompressionScheme, Decompressed } from './compression-scheme.ts';

/** Larger outputs are not real data. /slop */
const MAX_DECOMPRESSED_LENGTH = 16 * 1024 * 1024;

/**
 * LZO1X, the compression of the LZO library (www.oberhumer.com/opensource/lzo). NFL Blitz uses it. /slop
 * It has no header. The data ends with a stop instruction: 0x11 0x00 0x00. /slop
 *
 * Each instruction byte `t` gives a copy of earlier output (a match), or a run of literal bytes: /slop
 * - At the start of the data only, `t` > 17: a run of t − 17 literals. /slop
 * - `t` < 16 at the start of an instruction group: a run of literals (see literalRunLength). /slop
 * - `t` >= 64: a match of (t >> 5) + 1 bytes. The distance is ((t >> 2) & 7) + (next byte << 3) + 1. /slop
 * - `t` >= 32: a match of (t & 31) + 2 bytes (with an extended count if t & 31 is 0). Two bytes `a b` follow, and the /slop
 *   distance is (a >> 2) + (b << 6) + 1. /slop
 * - `t` >= 16: as above, with (t & 7) + 2 bytes and a distance of 0x4000 more, and (t & 8) << 11 more. A distance of /slop
 *   exactly 0x4000 is the stop instruction. /slop
 * - `t` < 16 after a match: a match of 2 bytes, at a distance of (t >> 2) + (next byte << 2) + 1. /slop
 * - `t` < 16 directly after a run of literals: a match of 3 bytes, at a distance of 0x800 more than above. /slop
 * After each match, the low 2 bits of its last instruction byte give 0 to 3 literals that follow it. If they are 0, a /slop
 * new instruction group starts. /slop
 */
export const lzo1x = {
  id: 'lzo1x',
  decompress(data) {
    return decompressLzo1x(data);
  },
  decompressInto(data, at, output) {
    return decodeLzo1x(data, at, output).written;
  },
} satisfies CompressionScheme;

/** Where an instruction byte less than 16 occurs, because the meaning of that byte depends on it. /slop */
type Position = 'groupStart' | 'afterLiteralRun' | 'afterMatch';

/** Why the decoder stopped. /slop */
type Stop = 'stopInstruction' | 'outputFull' | 'truncated' | 'distanceTooLarge';

interface Decoded {
  written: number;
  /** The position after the last byte that the decoder read. /slop */
  read: number;
  stop: Stop;
}

/** The first output buffer of `decompress`. It becomes larger when the output does not fit. /slop */
const FIRST_OUTPUT_LENGTH = 0x10000;

function decompressLzo1x(data: Uint8Array): Result<Decompressed> {
  for (let length = FIRST_OUTPUT_LENGTH; ; length *= 2) {
    const output = new Uint8Array(Math.min(length, MAX_DECOMPRESSED_LENGTH));
    const { written, read, stop } = decodeLzo1x(data, 0, output);
    if (stop === 'stopInstruction') return success({ bytes: output.slice(0, written), compressedLength: read });
    // [COPY] [USER-FACING] /slop
    if (stop === 'truncated') return failure(`The LZO1X data stops after ${read} bytes, before its stop instruction.`);
    if (stop === 'distanceTooLarge') return failure(`The LZO1X data copies from before the start of the output, at output byte ${written}.`);
    if (output.length === MAX_DECOMPRESSED_LENGTH) return failure(`The LZO1X output is larger than ${MAX_DECOMPRESSED_LENGTH} bytes.`);
  }
}

/** Decompresses from `at` until the stop instruction, the end of the data, an error, or until `output` is full. /slop */
function decodeLzo1x(data: Uint8Array, at: number, output: Uint8Array): Decoded {
  let read = at;
  let written = 0;
  const stopped = (stop: Stop): Decoded => ({ written, read, stop });

  /** Copies literals. Gives the reason to stop, if the data or the output is too short. /slop */
  const copyLiterals = (count: number): Stop | undefined => {
    if (read + count > data.length) return 'truncated';
    if (written + count > output.length) {
      output.set(data.subarray(read, read + output.length - written), written);
      written = output.length;
      return 'outputFull';
    }
    output.set(data.subarray(read, read + count), written);
    read += count;
    written += count;
    return undefined;
  };
  /** Reads the extended count of a run or a match: one 0 byte for each 255, then a byte that is not 0. /slop */
  const extendedCount = (base: number): number | undefined => {
    let count = 0;
    while (read < data.length && data[read] === 0) {
      count += 255;
      read++;
    }
    if (read >= data.length) return undefined;
    return count + base + data[read++]!;
  };

  let position: Position = 'groupStart';
  if (read < data.length && data[read]! > 17) {
    const count = data[read++]! - 17;
    const stop = copyLiterals(count);
    if (stop) return stopped(stop);
    // A short first run is followed by a match, as after the literals of a match. /slop
    position = count < 4 ? 'afterMatch' : 'afterLiteralRun';
  }

  for (;;) {
    if (read >= data.length) return stopped('truncated');
    const instruction = data[read++]!;
    let count: number;
    let distance: number;
    /** The byte whose low 2 bits give the number of literals after the match. /slop */
    let lastByte: number;

    if (instruction < 16 && position === 'groupStart') {
      const runLength = instruction === 0 ? extendedCount(15) : instruction;
      if (runLength === undefined) return stopped('truncated');
      const stop = copyLiterals(runLength + 3);
      if (stop) return stopped(stop);
      position = 'afterLiteralRun';
      continue;
    }

    if (instruction >= 64) {
      if (read >= data.length) return stopped('truncated');
      lastByte = instruction;
      distance = ((instruction >> 2) & 7) + (data[read++]! << 3) + 1;
      count = (instruction >> 5) + 1;
    } else if (instruction >= 32) {
      const extended = (instruction & 31) === 0 ? extendedCount(31) : instruction & 31;
      if (extended === undefined || read + 2 > data.length) return stopped('truncated');
      lastByte = data[read]!;
      distance = (data[read]! >> 2) + (data[read + 1]! << 6) + 1;
      read += 2;
      count = extended + 2;
    } else if (instruction >= 16) {
      const extended = (instruction & 7) === 0 ? extendedCount(7) : instruction & 7;
      if (extended === undefined || read + 2 > data.length) return stopped('truncated');
      lastByte = data[read]!;
      distance = ((instruction & 8) << 11) + (data[read]! >> 2) + (data[read + 1]! << 6);
      read += 2;
      if (distance === 0) return stopped('stopInstruction');
      distance += 0x4000;
      count = extended + 2;
    } else {
      if (read >= data.length) return stopped('truncated');
      lastByte = instruction;
      distance = (instruction >> 2) + (data[read++]! << 2) + 1;
      count = 2;
      if (position === 'afterLiteralRun') {
        distance += 0x800;
        count = 3;
      }
    }

    if (distance > written) return stopped('distanceTooLarge');
    // The copy goes byte by byte, because the source and the target can overlap. /slop
    const last = Math.min(written + count, output.length);
    for (; written < last; written++) output[written] = output[written - distance]!;
    if (written === output.length) return stopped('outputFull');

    const literals = lastByte & 3;
    if (literals === 0) {
      position = 'groupStart';
    } else {
      const stop = copyLiterals(literals);
      if (stop) return stopped(stop);
      position = 'afterMatch';
    }
  }
}
