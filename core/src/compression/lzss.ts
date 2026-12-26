import { success } from '../result.ts';
import type { CompressionScheme } from './compression-scheme.ts';

const RING_SIZE = 0x1000;
/** The ring position of the first output byte. /slop */
const RING_START = 0xfee;
/** Each flag byte with its 8 items gives 8 × 18 bytes or less, from 17 bytes or more. /slop */
const MAX_EXPANSION = 9;

/**
 * Makes an LZSS scheme of the kind in Haruhiko Okumura's LZSS.C (1989). /slop
 * It has no header and no end marker, so the data must be exactly the compressed bytes. /slop
 *
 * The decoder keeps the output in a ring of 0x1000 bytes. The first output byte goes to ring position 0xFEE. Before /slop
 * that, the ring positions up to 0xFEE contain `fill`, and the other positions contain 0. /slop
 * Then groups: a flag byte, then 8 items, one for each bit of the flag byte, from the lowest bit. /slop
 * - Bit 1: copy the next byte to the output. /slop
 * - Bit 0: two bytes `ab cd` (the first byte is `ab`). Copy d + 3 bytes from ring position 0xcab. /slop
 */
function okumuraLzss(id: string, fill: number): CompressionScheme {
  return {
    id,
    decompress(data) {
      const output = new Uint8Array(data.length * MAX_EXPANSION);
      const end = { read: 0 };
      const written = decode(data, 0, output, fill, end);
      return success({ bytes: output.slice(0, written), compressedLength: end.read });
    },
    decompressInto(data, at, output) {
      return decode(data, at, output, fill);
    },
  };
}

/**
 * Decompresses from `at` until the data ends or `output` is full. Gives the number of bytes that it wrote, and sets /slop
 * `end.read` to the position after the last byte that it read. /slop
 * It does not keep a ring: the ring position of output byte i is RING_START + i, so the byte at a ring position is /slop
 * the last output byte at that position, or the fill before the output. /slop
 */
function decode(data: Uint8Array, at: number, output: Uint8Array, fill: number, end?: { read: number }): number {
  let written = 0;
  let read = at;
  let flags = 0;
  while (read < data.length && written < output.length) {
    if (flags <= 1) {
      // The high bit marks the end of the 8 flags. /slop
      flags = data[read++]! | 0x100;
      continue;
    }
    const isLiteral = flags & 1;
    flags >>= 1;
    if (isLiteral) {
      output[written++] = data[read++]!;
      continue;
    }
    // An incomplete copy at the end can be padding. Or the given size can be one byte too small. /slop
    if (read + 2 > data.length) break;
    const low = data[read++]!;
    const high = data[read++]!;
    let source = ((high & 0xf0) << 4) | low;
    const last = Math.min(written + (high & 0x0f) + 3, output.length);
    while (written < last) {
      const index = written - 1 - ((RING_START + written - 1 - source) & (RING_SIZE - 1));
      output[written++] = index >= 0 ? output[index]! : source < RING_START ? fill : 0;
      source = (source + 1) & (RING_SIZE - 1);
    }
  }
  if (end) end.read = read;
  return written;
}

/** LZSS with spaces (0x20) in the ring before the output, as in LZSS.C. Top Gear Rally 2 uses it. /slop */
export const lzss = okumuraLzss('lzss', 0x20);

/**
 * LZSS with zeros in the ring before the output. Super Bowling 64, Mega Man 64, WWF WrestleMania 2000, /slop
 * WCW-nWo Revenge and WWF No Mercy prototypes use it. In Mega Man 64 and WWF WrestleMania 2000, a u32 decompressed /slop
 * length is before the data (N64MidiTool calls this "LZSS_0B"). In WCW-nWo Revenge, the byte 00 and a u24 /slop
 * decompressed length are before the data (N64MidiTool calls this "ASMIC"). /slop
 */
export const lzssZeroFill = okumuraLzss('lzss-zero-fill', 0x00);
