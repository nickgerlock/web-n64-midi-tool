/** Tracks and streams for a test SNG sequence. Each list holds the bytes of one block. /slop */
export interface SngParts {
  tracks: number[][];
  volume?: (number[] | undefined)[];
  pitchBend?: (number[] | undefined)[];
  /** The bytes of the drum table: 6 bytes for each entry. /slop */
  drums?: number[];
}

export interface BinarySngParts extends SngParts {
  /** The values of the instrument table. /slop */
  instruments: number[];
  master: number[];
}

function u32(bytes: number[], at: number, value: number) {
  bytes[at] = value >>> 24;
  bytes[at + 1] = (value >>> 16) & 0xff;
  bytes[at + 2] = (value >>> 8) & 0xff;
  bytes[at + 3] = value & 0xff;
}

/**
 * Puts the blocks after the tables, and writes their offsets in the tables. /slop
 * The order is: drum table, then the blocks in `before`, then the streams, then the tracks. /slop
 */
function layOut(bytes: number[], tables: { track: number; volume: number; pitchBend: number }, parts: SngParts, before: number[][]) {
  const append = (block: number[]) => {
    const at = bytes.length;
    bytes.push(...block);
    return at;
  };
  const drumTable = append(parts.drums ?? []);
  const beforeOffsets = before.map(append);
  const streams = (list: (number[] | undefined)[] | undefined, table: number) =>
    list?.forEach((stream, index) => {
      if (stream) u32(bytes, table + index * 4, append(stream));
    });
  streams(parts.volume, tables.volume);
  streams(parts.pitchBend, tables.pitchBend);
  parts.tracks.forEach((track, index) => u32(bytes, tables.track + index * 4, append(track)));
  return { drumTable, beforeOffsets };
}

/** Makes an SNG sequence with the old header. /slop */
export function oldSng(parts: SngParts): Uint8Array {
  const count = parts.tracks.length;
  const track = 0x18;
  const volume = track + count * 4;
  const pitchBend = volume + count * 4;
  const bytes = new Array<number>(pitchBend + count * 4).fill(0);
  u32(bytes, 0, count);
  u32(bytes, 4, track);
  u32(bytes, 8, volume);
  u32(bytes, 12, pitchBend);
  const { drumTable } = layOut(bytes, { track, volume, pitchBend }, parts, []);
  u32(bytes, 0x10, drumTable);
  u32(bytes, 0x14, drumTable);
  return padded(bytes);
}

/** Makes an SNG sequence with the binary header. /slop */
export function binarySng(parts: BinarySngParts): Uint8Array {
  const count = parts.tracks.length;
  const track = 0x38;
  const volume = track + count * 4;
  const pitchBend = volume + count * 4;
  const bytes = new Array<number>(pitchBend + count * 4).fill(0);
  u32(bytes, 0, 0x215);
  u32(bytes, 4, count);
  u32(bytes, 8, parts.instruments.length);
  u32(bytes, 0xc, track);
  u32(bytes, 0x10, volume);
  u32(bytes, 0x14, pitchBend);
  const instruments = parts.instruments.flatMap((value) => [value >> 8, value & 0xff]);
  const { drumTable, beforeOffsets } = layOut(bytes, { track, volume, pitchBend }, parts, [instruments, parts.master]);
  u32(bytes, 0x18, drumTable);
  u32(bytes, 0x1c, drumTable);
  u32(bytes, 0x20, beforeOffsets[0]!);
  u32(bytes, 0x24, beforeOffsets[1]!);
  return padded(bytes);
}

/** Makes an SNG sequence with the hexen header, which has no pitch bend table. /slop */
export function hexenSng(parts: Omit<SngParts, 'pitchBend'>): Uint8Array {
  const count = parts.tracks.length;
  const track = 0x10;
  const volume = track + count * 4;
  const bytes = new Array<number>(volume + count * 4).fill(0);
  u32(bytes, 0, count);
  u32(bytes, 4, volume);
  const { drumTable } = layOut(bytes, { track, volume, pitchBend: 0 }, parts, []);
  u32(bytes, 8, drumTable);
  u32(bytes, 0xc, drumTable);
  return padded(bytes);
}

/** The header check reads 0x40 bytes, so very small test sequences get zeros at the end. /slop */
function padded(bytes: number[]): Uint8Array {
  while (bytes.length < 0x40) bytes.push(0);
  return Uint8Array.from(bytes);
}
