import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderProgram, type ProgramRenderOptions } from '../src/render-program.ts';
import { eadFormat, findEadVersion, type EadParams } from '../src/sequence-formats/ead/ead.ts';
import type { NoteEvent, Sequence, Track } from '../src/song.ts';
import { expectSuccess } from './expect-success.ts';

// The test sequences put each script at a fixed address. /slop
const CHANNEL = 0x40;
const LAYER = 0x100;
const DATA = 0x1c0;
const SIZE = 0x200;

const u16 = (value: number) => [value >> 8, value & 0xff];

interface Scripts {
  sequence: number[];
  /** The scripts of channel 0, 1, …: each one at CHANNEL + 0x40 × its number. /slop */
  channels?: number[][];
  /** The scripts of layers: each one at LAYER + 0x20 × its number. /slop */
  layers?: number[][];
  /** Data at DATA, for example a table. /slop */
  data?: number[];
}

const channelAddress = (index: number) => CHANNEL + 0x40 * index;
const layerAddress = (index: number) => LAYER + 0x20 * index;

function bytes({ sequence, channels = [], layers = [], data = [] }: Scripts): Uint8Array {
  const result = new Uint8Array(SIZE).fill(0xff);
  const put = (at: number, part: number[], room: number) => {
    assert.ok(part.length <= room, `a test script at 0x${at.toString(16)} is too long`);
    result.set(part, at);
  };
  put(0, sequence, CHANNEL);
  channels.forEach((script, index) => put(channelAddress(index), script, 0x40));
  layers.forEach((script, index) => put(layerAddress(index), script, 0x20));
  put(DATA, data, SIZE - DATA);
  return result;
}

/** A sequence script that starts channel 0 at tempo 120, waits, and ends. /slop */
function oneChannel(wait = 0x60): number[] {
  return [0xd3, 0x80, 0xd7, ...u16(0x0001), 0x90, ...u16(channelAddress(0)), 0xdd, 120, 0xfd, wait, 0xff];
}

function render(scripts: Scripts, options: ProgramRenderOptions = {}, params: EadParams = {}) {
  const program = expectSuccess(eadFormat.load(bytes(scripts), params)).value;
  return renderProgram(program, options);
}

function rendered(scripts: Scripts, options: ProgramRenderOptions = {}, params: EadParams = {}): Sequence {
  return expectSuccess(render(scripts, options, params)).value.sequence;
}

const notes = (track: Track) =>
  track.events.filter((event): event is NoteEvent => event.type === 'note').map(({ tick, length, key, velocity }) => [tick, length, key, velocity]);

test('plays a large note: its delay, velocity and the part of the delay that it sounds', () => {
  const sequence = rendered({
    sequence: oneChannel(),
    channels: [[0xc4, 0xc1, 5, 0x90, ...u16(layerAddress(0)), 0xfd, 0x60, 0xff]],
    // Note 39 for 48 ticks, velocity 100. Duration 0x40: the note releases at 0x40/256 of the delay before its end. /slop
    layers: [[0x27, 48, 100, 0x40, 0xff]],
  });
  assert.equal(sequence.ticksPerBeat, 48);
  assert.deepEqual(sequence.tempo, [{ tick: 0, beatsPerMinute: 120 }]);
  assert.equal(sequence.tracks.length, 1);
  const [track] = sequence.tracks;
  assert.equal(track!.name, 'Channel 0, layer 0');
  assert.equal(track!.pitchBendRange, 12);
  assert.deepEqual(notes(track!), [[0, 36, 60, 100]]);
  assert.deepEqual(track!.events.find((event) => event.type === 'instrument'), { type: 'instrument', tick: 0, program: 5 });
});

test('plays short notes with the velocity, duration and delay that the layer set before', () => {
  const sequence = rendered({
    sequence: oneChannel(),
    channels: [[0xc1, 0, 0x90, ...u16(layerAddress(0)), 0xfd, 0x60, 0xff]],
    // Velocity 80 and duration 0 (the note sounds for its full delay). A note with a delay of 24, then a note with the /slop
    // same delay, then a note with the default delay (C3) of 12. /slop
    layers: [[0xc1, 80, 0xc9, 0, 0xc3, 12, 0x27, 24, 0xa9, 0x6b, 0xff]],
  });
  assert.deepEqual(notes(sequence.tracks[0]!), [
    [0, 24, 60, 80],
    [24, 24, 62, 80],
    [48, 12, 64, 80],
  ]);
});

