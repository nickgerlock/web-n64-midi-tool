import { decodeInto, decompressWith, type DecodeEnd } from './decoder.ts';
import type { CompressionScheme } from './compression-scheme.ts';

/** "LZSS" in ASCII. /slop */
const MAGIC = 0x4c5a5353;
const HEADER_SIZE = 8;
const RING_SIZE = 0x800;
/** Files larger than this are not real data. N64MidiTool uses an output buffer of 0x50000 bytes. /slop */
const MAX_DECOMPRESSED_LENGTH = 0x100000;

/**
 * The LZSS compression of Vigilante 8 and Vigilante 8: 2nd Offense. N64MidiTool calls its decoder /slop
 * "VigilanteDecoder". /slop
 *
 * Header (8 bytes): "LZSS", then the decompressed length as a little-endian u32. /slop
 * Then groups: a flag byte, then 8 items, one for each bit of the flag byte, from the highest bit. /slop
 * - Bit 1: copy the next byte to the output. /slop
 * - Bit 0: a little-endian u16 `v`. Copy (v & 0x1F) + 2 bytes from the ring position v >> 5. /slop
 * The ring has 0x800 bytes. Each output byte also goes into the ring at the next position, from position 0. The ring /slop
 * positions before the output contain 0 (N64MidiTool does not set them). /slop
 * The data stops when the output has the decompressed length. /slop
 */
export const vigilanteLzss = {
  id: 'vigilante-lzss',
  signatures: [{ bytes: [MAGIC >>> 24, (MAGIC >>> 16) & 0xff, (MAGIC >>> 8) & 0xff, MAGIC & 0xff], offset: 0 }],
  probe(data, at) {
    if (at + HEADER_SIZE > data.length || data.u32(at) !== MAGIC) return null;
    const decompressedLength = readLength(data.bytes, at);
    return decompressedLength <= MAX_DECOMPRESSED_LENGTH ? { decompressedLength } : null;
  },
  decompress(data) {
    return decompressWith(decode, data, 'Vigilante 8 LZSS', MAX_DECOMPRESSED_LENGTH);
  },
  decompressInto: decodeInto(decode),
} satisfies CompressionScheme;

function readLength(bytes: Uint8Array, at: number): number {
  return (bytes[at + 4]! | (bytes[at + 5]! << 8) | (bytes[at + 6]! << 16) | (bytes[at + 7]! << 24)) >>> 0;
}

function decode(data: Uint8Array, at: number, output: Uint8Array, end: DecodeEnd): number {
  if (at + HEADER_SIZE > data.length) {
    end.error = 'the data is shorter than the header';
    return 0;
  }
  const last = Math.min(readLength(data, at), output.length);
  let read = at + HEADER_SIZE;
  let written = 0;
  // The bit 0x100 marks the end of the 8 flags: after 8 shifts, the flags are 0x10000 or more. /slop
  let flags = 0x10000;
  while (written < last) {
    if (flags >= 0x10000) {
      if (read >= data.length) break;
      flags = data[read++]! | 0x100;
    }
    const isLiteral = flags & 0x80;
    flags <<= 1;
    if (isLiteral) {
      if (read >= data.length) break;
      output[written++] = data[read++]!;
      continue;
    }
    if (read + 2 > data.length) break;
    const value = data[read]! | (data[read + 1]! << 8);
    read += 2;
    let source = value >> 5;
    const copyEnd = Math.min(written + (value & 0x1f) + 2, last);
    for (; written < copyEnd; written++) {
      // The ring position of output byte i is i & 0x7FF, so the ring position gives the last output byte there. /slop
      const index = written - 1 - ((written - 1 - source) & (RING_SIZE - 1));
      output[written] = index >= 0 ? output[index]! : 0;
      source = (source + 1) & (RING_SIZE - 1);
    }
  }
  end.read = read;
  return written;
}
