/**
 * Reads numbers from a block of bytes, at a position that you give. /slop
 *
 * All values that have more than one byte are big-endian. This is the byte /slop
 * order of the N64. When the ROM loader loads a ROM, it changes the ROM to /slop
 * this order. /slop
 *
 * Each read makes sure that the bytes are in the data. If a read goes past the /slop
 * end of the data, the reader throws a RangeError. The error message gives the /slop
 * position of the read. /slop
 */
export class ByteReader {
  readonly bytes: Uint8Array;
  readonly #view: DataView;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  /** The number of bytes in the data. /slop */
  get length(): number {
    return this.bytes.length;
  }

  /** Reads an unsigned 8-bit value (0 to 255). /slop */
  u8(at: number): number {
    this.#check(at, 1);
    return this.#view.getUint8(at);
  }

  /** Reads an unsigned 16-bit value (0 to 65,535). /slop */
  u16(at: number): number {
    this.#check(at, 2);
    return this.#view.getUint16(at);
  }

  /** Reads an unsigned 32-bit value (0 to 4,294,967,295). /slop */
  u32(at: number): number {
    this.#check(at, 4);
    return this.#view.getUint32(at);
  }

  /** Reads a signed 8-bit value (-128 to 127). /slop */
  s8(at: number): number {
    this.#check(at, 1);
    return this.#view.getInt8(at);
  }

  /** Reads a signed 16-bit value (-32,768 to 32,767). /slop */
  s16(at: number): number {
    this.#check(at, 2);
    return this.#view.getInt16(at);
  }

  /** Reads a signed 32-bit value (-2,147,483,648 to 2,147,483,647). /slop */
  s32(at: number): number {
    this.#check(at, 4);
    return this.#view.getInt32(at);
  }

  /**
   * Gives the `length` bytes that start at `at`. /slop
   *
   * The result uses the same memory as the data. It is not a copy. If you /slop
   * change the result, you also change the data. /slop
   */
  slice(at: number, length: number): Uint8Array {
    this.#check(at, length);
    return this.bytes.subarray(at, at + length);
  }

  /** Makes a Cursor that starts to read at `at`. /slop */
  cursor(at = 0): Cursor {
    return new Cursor(this, at);
  }

  /** Throws a RangeError if the `size` bytes that start at `at` are not all in the data. /slop */
  #check(at: number, size: number): void {
    if (!Number.isInteger(at) || !Number.isInteger(size) || at < 0 || size < 0 || at + size > this.bytes.length) {
      throw new RangeError(
        `Cannot read ${size} byte(s) at ${hex(at)}: the data is ${hex(this.bytes.length)} bytes long`,
      );
    }
  }
}

/**
 * Reads bytes one after another, and keeps its own position. /slop
 *
 * Each read starts at the current position. After the read, the position /slop
 * moves to the byte after the value. Use a Cursor for data that you read in /slop
 * sequence, for example the commands of a track. /slop
 *
 * A Cursor uses a ByteReader for its reads. Thus, each read makes sure that /slop
 * the bytes are in the data. If a read fails, the position does not change. /slop
 */
export class Cursor {
  readonly reader: ByteReader;
  #offset: number;

  constructor(reader: ByteReader, offset = 0) {
    this.reader = reader;
    this.#offset = 0;
    this.seek(offset);
  }

  /** The position of the next read. /slop */
  get offset(): number {
    return this.#offset;
  }

  /** The number of bytes from the position to the end of the data. /slop */
  get remaining(): number {
    return this.reader.length - this.#offset;
  }

  /** True if the position is at the end of the data. /slop */
  get atEnd(): boolean {
    return this.#offset === this.reader.length;
  }

  /** Reads an unsigned 8-bit value, then moves forward 1 byte. /slop */
  u8(): number {
    return this.#advance(this.reader.u8(this.#offset), 1);
  }

  /** Reads an unsigned 16-bit value, then moves forward 2 bytes. /slop */
  u16(): number {
    return this.#advance(this.reader.u16(this.#offset), 2);
  }

  /** Reads an unsigned 32-bit value, then moves forward 4 bytes. /slop */
  u32(): number {
    return this.#advance(this.reader.u32(this.#offset), 4);
  }

  /** Reads a signed 8-bit value, then moves forward 1 byte. /slop */
  s8(): number {
    return this.#advance(this.reader.s8(this.#offset), 1);
  }

  /** Reads a signed 16-bit value, then moves forward 2 bytes. /slop */
  s16(): number {
    return this.#advance(this.reader.s16(this.#offset), 2);
  }

  /** Reads a signed 32-bit value, then moves forward 4 bytes. /slop */
  s32(): number {
    return this.#advance(this.reader.s32(this.#offset), 4);
  }

  /**
   * Gives the next `length` bytes, then moves forward `length` bytes. /slop
   * The result uses the same memory as the data. It is not a copy. /slop
   */
  slice(length: number): Uint8Array {
    return this.#advance(this.reader.slice(this.#offset, length), length);
  }

  /** Moves forward `count` bytes, and does not read them. /slop */
  skip(count: number): void {
    this.seek(this.#offset + count);
  }

  /**
   * Moves to the position `to`. The position can be the end of the data, but /slop
   * not past it. If `to` is not in this range, throws a RangeError. /slop
   */
  seek(to: number): void {
    if (!Number.isInteger(to) || to < 0 || to > this.reader.length) {
      throw new RangeError(`Cannot move to ${hex(to)}: the data is ${hex(this.reader.length)} bytes long`);
    }
    this.#offset = to;
  }

  /** Moves the position forward `size` bytes, and gives back `value`. /slop */
  #advance<T>(value: T, size: number): T {
    this.#offset += size;
    return value;
  }
}

/**
 * Gives a number as a hexadecimal string, for example 0x1D50490. /slop
 * ROM offsets usually use this format. /slop
 */
export function hex(value: number): string {
  return Number.isInteger(value) && value >= 0 ? `0x${value.toString(16).toUpperCase()}` : String(value);
}