test('plays the drums of the bank on a percussion track, at the key of the drum + 21', () => {
  const sequence = rendered({
    sequence: oneChannel(),
    channels: [[0xc4, 0xc1, 0x7f, 0x90, ...u16(layerAddress(0)), 0xfd, 0x60, 0xff]],
    layers: [[0x05, 12, 90, 0, 0xff]],
  });
  const [track] = sequence.tracks;
  assert.equal(track!.name, 'Channel 0, layer 0 (drums)');
  assert.equal(track!.percussion, true);
  assert.deepEqual(notes(track!), [[0, 12, 26, 90]]);
});

test('adds the sequence, channel and layer transpositions to instrument notes', () => {
  const sequence = rendered({
    sequence: [0xdf, 2, ...oneChannel()],
    channels: [[0xc4, 0xdb, 3, 0xc1, 0, 0x90, ...u16(layerAddress(0)), 0xfd, 0x60, 0xff]],
    layers: [[0xc2, 0xff, 0x27, 12, 90, 0, 0xff]],
  });
  assert.deepEqual(notes(sequence.tracks[0]!), [[0, 12, 64, 90]]);
});

test('keeps the settings of a channel when the sequence starts its script again', () => {
  // The second script of channel 0 does not set large notes, so its note uses the setting of the first script. /slop
  const sequence = rendered({
    sequence: [0xd7, ...u16(0x0001), 0x90, ...u16(channelAddress(0)), 0xfd, 24, 0x90, ...u16(channelAddress(1)), 0xfd, 48, 0xff],
    channels: [
      [0xc4, 0xc1, 0, 0xdf, 50, 0xfd, 24, 0xff],
      [0x90, ...u16(layerAddress(0)), 0xfd, 24, 0xff],
    ],
    layers: [[0x27, 12, 90, 0, 0xff]],
  });
  const [track] = sequence.tracks;
  assert.deepEqual(notes(track!), [[24, 12, 60, 90]]);
  assert.ok(track!.events.some((event) => event.type === 'control' && event.control === 'volume' && event.value === 50));
});

test('finds the loop of a sequence that jumps back to its start', () => {
  const result = expectSuccess(
    render({
      sequence: [0xd7, ...u16(0x0001), 0x90, ...u16(channelAddress(0)), 0xfd, 48, 0xfb, ...u16(0)],
      channels: [[0xc4, 0xc1, 0, 0x90, ...u16(layerAddress(0)), 0xfd, 48, 0xff]],
      layers: [[0x27, 48, 90, 0, 0xff]],
    }),
  );
  const { sequence } = result.value;
  assert.deepEqual(sequence.loop, { start: 0, end: 48 });
  assert.deepEqual(notes(sequence.tracks[0]!), [[0, 48, 60, 90]]);
  assert.deepEqual(result.value.inputsRead, []);
});

test('reads the variation input only where the sequence uses it, and branches on it', () => {
  // Get the variation; if it is 0 or more, start channel 0 at its second script. /slop
  const scripts: Scripts = {
    sequence: [0xd7, ...u16(0x0001), 0x80, 0xf5, ...u16(0x0e), 0x90, ...u16(channelAddress(0)), 0xfd, 48, 0xff, 0, 0x90, ...u16(channelAddress(1)), 0xfd, 48, 0xff],
    channels: [
      [0xc4, 0xc1, 0, 0x90, ...u16(layerAddress(0)), 0xfd, 48, 0xff],
      [0xc4, 0xc1, 0, 0x90, ...u16(layerAddress(1)), 0xfd, 48, 0xff],
    ],
    layers: [
      [0x20, 12, 90, 0, 0xff],
      [0x30, 12, 90, 0, 0xff],
    ],
  };
  const normal = expectSuccess(render(scripts)).value;
  assert.deepEqual(normal.inputsRead, ['variation']);
  assert.deepEqual(notes(normal.sequence.tracks[0]!), [[0, 12, 69, 90]]);
  const variation = rendered(scripts, { inputChanges: [{ tick: 0, input: 'variation', value: 1 }] });
  assert.deepEqual(notes(variation.tracks[0]!), [[0, 12, 53, 90]]);
});

