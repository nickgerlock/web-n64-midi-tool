/**
 * Compresses bytes with the Titus scheme, for the tests only. It uses the longest earlier match at each position. /slop
 * The output of this encoder gave the same bytes in the decoder of N64MidiTool. /slop
 */
export function titusCompress(input: ArrayLike<number>): Uint8Array {
  const out: number[] = new Array<number>(0x11).fill(0);
  out.splice(4, 4, 0x9d, 0x89, 0x64, 0x6c);
  out[0xe] = input.length >> 16;
  out[0x10] = (input.length >> 8) & 0xff;
  out[0xf] = input.length & 0xff;
  let word = out.length;
  out.push(0, 0);
  let used = 0;
  // The decoder reads the next word immediately after the last bit of a word. Thus, the encoder adds it there too. /slop
  const bit = (value: number) => {
    if (value) out[word + (used >> 3)]! |= 1 << (used & 7);
    if (++used === 16) {
      word = out.length;
      out.push(0, 0);
      used = 0;
    }
  };
  const bits = (value: number, count: number) => {
    for (let index = count - 1; index >= 0; index--) bit((value >> index) & 1);
  };

  for (let at = 0; at < input.length; ) {
    let length = 0;
    let distance = 0;
    for (let back = 1; back <= Math.min(at, 8192); back++) {
      let matched = 0;
      while (at + matched < input.length && matched < 272 && input[at + matched] === input[at + matched - back]) matched++;
      if (matched < 2 || (matched === 2 && back > 2304)) continue;
      if (matched > length) [length, distance] = [matched, back];
    }
    if (length < 2) {
      bit(1);
      out.push(input[at]!);
      at++;
      continue;
    }
    const high = Math.floor(-distance / 256);
    const low = -distance - high * 256;
    bit(0);
    if (length === 2) {
      bit(0);
      out.push(low);
      if (high === -1) bit(0);
      else {
        bit(1);
        bits(high + 9, 3);
      }
    } else {
      bit(1);
      out.push(low);
      if (high >= -2) {
        bit(high + 2);
        bit(1);
      } else {
        let pairs = 0;
        while (high < -(2 ** (pairs + 2))) pairs++;
        const value = high + 2 ** (pairs + 2);
        bit((value >> pairs) & 1);
        bit(0);
        for (let index = pairs - 1; index >= 0; index--) {
          bit(0);
          bit((value >> index) & 1);
        }
        if (pairs < 3) bit(1);
      }
      if (length <= 6) {
        bits(0, length - 3);
        bit(1);
      } else if (length <= 8) {
        bits(1, 5);
        bit(length - 7);
      } else if (length <= 16) {
        bits(0, 6);
        bits(length - 9, 3);
      } else {
        bits(1, 6);
        out.push(length - 0x11);
      }
    }
    at += length;
  }
  return Uint8Array.from(out);
}
