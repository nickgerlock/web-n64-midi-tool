import { ByteReader, hex } from '../../bytes.ts';
import { yaz0 } from '../../compression/yaz0.ts';
import { failure, success } from '../../result.ts';
import type { Rom } from '../../rom.ts';
import {
  describeTable,
  sequenceTable,
  type ReadSequenceTable,
  type SequenceTableEntry,
  type SequenceTableLayout,
  type SequenceTableLocation,
  type SequenceTableLocator,
} from '../../song-finders/sequence-table.ts';
import type { SongFinder } from '../../song-finders/song-finder.ts';
import { eadVersionName, findEadVersion, type EadParams, type EadVersion } from './ead.ts';

/**
 * The first command of an EAD sequence sets up the sequence: "mutebhv" (0xD3), "mutescale" (0xD5), "initchannels" /slop
 * (0xD7), "vol" (0xDB) or "tempo" (0xDD). Super Mario 64, Mario Kart 64, Star Fox 64 and Ocarina of Time start all /slop
 * sequences with their own data with "mutebhv". Pokemon Stadium 2 starts most of its sequences with "initchannels" or /slop
 * "tempo". In Majora's Mask, 3 of 125 do not start with one of these commands: they are only 16 bytes long. /slop
 * The table search uses these commands to make sure that it found a table. /slop
 */
const SEQUENCE_STARTS: ReadonlySet<number> = new Set([0xd3, 0xd5, 0xd7, 0xdb, 0xdd]);
/** The part of the sequences of a table that must start with one of SEQUENCE_STARTS. /slop */
const MIN_START_SHARE = 0.9;
/**
 * A table must have this number of sequences with their own data, or more. Then a table of a different kind (for example /slop
 * the table of sample banks, which has the same layout but 2 or 3 entries) cannot agree with the rules by chance. /slop
 */
const MIN_SEQUENCES = 8;

/** The `revision` value in the header of a seqFile table. /slop */
const SEQ_FILE_REVISION = 3;

/**
 * The table of Super Mario 64 and Mario Kart 64 (the decompilations call it a seqFile). /slop
 * Header: u16 revision (3), u16 count. Then one entry of 8 bytes for each sequence: u32 offset, u32 length. /slop
 * The offsets count from the start of the table. The sequences follow the table, one after the other. /slop
 */
export const seqFileLayout: SequenceTableLayout = {
  // [COPY] [USER-FACING] /slop
  name: 'seqFile',
  read(reader, location) {
    const entries = readSeqFile(reader, location.table);
    // [COPY] [USER-FACING] /slop
    return entries ? success(entries) : failure(`The data at ${hex(location.table)} is not a seqFile table.`);
  },
};

/**
 * The table of Star Fox 64, Ocarina of Time and Majora's Mask (the decompilations call it an audio table). /slop
 * Header: u16 count, then 14 bytes. Then one entry of 16 bytes for each sequence: u32 offset, u32 length, u8 medium, /slop
 * u8 cache policy, and 6 more bytes. The offsets count from the start of the sequence data, which the table does not give. /slop
 * An entry with length 0 is an alias: its offset is the index of the entry whose sequence it plays. /slop
 */
export const audioTableLayout: SequenceTableLayout = {
  // [COPY] [USER-FACING] /slop
  name: 'audioTable',
  read(reader, location) {
    // [COPY] [USER-FACING] /slop
    if (location.dataStart === undefined) return failure('An audio table needs the position of its sequence data.');
    const entries = readAudioTable(reader, location.table, location.dataStart);
    // [COPY] [USER-FACING] /slop
    return entries ? success(entries) : failure(`The data at ${hex(location.table)} is not an audio table.`);
  },
};

function readSeqFile(reader: ByteReader, table: number): SequenceTableEntry[] | null {
  if (table + 4 > reader.length || reader.u16(table) !== SEQ_FILE_REVISION) return null;
  const count = reader.u16(table + 2);
  const headerEnd = 4 + count * 8;
  if (count === 0 || table + headerEnd > reader.length) return null;
  const entries: SequenceTableEntry[] = [];
  // The first sequence starts after the entries, at the next multiple of 16 bytes. /slop
  let next = reader.u32(table + 4);
  if (next < headerEnd || next >= headerEnd + 16) return null;
  for (let index = 0; index < count; index++) {
    const offset = reader.u32(table + 4 + index * 8);
    const length = reader.u32(table + 8 + index * 8);
    if (offset !== next || length === 0 || table + offset + length > reader.length) return null;
    entries.push({ index, offset: table + offset, length });
    next = offset + length;
  }
  return entries;
}

