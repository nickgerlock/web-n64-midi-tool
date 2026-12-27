import { failure, success, type Result } from '../result.ts';
import type { Decompressed } from './compression-scheme.ts';

/** What a decoder function tells about where it stopped. /slop */
export interface DecodeEnd {
  /** The position after the last byte that the decoder read. /slop */
  read: number;
  /** Why the data is not valid, if the decoder stopped at an error. /slop */
  error?: string;
}

/**
 * Decompresses the data that starts at `at` into `output`, and gives the number of bytes that it wrote. /slop
 * It stops when `output` is full, at the end of the compressed file, at the end of the data, or at an error. /slop
 */
export type DecodeFunction = (data: Uint8Array, at: number, output: Uint8Array, end: DecodeEnd) => number;

/** The first output buffer of `decompressWith`. It becomes larger when the output does not fit. /slop */
const FIRST_OUTPUT_LENGTH = 0x10000;

/**
 * Decompresses all of a file with a decode function. If the output fills the buffer, it tries again with a buffer /slop
 * of two times the length, up to `maxLength`. /slop
 */
export function decompressWith(decode: DecodeFunction, data: Uint8Array, name: string, maxLength: number): Result<Decompressed> {
  for (let length = Math.min(FIRST_OUTPUT_LENGTH, maxLength); ; length = Math.min(length * 2, maxLength)) {
    const output = new Uint8Array(length);
    const end: DecodeEnd = { read: 0 };
    const written = decode(data, 0, output, end);
    // [COPY] [USER-FACING] /slop
    if (end.error) return failure(`The ${name} data is not valid: ${end.error}`);
    if (written < length) return success({ bytes: output.slice(0, written), compressedLength: end.read });
    // [COPY] [USER-FACING] /slop
    if (length === maxLength) return failure(`The ${name} output is larger than ${maxLength} bytes.`);
  }
}

/** For `decompressInto`: a decode function that ignores where it stopped. /slop */
export function decodeInto(decode: DecodeFunction): (data: Uint8Array, at: number, output: Uint8Array) => number {
  return (data, at, output) => decode(data, at, output, { read: 0 });
}