test('gives the variation value of the input in later versions, and -1 if the game did not set it', () => {
  // Get the variation; if it is 0 or more, start channel 0 at its second script. /slop
  const scripts: Scripts = {
    sequence: [0xd7, ...u16(0x0001), 0x80, 0xf5, ...u16(0x0e), 0x90, ...u16(channelAddress(0)), 0xfd, 48, 0xff, 0, 0x90, ...u16(channelAddress(1)), 0xfd, 48, 0xff],
    channels: [
      [0xc4, 0xc1, 0, 0x90, ...u16(layerAddress(0)), 0xfd, 48, 0xff],
      [0xc4, 0xc1, 0, 0x90, ...u16(layerAddress(1)), 0xfd, 48, 0xff],
    ],
    layers: [
      [0x20, 12, 90, 0, 0xff],
      [0x30, 12, 90, 0, 0xff],
    ],
  };
  const params: EadParams = { version: 'marioKart64' };
  const program = expectSuccess(eadFormat.load(bytes(scripts), params)).value;
  assert.deepEqual(program.inputs.map(({ id, defaultValue, minimum, maximum }) => [id, defaultValue, minimum, maximum]), [['variation', -1, -128, 127]]);
  assert.deepEqual(notes(rendered(scripts, {}, params).tracks[0]!), [[0, 12, 53, 90]]);
  const set = rendered(scripts, { inputChanges: [{ tick: 0, input: 'variation', value: 5 }] }, params);
  assert.deepEqual(notes(set.tracks[0]!), [[0, 12, 69, 90]]);
});

test('gives legato notes when the layer connects its notes', () => {
  const sequence = rendered({
    sequence: oneChannel(),
    channels: [[0xc4, 0xc1, 0, 0x90, ...u16(layerAddress(0)), 0xfd, 0x60, 0xff]],
    // Legato on, then two notes with no release before their end (note1 sets the duration 0). /slop
    layers: [[0xc4, 0x67, 12, 90, 0x69, 12, 90, 0xff]],
  });
  const track = sequence.tracks[0]!;
  assert.deepEqual(notes(track), [
    [0, 12, 60, 90],
    [12, 12, 62, 90],
  ]);
  assert.deepEqual(
    track.events.filter((event) => event.type === 'note').map((event) => (event as NoteEvent).legato),
    [undefined, true],
  );
});

test('gives a glide for a note with portamento', () => {
  const sequence = rendered({
    sequence: oneChannel(),
    channels: [[0xc4, 0xc1, 0, 0x90, ...u16(layerAddress(0)), 0xfd, 0x60, 0xff]],
    // Mode 1 with bit 7: glide from note 34 to the note, in 0x80/256 of the delay of the note. /slop
    layers: [[0xc7, 0x81, 34, 0x80, 0x27, 48, 90, 0, 0x27, 48, 90, 0, 0xff]],
  });
  const [first, second] = sequence.tracks[0]!.events.filter((event): event is NoteEvent => event.type === 'note');
  assert.deepEqual(first!.glide, { fromKey: 55, length: 24 });
  // Mode 1 is for one note only. /slop
  assert.equal(second!.glide, undefined);
});

test('changes the pitch bend, volume and pan of the tracks of a channel', () => {
  const sequence = rendered({
    sequence: oneChannel(),
    channels: [[0xc4, 0xc1, 0, 0x90, ...u16(layerAddress(0)), 0xfd, 12, 0xd3, 127, 0xdf, 0x40, 0xdd, 0, 0xfd, 0x60, 0xff]],
    layers: [[0x27, 48, 90, 0, 0xff]],
  });
  const events = sequence.tracks[0]!.events;
  assert.deepEqual(
    events.filter((event) => event.tick === 12).map((event) => ('control' in event ? [event.control, event.value] : event.type === 'pitchBend' ? ['bend', event.amount] : [])),
    [['bend', 1], ['volume', 64], ['pan', 0]],
  );
});