/** Reads the entries of an audio table. If `dataStart` is undefined, only checks the table and gives offsets from 0. /slop */
function readAudioTable(reader: ByteReader, table: number, dataStart = 0): SequenceTableEntry[] | null {
  if (table + 16 > reader.length) return null;
  const count = reader.u16(table);
  if (count === 0 || table + 16 + count * 16 > reader.length) return null;
  if (reader.u16(table + 2) !== 0 || reader.u32(table + 4) !== 0 || reader.u32(table + 8) !== 0 || reader.u32(table + 12) !== 0) return null;
  const entries: SequenceTableEntry[] = [];
  let next = 0;
  for (let index = 0; index < count; index++) {
    const entry = table + 16 + index * 16;
    const offset = reader.u32(entry);
    const length = reader.u32(entry + 4);
    if (length === 0) {
      if (offset >= count) return null;
      entries.push({ index, offset: dataStart + offset, aliasOf: offset });
      continue;
    }
    if (offset !== next) return null;
    entries.push({ index, offset: dataStart + offset, length });
    next = offset + length;
  }
  return entries;
}

/**
 * Searches the ROM for an EAD sequence table of either layout. /slop
 * A table must be valid in all its entries and have MIN_SEQUENCES sequences, and most sequences must start with one /slop
 * of SEQUENCE_STARTS (see MIN_START_SHARE). /slop
 * An audio table does not give the position of its sequence data, so the search also tries each position in the ROM /slop
 * that is a multiple of DATA_ALIGNMENT. /slop
 *
 * If the ROM has no table, the search looks in the Yaz0 files of the ROM, from the largest file (in Ocarina of Time /slop
 * and Majora's Mask, the table is in the code file, which is the largest file). There, it looks only for audio tables, /slop
 * because their sequence data can be outside the file. /slop
 */
export const searchEadSequenceTable: SequenceTableLocator = (rom: Rom) => {
  let found = findTables(rom.reader, rom.bytes, true);
  if (found.length === 0) {
    const files: { at: number; length: number }[] = [];
    for (let at = 0; at + 16 <= rom.bytes.length; at += YAZ0_ALIGNMENT) {
      const probed = yaz0.probe(rom.reader, at);
      if (probed) files.push({ at, length: probed.decompressedLength! });
    }
    files.sort((a, b) => b.length - a.length || a.at - b.at);
    for (const file of files) {
      const decompressed = yaz0.decompress(rom.bytes.subarray(file.at));
      if (!decompressed.ok) continue;
      // [COPY] [USER-FACING] /slop
      const container = { bytes: decompressed.value.bytes, description: `the Yaz0 file at ${hex(file.at)}` };
      found = findTables(new ByteReader(container.bytes), rom.bytes, false).map((location) => ({ ...location, container }));
      if (found.length > 0) break;
    }
  }

  // [COPY] [USER-FACING] /slop
  if (found.length === 0) return failure('The ROM has no EAD sequence table that the search can find.');
  if (found.length > 1) return failure(`The search found more than one EAD sequence table: ${found.map(describeTable).join(', ')}.`);
  return success(found[0]!);
};

/** The sequence data of an audio table starts at a multiple of this number of bytes. In 1080 Snowboarding, it is not a /slop
 * multiple of 16. /slop
 */
const DATA_ALIGNMENT = 8;

/** Yaz0 files in the ROM start at a multiple of this number of bytes. /slop */
const YAZ0_ALIGNMENT = 16;

/** Finds the tables in `reader`. The sequence data of an audio table must be in `rom`. /slop */
function findTables(reader: ByteReader, rom: Uint8Array, withSeqFiles: boolean): SequenceTableLocation[] {
  const found: SequenceTableLocation[] = [];
  /** True if enough of the sequences (entries that are not aliases) start with one of SEQUENCE_STARTS. /slop */
  const mostStart = (sequences: SequenceTableEntry[], bytes: Uint8Array, base: number) => {
    const allowedMisses = sequences.length - Math.ceil(sequences.length * MIN_START_SHARE);
    let misses = 0;
    for (const entry of sequences) if (!SEQUENCE_STARTS.has(bytes[base + entry.offset]!) && ++misses > allowedMisses) return false;
    return true;
  };

  for (let table = 0; table + 16 <= reader.length; table += 4) {
    if (withSeqFiles && reader.u16(table) === SEQ_FILE_REVISION) {
      const seqFile = readSeqFile(reader, table);
      if (seqFile && seqFile.length >= MIN_SEQUENCES && mostStart(seqFile, rom, 0)) found.push({ table, layout: seqFileLayout });
    }

    const audioTable = reader.u16(table) >= 2 && reader.u32(table + 4) === 0 ? readAudioTable(reader, table) : null;
    const realEntries = audioTable?.filter((entry) => entry.aliasOf === undefined) ?? [];
    if (realEntries.length >= MIN_SEQUENCES) {
      const last = realEntries.at(-1)!;
      const dataLength = last.offset + last.length!;
      for (let dataStart = 0; dataStart + dataLength <= rom.length; dataStart += DATA_ALIGNMENT) {
        if (SEQUENCE_STARTS.has(rom[dataStart]!) && mostStart(realEntries, rom, dataStart)) {
          found.push({ table, dataStart, layout: audioTableLayout });
        }
      }
    }
  }
  return found;
}

