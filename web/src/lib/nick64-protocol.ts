// The commands of the Nick64 worker (src/nick64-worker.ts), which runs the TypeScript backend in core/. /slop

import type { ExportKind, ExportedFile, SongStats } from './protocol.ts';
import type { SustainPedalOutput } from '../../../core/src/sustain.ts';

/** The name of the file in a zip that tells the tempo of each file of a song with tempo parts, and what the export changed. /slop */
// [COPY] [USER-FACING] /slop
export const INFO_FILE = 'info.txt';

export interface Nick64Options {
  groupByInstrument: boolean;
  loopCount: number;
  sustainPedal: SustainPedalOutput;
}

export interface Nick64Song {
  name: string;
  /** Where the sequences of the song are in the ROM. /slop */
  location: string;
  soundEffects: boolean;
  /** The description of the profile that found the song. /slop */
  profile: string;
}

export interface Nick64Listing {
  /** One entry for each profile that found songs. /slop */
  profiles: { description: string; songCount: number }[];
  songs: Nick64Song[];
  warnings: string[];
}

export interface Nick64Commands {
  init: { args: Record<string, never>; result: Record<string, never> };
  /** Finds the songs of the ROM with all known profiles. The worker keeps the ROM for the other commands. /slop */
  loadRom: { args: { bytes: Uint8Array; name: string }; result: Nick64Listing };
  /** The stats of a MIDI export with the default options. Null if the song cannot be exported. /slop */
  songStats: { args: { index: number }; result: SongStats | null };
  exportSong: {
    args: { index: number; kind: ExportKind; options: Nick64Options };
    result: { files: ExportedFile[]; messages: string };
  };
}
