// Runs the WebAssembly build in a worker so the page stays responsive.
// Messages: { id, cmd, args } -> { id, ok, result } or { id, ok: false, error, fatal }.
// "fatal" means the module trapped (e.g. a bad read from a wrong game choice);
// the page should then throw this worker away and start a new one.

import createN64Midi from './n64midi.js?v=dev';
import { midiStats } from './midi.js?v=dev';
import { readChecksums } from './rom.js?v=dev';

let M = null;
let api = null;

const handlers = {
  async init() {
    // In the browser, load the .wasm with the same version tag. (Under Node, in
    // tools/test-web.mjs, `dir` is a file path, where a query would not work.)
    M = await createN64Midi({
      locateFile: (file, dir) => dir + file + (self.location ? '?v=dev' : ''),
    });
    const ini = new Uint8Array(await (await fetch('gameconfigmidi.ini?v=dev')).arrayBuffer());
    M.FS.writeFile('/gameconfigmidi.ini', ini);
    api = {
      init: M.cwrap('n64_init', 'number', ['string']),
      gameName: M.cwrap('n64_game_name', 'string', ['number']),
      gameType: M.cwrap('n64_game_type', 'string', ['number']),
      setOptions: M.cwrap('n64_set_options', null, ['number', 'number', 'number', 'number', 'number', 'number']),
      loadRom: M.cwrap('n64_load_rom', 'number', ['string', 'number']),
      selectGame: M.cwrap('n64_select_game', 'number', ['number']),
      songLabel: M.cwrap('n64_song_label', 'string', ['number']),
      instrumentCount: M.cwrap('n64_instrument_count', 'number', []),
      exportMidi: M.cwrap('n64_export_midi', 'number', ['number', 'string']),
      exportRaw: M.cwrap('n64_export_raw', 'number', ['number', 'string']),
      messages: M.cwrap('n64_messages', 'string', []),
    };
    const count = api.init('/gameconfigmidi.ini');
    const games = [];
    const checksums = readChecksums(new TextDecoder('latin1').decode(ini));
    for (let i = 0; i < count; i++) {
      const name = api.gameName(i);
      games.push({ name, type: api.gameType(i), checksum: checksums.get(name) || null });
    }
    return { games };
  },

  // Reads the ROM and lists its songs for the given game entry.
  loadRom({ bytes, gameIndex, options }) {
    setOptions(options);
    M.FS.writeFile('/rom.bin', bytes);
    let n;
    try {
      n = api.loadRom('/rom.bin', gameIndex);
    } finally {
      try { M.FS.unlink('/rom.bin'); } catch {}
    }
    current = gameIndex;
    return listing(n);
  },

  // Lists the loaded ROM's songs for another game entry (e.g. its "(Binary FX)" entry).
  listSongs({ gameIndex, options }) {
    setOptions(options);
    return listing(select(gameIndex));
  },

  // Length and instruments of a song, read from a MIDI export made with the
  // default options (so values don't change with the option checkboxes).
  // Returns null for formats whose export isn't MIDI (tracker modules).
  songStats({ gameIndex, index }) {
    setOptions({});
    if (gameIndex !== current) select(gameIndex);
    const written = api.exportMidi(index, '/stats');
    let stats = null;
    if (written > 0) {
      for (const name of M.FS.readdir('/stats')) {
        if (!name.toLowerCase().endsWith('.mid')) continue;
        const s = midiStats(M.FS.readFile(`/stats/${name}`));
        if (!s) continue;
        // Some exports write several parts (e.g. "_AdditionalPart1"): combine them.
        stats = stats
          ? { ticks: Math.max(stats.ticks, s.ticks), seconds: Math.max(stats.seconds, s.seconds), instruments: Math.max(stats.instruments, s.instruments) }
          : s;
      }
    }
    return stats;
  },

  // kind: 'midi' | 'raw'. Returns every file the export wrote.
  exportSong({ gameIndex, index, kind, options }) {
    setOptions(options);
    if (gameIndex !== current) select(gameIndex);
    const written = kind === 'raw' ? api.exportRaw(index, '/out') : api.exportMidi(index, '/out');
    const files = [];
    if (written > 0) {
      for (const name of M.FS.readdir('/out')) {
        if (name === '.' || name === '..') continue;
        files.push({ name, data: M.FS.readFile(`/out/${name}`) });
      }
    }
    return { files, messages: api.messages() };
  },
};

let current = -1; // game entry the bridge currently has selected

function select(gameIndex) {
  const n = api.selectGame(gameIndex);
  current = gameIndex;
  return n;
}

function listing(n) {
  const messages = api.messages();
  const songs = [];
  for (let i = 0; i < n; i++) {
    songs.push({ label: api.songLabel(i) });
  }
  return { songs, messages };
}

function setOptions(o = {}) {
  api.setOptions(
    o.separateByInstrument ? 1 : 0,
    o.writeOutLoops ? 1 : 0,
    o.loopCount ?? 1,
    o.extendTracks ? 1 : 0,
    o.debugText ? 1 : 0,
    o.pitchBend ?? 4,
  );
}

self.onmessage = async (e) => {
  const { id, cmd, args } = e.data;
  try {
    const result = await handlers[cmd](args || {});
    const transfer = result?.files ? result.files.map((f) => f.data.buffer) : [];
    self.postMessage({ id, ok: true, result }, transfer);
  } catch (err) {
    const fatal = err instanceof WebAssembly.RuntimeError || /abort|RuntimeError/i.test(String(err));
    self.postMessage({ id, ok: false, error: String(err?.message || err), fatal });
  }
};
