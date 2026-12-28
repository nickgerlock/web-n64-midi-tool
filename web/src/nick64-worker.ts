// Runs the Nick64 backend (core/) in a worker, so the page stays responsive. /slop
// Messages are the request and reply types of lib/nick64-protocol.ts. /slop

import { exportMidi, exportMidiFiles, tempoPartsInfo } from '../../core/src/export.ts';
import { findAllSongs, type KnownSong } from '../../core/src/profiles.ts';
import { loadRom } from '../../core/src/rom.ts';
import { midiStats } from './lib/midi.ts';
import { INFO_FILE, type Nick64Commands } from './lib/nick64-protocol.ts';
import type { ExportedFile, ReplyOf, RequestOf } from './lib/protocol.ts';

let songs: KnownSong[] = [];
let romName = '';

type Handlers = { [K in keyof Nick64Commands]: (args: Nick64Commands[K]['args']) => Nick64Commands[K]['result'] };

const handlers: Handlers = {
  init: () => ({}),

  loadRom({ bytes, name }) {
    songs = [];
    romName = name;
    const found = findAllSongs(loadRom(bytes));
    if (!found.ok) return { profiles: [], songs: [], warnings: [...found.warnings, found.error] };
    songs = found.value.flatMap((result) => result.songs);
    return {
      profiles: found.value.map((result) => ({ description: result.profile.description, songCount: result.songs.length })),
      songs: found.value.flatMap((result) =>
        result.songs.map((song) => ({ name: song.name, location: song.location, soundEffects: song.soundEffects, profile: result.profile.description })),
      ),
      warnings: found.warnings,
    };
  },

  songStats({ index }) {
    const decoded = songAt(index).decode();
    if (!decoded.ok) return null;
    const exported = exportMidi(decoded.value);
    return exported.ok ? midiStats(exported.value.midi) : null;
  },

  exportSong({ index, kind, options }) {
    const song = songAt(index);
    // [COPY] [USER-FACING] /slop
    const base = fileName(`${romName} - ${song.name}`);
    if (kind === 'raw') {
      const parts = song.raw();
      const files: ExportedFile[] = [];
      parts.forEach((bytes, part) => {
        if (bytes) files.push({ name: parts.length > 1 ? `${base} (part ${part + 1}).bin` : `${base}.bin`, data: bytes.slice() });
      });
      // [COPY] [USER-FACING] /slop
      const messages = parts.some((bytes) => !bytes) ? 'The length of a sequence is not known, so it has no raw file.' : '';
      return { files, messages };
    }
    const decoded = song.decode();
    if (!decoded.ok) throw new Error([...decoded.warnings, decoded.error].join('\n'));
    const exported = exportMidiFiles(decoded.value, options);
    const messages = [...decoded.warnings, ...exported.warnings];
    if (!exported.ok) throw new Error([...messages, exported.error].join('\n'));
    const files: ExportedFile[] = exported.value.map((file) => ({
      // [COPY] [USER-FACING] /slop
      name: file.tempoPart ? `${base} (tempo part ${file.tempoPart.number} of ${file.tempoPart.count}).mid` : `${base}.mid`,
      data: file.midi.slice(),
    }));
    if (files.length > 1) {
      const info = tempoPartsInfo(exported.value.map((file, index) => ({ name: files[index]!.name, sequence: file.sequence })), messages);
      files.push({ name: INFO_FILE, data: new TextEncoder().encode(info) });
      // Each song with tempo parts has an info file, so in a zip of many songs, its files go into their own folder. /slop
      for (const file of files) file.folder = base;
      // [COPY] [USER-FACING] /slop
      messages.unshift(`The tracks of this song have different tempos in the game, so it has ${exported.value.length} MIDI files, one for each tempo. Start all files at the same time to hear the music as in the game.`);
    }
    return { files, messages: messages.join('\n') };
  },
};

function songAt(index: number): KnownSong {
  const song = songs[index];
  // [COPY] [USER-FACING] /slop
  if (!song) throw new Error(`There is no song ${index}. Load the ROM again.`);
  return song;
}

/** Removes the characters that file names cannot have, and the extension of the ROM file. /slop */
function fileName(text: string): string {
  return text.replace(/\.(z64|v64|n64|rom|bin)\b/i, '').replace(/[\\/:*?"<>|]/g, '').trim();
}

self.onmessage = (event: MessageEvent<RequestOf<Nick64Commands>>) => {
  const request = event.data;
  let reply: ReplyOf<Nick64Commands>;
  try {
    const handler = handlers[request.cmd] as (args: unknown) => Nick64Commands[keyof Nick64Commands]['result'];
    reply = { id: request.id, ok: true, result: handler(request.args) };
  } catch (error) {
    reply = { id: request.id, ok: false, error: error instanceof Error ? error.message : String(error), fatal: false };
  }
  const files = reply.ok && reply.result && 'files' in reply.result ? reply.result.files : [];
  self.postMessage(reply, { transfer: files.map((file) => file.data.buffer) });
};
