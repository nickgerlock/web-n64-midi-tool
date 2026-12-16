#!/usr/bin/env node
// Tests the page's non-DOM code in Node: web/worker.js (with stand-ins for the
// worker's `self` and `fetch`), web/rom.js (header + game guess) and web/zip.js.
//
//   ROM_DIR=... node tools/test-web.mjs

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const web = path.join(root, 'web');
const romDir = process.env.ROM_DIR;
if (!romDir) { console.error('Set ROM_DIR'); process.exit(1); }

// --- worker stand-in ---
const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => {
  if (typeof url === 'string' && !/^[a-z]+:/.test(url)) {
    const data = fs.readFileSync(path.join(web, url.split('?')[0]));
    return new Response(data);
  }
  return realFetch(url);
};
const replies = new Map();
globalThis.self = { postMessage: (msg) => { replies.get(msg.id)?.(msg); replies.delete(msg.id); } };
await import(pathToFileURL(path.join(web, 'worker.js')).href);
let nextId = 1;
function call(cmd, args) {
  const id = nextId++;
  return new Promise((resolve) => {
    replies.set(id, resolve);
    self.onmessage({ data: { id, cmd, args } });
  });
}

const { readHeader, guessGame, matchChecksum, findSfxEntry } = await import(pathToFileURL(path.join(web, 'rom.js')).href);
const { describeFormat, visibleOptions } = await import(pathToFileURL(path.join(web, 'formats.js')).href);
const { makeZip } = await import(pathToFileURL(path.join(web, 'zip.js')).href);

