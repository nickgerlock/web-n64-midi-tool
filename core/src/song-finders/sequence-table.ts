import { ByteReader, hex } from '../bytes.ts';
import { failure, success, type Result } from '../result.ts';
import type { Rom } from '../rom.ts';
import type { Container, FoundSong, SongFinder } from './song-finder.ts';

/** Where a sequence table is in the ROM, and how its entries are stored. /slop */
export interface SequenceTableLocation {
  /** The position of the table: in the ROM, or in `container` if it is set. /slop */
  table: number;
  /** The ROM position that the offsets of the entries count from. The default is the table position. /slop */
  dataStart?: number;
  layout: SequenceTableLayout;
  /**
   * The data that holds the table, if the table is not directly in the ROM. For example, the decompressed bytes of a /slop
   * compressed file. The entries still give positions in the ROM. /slop
   */
  container?: Container;
}

/** How the entries of one kind of sequence table are stored. /slop */
export interface SequenceTableLayout {
  /** A name for messages, for example "seqFile". /slop */
  name: string;
  read(reader: ByteReader, location: SequenceTableLocation): Result<SequenceTableEntry[]>;
}

/** One entry of a sequence table. /slop */
export interface SequenceTableEntry {
  /** The position of the entry in the table, from 0. /slop */
  index: number;
  /** The ROM position of the sequence. /slop */
  offset: number;
  length?: number;
  /** If the entry does not have its own data, the index of the entry whose sequence it plays. /slop */
  aliasOf?: number;
}

/** Finds the sequence table of a ROM. /slop */
export type SequenceTableLocator = (rom: Rom) => Result<SequenceTableLocation>;

/** A sequence table that the finder read. /slop */
export interface ReadSequenceTable {
  rom: Rom;
  location: SequenceTableLocation;
  /** All entries, also the aliases and the entries that the finder skips. /slop */
  entries: SequenceTableEntry[];
}

export interface SequenceTableOptions<P> {
  locate: SequenceTableLocator;
  /**
   * Gives a function that gives the format params of the sequence of an entry. The finder calls `params` one time, /slop
   * after it reads the table, so that it can read more data of the ROM (for example a table of sound banks). /slop
   */
  params: (table: ReadSequenceTable) => Result<(entry: SequenceTableEntry) => P>;
  /** Gives true for entries that the finder must not give as songs. /slop */
  skip?: (entry: SequenceTableEntry) => boolean;
  /** Gives true for entries that have the sound effects of the game, not music. /slop */
  soundEffects?: (entry: SequenceTableEntry) => boolean;
}

/**
 * Finds songs from a table of sequences in the ROM. Each entry with its own data is one song. /slop
 * An entry that plays the sequence of another entry (an alias) does not give a song, because it has no new music. /slop
 */
export function sequenceTable<P>(options: SequenceTableOptions<P>): SongFinder<P> {
  return {
    find(rom) {
      const located = options.locate(rom);
      if (!located.ok) return located;
      const location = located.value;
      const reader = location.container ? new ByteReader(location.container.bytes) : rom.reader;
      const read = location.layout.read(reader, location);
      if (!read.ok) return failure(read.error, [...located.warnings, ...read.warnings]);
      const warnings = [...located.warnings, ...read.warnings];
      const paramsFor = options.params({ rom, location, entries: read.value });
      warnings.push(...paramsFor.warnings);
      if (!paramsFor.ok) return failure(paramsFor.error, warnings);

      const songs: FoundSong<P>[] = [];
      for (const entry of read.value) {
        if (entry.aliasOf !== undefined || options.skip?.(entry)) continue;
        const end = entry.offset + (entry.length ?? 0);
        if (entry.offset < 0 || end > rom.bytes.length) {
          // [COPY] [USER-FACING] /slop
          return failure(`Entry ${entry.index} of the ${describeTable(location)} is not in the ROM.`, warnings);
        }
        songs.push({
          // [COPY] [USER-FACING] /slop
          name: `Sequence ${entry.index}`,
          ...(options.soundEffects?.(entry) && { soundEffects: true }),
          sequences: [{ offset: entry.offset, ...(entry.length !== undefined && { length: entry.length }), params: paramsFor.value(entry) }],
        });
      }
      return success(songs, warnings);
    },
  };
}

/** A locator for a table at a known ROM position. /slop */
export function atAddress(table: number, layout: SequenceTableLayout, dataStart?: number): SequenceTableLocator {
  return () => success({ table, layout, ...(dataStart !== undefined && { dataStart }) });
}

/** For example "audioTable table at 0x102B40 in the Yaz0 file at 0xA62D40". /slop */
export function describeTable(location: SequenceTableLocation): string {
  // [COPY] [USER-FACING] /slop
  return `${location.layout.name} table at ${hex(location.table)}${location.container ? ` in ${location.container.description}` : ''}`;
}
