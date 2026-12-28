import { groupByInstrument } from './group.ts';
import { NOTES_HEADING } from './info.ts';
import { DEFAULT_BEATS_PER_MINUTE, writeMidi } from './midi.ts';
import { renderSong } from './render.ts';
import { failure, success, type Result } from './result.ts';
import type { Sequence, Song, TempoChange } from './song.ts';
import { extendSustainedNotes, type SustainPedalOutput } from './sustain.ts';

export interface MidiExportOptions {
  /** The number of times that the loop section plays. The default is 1. /slop */
  loopCount?: number;
  /** One track for each instrument (see groupByInstrument). The default is true. /slop */
  groupByInstrument?: boolean;
  /** How the MIDI file gives the sustain pedal. The default is 'extendNotes'. /slop */
  sustainPedal?: SustainPedalOutput;
  /**
   * What exportMidiFiles does with a song whose tracks have different tempos (see Sequence.tempoParts). The default is /slop
   * 'separateFiles': one MIDI file for each tempo, so that each track plays at its correct time. 'oneFile' gives one /slop
   * file with the tempo of the first part, so the other parts do not play at their correct times. /slop
   */
  tempoParts?: 'separateFiles' | 'oneFile';
}

export interface MidiExport {
  /** The bytes of a type 1 MIDI file. /slop */
  midi: Uint8Array;
  /** The sequence that the MIDI file has. /slop */
  sequence: Sequence;
}

/** A MIDI file of exportMidiFiles. /slop */
export interface MidiFileExport extends MidiExport {
  /** The number of the tempo part (from 1) and the number of parts, if the song has more than one tempo part. /slop */
  tempoPart?: { number: number; count: number };
}

/**
 * Makes the MIDI files of a song. Usually this is one file, as exportMidi makes. A song with one sequence that has /slop
 * tempo parts gives one file for each part, if the option tempoParts is 'separateFiles'. All files start at the same time. /slop
 */
export function exportMidiFiles(song: Song, options: MidiExportOptions = {}): Result<MidiFileExport[]> {
  const parts = song.sequences.length === 1 ? song.sequences[0]!.tempoParts : undefined;
  if (!parts || (options.tempoParts ?? 'separateFiles') !== 'separateFiles') {
    const exported = exportMidi(song, options);
    return exported.ok ? success([exported.value], exported.warnings) : exported;
  }
  const warnings: string[] = [];
  const files: MidiFileExport[] = [];
  for (const [index, part] of parts.entries()) {
    const exported = exportMidi({ ...song, sequences: [part] }, options);
    // [COPY] [USER-FACING] /slop
    const label = `Tempo part ${index + 1}`;
    warnings.push(...exported.warnings.map((warning) => `${label}: ${warning}`));
    if (!exported.ok) return failure(`${label}: ${exported.error}`, warnings);
    files.push({ ...exported.value, tempoPart: { number: index + 1, count: parts.length } });
  }
  return success(files, warnings);
}

/**
 * Gives the text of the info file for the MIDI files of a song with tempo parts (see exportMidiFiles): for each /slop
 * file, its name, its tempo and the names of its tracks. In a file, all tracks have the tempo of the file. Then the /slop
 * `notes`: the warnings of the export, which tell what the export changed. /slop
 */
export function tempoPartsInfo(files: { name: string; sequence: Sequence }[], notes: string[] = []): string {
  // [COPY] [USER-FACING] /slop
  const lines = ['The tracks of this song have different tempos in the game, so each tempo has its own MIDI file.', 'Start all files at the same time to hear the music as in the game.'];
  for (const file of files) {
    // [COPY] [USER-FACING] /slop
    lines.push('', file.name, `  Tempo: ${tempoText(file.sequence.tempo)}`, '  Tracks:', ...file.sequence.tracks.map((track, index) => `    ${track.name ?? `Track ${index + 1}`}`));
  }
  // [COPY] [USER-FACING] /slop
  if (notes.length > 0) lines.push('', NOTES_HEADING, ...notes.map((note) => `  - ${note}`));
  return `${lines.join('\n')}\n`;
}

/** The start tempo of a sequence, and the range of its tempo changes, as text. /slop */
function tempoText(tempo: TempoChange[]): string {
  const bpm = (value: number) => `${Number(value.toFixed(2))} BPM`;
  const start = tempo[0]?.tick === 0 ? tempo[0].beatsPerMinute : DEFAULT_BEATS_PER_MINUTE;
  const values = [start, ...tempo.map((change) => change.beatsPerMinute)];
  const lowest = Math.min(...values);
  const highest = Math.max(...values);
  // [COPY] [USER-FACING] /slop
  return lowest === highest ? bpm(start) : `${bpm(start)} at the start, then it changes (from ${bpm(lowest)} to ${bpm(highest)})`;
}

/**
 * Makes a MIDI file from a song: renders it, changes it as the options tell, and writes it. A sequence with tempo /slop
 * parts becomes one file with the tempo of its first part, with a warning. /slop
 */
export function exportMidi(song: Song, options: MidiExportOptions = {}): Result<MidiExport> {
  const warnings: string[] = [];
  for (const sequence of song.sequences) {
    const [first, ...others] = sequence.tempoParts ?? [];
    if (!first) continue;
    const names = (part: Sequence) => part.tracks.map((track) => track.name).join(', ');
    // [COPY] [USER-FACING] /slop
    warnings.push(
      `Some tracks have a different tempo in the game: ${others.map(names).join('; ')}. This file uses the tempo of ${names(first)}, so the other tracks do not play at their correct times.`,
    );
  }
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