test('gives the bank of the instrument, and changes it with "set bank"', () => {
  const sequence = rendered(
    {
      sequence: oneChannel(),
      channels: [[0xc4, 0xc1, 3, 0x90, ...u16(layerAddress(0)), 0xfd, 12, 0xc6, 1, 0xfd, 0x60, 0xff]],
      layers: [[0x27, 48, 90, 0, 0xff]],
    },
    {},
    { banks: [0x22, 0x10] },
  );
  const instruments = sequence.tracks[0]!.events.filter((event) => event.type === 'instrument');
  assert.deepEqual(instruments, [
    { type: 'instrument', tick: 0, program: 3, bank: 0x22 },
    { type: 'instrument', tick: 12, program: 3, bank: 0x10 },
  ]);
});

test('reads data that the sequence changed', () => {
  // The channel sets its value to 3 and writes value + 0x27 (0x2A) over the note command of the layer. /slop
  const sequence = rendered({
    sequence: oneChannel(),
    channels: [[0xc4, 0xc1, 0, 0xcc, 3, 0xc7, 0x27, ...u16(layerAddress(0)), 0x90, ...u16(layerAddress(0)), 0xfd, 0x60, 0xff]],
    layers: [[0x00, 12, 90, 0, 0xff]],
  });
  assert.deepEqual(notes(sequence.tracks[0]!), [[0, 12, 63, 90]]);
});

test('uses a table of the sequence for a dynamic layer start', () => {
  // The dynamic table has the address of layer 1 at index 1. /slop
  const sequence = rendered({
    sequence: oneChannel(),
    channels: [[0xc4, 0xc1, 0, 0xc2, ...u16(DATA), 0xcc, 1, 0xb0, 0xfd, 0x60, 0xff]],
    layers: [
      [0x20, 12, 90, 0, 0xff],
      [0x30, 12, 90, 0, 0xff],
    ],
    data: [...u16(layerAddress(0)), ...u16(layerAddress(1))],
  });
  assert.deepEqual(notes(sequence.tracks[0]!), [[0, 12, 69, 90]]);
});

test('waits for a short delay (6X) in the Mario Kart 64 command set, and does not wait in Super Mario 64', () => {
  const scripts = {
    sequence: oneChannel(),
    // A short delay of 6 ticks before the layer starts. /slop
    channels: [[0xc4, 0xc1, 0, 0x66, 0x90, ...u16(layerAddress(0)), 0xfd, 0x60, 0xff]],
    layers: [[0x27, 12, 100, 0, 0xff]],
  };
  assert.deepEqual(notes(rendered(scripts, {}, { version: 'marioKart64' }).tracks[0]!), [[6, 12, 60, 100]]);
  assert.deepEqual(notes(rendered(scripts, {}, { version: 'superMario64' }).tracks[0]!), [[0, 12, 60, 100]]);
});

test('jumps by an offset with the relative jump of the Mario Kart 64 command set', () => {
  const sequence = rendered(
    {
      sequence: oneChannel(),
      // F4 +2 jumps over the instrument 1 command (C1 1) to the instrument 2 command. /slop
      channels: [[0xc4, 0xf4, 2, 0xc1, 1, 0xc1, 2, 0x90, ...u16(layerAddress(0)), 0xfd, 0x60, 0xff]],
      layers: [[0x27, 12, 100, 0, 0xff]],
    },
    {},
    { version: 'marioKart64' },
  );
  assert.deepEqual(sequence.tracks[0]!.events.find((event) => event.type === 'instrument'), { type: 'instrument', tick: 0, program: 2 });
});

test('fades the volume over the time that DA sets, in the Mario Kart 64 command set', () => {
  // DA 0 sets a fade time of 120 audio updates. At tempo 120 (5760), one tick is 10770 / 5760 updates, so the time is /slop
  // 64 ticks. DB 0 then fades to volume 0. /slop
  const sequence = rendered(
    {
      sequence: [0xd3, 0x80, 0xd7, ...u16(0x0001), 0x90, ...u16(channelAddress(0)), 0xdd, 120, 0xfd, 1, 0xda, 0, ...u16(120), 0xdb, 0, 0xfd, 0x60, 0xff],
      channels: [[0xc4, 0xc1, 0, 0x90, ...u16(layerAddress(0)), 0xfd, 0x60, 0xff]],
      layers: [[0x27, 96, 100, 0, 0xff]],
    },
    {},
    { version: 'marioKart64' },
  );
  const volumes = sequence.tracks[0]!.events.filter((event) => event.type === 'control' && event.control === 'volume');
  assert.deepEqual(volumes, [
    { type: 'control', tick: 0, control: 'volume', value: 127 },
    { type: 'control', tick: 1, control: 'volume', value: 0, rampLength: 64 },
  ]);
});

