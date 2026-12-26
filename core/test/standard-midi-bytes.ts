/** The end-of-track meta event, after a delta time of 0. /slop */
export const END_OF_TRACK = [0x00, 0xff, 0x2f, 0x00];

/** Makes a Standard MIDI File. Each track is the event bytes of one "MTrk" chunk, with delta times. /slop */
export function midiFileBytes(tracks: number[][], options: { format?: number; division?: number } = {}): Uint8Array {
  const { format = 1, division = 96 } = options;
  const bytes = [...tag('MThd'), ...u32(6), ...u16(format), ...u16(tracks.length), ...u16(division)];
  for (const track of tracks) bytes.push(...tag('MTrk'), ...u32(track.length), ...track);
  return Uint8Array.from(bytes);
}

export function tag(text: string): number[] {
  return Array.from(text, (character) => character.charCodeAt(0));
}

export function u32(value: number): number[] {
  return [value >>> 24, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

function u16(value: number): number[] {
  return [value >>> 8, value & 0xff];
}
