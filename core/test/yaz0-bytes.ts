/** Makes Yaz0 data that has only literal bytes: each code byte is 0xFF. /slop */
export function yaz0Literal(data: number[]): number[] {
  const header = [0x59, 0x61, 0x7a, 0x30, data.length >>> 24, (data.length >> 16) & 0xff, (data.length >> 8) & 0xff, data.length & 0xff];
  const result = [...header, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let at = 0; at < data.length; at += 8) result.push(0xff, ...data.slice(at, at + 8));
  return result;
}
