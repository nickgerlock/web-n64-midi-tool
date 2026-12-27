import { ByteReader, hex } from '../bytes.ts';
import type { CompressionScheme, Signature } from '../compression/compression-scheme.ts';
import { success } from '../result.ts';
import type { Rom } from '../rom.ts';
import type { SequenceFormat } from '../sequence-formats/sequence-format.ts';
import type { ScanOptions } from './scan.ts';
import type { Container, FoundSong, SongFinder } from './song-finder.ts';

export interface CompressedFilesOptions<P> extends ScanOptions {
  /** Finds the songs in one decompressed file. The default is `wholeFile()`. /slop */
  inner?: SongFinder<P>;
  /**
   * A test of the first decompressed bytes. Use it for a scheme with no header or with a weak probe. /slop
   * Then the finder decompresses only `length` bytes at each position, and decompresses the file only if `accepts` /slop
   * gives true. The scheme must have `decompressInto`. /slop
   */
  startTest?: StartTest;
  /** With `startTest`: the largest decompressed file. The default is 0x50000 bytes, as in N64MidiTool. /slop */
  maxFileLength?: number;
  /**
   * With `startTest`: how the finder decompresses a file after the start bytes pass the test. The default, /slop
   * 'decompressInto', is for a scheme that does not know where its files end. 'decompress' is for a scheme that /slop
   * knows, for example from a length in its header. Then the scheme can refuse the file, and after a file with songs /slop
   * the finder continues after the last compressed byte of the file. /slop
   */
  fileDecompression?: 'decompressInto' | 'decompress';
  /**
   * With `startTest`: gives the positions to try, in place of a scan. For example, a locator can read the file table /slop
   * of a game. /slop
   */
  positions?: (rom: Rom) => Iterable<number>;
}

/** A test of the first bytes of a decompressed file, for example of the header of a sequence format. /slop */
export interface StartTest {
  length: number;
  /** Gets `length` bytes, or fewer if the file is shorter. /slop */
  accepts(start: Uint8Array): boolean;
  /**
   * Bytes that the compressed data of each file has near its start, for example the literal bytes of a magic word. /slop
   * Each file must have one of the anchors. Then the finder tries only the positions up to `before` bytes before the /slop
   * bytes of an anchor, not all positions. This is much faster. /slop
   * An LZ scheme usually writes the first bytes of a file as literal bytes, because no earlier output is available to /slop
   * copy. A scheme that codes each byte with a variable number of bits (for example DEFLATE) has no literal bytes. /slop
   */
  anchors?: readonly Anchor[];
}

export interface Anchor {
  bytes: readonly number[];
  before: number;
}

const DEFAULT_MAX_FILE_LENGTH = 0x50000;

/**
 * Finds songs in the compressed files of a ROM. /slop
 * At each aligned position, the finder tries the probe of `scheme`. If the data decompresses, the inner finder looks /slop
 * for songs in the decompressed file. The positions of the songs are in the file, and each sequence has the file as /slop
 * its container. After a file with songs, the finder continues after the last compressed byte of the file. /slop
 * The probe of a scheme is usually a weak test, so the inner finder must make a strong test of the decompressed data. /slop
 */
export function compressedFiles<P = void>(scheme: CompressionScheme, options: CompressedFilesOptions<P> = {}): SongFinder<P> {
  const { alignment = 4, start = 0 } = options;
  if (!Number.isInteger(alignment) || alignment < 1) throw new RangeError(`The alignment must be a positive integer, not ${alignment}`);
  const inner = options.inner ?? (wholeFile() as SongFinder<P>);
  if (options.startTest) return startTestFiles(scheme, options.startTest, inner, options);
  const probe = scheme.probe;
  if (!probe) throw new Error(`The compression scheme "${scheme.id}" has no probe, so its files cannot be found by a scan`);
  return {
    find(rom, format) {
      const end = Math.min(options.end ?? rom.bytes.length, rom.bytes.length);
      const songs: FoundSong<P>[] = [];
      const warnings: string[] = [];
      const first = Math.ceil(start / alignment) * alignment;
      const candidates = scheme.signatures ? signaturePositions(rom.bytes, scheme.signatures, alignment, first, end) : alignedPositions(first, end, alignment);
      // After a file with songs, the search continues after the end of the file. /slop
      let next = first;
      for (const at of candidates) {
        if (at < next || !probe(rom.reader, at)) continue;
        const decompressed = scheme.decompress(rom.bytes.subarray(at));
        if (!decompressed.ok) continue;
        if (!findInFile(rom, format, inner, scheme.id, at, decompressed.value.bytes, songs, warnings)) continue;
        next = at + Math.ceil(decompressed.value.compressedLength / alignment) * alignment;
      }
      return success(songs, warnings);
    },
  };
}

/**
 * The finder of `compressedFiles` with a start test. With 'decompressInto', a file has no known compressed length, so /slop
 * the finder does not continue after the file: it tries the next aligned position. /slop
 */
