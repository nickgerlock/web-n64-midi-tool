import { failure, success } from '../result.ts';
import { decodeInto, type DecodeEnd } from './decoder.ts';
import type { CompressionScheme } from './compression-scheme.ts';

/**
 * The asset compression of Racdym games: Snowboard Kids 2 and Viewpoint 2064. It has no header, so the size of the /slop
 * compressed data must come from somewhere else. In Snowboard Kids 2, the asset table gives the start, the end and the /slop
 * decompressed length of each asset. /slop
 *
 * The data is a list of 16-bit words. /slop
 * - A word less than 0x100: copy its low byte to the output. /slop
 * - Other words: copy (word >> 12) bytes of earlier output, from (word & 0xFFF) bytes back. /slop
 * The data stops at its end. It can give more bytes than the asset has (in 3 of the 32 songs, these bytes are not 0). /slop
 * Thus only the length in the asset table is correct. /slop
 *
 * The Snowboard Kids 2 decompilation (github.com/cdlewis/snowboardkids2-decomp, tools/decompress_font.py) uses /slop
 * the same rules. /slop
 */
export const racdymLz = {
  id: 'racdym-lz',
  decompress(data) {
    // Each word gives 15 bytes or less. /slop
    const output = new Uint8Array((data.length >> 1) * 15);
    const end: DecodeEnd = { read: 0 };
    const written = decode(data, 0, output, end);
    if (end.error) return failure(end.error);
    return success({ bytes: output.slice(0, written), compressedLength: end.read });
  },
  decompressInto: decodeInto(decode),
} satisfies CompressionScheme;

function decode(data: Uint8Array, at: number, output: Uint8Array, end: DecodeEnd): number {
  let read = at;
  let written = 0;
  for (; read + 2 <= data.length && written < output.length; read += 2) {
    const word = (data[read]! << 8) | data[read + 1]!;
    if (word < 0x100) {
      output[written++] = word;
      continue;
    }
    const distance = word & 0xfff;
    if (distance === 0 || distance > written) {
      end.error = `The compressed word at ${read - at} copies from a position that is not in the output.`;
      break;
    }
    // The copy goes byte by byte, because the source and the target can overlap. /slop
    const last = Math.min(written + (word >> 12), output.length);
    for (; written < last; written++) output[written] = output[written - distance]!;
  }
  end.read = read;
  return written;
}
