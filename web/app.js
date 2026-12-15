import { makeZip } from './zip.js';
import { readHeader, guessGame } from './rom.js';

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
    this.worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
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
  gameIndex: -1,
  rom: null, // { name, bytes: Uint8Array, header }
  songs: [],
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

// ---------------------------------------------------------------------------
// Game list
// ---------------------------------------------------------------------------
function renderGameList() {
  const filter = $('game-filter').value.trim().toLowerCase();
  const terms = filter.split(/\s+/).filter(Boolean);
  const list = $('game-list');
  list.textContent = '';
  const frag = document.createDocumentFragment();
  state.games.forEach((g, i) => {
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

$('game-filter').oninput = renderGameList;
$('game-list').onchange = () => selectGame(Number($('game-list').value), false);

function selectGame(i, guessed) {
  state.gameIndex = i;
  renderGameList();
  const g = state.games[i];
  $('game-note').textContent = g
    ? `${guessed ? 'Guessed from the ROM header — check it. ' : ''}Format: ${g.type}`
    : '';
  $('opt-extend-label').textContent = g?.type === 'PaperMario' ? 'Combine sub-segments' : 'Extend short tracks';
  loadSongs();
}

// ---------------------------------------------------------------------------
// ROM loading
// ---------------------------------------------------------------------------
async function openRom(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const header = readHeader(bytes);
  state.rom = { name: file.name, bytes, header };
  const info = $('rom-info');
  info.hidden = false;
  info.innerHTML = '';
  const rows = [
    ['File', file.name],
    ['Size', `${(bytes.length / 1048576).toFixed(1)} MB`],
    ['Header title', header.title || '—'],
    ['Game code', `${header.gameCode || '—'}  (version ${header.version})`],
    ['Byte order', header.order === 'unknown' ? 'unknown (not a standard N64 header)' : `.${header.order}`],
  ];
  for (const [k, v] of rows) {
    const dt = document.createElement('dt'); dt.textContent = k;
    const dd = document.createElement('dd'); dd.textContent = v;
    info.append(dt, dd);
  }
  $('drop-text').innerHTML = `<b></b> — drop another or <u>choose a file</u>`;
  $('drop-text').querySelector('b').textContent = file.name;

  const guess = guessGame(header, state.games);
  if (guess >= 0) {
    $('game-filter').value = '';
    selectGame(guess, true);
  } else {
    if (header.title) { $('game-filter').value = header.title.split(/\s+/)[0]; renderGameList(); }
    $('game-note').textContent = 'Could not guess the game from the header; choose it from the list.';
    loadSongs();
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

function options() {
  return {
    separateByInstrument: $('opt-separate').checked,
    writeOutLoops: $('opt-loops').checked,
    loopCount: Math.max(1, Number($('opt-loopcount').value) || 1),
    extendTracks: $('opt-extend').checked,
    debugText: $('opt-debug').checked,
    pitchBend: Number($('opt-pitchbend').value) || 4,
  };
}

let loadToken = 0;
async function loadSongs({ quiet = false } = {}) {
  const token = ++loadToken;
  state.songs = [];
  renderSongs();
  if (!state.rom || state.gameIndex < 0) return false;
  const game = state.games[state.gameIndex];
  $('songs-empty').textContent = 'Reading songs…';
  try {
    await engine.ready;
    const res = await engine.call('loadRom', { bytes: state.rom.bytes.slice(), gameIndex: state.gameIndex, options: options() });
    if (token !== loadToken) return false;
    state.songs = res.songs;
    if (!quiet) {
      if (res.messages.trim()) log(res.messages, 'warn');
      log(`${game.name}: ${res.songs.length} songs`);
    }
    renderSongs();
    return true;
  } catch (err) {
    if (token !== loadToken) return false;
    if (err.fatal) {
      log(`Reading songs for "${game.name}" crashed the converter. Is this the right game for this ROM?`, 'error');
      await engine.restart();
    } else {
      log(`Error reading songs: ${err.message}`, 'error');
    }
    $('songs-empty').textContent = 'No songs could be read with this game selected.';
    return false;
  }
}

// ---------------------------------------------------------------------------
// Songs table
// ---------------------------------------------------------------------------
function renderSongs() {
  const tbody = $('songs').querySelector('tbody');
  tbody.textContent = '';
  const n = state.songs.length;
  $('song-count').textContent = n ? `${n}` : '';
  $('songs-empty').hidden = n > 0;
  $('songs-empty').textContent = 'Load a ROM and choose its game to list songs.';
  $('export-all-midi').disabled = $('export-all-raw').disabled = !n || state.busy;
  const frag = document.createDocumentFragment();
  state.songs.forEach((s, i) => {
    const tr = document.createElement('tr');
    // Labels look like "ADDR:SIZE[:EXTRA...]" optionally followed by " name".
    const sp = s.label.indexOf(' ');
    const entry = sp >= 0 ? s.label.slice(0, sp) : s.label;
    const name = s.name || (sp >= 0 ? s.label.slice(sp + 1) : '');
    const cells = [i.toString(16).toUpperCase().padStart(2, '0'), entry, name];
    cells.forEach((text, c) => {
      const td = document.createElement('td');
      td.textContent = text;
      if (c === 1) td.className = 'mono';
      if (c === 0) td.className = 'mono dim';
      tr.append(td);
    });
    const td = document.createElement('td');
    td.className = 'row-actions';
    const midi = document.createElement('button');
    midi.textContent = 'MIDI';
    midi.onclick = () => exportOne(i, 'midi');
    const raw = document.createElement('button');
    raw.textContent = 'Raw';
    raw.className = 'secondary';
    raw.onclick = () => exportOne(i, 'raw');
    midi.disabled = raw.disabled = state.busy;
    td.append(midi, raw);
    tr.append(td);
    frag.append(tr);
  });
  tbody.append(frag);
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

// Exports one song; on a crash, restarts the engine and reloads the ROM.
async function exportSong(i, kind) {
  try {
    const res = await engine.call('exportSong', { index: i, kind, options: options() });
    if (res.messages.trim()) log(res.messages.trim().split('\n').map((m) => `Song ${hex(i)}: ${m}`).join('\n'), 'warn');
    return res.files;
  } catch (err) {
    if (!err.fatal) { log(`Song ${hex(i)}: ${err.message}`, 'error'); return []; }
    log(`Song ${hex(i)} crashed the converter (${err.message}); restarting it.`, 'error');
    await engine.restart();
    await loadSongs({ quiet: true });
    return [];
  }
}

const hex = (i) => i.toString(16).toUpperCase().padStart(2, '0');

async function exportOne(i, kind) {
  if (state.busy) return;
  setBusy(true);
  try {
    const files = await exportSong(i, kind);
    if (!files.length) { log(`Song ${hex(i)}: nothing was exported.`, 'warn'); return; }
    if (files.length === 1) download(new Blob([files[0].data]), files[0].name);
    else {
      const base = files[0].name.replace(/\.[^.]*$/, '');
      download(makeZip(files), `${base}.zip`);
    }
  } finally {
    setBusy(false);
  }
}

async function exportAll(kind) {
  if (state.busy || !state.songs.length) return;
  setBusy(true);
  const game = state.games[state.gameIndex];
  const total = state.songs.length;
  const all = [];
  let empty = 0;
  $('progress').hidden = false;
  try {
    for (let i = 0; i < total; i++) {
      $('progress-bar').style.width = `${(i / total) * 100}%`;
      $('progress-text').textContent = `Exporting song ${i + 1} of ${total}…`;
      const files = await exportSong(i, kind);
      if (!files.length) empty++;
      all.push(...files);
    }
    $('progress-bar').style.width = '100%';
    if (!all.length) { log('Nothing was exported.', 'warn'); return; }
    download(makeZip(all), `${safeName(game.name)}${kind === 'raw' ? ' (raw)' : ''}.zip`);
    log(`Exported ${all.length} files from ${total} songs${empty ? ` (${empty} produced nothing)` : ''}.`);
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
  for (const btn of document.querySelectorAll('#songs button, #export-all-midi, #export-all-raw')) btn.disabled = b;
  $('game-list').disabled = $('game-filter').disabled = b;
}

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------
(async () => {
  try {
    const { games } = await engine.ready;
    state.games = games;
    $('game-filter').disabled = $('game-list').disabled = false;
    renderGameList();
    log(`Ready: ${games.length} games in the database.`);
  } catch (err) {
    log(`Could not start the converter: ${err.message}`, 'error');
  }
})();
