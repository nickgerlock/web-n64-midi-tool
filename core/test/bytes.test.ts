import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ByteReader, ByteWriter, Cursor, hex } from '../src/bytes.ts';

const reader = new ByteReader(new Uint8Array([0x12, 0x34, 0x56, 0x78, 0xff, 0xfe, 0x80, 0x00]));

test('reads unsigned values big-endian', () => {
  assert.equal(reader.u8(0), 0x12);
  assert.equal(reader.u16(0), 0x1234);
  assert.equal(reader.u32(0), 0x12345678);
  assert.equal(reader.u32(4), 0xfffe8000);
});

test('reads signed values big-endian', () => {
  assert.equal(reader.s8(4), -1);
  assert.equal(reader.s16(4), -2);
  assert.equal(reader.s32(4), -98304);
  assert.equal(reader.s8(0), 0x12);
});

test('reads up to the last byte', () => {
  assert.equal(reader.u8(7), 0x00);
  assert.equal(reader.u16(6), 0x8000);
  assert.equal(reader.u32(4), 0xfffe8000);
});

test('refuses reads past the end, naming the position', () => {
  assert.throws(() => reader.u8(8), /Cannot read 1 byte\(s\) at 0x8: the data is 0x8 bytes long/);
  assert.throws(() => reader.u16(7), RangeError);
  assert.throws(() => reader.u32(5), RangeError);
});

test('refuses negative and fractional positions', () => {
  assert.throws(() => reader.u8(-1), RangeError);
  assert.throws(() => reader.u8(1.5), RangeError);
});

test('slice returns a view onto the same bytes', () => {
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const part = new ByteReader(bytes).slice(1, 2);
  assert.deepEqual([...part], [2, 3]);
  part[0] = 9;
  assert.equal(bytes[1], 9);
});

test('slice is bounds-checked', () => {
  assert.throws(() => reader.slice(6, 3), RangeError);
  assert.equal(reader.slice(8, 0).length, 0);
});

test('works on a Uint8Array that is part of a larger buffer', () => {
  const buffer = new Uint8Array([0xaa, 0x01, 0x02, 0xbb]);
  const inner = new ByteReader(buffer.subarray(1, 3));
  assert.equal(inner.length, 2);
  assert.equal(inner.u16(0), 0x0102);
  assert.throws(() => inner.u8(2), RangeError);
});

test('hex formats offsets', () => {
  assert.equal(hex(0x1d50490), '0x1D50490');
  assert.equal(hex(0), '0x0');
  assert.equal(hex(-1), '-1');
});

test('cursor reads values in sequence', () => {
  const cursor = reader.cursor();
  assert.equal(cursor.u8(), 0x12);
  assert.equal(cursor.u8(), 0x34);
  assert.equal(cursor.u16(), 0x5678);
  assert.equal(cursor.s16(), -2);
  assert.equal(cursor.offset, 6);
  assert.equal(cursor.remaining, 2);
  assert.equal(cursor.u16(), 0x8000);
  assert.equal(cursor.atEnd, true);
});

test('cursor reads 32-bit and signed values', () => {
  const cursor = reader.cursor(4);
  assert.equal(cursor.s8(), -1);
  assert.equal(cursor.offset, 5);
  const again = reader.cursor(4);
  assert.equal(again.u32(), 0xfffe8000);
  assert.equal(new Cursor(reader, 4).s32(), -98304);
});

test('cursor slice and skip move the position', () => {
  const cursor = reader.cursor(1);
  assert.deepEqual([...cursor.slice(2)], [0x34, 0x56]);
  assert.equal(cursor.offset, 3);
  cursor.skip(3);
  assert.equal(cursor.offset, 6);
});

test('cursor seek allows the end but not past it', () => {
  const cursor = reader.cursor();
  cursor.seek(8);
  assert.equal(cursor.atEnd, true);
  assert.throws(() => cursor.seek(9), /Cannot move to 0x9: the data is 0x8 bytes long/);
  assert.throws(() => cursor.seek(-1), RangeError);
  assert.throws(() => reader.cursor(9), RangeError);
  assert.throws(() => cursor.skip(1), RangeError);
});

test('a failed cursor read does not move the position', () => {
  const cursor = reader.cursor(7);
  assert.throws(() => cursor.u16(), RangeError);
  assert.equal(cursor.offset, 7);
  assert.equal(cursor.u8(), 0x00);
});

test('writer adds values big-endian', () => {
  const writer = new ByteWriter();
  writer.u8(0x12);
  writer.u16(0x3456);
  writer.u32(0x789abcde);
  writer.bytes([1, 2]);
  writer.ascii('Hi');
  assert.equal(writer.length, 11);
  assert.deepEqual([...writer.toUint8Array()], [0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xde, 1, 2, 0x48, 0x69]);
});

test('writer refuses values that do not fit', () => {
  const writer = new ByteWriter();
  assert.throws(() => writer.u8(256), /Cannot write 256: the value must be an integer from 0 to 0xFF/);
  assert.throws(() => writer.u16(-1), RangeError);
  assert.throws(() => writer.u32(1.5), RangeError);
  assert.throws(() => writer.ascii('é'), /Cannot write "é": it is not an ASCII character/);
  assert.equal(writer.length, 0);
});
