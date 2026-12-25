import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadRom, type Rom } from '../src/rom.ts';
import { audioTableLayout, eadSequenceTable, searchEadSequenceTable, seqFileLayout } from '../src/sequence-formats/ead/tables.ts';
import { atAddress } from '../src/song-finders/sequence-table.ts';
import type { EadParams } from '../src/sequence-formats/ead/ead.ts';
import type { StaticSequenceFormat } from '../src/sequence-formats/sequence-format.ts';
import { expectSuccess } from './expect-success.ts';
import { yaz0Literal } from './yaz0-bytes.ts';

const format: StaticSequenceFormat<EadParams> = { id: 'test', parse: () => assert.fail('not used') };

function romWith(parts: [number, number[]][]): Rom {
  const bytes = new Uint8Array(0x8000);
  bytes.set([0x80, 0x37, 0x12, 0x40]);
  for (const [at, data] of parts) bytes.set(data, at);
  return loadRom(bytes);
}

const u16 = (value: number) => [value >> 8, value & 0xff];
const u32 = (value: number) => [...u16(value >>> 16), ...u16(value & 0xffff)];
const sequence = (length: number) => [0xd3, ...new Array<number>(length - 1).fill(0xff)];
/** The sequences of the test tables: 10 sequences of different lengths, as in real tables. /slop */
const SEQUENCE_COUNT = 10;
const LENGTHS = [0x20, 0x30, 0x10, 0x40, 0x20, 0x10, 0x30, 0x20, 0x40, 0x10];
const OFFSETS = LENGTHS.map((_, index) => LENGTHS.slice(0, index).reduce((sum, length) => sum + length, 0));
const sequences = () => LENGTHS.map(sequence).flat();

/** A seqFile table at 0x1000. The first sequence starts at 0x60 in the table, after 4 + 10 * 8 bytes. /slop */
function seqFileRom(bankSets: number[] = []): Rom {
  const entries = LENGTHS.map((length, index) => [...u32(0x60 + OFFSETS[index]!), ...u32(length)]).flat();
  const dataEnd = 0x1060 + LENGTHS.reduce((sum, length) => sum + length, 0);
  return romWith([
    [0x1000, [...u16(3), ...u16(SEQUENCE_COUNT), ...entries]],
    [0x1060, sequences()],
    [dataEnd + 16, bankSets],
  ]);
}

/** A table of bank sets: sequence 1 has the banks 7 and 5 (in the stored order), the others have bank 2. /slop */
function bankSetTable(count = SEQUENCE_COUNT): number[] {
  const sets = Array.from({ length: count }, (_, index) => (index === 1 ? [2, 7, 5] : [1, 2]));
  const offsets = sets.map((_, index) => 2 * count + sets.slice(0, index).reduce((sum, set) => sum + set.length, 0));
  return [...offsets.flatMap(u16), ...sets.flat()];
}

/** An audio table with 10 sequences and, after them, one alias of sequence 1. /slop */
function audioTable(): number[] {
  const entry = (offset: number, length: number) => [...u32(offset), ...u32(length), 2, 3, 0, 0, 0, 0, 0, 0];
  const entries = LENGTHS.map((length, index) => entry(OFFSETS[index]!, length)).flat();
  return [...u16(SEQUENCE_COUNT + 1), ...new Array<number>(14).fill(0), ...entries, ...entry(1, 0)];
}

/** An audio table at 0x800 with its sequence data at 0x2000, and a table of bank sets at 0x3002 if you give one. /slop */
function audioTableRom(bankSets: number[] = []): Rom {
  return romWith([
    [0x800, audioTable()],
    [0x2000, sequences()],
    [0x3002, bankSets],
  ]);
}

const songs = (rom: Rom, includeSoundEffects = false) =>
  expectSuccess(eadSequenceTable({ includeSoundEffects }).find(rom, format)).value.map((song) => [
    song.name,
    song.sequences[0]!.offset,
    song.sequences[0]!.length,
  ]);

test('finds a seqFile table and gives its sequences without sequence 0', () => {
  const found = songs(seqFileRom());
  assert.equal(found.length, SEQUENCE_COUNT - 1);
  assert.deepEqual(found[0], ['Sequence 1', 0x1080, 0x30]);
});

