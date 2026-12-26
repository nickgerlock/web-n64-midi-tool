export const END = [0x00, 0xff, 0x2f];

/** Makes a compact MIDI sequence. The tracks follow the header in order. /slop */
export function sequenceBytes(tracks: number[][], ticksPerBeat = 480): Uint8Array {
  const bytes: number[] = [];
  const u32 = (value: number) => bytes.push(value >>> 24, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
  let offset = 0x44;
  for (let slot = 0; slot < 16; slot++) {
    const track = tracks[slot];
    u32(track ? offset : 0);
    offset += track?.length ?? 0;
  }
  u32(ticksPerBeat);
  for (const track of tracks) bytes.push(...track);
  return Uint8Array.from(bytes);
}

/** Makes a compact MIDI sequence with a track count header, as in Banjo-Tooie. An empty track gets the offset 0. /slop */
export function countedSequenceBytes(tracks: number[][], ticksPerBeat = 384): Uint8Array {
  const bytes: number[] = [];
  const u32 = (value: number) => bytes.push(value >>> 24, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
  u32(ticksPerBeat);
  u32(tracks.length);
  let offset = 8 + tracks.length * 4;
  for (const track of tracks) {
    u32(track.length > 0 ? offset : 0);
    offset += track.length;
  }
  for (const track of tracks) bytes.push(...track);
  return Uint8Array.from(bytes);
}
