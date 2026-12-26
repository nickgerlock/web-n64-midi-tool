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
      const ring = new Uint8Array(RING_SIZE);
      ring.fill(fill, 0, RING_START);
      let ringPosition = RING_START;
      const output = new Uint8Array(data.length * MAX_EXPANSION);
      let written = 0;
      let read = 0;
      let flags = 0;
      let bitsLeft = 0;
      const put = (byte: number) => {
        output[written++] = byte;
        ring[ringPosition] = byte;
        ringPosition = (ringPosition + 1) & (RING_SIZE - 1);
      };

      while (read < data.length) {
        if (bitsLeft === 0) {
          flags = data[read++]!;
          bitsLeft = 8;
          continue;
        }
        bitsLeft--;
        const isLiteral = flags & 1;
        flags >>= 1;
        if (isLiteral) {
          put(data[read++]!);
          continue;
        }
        // An incomplete copy at the end can be padding. Or the given size can be one byte too small. /slop
        if (read + 2 > data.length) break;
        const low = data[read++]!;
        const high = data[read++]!;
        let source = ((high & 0xf0) << 4) | low;
        const count = (high & 0x0f) + 3;
        for (let copied = 0; copied < count; copied++) {
          put(ring[source]!);
          source = (source + 1) & (RING_SIZE - 1);
        }
      }
      return success({ bytes: output.slice(0, written), compressedLength: read });
    },
  };
}

/** LZSS with spaces (0x20) in the ring before the output, as in LZSS.C. Top Gear Rally 2 uses it. /slop */
export const lzss = okumuraLzss('lzss', 0x20);

/** LZSS with zeros in the ring before the output. Super Bowling 64 and WWF No Mercy prototypes use it. /slop */
export const lzssZeroFill = okumuraLzss('lzss-zero-fill', 0x00);
