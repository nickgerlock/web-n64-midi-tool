// Local files are referenced with "?v=dev"; `make site` replaces "dev" with a hash of
// the build, so a new deploy never mixes with files the browser cached from an old one.
import { makeZip } from './zip.js?v=dev';
import { readHeader, guessGame, matchChecksum, findSfxEntry } from './rom.js?v=dev';
import { describeFormat, visibleOptions } from './formats.js?v=dev';
import { formatDuration } from './midi.js?v=dev';

const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------------------
// Worker wrapper. If the WebAssembly module traps, the worker is replaced and
// the current ROM reloaded, so the page keeps working.
// ---------------------------------------------------------------------------
class Engine {
  constructor() {
    this.nextId = 1;
    this.pending = new Map();
    this.ready = this.start();
  }

  start() {
    this.worker = new Worker(new URL('./worker.js?v=dev', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e) => {
      const { id, ok, result, error, fatal } = e.data;
      const p = this.pending.get(id);
      if (!p) return;
      this.pending.delete(id);
      if (ok) p.resolve(result);
      else p.reject(Object.assign(new Error(error), { fatal }));
    };
    this.worker.onerror = (e) => {
      const err = Object.assign(new Error(e.message || 'Worker failed'), { fatal: true });
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
    };
    return this.call('init');
  }

  call(cmd, args, transfer = []) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, cmd, args }, transfer);
    });
  }

  async restart() {
    this.worker.terminate();
    for (const p of this.pending.values()) p.reject(new Error('restarted'));
    this.pending.clear();
    this.ready = this.start();
    return this.ready;
  }
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const state = {
  games: [],
  rom: null,       // { name, bytes, header }
  gameIndex: -1,   // the ROM's music entry
  matched: null,   // how gameIndex was chosen: 'known' | 'guessed' | 'manual'
  sfxIndex: -1,    // the ROM's "(Binary FX)" entry, if any
  songs: [],       // [{ source: 'music' | 'sfx', index, label, stats }]
                   // stats: undefined = not read yet, null = not MIDI / failed, else { ticks, seconds, instruments }
  busy: false,
};

const engine = new Engine();

// ---------------------------------------------------------------------------
// Messages panel
// ---------------------------------------------------------------------------
function log(text, kind = 'info') {
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue;
    const li = document.createElement('li');
    li.className = kind;
    li.textContent = line;
    $('log').append(li);
  }
  $('log').lastElementChild?.scrollIntoView({ block: 'nearest' });
}
$('clear-log').onclick = () => { $('log').textContent = ''; };

const hex = (i) => i.toString(16).toUpperCase().padStart(2, '0');
// 26 -> "26 (0x1A)": decimal, then the hex form used in exported file names.
const songNumber = (i) => `${i} (0x${hex(i)})`;

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------
for (let i = 1; i <= 24; i++) {
  const o = document.createElement('option');
  o.value = o.textContent = String(i);
  if (i === 4) o.selected = true;
  $('opt-pitchbend').append(o);
}

const currentType = () => state.games[state.gameIndex]?.type;

// Shows only the options the original shows for this format.
function renderOptions() {
  const type = currentType();
  const vis = type ? visibleOptions(type) : null;
  for (const el of document.querySelectorAll('#options-panel [data-opt]')) {
    const key = el.dataset.opt;
    el.hidden = key === 'sfx' ? state.sfxIndex < 0 : vis ? !vis[key] : key !== 'debugText';
  }
  $('opt-extend-label').textContent = type === 'PaperMario' ? 'Combine sub-segments' : 'Extend short tracks';
}

// Option values for a format; options the original hides for it use defaults.
function optionsFor(type) {
  const vis = visibleOptions(type);
  return {
    separateByInstrument: vis.separateByInstrument && $('opt-separate').checked,
    writeOutLoops: vis.writeOutLoops && $('opt-loops').checked,
    loopCount: Math.max(1, Number($('opt-loopcount').value) || 1),
    extendTracks: vis.extendTracks && $('opt-extend').checked,
    debugText: $('opt-debug').checked,
    pitchBend: vis.pitchBend ? Number($('opt-pitchbend').value) : 4,
  };
}

$('opt-sfx').onchange = () => updateSfxRows();