test('starts another channel with 2X and adds the tempo change of DC, in the Star Fox 64 command set', () => {
  // Channel 0 starts channel 1 (21 address). DC +10 adds 10 BPM to the tempo of 120. /slop
  const sequence = rendered(
    {
      sequence: [0xd3, 0x80, 0xd7, ...u16(0x0003), 0x90, ...u16(channelAddress(0)), 0xdd, 120, 0xdc, 10, 0xfd, 0x60, 0xff],
      channels: [[0x21, ...u16(channelAddress(1)), 0xfd, 0x60, 0xff], [0xc4, 0xc1, 0, 0x90, ...u16(layerAddress(0)), 0xfd, 0x60, 0xff]],
      layers: [[0x27, 12, 100, 0, 0xff]],
    },
    {},
    { version: 'starFox64' },
  );
  assert.deepEqual(sequence.tempo, [{ tick: 0, beatsPerMinute: 130 }]);
  assert.equal(sequence.tracks[0]!.name, 'Channel 1, layer 0');
  assert.deepEqual(notes(sequence.tracks[0]!), [[0, 12, 60, 100]]);
});

test('reads the ports of the sequence in the Ocarina of Time command set, and gives -1 for a port that the game did not set', () => {
  // Read port 7 (87); if it is 0 or more, start channel 0 at its second script. 88 starts layer 0 of a channel. /slop
  const scripts: Scripts = {
    sequence: [0xd7, ...u16(0x0001), 0x87, 0xf5, ...u16(0x0e), 0x90, ...u16(channelAddress(0)), 0xfd, 48, 0xff, 0, 0x90, ...u16(channelAddress(1)), 0xfd, 48, 0xff],
    channels: [
      [0xc4, 0xc1, 0, 0x88, ...u16(layerAddress(0)), 0xfd, 48, 0xff],
      [0xc4, 0xc1, 0, 0x88, ...u16(layerAddress(1)), 0xfd, 48, 0xff],
    ],
    layers: [
      [0x20, 12, 90, 0, 0xff],
      [0x30, 12, 90, 0, 0xff],
    ],
  };
  const params: EadParams = { version: 'ocarinaOfTime' };
  const program = expectSuccess(eadFormat.load(bytes(scripts), params)).value;
  assert.deepEqual(
    program.inputs.map(({ id, defaultValue }) => [id, defaultValue]),
    [0, 1, 2, 3, 4, 5, 6, 7].map((port) => [`port${port}`, -1]),
  );
  assert.deepEqual(notes(rendered(scripts, {}, params).tracks[0]!), [[0, 12, 53, 90]]);
  const set = rendered(scripts, { inputChanges: [{ tick: 0, input: 'port7', value: 2 }] }, params);
  assert.deepEqual(notes(set.tracks[0]!), [[0, 12, 69, 90]]);
});

test('uses layer 0 for the layers 4 to 7 of a channel in the Ocarina of Time command set, and waits for a short delay (0X)', () => {
  // 8C starts "layer 4", which replaces layer 0. 06 is a channel delay of 6 ticks. /slop
  const result = expectSuccess(
    render(
      {
        sequence: oneChannel(),
        channels: [[0xc4, 0xc1, 0, 0x88, ...u16(layerAddress(0)), 0x06, 0x8c, ...u16(layerAddress(1)), 0xfd, 0x60, 0xff]],
        layers: [
          [0x27, 24, 100, 0, 0xff],
          [0x29, 12, 100, 0, 0xff],
        ],
      },
      {},
      { version: 'ocarinaOfTime' },
    ),
  );
  assert.equal(result.value.sequence.tracks.length, 1);
  assert.deepEqual(notes(result.value.sequence.tracks[0]!), [[0, 6, 60, 100], [6, 12, 62, 100]]);
  assert.equal(result.warnings.length, 1);
});

