// Reads an exported MIDI file for the song table: its length, and how many
// distinct instruments actually play notes.

import type { SongStats } from './protocol.ts';

// Returns null if the data isn't a MIDI file.
export function midiStats(bytes: Uint8Array): SongStats | null {
  const d = bytes;
  const u32 = (p: number) => ((d[p] << 24) | (d[p + 1] << 16) | (d[p + 2] << 8) | d[p + 3]) >>> 0;
  const u16 = (p: number) => (d[p] << 8) | d[p + 1];
  if (d.length < 14 || String.fromCharCode(d[0], d[1], d[2], d[3]) !== 'MThd') return null;
  const headerLen = u32(4);
  const trackCount = u16(10);
  const division = u16(12);
  if (division & 0x8000) return null; // SMPTE timing; not produced by the converters

  const tempos: [tick: number, usPerQuarter: number][] = [];
  const used = new Set<string>(); // "bank:program" of instruments that play notes
  let endTick = 0;
  let p = 8 + headerLen;

  for (let t = 0; t < trackCount && p + 8 <= d.length; t++) {
    // Some converters write fewer tracks than the header claims (e.g. Banjo-Tooie).
    if (String.fromCharCode(d[p], d[p + 1], d[p + 2], d[p + 3]) !== 'MTrk') break;
    const end = Math.min(p + 8 + u32(p + 4), d.length);
    let i = p + 8;
    p = end;

    let tick = 0;
    let status = 0;
    const program = new Array<number>(16).fill(0);
    const bank = new Array<number>(16).fill(0);
    const vlq = () => {
      let v = 0;
      for (let k = 0; k < 4 && i < end; k++) {
        const b = d[i++];
        v = (v << 7) | (b & 0x7f);
        if (!(b & 0x80)) break;
      }
      return v;
    };

    while (i < end) {
      tick += vlq();
      if (i >= end) break;
      const b = d[i];
      if (b === 0xff) {
        const type = d[i + 1];
        i += 2;
        const len = vlq();
        if (type === 0x51 && len === 3) tempos.push([tick, (d[i] << 16) | (d[i + 1] << 8) | d[i + 2]]);
        i += len;
        if (type === 0x2f) break; // end of track
        continue;
      }
      if (b === 0xf0 || b === 0xf7) {
        i++;
        i += vlq();
        continue;
      }
      if (b & 0x80) { status = b; i++; } else if (!status) break; // not valid MIDI here
      const kind = status & 0xf0;
      const ch = status & 0x0f;
      if (kind === 0xc0) { program[ch] = d[i]; i += 1; continue; }
      if (kind === 0xd0) { i += 1; continue; }
      const a = d[i], v = d[i + 1];
      i += 2;
      if (kind === 0xb0 && a === 0) bank[ch] = (v << 7) | (bank[ch] & 0x7f);
      else if (kind === 0xb0 && a === 32) bank[ch] = (bank[ch] & ~0x7f) | v;
      else if (kind === 0x90 && v > 0) used.add(`${bank[ch]}:${program[ch]}`);
    }
    if (tick > endTick) endTick = tick;
  }

  // Ticks to seconds through the tempo map (default 120 BPM).
  tempos.sort((x, y) => x[0] - y[0]);
  let seconds = 0, lastTick = 0, uspq = 500000;
  for (const [tk, tempo] of tempos) {
    if (tk >= endTick) break;
    seconds += ((tk - lastTick) / division) * (uspq / 1e6);
    lastTick = tk;
    uspq = tempo;
  }
  seconds += ((endTick - lastTick) / division) * (uspq / 1e6);

  return { ticks: endTick, seconds, instruments: used.size };
}

// 81.4 -> "1m21s", 45 -> "45s"
export function formatDuration(seconds: number): string {
  const s = Math.round(seconds);
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
}