// ---------------------------------------------------------------------------
// ROM info
// ---------------------------------------------------------------------------
function renderRomInfo() {
  const rom = state.rom;
  $('rom-info').hidden = $('rom-file').hidden = !rom;
  if (!rom) return;

  const g = state.games[state.gameIndex];
  $('detected-name').textContent = g ? g.name : 'Not detected';
  $('detected-note').textContent = g
    ? { known: '(matched by ROM checksum)', guessed: '(guessed from ROM header)', manual: '(chosen manually)' }[state.matched]
    : '(choose the game below)';
  $('change-game').textContent = g ? 'Change…' : 'Choose…';

  if (g) {
    const f = describeFormat(g.type);
    $('format-desc').textContent = f.description
      + (f.unsupported ? ` Not supported in the web build (${f.unsupported}).` : '');
  } else {
    $('format-desc').textContent = '—';
  }

  const h = rom.header;
  const rows = [
    ['File', rom.name],
    ['Size', `${(rom.bytes.length / 1048576).toFixed(1)} MB`],
    ['Header title', h.title || '—'],
    ['Game code', `${h.gameCode || '—'}  (version ${h.version})`],
    ['Byte order', h.order === 'unknown' ? 'unknown (not a standard N64 header)' : `.${h.order}`],
  ];
  const dl = $('rom-file');
  dl.textContent = '';
  for (const [k, v] of rows) {
    const dt = document.createElement('dt'); dt.textContent = k;
    const dd = document.createElement('dd'); dd.textContent = v;
    dl.append(dt, dd);
  }
}

// ---------------------------------------------------------------------------
// Game picker (only to fix a wrong guess or when nothing was detected)
// ---------------------------------------------------------------------------
function renderGameList() {
  const terms = $('game-filter').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const list = $('game-list');
  list.textContent = '';
  const frag = document.createDocumentFragment();
  state.games.forEach((g, i) => {
    if (g.name.includes(' (Binary FX)')) return; // reached via "Show SFX sequences"
    const hay = `${g.name} ${g.type}`.toLowerCase();
    if (terms.length && !terms.every((t) => hay.includes(t)) && i !== state.gameIndex) return;
    const o = document.createElement('option');
    o.value = i;
    o.textContent = g.name;
    o.title = g.type;
    if (i === state.gameIndex) o.selected = true;
    frag.append(o);
  });
  list.append(frag);
  list.querySelector('option:checked')?.scrollIntoView({ block: 'nearest' });
}

function openPicker(open = true) {
  $('picker').hidden = !open;
  if (open) {
    if (!$('game-filter').value && state.rom?.header.title) $('game-filter').value = state.rom.header.title.split(/\s+/)[0];
    renderGameList();
    $('game-filter').focus();
  }
}

$('change-game').onclick = () => openPicker($('picker').hidden);
$('picker-cancel').onclick = () => openPicker(false);
$('game-filter').oninput = renderGameList;
$('game-list').onchange = () => {
  setGame(Number($('game-list').value), 'manual');
  openPicker(false);
};

function setGame(i, matched) {
  state.gameIndex = i;
  state.matched = matched;
  state.sfxIndex = findSfxEntry(i, state.games);
  renderOptions();
  loadSongs();
}

// ---------------------------------------------------------------------------
// ROM loading
// ---------------------------------------------------------------------------
async function openRom(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const header = readHeader(bytes);
  state.rom = { name: file.name, bytes, header };
  $('drop-text').innerHTML = '<b></b> — drag another ROM, or <u>select file</u>';
  $('drop-text').querySelector('b').textContent = file.name;
  $('game-filter').value = '';

  if (!state.games.length) state.games = (await engine.ready).games;
  const known = matchChecksum(header, state.games);
  const guess = known >= 0 ? known : guessGame(header, state.games);
  if (guess >= 0) {
    openPicker(false);
    setGame(guess, known >= 0 ? 'known' : 'guessed');
  } else {
    state.gameIndex = -1;
    state.sfxIndex = -1;
    state.songs = [];
    renderOptions();
    renderSongs();
    renderRomInfo();
    log('Could not detect the game from the ROM header; choose it from the list.', 'warn');
    openPicker(true);
  }
}

$('rom-input').onchange = (e) => { const f = e.target.files[0]; if (f) openRom(f); };

// Accept a dropped ROM anywhere on the page (otherwise the browser would
// navigate away to open the file).
const drop = $('drop');
document.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) drop.classList.remove('over'); });
document.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  const f = e.dataTransfer?.files[0];
  if (f && !state.busy) openRom(f);
});

const toRows = (songs, source) => songs.map((s, index) => ({ ...s, source, index }));

