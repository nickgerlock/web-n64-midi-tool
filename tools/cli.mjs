#!/usr/bin/env node
// Command-line runner for the WebAssembly build, for testing without the page.
//
//   node tools/cli.mjs games [filter]                 list games in the ini
//   node tools/cli.mjs list   <rom> "<game name>"     list a ROM's songs
//   node tools/cli.mjs export <rom> "<game name>" <outDir> [--raw] [--song N]
//                                    [--separate] [--loops N] [--extend] [--debug]
//
// The game name must match an ini entry exactly (case-insensitive); use
// `games <filter>` to find it.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const createN64Midi = (await import(process.env.N64MIDI_DEBUG ? '../build/debug/n64midi.js' : '../build/n64midi.js')).default;

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const iniFile = process.env.N64MIDI_INI || path.join(root, 'vendor/N64MidiTool/Release/gameconfigmidi.ini');

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  args.splice(i, 1);
  return true;
};
const opt = (name) => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};

const raw = flag('--raw');
const songArg = opt('--song');
const separate = flag('--separate');
const loops = opt('--loops');
const extend = flag('--extend');
const debug = flag('--debug');
const [cmd, ...rest] = args;

const M = await createN64Midi();
M.FS.writeFile('/gameconfigmidi.ini', fs.readFileSync(iniFile));
const api = {
  init: M.cwrap('n64_init', 'number', ['string']),
  gameName: M.cwrap('n64_game_name', 'string', ['number']),
  gameType: M.cwrap('n64_game_type', 'string', ['number']),
  setOptions: M.cwrap('n64_set_options', null, ['number', 'number', 'number', 'number', 'number', 'number']),
  loadRom: M.cwrap('n64_load_rom', 'number', ['string', 'number']),
  songLabel: M.cwrap('n64_song_label', 'string', ['number']),
  songName: M.cwrap('n64_song_name', 'string', ['number']),
  exportMidi: M.cwrap('n64_export_midi', 'number', ['number', 'string']),
  exportRaw: M.cwrap('n64_export_raw', 'number', ['number', 'string']),
  songInstruments: M.cwrap('n64_song_instruments', 'number', ['number']),
  messages: M.cwrap('n64_messages', 'string', []),
};

const count = api.init('/gameconfigmidi.ini');
const games = Array.from({ length: count }, (_, i) => ({ i, name: api.gameName(i), type: api.gameType(i) }));

function printMessages(prefix = '') {
  const m = api.messages().trim();
  if (m) console.log(m.split('\n').map((l) => `  ${prefix}[message] ${l}`).join('\n'));
}

function findGame(name) {
  const g = games.find((g) => g.name.toLowerCase() === name.toLowerCase());
  if (!g) {
    console.error(`No game named "${name}". Try: node tools/cli.mjs games "<part of name>"`);
    process.exit(1);
  }
  return g;
}

function loadRom(romPath, gameName) {
  const g = findGame(gameName);
  M.FS.writeFile('/rom.bin', fs.readFileSync(romPath));
  api.setOptions(separate ? 1 : 0, loops ? 1 : 0, loops ? Number(loops) : 1, extend ? 1 : 0, debug ? 1 : 0, 4);
  const t0 = performance.now();
  const n = api.loadRom('/rom.bin', g.i);
  console.log(`${g.name} [${g.type}]: ${n} songs (${Math.round(performance.now() - t0)} ms)`);
  printMessages();
  return n;
}

if (cmd === 'games') {
  const filter = (rest[0] || '').toLowerCase();
  for (const g of games) if (g.name.toLowerCase().includes(filter)) console.log(`${g.name}  [${g.type}]`);
  console.log(`(${count} games in ini)`);
} else if (cmd === 'list') {
  const [rom, game] = rest;
  const n = loadRom(rom, game);
  for (let i = 0; i < n; i++) { const label = api.songLabel(i), name = api.songName(i), instr = api.songInstruments(i); console.log(`  ${String(i).padStart(3)}  [${String(instr).padStart(3)} instr]  ${label}${name && !label.includes(name) ? '  ' + name : ''}`); }
} else if (cmd === 'export') {
  const [rom, game, outDir] = rest;
  if (!outDir) { console.error('export needs <rom> "<game>" <outDir>'); process.exit(1); }
  const n = loadRom(rom, game);
  fs.mkdirSync(outDir, { recursive: true });
  const indices = songArg !== undefined ? [Number(songArg)] : [...Array(n).keys()];
  let files = 0, failed = 0;
  for (const i of indices) {
    const t0 = performance.now();
    const written = raw ? api.exportRaw(i, '/out') : api.exportMidi(i, '/out');
    const ms = Math.round(performance.now() - t0);
    const names = written ? M.FS.readdir('/out').filter((f) => !f.startsWith('.')) : [];
    for (const f of names) {
      fs.writeFileSync(path.join(outDir, f), M.FS.readFile(`/out/${f}`));
      const size = M.FS.stat(`/out/${f}`).size;
      console.log(`  ${String(i).padStart(3)}  ${f}  (${size} bytes, ${ms} ms)`);
    }
    if (!names.length) { failed++; console.log(`  ${String(i).padStart(3)}  (no output)`); }
    files += names.length;
    printMessages(`${i}: `);
  }
  console.log(`Wrote ${files} files to ${outDir}${failed ? `; ${failed} songs produced nothing` : ''}`);
} else {
  console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 11).join('\n'));
}
