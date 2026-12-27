import { failure, success, type Result } from '../result.ts';
import type { CompressionScheme, Decompressed } from './compression-scheme.ts';

const WINDOW_SIZE = 0x1000;
/** The window position of the first byte of output. The window starts with all bytes 0. /slop */
const FIRST_WINDOW_POSITION = 1;
/** Files larger than this are not real data. N64MidiTool uses an output buffer of 0x50000 bytes. /slop */
const MAX_DECOMPRESSED_LENGTH = 0x100000;

/**
 * The LZSS compression of the Williams (Midway) racing games: San Francisco Rush, Rush 2 and California Speed. /slop
 * N64MidiTool calls it the "WILLIAMS" mode of its Midway decoder. /slop
 *
 * The data has no header. It is groups: a flag byte, then 8 items, one for each bit of the flag byte, from the lowest /slop
 * bit. /slop
 * - Bit 1: copy the next byte to the output. /slop
 * - Bit 0: two bytes `ab cd` copy b + 2 bytes from the window position 0xacd. If both bytes are 0, the data stops. /slop
 * The window has 0x1000 bytes. Each output byte also goes into the window at the next position. /slop
 * The data also stops at the end of the input. /slop
 *
 * The probe cannot recognize the data, because there is no header and all byte values are possible. The probe gives /slop
 * a result only if the data has an end marker before the output becomes too large. It decompresses all the data, so do /slop
 * not use it at each position of a scan. /slop
 */
export const williamsLzss = {
  id: 'williams-lzss',
  probe(data, at) {
    const decompressed = decode(data.bytes.subarray(at), true);
    return decompressed.ok ? { decompressedLength: decompressed.value.bytes.length } : null;
  },
  decompress(data) {
    return decode(data, false);
  },
} satisfies CompressionScheme;

function decode(data: Uint8Array, needsEndMarker: boolean): Result<Decompressed> {
  const window = new Uint8Array(WINDOW_SIZE);
  let windowPosition = FIRST_WINDOW_POSITION;
  const output: number[] = [];
  const write = (byte: number) => {
    output.push(byte);
    window[windowPosition] = byte;
    windowPosition = (windowPosition + 1) % WINDOW_SIZE;
  };
  let read = 0;

  while (read < data.length) {
    const flags = data[read++]!;
    for (let bit = 0; bit < 8 && read < data.length; bit++) {
      // [COPY] [USER-FACING] /slop
      if (output.length > MAX_DECOMPRESSED_LENGTH) return failure(`The Williams LZSS data gives more than ${MAX_DECOMPRESSED_LENGTH} bytes.`);
      if (flags & (1 << bit)) {
        write(data[read++]!);
        continue;
      }
      // [COPY] [USER-FACING] /slop
      if (read + 2 > data.length) return failure(`The Williams LZSS data stops inside a copy, at byte ${read}.`);
      const first = data[read++]!;
      const second = data[read++]!;
      if (first === 0 && second === 0) return success({ bytes: Uint8Array.from(output), compressedLength: read });
      let source = ((first & 0xf0) << 4) | second;
      const count = (first & 0x0f) + 2;
      for (let copied = 0; copied < count; copied++) {
        write(window[source]!);
        source = (source + 1) % WINDOW_SIZE;
      }
    }
  }
  // [COPY] [USER-FACING] /slop
  if (needsEndMarker) return failure('The Williams LZSS data has no end marker.');
  return success({ bytes: Uint8Array.from(output), compressedLength: read });
}