let loadToken = 0;
async function loadSongs({ quiet = false } = {}) {
  const token = ++loadToken;
  state.songs = [];
  renderSongs();
  renderRomInfo();
  if (!state.rom || state.gameIndex < 0) return false;
  const game = state.games[state.gameIndex];
  $('tracks-empty').textContent = 'Reading tracks…';
  try {
    await engine.ready;
    const res = await engine.call('loadRom', {
      bytes: state.rom.bytes.slice(), gameIndex: state.gameIndex, options: optionsFor(game.type),
    });
    if (token !== loadToken) return false;
    state.songs = toRows(res.songs, 'music');
    if (!quiet) {
      if (res.messages.trim()) log(res.messages, 'warn');
      log(`${game.name}: ${res.songs.length} tracks`);
    }
    if ($('opt-sfx').checked && state.sfxIndex >= 0) await addSfxRows(token, quiet);
    renderSongs();
    renderRomInfo();
    fillStats();
    return true;
  } catch (err) {
    if (token !== loadToken) return false;
    if (err.fatal) {
      log(`Reading tracks for "${game.name}" crashed the converter. Is this the right game for this ROM?`, 'error');
      await engine.restart();
    } else {
      log(`Error reading tracks: ${err.message}`, 'error');
    }
    renderSongs();
    $('tracks-empty').hidden = false;
    $('tracks-empty').textContent = 'Unable to read tracks from current ROM.';
    return false;
  }
}

async function addSfxRows(token, quiet) {
  const sfx = state.games[state.sfxIndex];
  const res = await engine.call('listSongs', { gameIndex: state.sfxIndex, options: optionsFor(sfx.type) });
  if (token !== loadToken) return;
  state.songs = state.songs.filter((s) => s.source !== 'sfx').concat(toRows(res.songs, 'sfx'));
  if (!quiet) log(`${sfx.name}: ${res.songs.length} SFX sequences`);
}

async function updateSfxRows() {
  if (state.busy || state.sfxIndex < 0 || !state.rom) return;
  if (!$('opt-sfx').checked) {
    state.songs = state.songs.filter((s) => s.source !== 'sfx');
  } else {
    try {
      await addSfxRows(loadToken, false);
    } catch (err) {
      log(`Reading SFX sequences failed: ${err.message}`, 'error');
      if (err.fatal) { await engine.restart(); await loadSongs({ quiet: true }); return; }
    }
  }
  renderSongs();
  fillStats();
}

// ---------------------------------------------------------------------------
// Songs table
// ---------------------------------------------------------------------------
function renderSongs() {
  const tbody = $('tracks').querySelector('tbody');
  tbody.textContent = '';
  const n = state.songs.length;
  const sfxCount = state.songs.filter((s) => s.source === 'sfx').length;
  $('track-count').textContent = n ? (sfxCount ? `${n - sfxCount} + ${sfxCount} SFX` : `${n}`) : '';
  $('tracks-empty').hidden = n > 0;
  $('tracks-empty').textContent = 'Load a ROM to list its songs.';
  $('export-all-midi').disabled = $('export-all-raw').disabled = !n || state.busy;
  const frag = document.createDocumentFragment();
  for (const s of state.songs) {
    const tr = document.createElement('tr');
    if (s.source === 'sfx') tr.className = 'sfx';
    // Labels look like "ADDR:SIZE[:EXTRA...]", followed by the ini's song name if it has one.
    const sp = s.label.indexOf(' ');
    const entry = sp >= 0 ? s.label.slice(0, sp) : s.label;

    const tdIdx = document.createElement('td');
    tdIdx.className = 'mono';
    tdIdx.textContent = songNumber(s.index);
    const tdEntry = document.createElement('td');
    tdEntry.className = 'mono dim';
    if (s.source === 'sfx') {
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = 'SFX';
      tdEntry.append(tag, ' ');
    }
    tdEntry.append(entry);
    const tdLength = document.createElement('td');
    tdLength.className = 'mono num';
    const tdInstr = document.createElement('td');
    tdInstr.className = 'mono num';
    s.cells = { length: tdLength, instruments: tdInstr };
    renderStats(s);

    const td = document.createElement('td');
    td.className = 'row-actions';
    const midi = document.createElement('button');
    midi.textContent = 'MIDI';
    midi.onclick = () => exportOne(s, 'midi');
    const raw = document.createElement('button');
    raw.textContent = 'Raw';
    raw.className = 'secondary';
    raw.onclick = () => exportOne(s, 'raw');
    midi.disabled = raw.disabled = state.busy;
    td.append(midi, raw);

    tr.append(tdIdx, tdEntry, tdLength, tdInstr, td);
    frag.append(tr);
  }
  tbody.append(frag);
}

function renderStats(s) {
  if (!s.cells) return;
  const { length, instruments } = s.cells;
  if (s.stats === undefined) {
    length.textContent = instruments.textContent = '…';
    length.title = instruments.title = 'Reading…';
  } else if (s.stats === null) {
    length.textContent = instruments.textContent = '—';
    length.title = instruments.title = 'No MIDI output for this entry';
  } else {
    length.textContent = formatDuration(s.stats.seconds);
    length.title = `${s.stats.ticks} ticks`;
    instruments.textContent = String(s.stats.instruments);
    instruments.title = '';
  }
}