export interface EadSequenceTableOptions {
  /** How to find the table. The default is searchEadSequenceTable. /slop */
  locate?: SequenceTableLocator;
  /** Also give sequence 0, which has the sound effects of the game, not music. The default is false. /slop */
  includeSoundEffects?: boolean;
  /** The version of the command set. If you do not set it, the finder finds it from the sequences (findEadVersion). /slop */
  version?: EadVersion;
}

/**
 * Finds the songs of an EAD game from its sequence table. /slop
 * It also reads the sound banks of each sequence from the table of bank sets (see findBankSets). /slop
 * It finds the version of the command set from all sequences of the table, also the sound effects. /slop
 */
export function eadSequenceTable(options: EadSequenceTableOptions = {}): SongFinder<EadParams> {
  return sequenceTable({
    locate: options.locate ?? searchEadSequenceTable,
    params(table) {
      const bankSets = findBankSets(table);
      const warnings = bankSets ? [] : ['The sound banks of the sequences are not known, so the instruments have no bank numbers.'];
      let version = options.version;
      if (!version) {
        const sequences = table.entries
          .filter((entry) => entry.aliasOf === undefined && entry.length)
          .map((entry) => table.rom.bytes.subarray(entry.offset, entry.offset + entry.length!));
        const found = findEadVersion(sequences);
        version = found.version;
        if (found.unknownCommands > 0 || found.errors > 0) {
          // [COPY] [USER-FACING] /slop
          warnings.push(
            `No version of the EAD command set plays all sequences without problems. The finder uses the ${eadVersionName(version)} version, which ` +
              `has the fewest (${found.unknownCommands} unknown commands, ${found.errors} sequences with errors).`,
          );
        }
      }
      return success(
        (entry) => ({ version: version!, ...(bankSets?.[entry.index] && { banks: bankSets[entry.index] }) }),
        warnings,
      );
    },
    skip: (entry) => entry.index === 0 && !options.includeSoundEffects,
    soundEffects: (entry) => entry.index === 0,
  });
}

/** The table of bank sets can start this number of bytes after the end of the sequence data, or less. /slop */
const MAX_BANK_SETS_GAP = 64;

/**
 * Finds and reads the table of bank sets: the sound banks of each sequence. /slop
 * Layout: one u16 offset for each sequence, from the start of the table. At each offset: a u8 count, then the ids of /slop
 * the banks in reverse order. The game uses the last id as the default bank, so this function gives the ids in the /slop
 * other order: bank 0 is the default bank, as in EadParams. /slop
 *
 * With a seqFile table (Super Mario 64, Mario Kart 64), the table of bank sets follows the sequence data, at a /slop
 * position that is a multiple of 16. With an audio table (Star Fox 64 and later), it is in the game code, near the /slop
 * sequence table: the function searches the data that has the sequence table, and takes the table only if it finds /slop
 * exactly one. /slop
 * Gives undefined if it does not find a table. /slop
 */
function findBankSets({ rom, location, entries }: ReadSequenceTable): number[][] | undefined {
  if (location.layout === seqFileLayout) {
    const dataEnd = Math.max(...entries.map((entry) => entry.offset + (entry.length ?? 0)));
    const first = Math.ceil(dataEnd / 16) * 16;
    for (let start = first; start <= first + MAX_BANK_SETS_GAP; start += 16) {
      const sets = readBankSets(rom.bytes, start, entries.length);
      if (sets) return sets;
    }
    return undefined;
  }
  const bytes = location.container?.bytes ?? rom.bytes;
  let found: number[][] | undefined;
  for (let start = 0; start + 2 * entries.length <= bytes.length; start += 2) {
    const sets = readBankSets(bytes, start, entries.length);
    if (!sets) continue;
    if (found) return undefined;
    found = sets;
  }
  return found;
}

function readBankSets(bytes: Uint8Array, start: number, count: number): number[][] | undefined {
  const u16 = (at: number) => (bytes[at]! << 8) | bytes[at + 1]!;
  if (start + 2 * count > bytes.length || u16(start) !== 2 * count) return undefined;
  // The sets follow the offsets, one after the other. /slop
  let expected = 2 * count;
  const sets: number[][] = [];
  for (let index = 0; index < count; index++) {
    if (u16(start + 2 * index) !== expected) return undefined;
    const length = bytes[start + expected];
    if (length === undefined || length === 0 || start + expected + 1 + length > bytes.length) return undefined;
    sets.push([...bytes.subarray(start + expected + 1, start + expected + 1 + length)].reverse());
    expected += 1 + length;
  }
  return sets;
}
