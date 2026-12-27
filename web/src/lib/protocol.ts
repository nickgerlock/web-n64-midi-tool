import type { FormatType } from './formats.ts';

/** An entry of gameconfigmidi.ini. */
export interface GameEntry {
  name: string;
  /** The format type, e.g. "GoldenEye" or "Sng". */
  type: FormatType;
  /** "CRC1:CRC2" from the entry's Checksum1/Checksum2 lines, if it has both. */
  checksum: string | null;
}

/** Export options, as the original dialog's checkboxes set them. */
export interface ExportOptions {
  separateByInstrument: boolean;
  writeOutLoops: boolean;
  loopCount: number;
  extendTracks: boolean;
  debugText: boolean;
  /** Pitch bend range in semitones. */
  pitchBend: number;
}

export interface SongListing {
  /** One label per song, e.g. "0x00123400:0x1A2C" (the entry in the ROM). */
  songs: { label: string }[];
  /** Messages the converter printed while reading. */
  messages: string;
}

/** Read from a song's MIDI export. */
export interface SongStats {
  ticks: number;
  seconds: number;
  /** Distinct instruments (bank and program) that play notes. */
  instruments: number;
}

export interface ExportedFile {
  name: string;
  data: Uint8Array<ArrayBuffer>;
  /** If the files of one song must stay together, the name of their folder in a zip of many songs. /slop */
  folder?: string;
}

export type ExportKind = 'midi' | 'raw';

/** Each command's arguments and result. */
export interface Commands {
  init: { args: Record<string, never>; result: { games: GameEntry[] } };
  /** Reads the ROM and lists its songs for the given game entry. */
  loadRom: {
    args: { bytes: Uint8Array; gameIndex: number; options: Partial<ExportOptions> };
    result: SongListing;
  };
  /** Lists the loaded ROM's songs for another entry (e.g. its "(Binary FX)" entry). */
  listSongs: { args: { gameIndex: number; options: Partial<ExportOptions> }; result: SongListing };
  /** null when the export isn't MIDI (tracker modules) or can't be read. */
  songStats: { args: { gameIndex: number; index: number }; result: SongStats | null };
  /** Every file the export wrote. */
  exportSong: {
    args: { gameIndex: number; index: number; kind: ExportKind; options: Partial<ExportOptions> };
    result: { files: ExportedFile[]; messages: string };
  };
}

export type Command = keyof Commands;

/** The commands of a worker: each command's arguments and result. Each worker has an "init" command. /slop */
export type CommandSet<C> = { [K in keyof C]: { args: unknown; result: unknown } } & { init: { args: Record<string, never>; result: unknown } };

export type RequestOf<C extends CommandSet<C>> = { [K in keyof C & string]: { id: number; cmd: K; args: C[K]['args'] } }[keyof C & string];

export type ReplyOf<C extends CommandSet<C>> =
  | { id: number; ok: true; result: C[keyof C]['result'] }
  /** fatal: the WebAssembly module trapped, and the worker must be replaced. */
  | { id: number; ok: false; error: string; fatal: boolean };

export type Request = RequestOf<Commands>;
export type Reply = ReplyOf<Commands>;
