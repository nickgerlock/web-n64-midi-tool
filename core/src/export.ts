import { groupByInstrument } from './group.ts';
import { writeMidi } from './midi.ts';
import { renderSong } from './render.ts';
import { failure, success, type Result } from './result.ts';
import type { Sequence, Song } from './song.ts';
import { extendSustainedNotes, type SustainPedalOutput } from './sustain.ts';

export interface MidiExportOptions {
  /** The number of times that the loop section plays. The default is 1. /slop */
  loopCount?: number;
  /** One track for each instrument (see groupByInstrument). The default is true. /slop */
  groupByInstrument?: boolean;
  /** How the MIDI file gives the sustain pedal. The default is 'extendNotes'. /slop */
  sustainPedal?: SustainPedalOutput;
}

export interface MidiExport {
  /** The bytes of a type 1 MIDI file. /slop */
  midi: Uint8Array;
  /** The sequence that the MIDI file has. /slop */
  sequence: Sequence;
}

/** Makes a MIDI file from a song: renders it, changes it as the options tell, and writes it. /slop */
export function exportMidi(song: Song, options: MidiExportOptions = {}): Result<MidiExport> {
  const warnings: string[] = [];
  const rendered = renderSong(song, { loopCount: options.loopCount ?? 1 });
  warnings.push(...rendered.warnings);
  if (!rendered.ok) return failure(rendered.error, warnings);

  let sequence = rendered.value;
  if ((options.sustainPedal ?? 'extendNotes') === 'extendNotes') sequence = extendSustainedNotes(sequence);
  if (options.groupByInstrument ?? true) {
    const grouped = groupByInstrument(sequence);
    warnings.push(...grouped.warnings);
    if (!grouped.ok) return failure(grouped.error, warnings);
    sequence = grouped.value;
  }

  const written = writeMidi(sequence);
  warnings.push(...written.warnings);
  return written.ok ? success({ midi: written.value, sequence }, warnings) : failure(written.error, warnings);
}
