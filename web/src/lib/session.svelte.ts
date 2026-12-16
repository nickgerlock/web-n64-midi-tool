// The page's state and everything it does: loading a ROM, choosing the game
// entry, listing songs, reading their stats in the background, and exporting.
// The components (src/components/) show this state and call its methods.
//
// Fields marked $state are reactive: when they change, the parts of the page
// that read them update. $derived fields are recomputed from them.

import { createContext } from 'svelte';
import { Engine, EngineError } from './engine.ts';
import { makeZip } from './zip.ts';
import { readHeader, guessGame, matchChecksum, findSfxEntry, type RomHeader } from './rom.ts';
import { describeFormat, visibleOptions } from './formats.ts';
import type { ExportKind, ExportOptions, ExportedFile, GameEntry, SongStats } from './protocol.ts';

export interface Rom {
  name: string;
  bytes: Uint8Array<ArrayBuffer>;
  header: RomHeader;
}

/** How the game entry was chosen. */
export type Match = 'known' | 'guessed' | 'manual';

export interface Song {
  /** From the ROM's music entry, or its "(Binary FX)" entry. */
  source: 'music' | 'sfx';
  /** The song's position in its entry's list. */
  index: number;
  /** "ADDR:SIZE[:EXTRA...]", followed by the ini's song name if it has one. */
  label: string;
  /** 'pending' until read in the background; 'none' when the song has no MIDI output. */
  stats: SongStats | 'pending' | 'none';
}

export interface LogLine {
  id: number;
  text: string;
  kind: 'info' | 'warn' | 'error';
}

/** The option controls. Options the original hides for a format are sent with their defaults. */
export interface OptionValues extends ExportOptions {
  showSfx: boolean;
}