test('keeps the value of the sequence script in 8 bits in the Ocarina of Time command set', () => {
  // Port 4 is -1 (not set). -1 - 255 is 0 in 8 bits, so the branch (F3, if 0) skips the stop of channel 0 (40). /slop
  const sequence = rendered(
    {
      sequence: [0xd3, 0x80, 0xd7, ...u16(0x0001), 0x90, ...u16(channelAddress(0)), 0x84, 0xc8, 0xff, 0xf3, 0x01, 0x40, 0xfd, 0x60, 0xff],
      channels: [[0xc4, 0xc1, 0, 0x88, ...u16(layerAddress(0)), 0xfd, 0x60, 0xff]],
      layers: [[0x27, 12, 100, 0, 0xff]],
    },
    {},
    { version: 'ocarinaOfTime' },
  );
  assert.deepEqual(notes(sequence.tracks[0]!), [[0, 12, 60, 100]]);
});

test('mutes channels with C3, and does not wait for delays of 0, in the Majora\'s Mask command set', () => {
  // C3 reads the mask 0x0002 from the table at DATA (index 0): channel 1 is muted. /slop
  // Channel 0 waits for no time (00), then jumps with C5 to the address in its dynamic table (C2). /slop
  const sequence = rendered(
    {
      sequence: [0xd3, 0x80, 0xd7, ...u16(0x0003), 0xcc, 0, 0xc3, ...u16(DATA), 0x90, ...u16(channelAddress(0)), 0x91, ...u16(channelAddress(1)), 0xfd, 0x60, 0xff],
      channels: [
        [0xc4, 0xc1, 0, 0x00, 0xc2, ...u16(DATA + 2), 0xcc, 0, 0xc5, 0xff],
        [0xc4, 0xc1, 0, 0x88, ...u16(layerAddress(1)), 0xfd, 0x60, 0xff],
        [0x88, ...u16(layerAddress(0)), 0xfd, 0x60, 0xff],
      ],
      layers: [
        [0xc0, 0, 0x27, 12, 100, 0, 0xff],
        [0x29, 12, 100, 0, 0xff],
      ],
      data: [...u16(0x0002), ...u16(channelAddress(2))],
    },
    {},
    { version: 'majorasMask' },
  );
  assert.equal(sequence.tracks.length, 1);
  assert.equal(sequence.tracks[0]!.name, 'Channel 0, layer 0');
  assert.deepEqual(notes(sequence.tracks[0]!), [[0, 12, 60, 100]]);
});

test('finds the oldest version of the command set that knows all commands of the sequences', () => {
  const common = bytes({ sequence: oneChannel(), channels: [[0xc4, 0xc1, 0, 0x90, ...u16(layerAddress(0)), 0xfd, 0x60, 0xff]], layers: [[0x27, 12, 100, 0, 0xff]] });
  // E9 (note priority) is only in the Mario Kart 64 command set. /slop
  const later = bytes({ sequence: oneChannel(), channels: [[0xc4, 0xe9, 3, 0xc1, 0, 0x90, ...u16(layerAddress(0)), 0xfd, 0x60, 0xff]], layers: [[0x27, 12, 100, 0, 0xff]] });
  assert.deepEqual(findEadVersion([common]), { version: 'superMario64', unknownCommands: 0, errors: 0 });
  assert.deepEqual(findEadVersion([common, later]), { version: 'marioKart64', unknownCommands: 0, errors: 0 });
});

test('fails when a script jumps outside the sequence', () => {
  const result = render({ sequence: [0xfb, ...u16(0x1000)] });
  assert.equal(result.ok, false);
  assert.match(!result.ok ? result.error : '', /outside the sequence/);
});

test('fails when a script does not wait', () => {
  const result = render({ sequence: [0xfb, ...u16(0)] });
  assert.equal(result.ok, false);
  assert.match(!result.ok ? result.error : '', /does not wait/);
});

test('fails to load a sequence with no data', () => {
  assert.equal(eadFormat.load(new Uint8Array(0), {}).ok, false);
});
