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

/** One kind of compressed data: how to recognize it, and how to decompress it. /slop */
export interface CompressionScheme {
  id: string;
  /**
   * Finds out if compressed data of this scheme starts at `at`. If not, gives null. /slop
   * A scheme that has no header (for example, no magic word) does not have this method. /slop
   */
  probe?(data: ByteReader, at: number): CompressionProbeResult | null;
  /** Decompresses the data that starts at the start of `data`. /slop */
  decompress(data: Uint8Array): Result<Decompressed>;
}
