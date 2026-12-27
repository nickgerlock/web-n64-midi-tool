import { ByteReader } from '../bytes.ts';
import { failure, success, type Result } from '../result.ts';
import type { CompressionProbeResult, CompressionScheme, Decompressed } from './compression-scheme.ts';
import { inflate, isPossibleDeflateStart, rawDeflate } from './deflate.ts';

/** Files larger than this are not real files of these games. /slop */
const MAX_DECOMPRESSED_LENGTH = 16 * 1024 * 1024;
const BANJO_TOOIE_LENGTH_UNIT = 16;
const BANJO_TOOIE_HEADER_LENGTH = 2;

/** Where the DEFLATE data starts after the header, and what the header tells about the decompressed length. /slop */
interface RareZipHeader {
  dataStart: number;
  /** The exact decompressed length, if the header gives it. /slop */
  length?: number;
  /** The largest decompressed length that the header permits, if it gives only a range. /slop */
  maxLength?: number;
  /** Gives true if the decompressed length agrees with the header. /slop */
  agrees(length: number): boolean;
}

/**
 * The compression of Rare games: raw DEFLATE (RFC 1951) after a short header. Rare calls it "rarezip". /slop
 * The decompilations of the games show the same data. Each game has its own header: /slop
 *
 * - `11 72`, then the DEFLATE data (GoldenEye 007). /slop
 * - `11 72`, a u32 decompressed length, then the DEFLATE data (Banjo-Kazooie). /slop
 * - `11 73`, a u24 decompressed length, then the DEFLATE data (Perfect Dark). /slop
 *
 * The first two have the same magic. A length is less than 16 MiB, so its first byte is 0. DEFLATE data that /slop
 * starts with 0 starts with a stored block that is not the final block, and a Rare encoder does not make one at the /slop
 * start of a small file. Thus the scheme reads a length when the byte after the magic is 0. /slop
 * Banjo-Tooie has a header with no magic: see `banjoTooieRareZip`. /slop
 */
export const rareZip = {
  id: 'rare-zip',
  // The first two bytes of the two header kinds that readMagicHeader reads. /slop
  signatures: [{ bytes: [0x11, 0x72], offset: 0 }, { bytes: [0x11, 0x73], offset: 0 }],
  probe(data, at) {
    return probeWith(data, at, readMagicHeader);
  },
  decompress(data) {
    return decompressWith(data, readMagicHeader, 'Rare zip');
  },
} satisfies CompressionScheme;

/**
 * The Rare zip header of Banjo-Tooie: a u16 that is the decompressed length divided by 16 (rounded up), then the /slop
 * DEFLATE data. There is no magic, so the probe accepts much data that is not compressed. Use it with a strong /slop
 * test of the decompressed data. /slop
 */
export const banjoTooieRareZip = {
  id: 'rare-zip-banjo-tooie',
  probe(data, at) {
    return probeWith(data, at, readBanjoTooieHeader);
  },
  decompress(data) {
    return decompressWith(data, readBanjoTooieHeader, 'Banjo-Tooie Rare zip');
  },
  decompressInto(data, at, output) {
    return at + BANJO_TOOIE_HEADER_LENGTH < data.length ? rawDeflate.decompressInto(data, at + BANJO_TOOIE_HEADER_LENGTH, output) : 0;
  },
} satisfies CompressionScheme;

type HeaderReader = (data: ByteReader, at: number) => RareZipHeader | null;

function readMagicHeader(data: ByteReader, at: number): RareZipHeader | null {
  if (at + 3 > data.length || data.u8(at) !== 0x11) return null;
  const kind = data.u8(at + 1);
  if (kind === 0x72 && data.u8(at + 2) !== 0) return { dataStart: 2, agrees: () => true };
  if (kind === 0x72) {
    if (at + 6 > data.length) return null;
    const length = data.u32(at + 2);
    return { dataStart: 6, length, agrees: (actual) => actual === length };
  }
  if (kind === 0x73) {
    if (at + 5 > data.length) return null;
    const length = (data.u16(at + 2) << 8) | data.u8(at + 4);
    return { dataStart: 5, length, agrees: (actual) => actual === length };
  }
  return null;
}

function readBanjoTooieHeader(data: ByteReader, at: number): RareZipHeader | null {
  if (at + 3 > data.length) return null;
  const units = data.u16(at);
  if (units === 0) return null;
  return { dataStart: BANJO_TOOIE_HEADER_LENGTH, maxLength: units * BANJO_TOOIE_LENGTH_UNIT, agrees: (actual) => Math.ceil(actual / BANJO_TOOIE_LENGTH_UNIT) === units };
}

function probeWith(data: ByteReader, at: number, readHeader: HeaderReader): CompressionProbeResult | null {
  const header = readHeader(data, at);
  if (!header || at + header.dataStart >= data.length) return null;
  if (header.length !== undefined && (header.length === 0 || header.length > MAX_DECOMPRESSED_LENGTH)) return null;
  if (!isPossibleDeflateStart(data.bytes, at + header.dataStart)) return null;
  return header.length === undefined ? {} : { decompressedLength: header.length };
}

function decompressWith(data: Uint8Array, readHeader: HeaderReader, name: string): Result<Decompressed> {
  const header = readHeader(new ByteReader(data), 0);
  // [COPY] [USER-FACING] /slop
  if (!header) return failure(`The data does not start with a ${name} header.`);
  const maxLength = Math.min(header.length ?? header.maxLength ?? MAX_DECOMPRESSED_LENGTH, MAX_DECOMPRESSED_LENGTH);
  const inflated = inflate(data.subarray(header.dataStart), {
    maxOutputLength: maxLength,
    ...(header.length !== undefined && { expectedLength: header.length }),
  });
  // [COPY] [USER-FACING] /slop
  if (!inflated.ok) return failure(`The ${name} data is not valid: ${inflated.error}`);
  const { bytes, compressedLength } = inflated.value;
  // [COPY] [USER-FACING] /slop
  if (!header.agrees(bytes.length)) return failure(`The ${name} header does not agree with the decompressed length (${bytes.length} bytes).`);
  return success({ bytes, compressedLength: header.dataStart + compressedLength });
}
