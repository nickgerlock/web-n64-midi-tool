// ---------------------------------------------------------------------------
// ROM header
// ---------------------------------------------------------------------------
export function readHeader(bytes) {
  const order = bytes[0] === 0x80 ? 'z64' : bytes[0] === 0x37 ? 'v64' : bytes[0] === 0x40 ? 'n64' : 'unknown';
  // Normalize the first 0x40 bytes to big-endian to read the header.
  const h = bytes.slice(0, 0x40);
  if (order === 'v64') for (let i = 0; i < h.length; i += 2) [h[i], h[i + 1]] = [h[i + 1], h[i]];
  if (order === 'n64') for (let i = 0; i < h.length; i += 4) [h[i], h[i + 1], h[i + 2], h[i + 3]] = [h[i + 3], h[i + 2], h[i + 1], h[i]];
  const title = String.fromCharCode(...h.slice(0x20, 0x34)).replace(/\0/g, ' ').trim();
  const gameCode = String.fromCharCode(...h.slice(0x3b, 0x3f)).replace(/\0/g, '');
  const region = String.fromCharCode(h[0x3e]);
  const version = h[0x3f];
  return { order, title, gameCode, region, version };
}

const REGION_TAGS = { E: ['(U)', '(USA)'], N: ['(U)', '(USA)'], P: ['(E)', '(Europe)'], D: ['(G)', '(E)'], F: ['(F)', '(E)'], J: ['(J)', '(Japan)'], A: ['(A)'], U: ['(A)'] };

// Best guess at the ini entry from the ROM header. The ini has no checksums,
// so this is only a starting point. Header titles often run words together
// ("MARIOKART64", "BOMBERMAN64U"), so names are compared with spaces and
// punctuation removed, by their longest common substring.
const compact = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');

function longestCommonSubstring(a, b) {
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

export function guessGame(header, games) {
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
export function findSfxEntry(gameIndex, games) {
  const g = games[gameIndex];
  if (!g) return -1;
  return games.findIndex((x) => x.name === `${g.name} (Binary FX)`);
}
