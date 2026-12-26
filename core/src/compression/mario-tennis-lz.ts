import { decodeInto, decompressWith, type DecodeEnd } from './decoder.ts';
import type { CompressionScheme } from './compression-scheme.ts';

const HEADER_SIZE = 4;
/** The first byte of the header. N64MidiTool does not know other types. /slop */
const COMPRESSION_TYPE = 1;
/** Files larger than this are not real data. N64MidiTool uses an output buffer of 0x50000 bytes. /slop */
const MAX_DECOMPRESSED_LENGTH = 0x100000;
/** Smaller files are not real data. /slop */
const MIN_DECOMPRESSED_LENGTH = 0x10;

/**
 * The LZ compression of Mario Tennis. N64MidiTool calls its decoder "MarioTennisDecoder". /slop
 *
 * Header (4 bytes): 01, then the decompressed length as a u24. /slop
 * Then groups: a flag byte, then 8 items, one for each bit of the flag byte, from the highest bit. /slop
 * - Bit 0: copy the next byte to the output. /slop
 * - Bit 1: two bytes `ab cd`. Copy b + 1 bytes of earlier output, from 0xacd bytes back. If b is 0, a third byte /slop
 *   gives the count: that byte + 0x11. A distance of 0 is the end of the data. /slop
 * The data also stops when the output has the decompressed length. /slop
 */
export const marioTennisLz = {
  id: 'mario-tennis-lz',
  probe(data, at) {
    const decompressedLength = readHeader(data.bytes, at);
    return decompressedLength === null ? null : { decompressedLength };
  },
  decompress(data) {
    return decompressWith(decode, data, 'Mario Tennis LZ', MAX_DECOMPRESSED_LENGTH);
  },
  decompressInto: decodeInto(decode),
} satisfies CompressionScheme;

function readHeader(bytes: Uint8Array, at: number): number | null {
  if (at + HEADER_SIZE > bytes.length || bytes[at] !== COMPRESSION_TYPE) return null;
  const length = (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!;
  return length >= MIN_DECOMPRESSED_LENGTH && length <= MAX_DECOMPRESSED_LENGTH ? length : null;
}

function decode(data: Uint8Array, at: number, output: Uint8Array, end: DecodeEnd): number {
  const length = readHeader(data, at);
  if (length === null) {
    end.error = 'the header is not valid';
    return 0;
  }
  const last = Math.min(length, output.length);
  let read = at + HEADER_SIZE;
  let written = 0;
  // The bit 0x100 marks the end of the 8 flags: after 8 shifts, the flags are 0x10000 or more. /slop
  let flags = 0x10000;
  while (written < last) {
    if (flags >= 0x10000) {
      if (read >= data.length) break;
      flags = data[read++]! | 0x100;
    }
    const isCopy = flags & 0x80;
    flags <<= 1;
    if (!isCopy) {
      if (read >= data.length) break;
      output[written++] = data[read++]!;
      continue;
    }
    if (read + 2 > data.length) break;
    const first = data[read++]!;
    const distance = ((first & 0xf0) << 4) | data[read++]!;
    if (distance === 0) break;
    let count = first & 0x0f;
    if (count === 0) {
      if (read >= data.length) break;
      count = data[read++]! + 0x10;
    }
    if (distance > written) {
      end.error = `a copy at output byte ${written} starts before the start of the output`;
      break;
    }
    const copyEnd = Math.min(written + count + 1, last);
    for (; written < copyEnd; written++) output[written] = output[written - distance]!;
  }
  end.read = read;
  return written;
}
