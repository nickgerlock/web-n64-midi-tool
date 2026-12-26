import type { ByteReader } from '../bytes.ts';
import type { Result } from '../result.ts';

export interface CompressionProbeResult {
  /** The number of bytes after decompression, if the header gives it. /slop */
  decompressedLength?: number;
}

export interface Decompressed {
  bytes: Uint8Array;
  /** The number of compressed bytes that the decompression read. /slop */
  compressedLength: number;
}

/** Bytes that every file of a scheme has, at the same position from the start of the file. /slop */
export interface Signature {
  bytes: readonly number[];
  /** The position of the bytes from the start of the file. /slop */
  offset: number;
}

/** One kind of compressed data: how to recognize it, and how to decompress it. /slop */
export interface CompressionScheme {
  id: string;
  /**
   * The signatures of the scheme. Each file has one of them. A scan with the probe then tries only the positions /slop
   * where a signature occurs, which is much faster than a test at each position. /slop
   */
  signatures?: readonly Signature[];
  /**
   * Finds out if compressed data of this scheme starts at `at`. If not, gives null. /slop
   * A scheme that has no header (for example, no magic word) does not have this method. /slop
   */
  probe?(data: ByteReader, at: number): CompressionProbeResult | null;
  /** Decompresses the data that starts at the start of `data`. /slop */
  decompress(data: Uint8Array): Result<Decompressed>;
  /**
   * Decompresses the data that starts at `at` into `output`. It stops when `output` is full, when the data ends, or /slop
   * at the first instruction that is not valid. Gives the number of bytes that it wrote. /slop
   * It does not allocate memory, so a scan can use it at each position, also for a scheme with no header. /slop
   * The bytes after the end of a file that has no end marker are decompressed too, so the output can continue after /slop
   * the real end of the file. /slop
   */
  decompressInto?(data: Uint8Array, at: number, output: Uint8Array): number;
}
