/**
 * Compresses bytes with the Williams LZSS scheme, for the tests only. It uses the longest earlier match at each /slop
 * position, and ends with an end marker. The output of this encoder gave the same bytes in the decoder of N64MidiTool. /slop
 */
export function williamsLzssCompress(input: ArrayLike<number>): Uint8Array {
  const out: number[] = [];
  let flagPosition = 0;
  let flagBit = 8;
  const item = (isLiteral: boolean) => {
    if (flagBit === 8) {
      flagPosition = out.length;
      out.push(0);
      flagBit = 0;
    }
    if (isLiteral) out[flagPosition]! |= 1 << flagBit;
    flagBit++;
  };
  // Output byte N is at window position N + 1. /slop
  const windowPosition = (outputPosition: number) => (outputPosition + 1) % 0x1000;

  for (let at = 0; at < input.length; ) {
    let length = 0;
    let distance = 0;
    for (let back = 1; back <= Math.min(at, 4000); back++) {
      let matched = 0;
      while (at + matched < input.length && matched < 17 && input[at + matched] === input[at + matched - back]) matched++;
      // The bytes 00 00 are the end marker, so a copy of 2 bytes from window position 0 is not possible. /slop
      if (matched < 2 || (matched === 2 && windowPosition(at - back) === 0)) continue;
      if (matched > length) [length, distance] = [matched, back];
    }
    if (length < 2) {
      item(true);
      out.push(input[at]!);
      at++;
      continue;
    }
    const source = windowPosition(at - distance);
    item(false);
    out.push(((source >> 4) & 0xf0) | (length - 2), source & 0xff);
    at += length;
  }
  item(false);
  out.push(0, 0);
  return Uint8Array.from(out);
}
