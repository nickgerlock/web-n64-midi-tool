import type { N64MidiModule } from '../wasm/n64midi.js';
import type { Command, Commands, ExportOptions, ExportedFile, Reply, Request, SongListing, SongStats } from './protocol.ts';
import { midiStats } from './midi.ts';
import { readChecksums } from './rom.ts';
import { parseFormatType } from './formats.ts';

/** The C functions of wasm/bridge.cpp. */
interface BridgeApi {
  init(iniPath: string): number;
  gameName(i: number): string;
  gameType(i: number): string;
  setOptions(separate: number, loops: number, loopCount: number, extend: number, debug: number, pitchBend: number): void;
  loadRom(path: string, gameIndex: number): number;
  selectGame(gameIndex: number): number;
  songLabel(i: number): string;
  exportMidi(i: number, outDir: string): number;
  exportRaw(i: number, outDir: string): number;
  messages(): string;
}

type Handlers = { [K in Command]: (args: Commands[K]['args']) => Commands[K]['result'] };

export function createConverter(M: N64MidiModule, ini: Uint8Array) {
  const api: BridgeApi = {
    init: M.cwrap('n64_init', 'number', ['string']),
    gameName: M.cwrap('n64_game_name', 'string', ['number']),
    gameType: M.cwrap('n64_game_type', 'string', ['number']),
    setOptions: M.cwrap('n64_set_options', null, ['number', 'number', 'number', 'number', 'number', 'number']),
    loadRom: M.cwrap('n64_load_rom', 'number', ['string', 'number']),
    selectGame: M.cwrap('n64_select_game', 'number', ['number']),
    songLabel: M.cwrap('n64_song_label', 'string', ['number']),
    exportMidi: M.cwrap('n64_export_midi', 'number', ['number', 'string']),
    exportRaw: M.cwrap('n64_export_raw', 'number', ['number', 'string']),
    messages: M.cwrap('n64_messages', 'string', []),
  };

  let current = -1; // the game entry the bridge has selected

  function select(gameIndex: number): number {
    const n = api.selectGame(gameIndex);
    current = gameIndex;
    return n;
  }

  function listing(n: number): SongListing {
    const messages = api.messages();
    const songs = [];
    for (let i = 0; i < n; i++) songs.push({ label: api.songLabel(i) });
    return { songs, messages };
  }

  function setOptions(o: Partial<ExportOptions> = {}) {
    api.setOptions(
      o.separateByInstrument ? 1 : 0,
      o.writeOutLoops ? 1 : 0,
      o.loopCount ?? 1,
      o.extendTracks ? 1 : 0,
      o.debugText ? 1 : 0,
      o.pitchBend ?? 4,
    );
  }

  /** The files an export wrote to a directory of the module's file system. */
  function readFiles(dir: string): ExportedFile[] {
    return M.FS.readdir(dir)
      .filter((name) => name !== '.' && name !== '..')
      .map((name) => ({ name, data: M.FS.readFile(`${dir}/${name}`) }));
  }

  const handlers: Handlers = {
    init() {
      M.FS.writeFile('/gameconfigmidi.ini', ini);
      const count = api.init('/gameconfigmidi.ini');
      const checksums = readChecksums(new TextDecoder('latin1').decode(ini));
      const games = [];
      for (let i = 0; i < count; i++) {
        const name = api.gameName(i);
        games.push({ name, type: parseFormatType(api.gameType(i)), checksum: checksums.get(name) ?? null });
      }
      return { games };
    },

    loadRom({ bytes, gameIndex, options }) {
      setOptions(options);
      M.FS.writeFile('/rom.bin', bytes);
      let n;
      try {
        n = api.loadRom('/rom.bin', gameIndex);
      } finally {
        try { M.FS.unlink('/rom.bin'); } catch { /* already gone */ }
      }
      current = gameIndex;
      return listing(n);
    },

    listSongs({ gameIndex, options }) {
      setOptions(options);
      return listing(select(gameIndex));
    },

    // Read from a MIDI export made with the default options, so the values
    // don't change with the option checkboxes.
    songStats({ gameIndex, index }) {
      setOptions({});
      if (gameIndex !== current) select(gameIndex);
      if (api.exportMidi(index, '/stats') <= 0) return null;
      let stats: SongStats | null = null;
      for (const f of readFiles('/stats')) {
        if (!f.name.toLowerCase().endsWith('.mid')) continue;
        const s = midiStats(f.data);
        if (!s) continue;
        // Some exports write several parts (e.g. "_AdditionalPart1"): combine them.
        stats = stats
          ? {
              ticks: Math.max(stats.ticks, s.ticks),
              seconds: Math.max(stats.seconds, s.seconds),
              instruments: Math.max(stats.instruments, s.instruments),
            }
          : s;
      }
      return stats;
    },

    exportSong({ gameIndex, index, kind, options }) {
      setOptions(options);
      if (gameIndex !== current) select(gameIndex);
      const written = kind === 'raw' ? api.exportRaw(index, '/out') : api.exportMidi(index, '/out');
      return { files: written > 0 ? readFiles('/out') : [], messages: api.messages() };
    },
  };

  return {
    async handle(req: Request): Promise<Reply> {
      try {
        // Each request's args match its cmd (see Request); TypeScript can't follow that through the lookup.
        const run = handlers[req.cmd] as (args: Request['args']) => Commands[Command]['result'];
        return { id: req.id, ok: true, result: run(req.args ?? {}) };
      } catch (err) {
        // A trap in the WebAssembly code (e.g. a bad read after a wrong game choice).
        const fatal = err instanceof WebAssembly.RuntimeError || /abort|RuntimeError/i.test(String(err));
        return { id: req.id, ok: false, error: String((err as Error)?.message ?? err), fatal };
      }
    },
  };
}

export type Converter = ReturnType<typeof createConverter>;
