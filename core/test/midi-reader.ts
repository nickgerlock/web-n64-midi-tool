import { ByteReader } from '../src/bytes.ts';

/** A MIDI event as the tests examine it. Each tick is from the start of the track. /slop */
export type ReadEvent =
  | { tick: number; kind: 'noteOn'; channel: number; key: number; velocity: number }
  | { tick: number; kind: 'noteOff'; channel: number; key: number }
  | { tick: number; kind: 'control'; channel: number; controller: number; value: number }
  | { tick: number; kind: 'program'; channel: number; program: number }
  | { tick: number; kind: 'pitchBend'; channel: number; value: number }
  | { tick: number; kind: 'keyPressure'; channel: number; key: number; value: number }
  | { tick: number; kind: 'channelPressure'; channel: number; value: number }
  | { tick: number; kind: 'meta'; type: number; data: number[] }
  | { tick: number; kind: 'sysex'; data: number[] };

export interface ReadMidi {
  format: number;
  ticksPerBeat: number;
  tracks: ReadEvent[][];
}

/** Reads a Standard MIDI File, for the tests only. It does not read all MIDI events: only the events that the writer makes. /slop */
export function readMidi(bytes: Uint8Array): ReadMidi {
  const reader = new ByteReader(bytes);
  const cursor = reader.cursor();
  const tag = () => String.fromCharCode(...cursor.slice(4));
  if (tag() !== 'MThd' || cursor.u32() !== 6) throw new Error('not a MIDI file');
  const format = cursor.u16();
  const trackCount = cursor.u16();
  const ticksPerBeat = cursor.u16();

  const tracks: ReadEvent[][] = [];
  for (let t = 0; t < trackCount; t++) {
    if (tag() !== 'MTrk') throw new Error('expected a track chunk');
    const end = cursor.u32() + cursor.offset;
    const events: ReadEvent[] = [];
    let tick = 0;
    let status = 0;
    const variableLength = () => {
      let value = 0;
      for (;;) {
        const byte = cursor.u8();
        value = (value << 7) | (byte & 0x7f);
        if (!(byte & 0x80)) return value;
      }
    };
    while (cursor.offset < end) {
      tick += variableLength();
      if (reader.u8(cursor.offset) & 0x80) status = cursor.u8();
      const channel = status & 0x0f;
      switch (status & 0xf0) {
        case 0x80:
          events.push({ tick, kind: 'noteOff', channel, key: cursor.u8() });
          cursor.skip(1);
          break;
        case 0x90: {
          const key = cursor.u8();
          const velocity = cursor.u8();
          events.push(velocity ? { tick, kind: 'noteOn', channel, key, velocity } : { tick, kind: 'noteOff', channel, key });
          break;
        }
        case 0xb0:
          events.push({ tick, kind: 'control', channel, controller: cursor.u8(), value: cursor.u8() });
          break;
        case 0xc0:
          events.push({ tick, kind: 'program', channel, program: cursor.u8() });
          break;
        case 0xa0:
          events.push({ tick, kind: 'keyPressure', channel, key: cursor.u8(), value: cursor.u8() });
          break;
        case 0xd0:
          events.push({ tick, kind: 'channelPressure', channel, value: cursor.u8() });
          break;
        case 0xe0: {
          const low = cursor.u8();
          events.push({ tick, kind: 'pitchBend', channel, value: low | (cursor.u8() << 7) });
          break;
        }
        case 0xf0: {
          if (status === 0xf0) {
            events.push({ tick, kind: 'sysex', data: [...cursor.slice(variableLength())] });
            break;
          }
          if (status !== 0xff) throw new Error(`unexpected status ${status}`);
          const type = cursor.u8();
          const length = variableLength();
          events.push({ tick, kind: 'meta', type, data: [...cursor.slice(length)] });
          break;
        }
        default:
          throw new Error(`unexpected status ${status}`);
      }
    }
    tracks.push(events);
  }
  return { format, ticksPerBeat, tracks };
}

/** The events of a track that are not meta events, and not the pitch bend range at the start. /slop */
export function musicEvents(events: ReadEvent[]): ReadEvent[] {
  return events.filter(
    (event) => event.kind !== 'meta' && !(event.kind === 'control' && [100, 101, 6, 38].includes(event.controller)),
  );
}
