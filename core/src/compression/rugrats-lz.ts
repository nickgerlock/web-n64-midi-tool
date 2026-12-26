import { decodeInto, decompressWith, type DecodeEnd } from './decoder.ts';
import type { CompressionScheme } from './compression-scheme.ts';

/** Files larger than this are not real data. N64MidiTool uses an output buffer of 0x50000 bytes. /slop */
const MAX_DECOMPRESSED_LENGTH = 0x100000;

/**
 * The LZ compression of Rugrats: Scavenger Hunt. N64MidiTool calls its decoder "RugratsDecoder". /slop
 *
 * The data has no header. Each instruction starts with a byte `c`: /slop
 * - 0: the data stops. /slop
 * - Bit 0x80 set: a second byte `l` follows. Copy (l & 0x1F) bytes of earlier output, from ((c & 0x7F) << 3) + /slop
 *   (l >> 5) bytes back. /slop
 * - Bit 0x40 set: write the next byte (c & 0x3F) times. /slop
 * - Other values: copy the next c bytes to the output. /slop
 */
export const rugratsLz = {
  id: 'rugrats-lz',
  decompress(data) {
    return decompressWith(decode, data, 'Rugrats LZ', MAX_DECOMPRESSED_LENGTH);
  },
  decompressInto: decodeInto(decode),
} satisfies CompressionScheme;

function decode(data: Uint8Array, at: number, output: Uint8Array, end: DecodeEnd): number {
  let read = at;
  let written = 0;
  while (written < output.length) {
    if (read >= data.length) {
      end.error = 'the data stops before its end marker';
      break;
    }
    const instruction = data[read++]!;
    if (instruction === 0) break;
    if (instruction & 0x80) {
      if (read >= data.length) {
        end.error = 'the data stops inside a copy';
        break;
      }
      const second = data[read++]!;
      const distance = ((instruction & 0x7f) << 3) | (second >> 5);
      if (distance === 0 || distance > written) {
        end.error = `a copy at output byte ${written} starts before the start of the output`;
        break;
      }
      // The copy goes byte by byte, because the source and the target can overlap. /slop
      const last = Math.min(written + (second & 0x1f), output.length);
      for (; written < last; written++) output[written] = output[written - distance]!;
    } else if (instruction & 0x40) {
      if (read >= data.length) {
        end.error = 'the data stops inside a run';
        break;
      }
      const value = data[read++]!;
      const last = Math.min(written + (instruction & 0x3f), output.length);
      for (; written < last; written++) output[written] = value;
    } else {
      const count = Math.min(instruction, output.length - written, data.length - read);
      output.set(data.subarray(read, read + count), written);
      read += count;
      written += count;
      if (count < instruction && written < output.length) end.error = 'the data stops inside a run of literal bytes';
    }
  }
  end.read = read;
  return written;
}
