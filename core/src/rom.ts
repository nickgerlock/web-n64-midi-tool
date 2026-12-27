import { ByteReader, hex } from './bytes.ts';

/**
 * The byte order of a ROM file. /slop
 *
 * - `z64`: big-endian. This is the order of the N64 itself. /slop
 * - `v64`: each pair of bytes is in the opposite order. /slop
 * - `n64`: each group of 4 bytes is in the opposite order. /slop
 */
export type RomByteOrder = 'z64' | 'v64' | 'n64';

/** The data in the first 0x40 bytes of a ROM. /slop */
export interface RomHeader {
  /** The name of the game, as the ROM gives it. The ROM often uses capital letters only. /slop */
  title: string;
  /** The 4 letters that identify the game and its region, for example "NSME". /slop */
  gameCode: string;
  /** The region letter, for example "E" for North America or "J" for Japan. /slop */
  region: string;
  /** The version of the game: 0 for the first release, 1 for the next, and so on. /slop */
  version: number;
  /** The first checksum. Together with crc2, it identifies one release of a game. /slop */
  crc1: number;
  /** The second checksum. /slop */
  crc2: number;
  /** The RAM address where the game code starts. /slop */
  entryPoint: number;
}

/** A loaded ROM. Its bytes are always in big-endian order. /slop */
export interface Rom {
  bytes: Uint8Array;
  reader: ByteReader;
  /** The byte order of the file before the loader changed it. /slop */
  originalOrder: RomByteOrder;
  header: RomHeader;
}

/** The number of bytes in the ROM header. /slop */
const HEADER_SIZE = 0x40;

/**
 * Loads a ROM from the bytes of a ROM file. /slop
 *
 * The loader finds the byte order of the file, and changes the bytes to /slop
 * big-endian order if necessary. The loader does not change `file`. If the /slop
 * file is in a different order, the loader makes a copy. /slop
 */
export function loadRom(file: Uint8Array): Rom {
  if (file.length < HEADER_SIZE) {
    // [COPY] [USER-FACING] /slop
    throw new Error(`This file is not an N64 ROM: it has only ${file.length} bytes`);
  }
  const originalOrder = findByteOrder(file);
  const bytes = toBigEndian(file, originalOrder);
  const reader = new ByteReader(bytes);
  return { bytes, reader, originalOrder, header: readHeader(reader) };
}

/**
 * Finds the byte order from the first byte of the big-endian ROM, which is /slop
 * always 0x80. The position of this byte in the file shows the order. /slop
 */
function findByteOrder(file: Uint8Array): RomByteOrder {
  if (file[0] === 0x80) return 'z64';
  if (file[1] === 0x80) return 'v64';
  if (file[3] === 0x80) return 'n64';
  const start = [...file.subarray(0, 4)].map((byte) => byte.toString(16).padStart(2, '0')).join(' ');
  // [COPY] [USER-FACING] /slop
  throw new Error(`This file is not an N64 ROM: it starts with ${start}, not with a known ROM header`);
}

/** Gives the bytes in big-endian order. If they are already in that order, gives `file` with no copy. /slop */
function toBigEndian(file: Uint8Array, order: RomByteOrder): Uint8Array {
  if (order === 'z64') return file;

  const groupSize = order === 'v64' ? 2 : 4;
  if (file.length % groupSize !== 0) {
    // [COPY] [USER-FACING] /slop
    throw new Error(`This ${order} ROM has ${hex(file.length)} bytes, which is not a multiple of ${groupSize}`);
  }

  const bytes = new Uint8Array(file.length);
  for (let group = 0; group < file.length; group += groupSize) {
    for (let i = 0; i < groupSize; i++) {
      bytes[group + i] = file[group + groupSize - 1 - i]!;
    }
  }
  return bytes;
}

/**
 * Reads the header of a big-endian ROM. /slop
 *
 * The title uses JIS X 0201 characters. This is ASCII plus half-width /slop
 * Japanese katakana, and Shift_JIS includes it. Thus, the reader decodes the /slop
 * title as Shift_JIS. /slop
 */
function readHeader(reader: ByteReader): RomHeader {
  const title = new TextDecoder('shift_jis').decode(reader.slice(0x20, 20));
  const gameCode = String.fromCharCode(...reader.slice(0x3b, 4));
  return {
    title: title.replace(/[\0\s]+$/, ''),
    gameCode,
    region: gameCode.charAt(3),
    version: reader.u8(0x3f),
    crc1: reader.u32(0x10),
    crc2: reader.u32(0x14),
    entryPoint: reader.u32(0x08),
  };
}
