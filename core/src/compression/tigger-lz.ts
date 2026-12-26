import { decodeInto, decompressWith, type DecodeEnd } from './decoder.ts';
import type { CompressionScheme } from './compression-scheme.ts';

const PART_HEADER_SIZE = 8;
/** Each part gives this number of bytes, but the last part can give fewer. /slop */
const PART_LENGTH = 0x1000;
/** The largest part. A part that is not compressed has PART_LENGTH bytes and the header. /slop */
const MAX_PART_SIZE = PART_LENGTH + 0x10;
const COMPRESSED = 0;
const STORED = 1;
/** Files larger than this are not real data. /slop */
const MAX_DECOMPRESSED_LENGTH = 0x100000;

/**
 * The compression of Tigger's Honey Hunt. N64MidiTool calls its decoder "TigDecoder", and the file type /slop
 * "MultiPartTigSng". /slop
 *
 * A file is a list of parts. Each part gives PART_LENGTH bytes, and the last part gives fewer. Each part starts at an /slop
 * even position. /slop
 * Part header (8 bytes): the size of the part with its header (little-endian u32), the type (0 for compressed, 1 for /slop
 * not compressed), then 3 bytes. In the first part, these 3 bytes are not 0. We do not know what they mean. /slop
 * The compressed data has groups: two flag bytes (a little-endian u16), then 16 items, one for each bit, from the /slop
 * lowest bit. /slop
 * - Bit 0: copy the next byte to the output. /slop
 * - Bit 1: two bytes `ab cd`. Copy b + 1 bytes of earlier output, from 0xacd bytes back. /slop
 * The data of a part stops at the end of the part. /slop
 */
export const tiggerLz = {
  id: 'tigger-lz',
  probe(data, at) {
    return readPartSize(data.bytes, at) === null ? null : {};
  },
  decompress(data) {
    return decompressWith(decode, data, "Tigger's Honey Hunt", MAX_DECOMPRESSED_LENGTH);
  },
  decompressInto: decodeInto(decode),
} satisfies CompressionScheme;

/** Gives the size of the part at `at`, or null if no valid part header is there. /slop */
function readPartSize(bytes: Uint8Array, at: number): number | null {
  if (at + PART_HEADER_SIZE > bytes.length) return null;
  const size = (bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16) | (bytes[at + 3]! << 24)) >>> 0;
  const type = bytes[at + 4];
  if (size <= PART_HEADER_SIZE || size > MAX_PART_SIZE || (type !== COMPRESSED && type !== STORED)) return null;
  return at + size <= bytes.length ? size : null;
}

function decode(data: Uint8Array, at: number, output: Uint8Array, end: DecodeEnd): number {
  let part = at;
  let written = 0;
  for (;;) {
    const size = readPartSize(data, part);
    if (size === null) {
      end.error = `the part at ${part} has no valid header`;
      break;
    }
    const partLast = Math.min(written + PART_LENGTH, output.length);
    const partWritten =
      data[part + 4] === STORED
        ? copyStored(data, part + PART_HEADER_SIZE, part + size, output.subarray(written, partLast))
        : decodePart(data, part + PART_HEADER_SIZE, part + size, output, written, partLast);
    if (partWritten < 0) {
      end.error = `a copy in the part at ${part} starts before the start of the output`;
      break;
    }
    written += partWritten;
    part += size + (size & 1);
    if (partWritten < PART_LENGTH || written >= output.length) break;
  }
  end.read = part;
  return written;
}

function copyStored(data: Uint8Array, start: number, partEnd: number, output: Uint8Array): number {
  const count = Math.min(partEnd - start, output.length);
  output.set(data.subarray(start, start + count));
  return count;
}

/**
 * Decodes one compressed part into `output`, from `first` to `last` or less. A copy can read from earlier parts. /slop
 * Gives the number of bytes that it wrote, or -1 at an error. /slop
 */
function decodePart(data: Uint8Array, start: number, partEnd: number, output: Uint8Array, first: number, last: number): number {
  let read = start;
  let written = first;
  let flags = 0;
  while (read < partEnd && written < last) {
    // The bit 0x10000 marks the end of the 16 flags. /slop
    if (flags < 2) {
      if (read + 2 > partEnd) break;
      flags = data[read]! | (data[read + 1]! << 8) | 0x10000;
      read += 2;
    }
    const isCopy = flags & 1;
    flags >>= 1;
    if (!isCopy) {
      if (read >= partEnd) break;
      output[written++] = data[read++]!;
      continue;
    }
    if (read + 2 > partEnd) break;
    const high = data[read++]!;
    const distance = ((high & 0xf0) << 4) | data[read++]!;
    if (distance === 0 || distance > written) return -1;
    const copyEnd = Math.min(written + (high & 0x0f) + 1, last);
    for (; written < copyEnd; written++) output[written] = output[written - distance]!;
  }
  return written - first;
}