test('gives the banks of each sequence from the table of bank sets, with the default bank first', () => {
  const found = expectSuccess(eadSequenceTable().find(seqFileRom(bankSetTable()), format));
  assert.deepEqual(found.warnings, []);
  assert.deepEqual(
    found.value.slice(0, 2).map((song) => song.sequences[0]!.params),
    [{ version: 'superMario64', banks: [5, 7] }, { version: 'superMario64', banks: [2] }],
  );
});

test('gives no banks and a warning when the ROM has no table of bank sets', () => {
  const found = expectSuccess(eadSequenceTable().find(seqFileRom(), format));
  assert.deepEqual(found.value[0]!.sequences[0]!.params, { version: 'superMario64' });
  assert.equal(found.warnings.length, 1);
});

test('gives sequence 0 when the sound effects are included', () => {
  assert.deepEqual(songs(seqFileRom(), true)[0], ['Sequence 0', 0x1060, 0x20]);
});

test('finds an audio table and its sequence data, and does not give aliases', () => {
  const located = expectSuccess(searchEadSequenceTable(audioTableRom())).value;
  assert.deepEqual([located.table, located.dataStart, located.layout.name], [0x800, 0x2000, 'audioTable']);
  const found = songs(audioTableRom());
  assert.equal(found.length, SEQUENCE_COUNT - 1);
  assert.deepEqual(found.at(-1), ['Sequence 9', 0x2000 + OFFSETS[9]!, 0x10]);
});

test('finds the table of bank sets of an audio table in the data that has the table', () => {
  // The audio table has 11 entries, with the alias. /slop
  const found = expectSuccess(eadSequenceTable().find(audioTableRom(bankSetTable(SEQUENCE_COUNT + 1)), format));
  assert.deepEqual(found.warnings, []);
  assert.deepEqual(found.value[0]!.sequences[0]!.params, { version: 'superMario64', banks: [5, 7] });
});

test('gives no banks when it finds two tables of bank sets for an audio table', () => {
  const sets = bankSetTable(SEQUENCE_COUNT + 1);
  const rom = audioTableRom(sets);
  rom.bytes.set(sets, 0x5000);
  const found = expectSuccess(eadSequenceTable().find(rom, format));
  assert.deepEqual(found.value[0]!.sequences[0]!.params, { version: 'superMario64' });
  assert.equal(found.warnings.length, 1);
});

test('finds an audio table in a Yaz0 file', () => {
  const rom = romWith([
    [0x800, yaz0Literal([...new Array<number>(0x40).fill(0x11), ...audioTable()])],
    [0x4000, sequences()],
  ]);
  const located = expectSuccess(searchEadSequenceTable(rom)).value;
  assert.deepEqual([located.table, located.dataStart, located.container?.description], [0x40, 0x4000, 'the Yaz0 file at 0x800']);
  assert.deepEqual(songs(rom)[0], ['Sequence 1', 0x4020, 0x30]);
});

test('takes a table where a few sequences do not start with the usual first command', () => {
  const rom = seqFileRom();
  rom.bytes[0x1080] = 0xcc;
  assert.equal(songs(rom).length, SEQUENCE_COUNT - 1);
});

test('does not take a table where many sequences do not start with the usual first command', () => {
  const rom = seqFileRom();
  rom.bytes[0x1080] = 0xcc;
  rom.bytes[0x10b0] = 0xcc;
  assert.equal(searchEadSequenceTable(rom).ok, false);
});

test('reads a table at a given position', () => {
  const finder = eadSequenceTable({ locate: atAddress(0x800, audioTableLayout, 0x2000) });
  assert.equal(expectSuccess(finder.find(audioTableRom(), format)).value.length, SEQUENCE_COUNT - 1);
});

test('fails when the data at a given position is not a table', () => {
  const finder = eadSequenceTable({ locate: atAddress(0x900, seqFileLayout) });
  assert.equal(finder.find(seqFileRom(), format).ok, false);
});

test('fails when the ROM has no table', () => {
  assert.equal(searchEadSequenceTable(romWith([])).ok, false);
});