// Fills the Length / Instruments columns in the background, one song at a
// time, after the table is shown. Starts over if the song list changes.
let statsRun = 0;
async function fillStats() {
  const run = ++statsRun;
  for (const s of state.songs) {
    if (s.stats !== undefined) continue;
    while (state.busy && run === statsRun) await new Promise((r) => setTimeout(r, 150)); // exports go first
    if (run !== statsRun) return;
    const gameIndex = s.source === 'sfx' ? state.sfxIndex : state.gameIndex;
    try {
      s.stats = await engine.call('songStats', { gameIndex, index: s.index });
    } catch (err) {
      s.stats = null;
      if (run !== statsRun) return;
      if (err.fatal) {
        log(`${rowLabel(s)}: reading its length crashed the converter; restarting it.`, 'warn');
        await engine.restart();
        await reloadRomQuietly();
      }
    }
    renderStats(s);
  }
}

// After a crash: load the ROM into the new worker without touching the table.
async function reloadRomQuietly() {
  const game = state.games[state.gameIndex];
  await engine.call('loadRom', { bytes: state.rom.bytes.slice(), gameIndex: state.gameIndex, options: optionsFor(game.type) });
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

function safeName(s) { return s.replace(/[\\/:*?"<>|]/g, '').trim(); }

const rowLabel = (s) => `${s.source === 'sfx' ? 'SFX ' : 'Song '}${songNumber(s.index)}`;

// Exports one row; on a crash, restarts the engine and reloads the ROM.
async function exportSong(s, kind, retried = false) {
  const gameIndex = s.source === 'sfx' ? state.sfxIndex : state.gameIndex;
  try {
    const res = await engine.call('exportSong', {
      gameIndex, index: s.index, kind, options: optionsFor(state.games[gameIndex].type),
    });
    if (res.messages.trim()) log(res.messages.trim().split('\n').map((m) => `${rowLabel(s)}: ${m}`).join('\n'), 'warn');
    return res.files;
  } catch (err) {
    // The worker was restarted under this request (a background read crashed): try again once.
    if (err.message === 'restarted' && !retried) {
      await engine.ready;
      await reloadRomQuietly();
      return exportSong(s, kind, true);
    }
    if (!err.fatal) { log(`${rowLabel(s)}: ${err.message}`, 'error'); return []; }
    log(`${rowLabel(s)} crashed the converter (${err.message}); restarting it.`, 'error');
    await engine.restart();
    await reloadRomQuietly();
    return [];
  }
}

async function exportOne(s, kind) {
  if (state.busy) return;
  setBusy(true);
  try {
    const files = await exportSong(s, kind);
    if (!files.length) { log(`${rowLabel(s)}: nothing was exported.`, 'warn'); return; }
    if (files.length === 1) download(new Blob([files[0].data]), files[0].name);
    else download(makeZip(files), `${files[0].name.replace(/\.[^.]*$/, '')}.zip`);
  } finally {
    setBusy(false);
  }
}

async function exportAll(kind) {
  if (state.busy || !state.songs.length) return;
  setBusy(true);
  const game = state.games[state.gameIndex];
  const rows = state.songs.slice();
  const all = [];
  let empty = 0;
  $('progress').hidden = false;
  try {
    for (let i = 0; i < rows.length; i++) {
      $('progress-bar').style.width = `${(i / rows.length) * 100}%`;
      $('progress-text').textContent = `Exporting ${i + 1} of ${rows.length}…`;
      const files = await exportSong(rows[i], kind);
      if (!files.length) empty++;
      for (const f of files) all.push(rows[i].source === 'sfx' ? { ...f, name: `SFX/${f.name}` } : f);
    }
    $('progress-bar').style.width = '100%';
    if (!all.length) { log('Nothing was exported.', 'warn'); return; }
    download(makeZip(all), `${safeName(game.name)}${kind === 'raw' ? ' (raw)' : ''}.zip`);
    log(`Exported ${all.length} files from ${rows.length} entries${empty ? ` (${empty} produced nothing)` : ''}.`);
  } finally {
    setTimeout(() => { $('progress').hidden = true; }, 800);
    setBusy(false);
  }
}

$('export-all-midi').onclick = () => exportAll('midi');
$('export-all-raw').onclick = () => exportAll('raw');

function setBusy(b) {
  state.busy = b;
  document.body.classList.toggle('busy', b);
  for (const btn of document.querySelectorAll('#songs button, #export-all-midi, #export-all-raw, #change-game')) btn.disabled = b;
  $('opt-sfx').disabled = b;
}

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------
renderOptions();
(async () => {
  try {
    const { games } = await engine.ready;
    state.games = games;
    log(`Ready: ${games.length} games in the database.`);
  } catch (err) {
    log(`Could not start the converter: ${err.message}`, 'error');
  }
})();