let failures = 0;
const check = (cond, msg) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}`); if (!cond) failures++; };

const init = await call('init');
check(init.ok && init.result.games.length > 1000, `init: ${init.result?.games.length} games`);
const games = init.result.games;

// --- game guess for every test ROM ---
const list = fs.readFileSync(path.join(root, 'tools/testroms.txt'), 'utf8')
  .split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split('|'));
let guessedRight = 0, knownRight = 0;
for (const [rom, expected] of list) {
  const bytes = new Uint8Array(fs.readFileSync(path.join(romDir, rom)).subarray(0, 0x40));
  const h = readHeader(bytes);
  const k = matchChecksum(h, games);
  if (k >= 0 && games[k].name === expected) knownRight++;
  const g = guessGame(h, games); // the fuzzy fallback, tested on its own
  const got = g >= 0 ? games[g].name : '(none)';
  const right = got === expected;
  if (right) guessedRight++;
  console.log(`  ${right ? '=' : 'x'} ${h.order} "${h.title}" ${h.region}v${h.version} -> ${got}${right ? '' : `   (want ${expected})`}`);
}
console.log(`fuzzy guess (fallback): ${guessedRight}/${list.length} exact`);
check(knownRight === list.length, `checksum match: ${knownRight}/${list.length} test ROMs matched exactly`);

// --- load + export through the worker ---
async function loadAndExport(rom, game, songs, kind = 'midi') {
  const bytes = new Uint8Array(fs.readFileSync(path.join(romDir, rom)));
  const gameIndex = games.findIndex((g) => g.name === game);
  const r = await call('loadRom', { bytes, gameIndex, options: {} });
  check(r.ok && r.result.songs.length > 0, `${game}: ${r.result?.songs.length} songs`);
  const files = [];
  for (const i of songs) {
    const e = await call('exportSong', { gameIndex, index: i, kind, options: {} });
    check(e.ok && e.result.files.length > 0, `  ${kind} song ${i}: ${e.result?.files.map((f) => `${f.name} (${f.data.length})`).join(', ')}`);
    files.push(...(e.result?.files || []));
  }
  return files;
}

const ge = await loadAndExport('GoldenEye 007 (USA).z64', 'GoldenEye 007 (U)', [0, 1, 2]);
check(ge.every((f) => String.fromCharCode(...f.data.subarray(0, 4)) === 'MThd'), 'GoldenEye files are MIDI');
const raw = await loadAndExport('Super Mario 64 (USA).z64', 'Super Mario 64 (U)', [3], 'raw');
await loadAndExport('Banjo-Kazooie (USA) (Rev A).n64', 'Banjo-Kazooie (U) (V1.1)', [0]);

// SFX: list the "(Binary FX)" entry next to the music, export from both.
{
  const music = games.findIndex((g) => g.name === 'Mario Golf (U)');
  const sfx = findSfxEntry(music, games);
  check(sfx >= 0 && games[sfx].name === 'Mario Golf (U) (Binary FX)', `SFX entry: ${games[sfx]?.name}`);
  const bytes = new Uint8Array(fs.readFileSync(path.join(romDir, 'Mario Golf (USA).z64')));
  const r = await call('loadRom', { bytes, gameIndex: music, options: {} });
  const l = await call('listSongs', { gameIndex: sfx, options: {} });
  check(r.ok && l.ok && l.result.songs.length > 0, `Mario Golf: ${r.result?.songs.length} music + ${l.result?.songs.length} SFX`);
  const a = await call('exportSong', { gameIndex: music, index: 0, kind: 'midi', options: {} });
  const b = await call('exportSong', { gameIndex: sfx, index: 0, kind: 'midi', options: {} });
  check(a.ok && b.ok && a.result.files.length && b.result.files.length,
    `switching entries: ${a.result?.files[0]?.name} / ${b.result?.files[0]?.name}`);
}

// Every format type in the database has a description; option rules match the original.
{
  const missing = [...new Set(games.map((g) => g.type))].filter((t) => !describeFormat(t).description);
  check(missing.length === 0, `format descriptions for all ${new Set(games.map((g) => g.type)).size} types${missing.length ? `; missing: ${missing}` : ''}`);
  const v = (t) => Object.entries(visibleOptions(t)).filter(([, on]) => on).map(([k]) => k).join(',');
  check(v('BanjoKazooie') === 'extendTracks,pitchBend,debugText', `BanjoKazooie options: ${v('BanjoKazooie')}`);
  check(v('Sng') === 'separateByInstrument,debugText', `Sng options: ${v('Sng')}`);
  check(v('Konami') === 'separateByInstrument,writeOutLoops,extendTracks,debugText', `Konami options: ${v('Konami')}`);
  check(v('GoldenEye') === 'extendTracks,debugText', `GoldenEye options: ${v('GoldenEye')}`);
}

// Length / instruments for every song of every test ROM.
{
  let total = 0, none = 0, slow = 0;
  for (const line of fs.readFileSync(path.join(root, 'tools/testroms.txt'), 'utf8').split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue;
    const [file, game] = line.split('|');
    const gameIndex = games.findIndex((g) => g.name === game);
    const bytes = new Uint8Array(fs.readFileSync(path.join(romDir, file)));
    const r = await call('loadRom', { bytes, gameIndex, options: {} });
    const t0 = Date.now();
    const stats = [];
    for (let i = 0; i < r.result.songs.length; i++) {
      const e = await call('songStats', { gameIndex, index: i });
      if (!e.ok) { stats.push(`ERR ${e.error}`); none++; continue; }
      if (!e.result) none++;
      stats.push(e.result);
    }
    const ms = Date.now() - t0;
    total += stats.length;
    const ok = stats.filter((x) => x && typeof x === 'object');
    const instr = ok.map((x) => x.instruments);
    const secs = ok.map((x) => x.seconds);
    console.log(`  ${game.padEnd(48)} ${String(stats.length).padStart(3)} songs ${String(ms).padStart(5)} ms  instr ${Math.min(...instr)}-${Math.max(...instr)}  length ${Math.round(Math.min(...secs))}-${Math.round(Math.max(...secs))}s  no-stats ${stats.length - ok.length}`);
    if (ms > 5000) slow++;
  }
  check(slow === 0, `stats for ${total} songs (${none} without)`);
}

// Wrong game for the ROM must fail cleanly or report fatal, not hang.
{
  const bytes = new Uint8Array(fs.readFileSync(path.join(romDir, 'Mario Golf (USA).z64')));
  const r = await call('loadRom', { bytes, gameIndex: games.findIndex((g) => g.name === 'GoldenEye 007 (U)'), options: {} });
  check(r.ok || r.fatal, `wrong game: ${r.ok ? `${r.result.songs.length} songs` : `fatal (${r.error})`}`);
}

// --- zip ---
const zipPath = path.join(process.env.TMPDIR || '/tmp', `test-web-${process.pid}.zip`);
const blob = makeZip([...ge, ...raw, { name: ge[0].name, data: ge[0].data }]);
fs.writeFileSync(zipPath, Buffer.from(await blob.arrayBuffer()));
try {
  const out = execFileSync('unzip', ['-t', zipPath], { encoding: 'utf8' });
  check(/No errors detected/.test(out), `zip: ${out.trim().split('\n').pop()}`);
  console.log(execFileSync('unzip', ['-l', zipPath], { encoding: 'utf8' }).split('\n').slice(3, -3).join('\n'));
} finally {
  fs.rmSync(zipPath, { force: true });
}

console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
