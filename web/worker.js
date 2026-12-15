// Runs the WebAssembly build in a worker so the page stays responsive.
// Messages: { id, cmd, args } -> { id, ok, result } or { id, ok: false, error, fatal }.
// "fatal" means the module trapped (e.g. a bad read from a wrong game choice);
// the page should then throw this worker away and start a new one.

import createN64Midi from './n64midi.js';

let M = null;
let api = null;

const handlers = {
  async init() {
    M = await createN64Midi();
    const ini = new Uint8Array(await (await fetch('gameconfigmidi.ini')).arrayBuffer());
    M.FS.writeFile('/gameconfigmidi.ini', ini);
    api = {
      init: M.cwrap('n64_init', 'number', ['string']),
      gameName: M.cwrap('n64_game_name', 'string', ['number']),
      gameType: M.cwrap('n64_game_type', 'string', ['number']),
      setOptions: M.cwrap('n64_set_options', null, ['number', 'number', 'number', 'number', 'number', 'number']),
      loadRom: M.cwrap('n64_load_rom', 'number', ['string', 'number']),
      songLabel: M.cwrap('n64_song_label', 'string', ['number']),
      songName: M.cwrap('n64_song_name', 'string', ['number']),
      instrumentCount: M.cwrap('n64_instrument_count', 'number', []),
      exportMidi: M.cwrap('n64_export_midi', 'number', ['number', 'string']),
      exportRaw: M.cwrap('n64_export_raw', 'number', ['number', 'string']),
      messages: M.cwrap('n64_messages', 'string', []),
    };
    const count = api.init('/gameconfigmidi.ini');
    const games = [];
    for (let i = 0; i < count; i++) games.push({ name: api.gameName(i), type: api.gameType(i) });
    return { games };
  },

  loadRom({ bytes, gameIndex, options }) {
    setOptions(options);
    M.FS.writeFile('/rom.bin', bytes);
    let n;
    try {
      n = api.loadRom('/rom.bin', gameIndex);
    } finally {
      try { M.FS.unlink('/rom.bin'); } catch {}
    }
    const songs = [];
    for (let i = 0; i < n; i++) songs.push({ label: api.songLabel(i), name: api.songName(i) });
    return { songs, instruments: api.instrumentCount(), messages: api.messages() };
  },

  // kind: 'midi' | 'raw'. Returns every file the export wrote.
  exportSong({ index, kind, options }) {
    setOptions(options);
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