function startTestFiles<P>(scheme: CompressionScheme, startTest: StartTest, inner: SongFinder<P>, options: CompressedFilesOptions<P>): SongFinder<P> {
  const { alignment = 4, start = 0, maxFileLength = DEFAULT_MAX_FILE_LENGTH } = options;
  const decompressInto = scheme.decompressInto;
  if (!decompressInto) throw new Error(`The compression scheme "${scheme.id}" has no decompressInto, so a start test cannot use it`);
  return {
    find(rom, format) {
      const end = Math.min(options.end ?? rom.bytes.length, rom.bytes.length);
      const songs: FoundSong<P>[] = [];
      const warnings: string[] = [];
      const startBytes = new Uint8Array(startTest.length);
      let fileBytes: Uint8Array | undefined;
      /** Gives the first position after the file, or `at` if the finder must try the next aligned position. /slop */
      const tryPosition = (at: number): number => {
        if (scheme.probe && !scheme.probe(rom.reader, at)) return at;
        if (!startTest.accepts(startBytes.subarray(0, decompressInto(rom.bytes, at, startBytes)))) return at;
        if (options.fileDecompression === 'decompress') {
          const decompressed = scheme.decompress(rom.bytes.subarray(at));
          if (!decompressed.ok || !findInFile(rom, format, inner, scheme.id, at, decompressed.value.bytes, songs, warnings)) return at;
          return at + Math.ceil(decompressed.value.compressedLength / alignment) * alignment;
        }
        fileBytes ??= new Uint8Array(maxFileLength);
        const length = decompressInto(rom.bytes, at, fileBytes);
        findInFile(rom, format, inner, scheme.id, at, fileBytes.slice(0, length), songs, warnings);
        return at;
      };
      const first = Math.ceil(start / alignment) * alignment;
      const candidates = options.positions?.(rom) ?? (startTest.anchors ? anchoredPositions(rom.bytes, startTest.anchors, alignment, first, end) : alignedPositions(first, end, alignment));
      // The positions in the last file with songs. A positions function can give positions in a different order. /slop
      let file = { start: 0, end: 0 };
      for (const at of candidates) {
        if (at < first || at >= end || (at > file.start && at < file.end)) continue;
        const after = tryPosition(at);
        if (after > at) file = { start: at, end: after };
      }
      return success(songs, warnings);
    },
  };
}

function* alignedPositions(first: number, end: number, alignment: number): Iterable<number> {
  for (let at = first; at < end; at += alignment) yield at;
}

/** The aligned positions up to `before` bytes before each anchor, in order and each one time. /slop */
function* anchoredPositions(bytes: Uint8Array, anchors: readonly Anchor[], alignment: number, first: number, end: number): Iterable<number> {
  /** The next position of each anchor, or -1 after the last. /slop */
  const found = anchors.map((anchor) => nextAnchor(bytes, anchor, first));
  let next = first;
  for (;;) {
    let index = -1;
    for (let other = 0; other < anchors.length; other++) {
      if (found[other]! >= 0 && (index < 0 || found[other]! - anchors[other]!.before < found[index]! - anchors[index]!.before)) index = other;
    }
    if (index < 0 || found[index]! >= end) return;
    const anchor = anchors[index]!;
    const at = found[index]!;
    next = Math.max(next, Math.ceil((at - anchor.before) / alignment) * alignment);
    for (; next < at; next += alignment) yield next;
    found[index] = nextAnchor(bytes, anchor, at + 1);
  }
}

function nextAnchor(bytes: Uint8Array, anchor: Anchor, from: number): number {
  return nextMatch(bytes, anchor.bytes, from);
}

/** The first position from `from` where `pattern` occurs in `bytes`, or -1. /slop */
function nextMatch(bytes: Uint8Array, pattern: readonly number[], from: number): number {
  for (let at = bytes.indexOf(pattern[0]!, from); at >= 0; at = bytes.indexOf(pattern[0]!, at + 1)) {
    if (pattern.every((byte, index) => bytes[at + index] === byte)) return at;
  }
  return -1;
}

/** The aligned file positions from `first` to `end` where one of the signatures occurs, in order and each one time. /slop */
function signaturePositions(bytes: Uint8Array, signatures: readonly Signature[], alignment: number, first: number, end: number): number[] {
  const positions = new Set<number>();
  for (const { bytes: pattern, offset } of signatures) {
    for (let found = nextMatch(bytes, pattern, first + offset); found >= 0 && found - offset < end; found = nextMatch(bytes, pattern, found + 1)) {
      if ((found - offset) % alignment === 0) positions.add(found - offset);
    }
  }
  return [...positions].sort((a, b) => a - b);
}

/**
 * Runs the inner finder on one decompressed file, and adds its songs. Gives false if it finds no songs. /slop
 * `kind` names the kind of file in messages, for example "rare-zip". /slop
 */
export function findInFile<P>(
  rom: Rom,
  format: SequenceFormat<P>,
  inner: SongFinder<P>,
  kind: string,
  at: number,
  bytes: Uint8Array,
  songs: FoundSong<P>[],
  warnings: string[],
): boolean {
  // [COPY] [USER-FACING] /slop
  const container: Container = { bytes, description: `the ${kind} file at ${hex(at)}` };
  const found = inner.find(asRom(rom, container.bytes), format);
  if (!found.ok || found.value.length === 0) return false;
  // [COPY] [USER-FACING] /slop
  warnings.push(...found.warnings.map((warning) => `In ${container.description}: ${warning}`));
  for (const song of found.value) {
    // [COPY] [USER-FACING] /slop
    const name = found.value.length === 1 ? `Song at ${hex(at)}` : `${song.name ?? 'Song'} in ${container.description}`;
    songs.push({ name, sequences: song.sequences.map((sequence) => ({ container, ...sequence })) });
  }
  return true;
}

/** Finds one sequence that starts at the start of the data, if the probe of the format accepts it. /slop */
export function wholeFile(): SongFinder {
  return {
    find(rom, format) {
      if (!format.probe) throw new Error(`The format "${format.id}" has no probe, so it cannot be found in a file`);
      const probed = format.probe(rom.reader, 0);
      if (!probed) return success([]);
      const { length } = probed;
      return success([{ sequences: [{ offset: 0, ...(length !== undefined && { length }), params: undefined }] }]);
    },
  };
}

/** The inner finder reads a decompressed file as if the file is the ROM. The ROM header stays the same. /slop */
export function asRom(rom: Rom, bytes: Uint8Array): Rom {
  return { ...rom, bytes, reader: new ByteReader(bytes) };
}