const hex = (i: number) => i.toString(16).toUpperCase().padStart(2, '0');
/** 26 -> "26 (0x1A)": decimal, then hex. */
export const songNumber = (i: number) => `${i} (0x${hex(i)})`;
const rowLabel = (s: Song) => `${s.source === 'sfx' ? 'SFX ' : 'Song '}${songNumber(s.index)}`;
const safeName = (s: string) => s.replace(/[\\/:*?"<>|]/g, '').trim();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Session {
  // $state.raw: replaced as a whole, never changed in place (and too big to be worth tracking deeply).
  games = $state.raw<GameEntry[]>([]);
  rom = $state.raw<Rom | null>(null);
  /** The ROM's music entry in `games`, or -1. */
  gameIndex = $state(-1);
  matched = $state<Match | null>(null);
  /** The ROM's "(Binary FX)" entry, or -1. */
  sfxIndex = $state(-1);
  songs = $state<Song[]>([]);
  tracksStatus = $state<'idle' | 'loading' | 'failed'>('idle');
  busy = $state(false);
  /** While "Export all" runs. */
  progress = $state<{ done: number; total: number } | null>(null);
  messages = $state<LogLine[]>([]);

  pickerOpen = $state(false);
  gameFilter = $state('');

  options = $state<OptionValues>({
    separateByInstrument: false,
    writeOutLoops: false,
    loopCount: 1,
    extendTracks: false,
    debugText: false,
    pitchBend: 4,
    showSfx: false,
  });

  game = $derived<GameEntry | undefined>(this.games[this.gameIndex]);
  format = $derived(this.game ? describeFormat(this.game.type) : null);
  /** Which options the original shows for this format; with no game, only "debug text". */
  visible = $derived(this.game ? visibleOptions(this.game.type) : null);

  #engine = new Engine();
  #nextLogId = 1;
  #loadToken = 0; // a newer loadSongs() makes older ones stop
  #statsRun = 0; // likewise for fillStats()

  async start() {
    try {
      const { games } = await this.#engine.ready;
      this.games = games;
      this.log(`Ready: ${games.length} games in the database.`);
    } catch (err) {
      this.log(`Could not start the converter: ${(err as Error).message}`, 'error');
    }
  }

  // -------------------------------------------------------------------------
  // Messages
  // -------------------------------------------------------------------------
  log(text: string, kind: LogLine['kind'] = 'info') {
    for (const line of text.split('\n')) {
      if (line.trim()) this.messages.push({ id: this.#nextLogId++, text: line, kind });
    }
  }

  clearLog() {
    this.messages = [];
  }

  // -------------------------------------------------------------------------
  // ROM and game entry
  // -------------------------------------------------------------------------
  async openRom(file: File) {
    if (this.busy) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    const header = readHeader(bytes);
    this.rom = { name: file.name, bytes, header };
    this.gameFilter = '';

    if (!this.games.length) this.games = (await this.#engine.ready).games;
    const known = matchChecksum(header, this.games);
    const guess = known >= 0 ? known : guessGame(header, this.games);
    if (guess >= 0) {
      this.pickerOpen = false;
      this.#setGame(guess, known >= 0 ? 'known' : 'guessed');
    } else {
      this.gameIndex = -1;
      this.sfxIndex = -1;
      this.songs = [];
      this.tracksStatus = 'idle';
      this.log('Could not detect the game from the ROM header; choose it from the list.', 'warn');
      this.openPicker(true);
    }
  }

  /** The game picker, to fix a wrong guess or when nothing was detected. */
  openPicker(open: boolean) {
    this.pickerOpen = open;
    // Start with the first word of the header title.
    if (open && !this.gameFilter && this.rom?.header.title) this.gameFilter = this.rom.header.title.split(/\s+/)[0];
  }

  chooseGame(i: number) {
    this.pickerOpen = false;
    this.#setGame(i, 'manual');
  }

  #setGame(i: number, matched: Match) {
    this.gameIndex = i;
    this.matched = matched;
    this.sfxIndex = findSfxEntry(i, this.games);
    this.#loadSongs();
  }

  /** Option values for an entry's format; options the original hides for it use their defaults. */
  #optionsFor(gameIndex: number): ExportOptions {
    const vis = visibleOptions(this.games[gameIndex].type);
    const o = this.options;
    return {
      separateByInstrument: vis.separateByInstrument && o.separateByInstrument,
      writeOutLoops: vis.writeOutLoops && o.writeOutLoops,
      loopCount: Math.max(1, Number(o.loopCount) || 1),
      extendTracks: vis.extendTracks && o.extendTracks,
      debugText: o.debugText,
      pitchBend: vis.pitchBend ? o.pitchBend : 4,
    };
  }

  // -------------------------------------------------------------------------
  // Songs
  // -------------------------------------------------------------------------
  async #loadSongs({ quiet = false } = {}) {
    const token = ++this.#loadToken;
    this.songs = [];
    const rom = this.rom;
    const game = this.game;
    if (!rom || !game) {
      this.tracksStatus = 'idle';
      return;
    }
    this.tracksStatus = 'loading';
    try {
      await this.#engine.ready;
      const res = await this.#engine.call('loadRom', {
        bytes: rom.bytes.slice(), gameIndex: this.gameIndex, options: this.#optionsFor(this.gameIndex),
      });
      if (token !== this.#loadToken) return;
      let songs = toSongs(res.songs, 'music');
      if (!quiet) {
        if (res.messages.trim()) this.log(res.messages, 'warn');
        this.log(`${game.name}: ${res.songs.length} tracks`);
      }
      if (this.options.showSfx && this.sfxIndex >= 0) {
        const sfx = await this.#listSfx(quiet);
        if (token !== this.#loadToken) return;
        songs = songs.concat(sfx);
      }
      this.songs = songs;
      this.tracksStatus = 'idle';
      this.#fillStats();
    } catch (err) {
      if (token !== this.#loadToken) return;
      this.tracksStatus = 'failed';
      if (err instanceof EngineError && err.fatal) {
        this.log(`Reading tracks for "${game.name}" crashed the converter. Is this the right game for this ROM?`, 'error');
        await this.#engine.restart();
      } else {
        this.log(`Error reading tracks: ${(err as Error).message}`, 'error');
      }
    }
  }

  async #listSfx(quiet: boolean): Promise<Song[]> {
    const sfx = this.games[this.sfxIndex];
    const res = await this.#engine.call('listSongs', { gameIndex: this.sfxIndex, options: this.#optionsFor(this.sfxIndex) });
    if (!quiet) this.log(`${sfx.name}: ${res.songs.length} SFX sequences`);
    return toSongs(res.songs, 'sfx');
  }

  /** The "Show SFX sequences" checkbox. */
  async setShowSfx(show: boolean) {
    this.options.showSfx = show;
    if (this.busy || this.sfxIndex < 0 || !this.rom) return;
    const music = this.songs.filter((s) => s.source !== 'sfx');
    if (!show) {
      this.songs = music;
      this.#fillStats();
      return;
    }
    const token = this.#loadToken;
    try {
      const sfx = await this.#listSfx(false);
      if (token !== this.#loadToken) return;
      this.songs = music.concat(sfx);
      this.#fillStats();
    } catch (err) {
      this.log(`Reading SFX sequences failed: ${(err as Error).message}`, 'error');
      if (err instanceof EngineError && err.fatal) {
        await this.#engine.restart();
        await this.#loadSongs({ quiet: true });
      }
    }
  }

  // Fills the Length / Instruments columns in the background, one song at a
  // time, after the table is shown. Starts over if the song list changes.
  async #fillStats() {
    const run = ++this.#statsRun;
    for (const s of this.songs) {
      if (s.stats !== 'pending') continue;
      while (this.busy && run === this.#statsRun) await sleep(150); // exports go first
      if (run !== this.#statsRun) return;
      const gameIndex = s.source === 'sfx' ? this.sfxIndex : this.gameIndex;
      try {
        s.stats = (await this.#engine.call('songStats', { gameIndex, index: s.index })) ?? 'none';
      } catch (err) {
        s.stats = 'none';
        if (run !== this.#statsRun) return;
        if (err instanceof EngineError && err.fatal) {
          this.log(`${rowLabel(s)}: reading its length crashed the converter; restarting it.`, 'warn');
          await this.#engine.restart();
          await this.#reloadRom();
        }
      }
    }
  }

  /** After a crash: loads the ROM into the new worker without touching the table. */
  async #reloadRom() {
    if (!this.rom) return;
    await this.#engine.call('loadRom', {
      bytes: this.rom.bytes.slice(), gameIndex: this.gameIndex, options: this.#optionsFor(this.gameIndex),
    });
  }

  // -------------------------------------------------------------------------
  // Export
  // -------------------------------------------------------------------------

  /** Exports one row; on a crash, restarts the engine and reloads the ROM. */
  async #exportSong(s: Song, kind: ExportKind, retried = false): Promise<ExportedFile[]> {
    const gameIndex = s.source === 'sfx' ? this.sfxIndex : this.gameIndex;
    try {
      const res = await this.#engine.call('exportSong', {
        gameIndex, index: s.index, kind, options: this.#optionsFor(gameIndex),
      });
      if (res.messages.trim()) {
        this.log(res.messages.trim().split('\n').map((m) => `${rowLabel(s)}: ${m}`).join('\n'), 'warn');
      }
      return res.files;
    } catch (err) {
      if (!(err instanceof EngineError)) throw err;
      // The worker was restarted under this request (a background read crashed): try again once.
      if (err.restarted && !retried) {
        await this.#engine.ready;
        await this.#reloadRom();
        return this.#exportSong(s, kind, true);
      }
      if (!err.fatal) {
        this.log(`${rowLabel(s)}: ${err.message}`, 'error');
        return [];
      }
      this.log(`${rowLabel(s)} crashed the converter (${err.message}); restarting it.`, 'error');
      await this.#engine.restart();
      await this.#reloadRom();
      return [];
    }
  }

  async exportOne(s: Song, kind: ExportKind) {
    if (this.busy) return;
    this.busy = true;
    try {
      const files = await this.#exportSong(s, kind);
      if (!files.length) {
        this.log(`${rowLabel(s)}: nothing was exported.`, 'warn');
      } else if (files.length === 1) {
        download(new Blob([files[0].data]), files[0].name);
      } else {
        download(makeZip(files), `${files[0].name.replace(/\.[^.]*$/, '')}.zip`);
      }
    } finally {
      this.busy = false;
    }
  }

  async exportAll(kind: ExportKind) {
    const game = this.game;
    if (this.busy || !game || !this.songs.length) return;
    this.busy = true;
    const rows = this.songs.slice();
    const all: ExportedFile[] = [];
    let empty = 0;
    try {
      for (let i = 0; i < rows.length; i++) {
        this.progress = { done: i, total: rows.length };
        const files = await this.#exportSong(rows[i], kind);
        if (!files.length) empty++;
        for (const f of files) all.push(rows[i].source === 'sfx' ? { ...f, name: `SFX/${f.name}` } : f);
      }
      this.progress = { done: rows.length, total: rows.length };
      if (!all.length) {
        this.log('Nothing was exported.', 'warn');
        return;
      }
      download(makeZip(all), `${safeName(game.name)}${kind === 'raw' ? ' (raw)' : ''}.zip`);
      this.log(`Exported ${all.length} files from ${rows.length} entries${empty ? ` (${empty} produced nothing)` : ''}.`);
    } finally {
      setTimeout(() => { this.progress = null; }, 800);
      this.busy = false;
    }
  }
}

function toSongs(listing: { label: string }[], source: Song['source']): Song[] {
  return listing.map((s, index) => ({ source, index, label: s.label, stats: 'pending' }));
}

function download(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

/** The components get the Session with getSession(); App.svelte provides it. */
export const [getSession, setSession] = createContext<Session>();
