import type { GameEntry } from './protocol.ts';

export type ByteOrder = 'z64' | 'v64' | 'n64' | 'unknown';

export interface RomHeader {
  order: ByteOrder;
  title: string;
  gameCode: string;
  /** The region letter of the game code, e.g. "E" for USA. */
  region: string;
  version: number;
  /** The header's two CRCs, as 8 uppercase hex digits: they identify the exact ROM release. */
  crc1: string;
  crc2: string;
}

// ---------------------------------------------------------------------------
// ROM header
// ---------------------------------------------------------------------------
export function readHeader(bytes: Uint8Array): RomHeader {
  const order: ByteOrder = bytes[0] === 0x80 ? 'z64' : bytes[0] === 0x37 ? 'v64' : bytes[0] === 0x40 ? 'n64' : 'unknown';
  // Normalize the first 0x40 bytes to big-endian to read the header.
  const h = bytes.slice(0, 0x40);
  if (order === 'v64') for (let i = 0; i < h.length; i += 2) [h[i], h[i + 1]] = [h[i + 1], h[i]];
  if (order === 'n64') for (let i = 0; i < h.length; i += 4) [h[i], h[i + 1], h[i + 2], h[i + 3]] = [h[i + 3], h[i + 2], h[i + 1], h[i]];
  const title = String.fromCharCode(...h.slice(0x20, 0x34)).replace(/\0/g, ' ').trim();
  const gameCode = String.fromCharCode(...h.slice(0x3b, 0x3f)).replace(/\0/g, '');
  const region = String.fromCharCode(h[0x3e]);
  const version = h[0x3f];
  const hex32 = (o: number) => [...h.slice(o, o + 4)].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  const crc1 = hex32(0x10), crc2 = hex32(0x14); // identify the exact ROM release
  return { order, title, gameCode, region, version, crc1, crc2 };
}

const REGION_TAGS: Record<string, string[]> = { E: ['(U)', '(USA)'], N: ['(U)', '(USA)'], P: ['(E)', '(Europe)'], D: ['(G)', '(E)'], F: ['(F)', '(E)'], J: ['(J)', '(Japan)'], A: ['(A)'], U: ['(A)'] };

// Best guess at the ini entry from the ROM header. The ini has no checksums,
// so this is only a starting point. Header titles often run words together
// ("MARIOKART64", "BOMBERMAN64U"), so names are compared with spaces and
// punctuation removed, by their longest common substring.
const compact = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');

function longestCommonSubstring(a: string, b: string): number {
  let best = 0;
  let prev = new Uint16Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Uint16Array(b.length + 1);
    for (let j = 1; j <= b.length; j++) {
      if (a[i - 1] === b[j - 1]) {
        cur[j] = prev[j - 1] + 1;
        if (cur[j] > best) best = cur[j];
      }
    }
    prev = cur;
  }
  return best;
}

// Checksum1 / Checksum2 lines of each ini entry ("{Checksum1:A4BF9306}"):
// the ROM header's two CRCs. Returns a Map from entry name to "CRC1:CRC2".
// Names are read as the original reader reads them: up to the first "]".
export function readChecksums(iniText: string): Map<string, string> {
  const out = new Map<string, string>();
  let name: string | null = null, c1: string | null = null, c2: string | null = null;
  const flush = () => { if (name && c1 && c2 && !out.has(name)) out.set(name, `${c1}:${c2}`); };
  for (const line of iniText.split(/\r?\n/)) {
    if (line.startsWith('[')) {
      flush();
      const end = line.indexOf(']');
      name = (end > 0 ? line.slice(1, end) : line.slice(1)).trim();
      c1 = c2 = null;
      continue;
    }
    const m = /^\{Checksum([12]):([0-9A-Fa-f]{8})\}/.exec(line);
    if (m && m[1] === '1') c1 = m[2].toUpperCase();
    else if (m) c2 = m[2].toUpperCase();
  }
  flush();
  return out;
}

// The ini entry whose checksums match the ROM header, or -1. A "(Binary FX)"
// entry leads to its music entry when there is one.
export function matchChecksum(header: RomHeader, games: GameEntry[]): number {
  const key = `${header.crc1}:${header.crc2}`;
  const hits: number[] = [];
  games.forEach((g, i) => { if (g.checksum === key) hits.push(i); });
  const music = hits.find((i) => !games[i].name.includes(' (Binary FX)'));
  if (music !== undefined) return music;
  for (const i of hits) {
    const base = games.findIndex((g) => g.name === games[i].name.replace(' (Binary FX)', ''));
    if (base >= 0) return base;
  }
  return hits.length ? hits[0] : -1;
}

export function guessGame(header: RomHeader, games: GameEntry[]): number {
  const title = compact(header.title);
  if (title.length < 3) return -1;
  const regionTags = REGION_TAGS[header.region] || [];
  let best = -1, bestScore = -Infinity;
  games.forEach((g, i) => {
    if (g.name.includes(' (Binary FX)')) return; // SFX entries are found from the music entry
    const core = compact(g.name.replace(/\([^)]*\)|\[[^\]]*\]/g, ''));
    if (!core) return;
    const common = longestCommonSubstring(title, core);
    const coverage = common / title.length;
    if (coverage < 0.6 || common < 4) return;
    let score = coverage * 10 - (1 - common / core.length) * 2;
    if (regionTags.some((t) => g.name.includes(t))) score += 4;
    if (g.name.includes(`(V1.${header.version})`)) score += 1;
    if (/lodgenet|beta|proto|demo|debug|decompressed|kiosk|ects|\((gc|vc)\)/i.test(g.name)) score -= 3;
    if (score > bestScore) { bestScore = score; best = i; }
  });
  return best;
}

// The ROM's sound-effect entry, if the ini has one: "<name> (Binary FX)".
export function findSfxEntry(gameIndex: number, games: GameEntry[]): number {
  const g = games[gameIndex];
  if (!g) return -1;
  return games.findIndex((x) => x.name === `${g.name} (Binary FX)`);
}
