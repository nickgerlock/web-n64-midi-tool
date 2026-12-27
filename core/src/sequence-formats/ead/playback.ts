import type { FormatSpecificEvent, Glide } from '../../song.ts';
import type {
  PlaybackEvent,
  PlaybackTick,
  PlaybackTrackEvent,
  SequenceEnvironment,
  SequencePlayback,
} from '../sequence-program.ts';
import type { Commands, EadCommandSet } from './command-set.ts';
import type { EadParams } from './ead.ts';

/**
 * The state of an EAD sequence while it plays: the sequence script, its channels and their layers. /slop
 * The commands are in the command sets (command-set.ts). This file has the parts that all versions share. /slop
 */

export const EAD_TICKS_PER_BEAT = 48;

/** The MIDI key of EAD note 0. N64MidiTool and the soundbank tool of the same project use this offset. /slop */
export const EAD_KEY_OFFSET = 21;

/** The pitch bend range of each track, in semitones. The EAD pitch bend command goes up to one octave. /slop */
export const EAD_PITCH_BEND_RANGE = 12;

export const VARIATION_INPUT = 'variation';

/** The number of ports of a sequence (Ocarina of Time and later). /slop */
export const PORT_COUNT = 8;

/** The id of the input of a port of the sequence. /slop */
export const portInput = (port: number) => `port${port}`;

/** The instrument number that selects the drums of the bank. /slop */
export const DRUM_INSTRUMENT = 0x7f;

/** The scripts must wait before they run this number of commands in one tick. /slop */
const MAX_COMMANDS_PER_TICK = 10_000;

const MAX_STACK_DEPTH = 4;

/** The fade modes of the sequence volume (the "state" of the sequence player in the decompilations). /slop */
export const FADE_MODE = { normal: 0, fadeOut: 1, fadeToStop: 2 } as const satisfies Record<string, number>;

const DEFAULT_SHORT_NOTE_VELOCITIES = [12, 25, 38, 51, 57, 64, 71, 76, 83, 89, 96, 102, 109, 115, 121, 127] as const;
const DEFAULT_SHORT_NOTE_DURATIONS = [229, 203, 177, 151, 139, 126, 113, 100, 87, 74, 61, 48, 36, 23, 10, 0] as const;

/** An error in the data. The playback stops when it occurs. /slop */
export class ScriptError extends Error {}

export const s8 = (value: number) => (value << 24) >> 24;
export const clamp = (value: number, minimum: number, maximum: number) => Math.min(Math.max(value, minimum), maximum);
export const hex = (value: number) => `0x${value.toString(16).toUpperCase()}`;

export type ScriptKind = 'sequence' | 'channel' | 'layer';

/** The position of a script in the data, with its call stack and loop counters. /slop */
export class ScriptState {
  pc: number;
  readonly stack: number[] = [];
  readonly loopCounts: number[] = [];
  readonly player: EadPlayback;
  readonly owner: string;

  constructor(player: EadPlayback, owner: string) {
    this.player = player;
    this.owner = owner;
    this.pc = 0;
  }

  reset(pc: number): void {
    this.pc = pc;
    this.stack.length = 0;
    this.loopCounts.length = 0;
  }

  u8(): number {
    if (this.pc >= this.player.data.length) {
      // [COPY] [USER-FACING] /slop
      throw new ScriptError(`The ${this.owner} script reads past the end of the data (at ${hex(this.pc)}).`);
    }
    return this.player.data[this.pc++]!;
  }

  s16(): number {
    const high = this.u8();
    return s8(high) * 256 + this.u8();
  }

  u16(): number {
    return (this.u8() << 8) | this.u8();
  }

  /** A number of one byte, or of two bytes if bit 7 of the first byte is set (15 bits). /slop */
  compressedU16(): number {
    const first = this.u8();
    return first & 0x80 ? ((first & 0x7f) << 8) | this.u8() : first;
  }

  jump(target: number): void {
    this.player.checkAddress(target, this.owner);
    this.pc = target;
  }

  /** Jumps by an offset from the position after the command. /slop */
  jumpRelative(offset: number): void {
    this.jump(this.pc + offset);
  }

  call(target: number): void {
    this.push(this.pc);
    this.jump(target);
  }

  /** Gives true if the script ended, or false if it returned from a call. /slop */
  end(): boolean {
    if (this.stack.length === 0) return true;
    this.pc = this.stack.pop()!;
    return false;
  }

  loopStart(count: number): void {
    this.loopCounts[this.stack.length] = count;
    this.push(this.pc);
  }

  loopEnd(): void {
    const depth = this.stack.length;
    // [COPY] [USER-FACING] /slop
    if (depth === 0) throw new ScriptError(`The ${this.owner} script has a loop end without a loop start.`);
    // A count of 0 gives 256 loops, as in the game (the counter has 8 bits). /slop
    const remaining = (this.loopCounts[depth - 1]! - 1) & 0xff;
    this.loopCounts[depth - 1] = remaining;
    if (remaining !== 0) this.pc = this.stack[depth - 1]!;
    else this.stack.pop();
  }

  /** Removes the top of the stack, for a loop break. /slop */
  pop(): void {
    // [COPY] [USER-FACING] /slop
    if (this.stack.length === 0) throw new ScriptError(`The ${this.owner} script has a loop break outside a loop.`);
    this.stack.pop();
  }

  private push(address: number): void {
    if (this.stack.length >= MAX_STACK_DEPTH) {
      // [COPY] [USER-FACING] /slop
      throw new ScriptError(`The ${this.owner} script uses more than ${MAX_STACK_DEPTH} levels of calls and loops.`);
    }
    this.stack.push(address);
  }

  key(): unknown[] {
    return [this.pc, this.stack, this.loopCounts.slice(0, this.stack.length)];
  }
}

export interface Portamento {
  /** The mode without bit 7. 0 is off. /slop */
  mode: number;
  /** True if bit 7 of the mode is set: then the time is a fraction of the note. /slop */
  special: boolean;
  /** The note (with transposition) where the glide starts or ends. /slop */
  target: number;
  time: number;
}

/** A note that sounds, with the track that has it. /slop */
interface SoundingNote {
  id: number;
  track: string;
  key: number;
}

export class Layer {
  readonly script: ScriptState;
  enabled = true;
  finished = false;
  delay = 0;
  duration = 0;
  /** True if the note of this layer was released or did not start (stopSomething in the decompilation). /slop */
  released = false;
  /** True if notes connect without a new attack (legato). /slop */
  continuousNotes = false;
  portamento: Portamento = { mode: 0, special: false, target: 0, time: 0 };
  transposition = 0;
  noteDuration = 0x80;
  velocity = 0;
  pan = 0.5;
  /** The value register of the layer script, for branches (Ocarina of Time and later). /slop */
  value = 0;
  /** The frequency scale of the pitch bend of the layer (Ocarina of Time and later). /slop */
  bend = 1;
  /** The instrument that the layer selected. If null, the layer uses the instrument of the channel. /slop */
  instrument: number | null = null;
  /** These two values stay when the layer starts again. /slop */
  playPercentage = 0;
  shortNoteDefaultPlayPercentage = 0;
  note: SoundingNote | null = null;
  readonly channel: Channel;
  readonly index: number;

  constructor(channel: Channel, index: number) {
    this.channel = channel;
    this.index = index;
    this.script = new ScriptState(channel.player, `channel ${channel.index} layer ${index}`);
  }

  /** Starts the layer at a script address (seq_channel_set_layer). /slop */
  start(address: number): void {
    this.release();
    this.enabled = true;
    this.finished = false;
    this.released = false;
    this.continuousNotes = false;
    this.portamento = { mode: 0, special: false, target: 0, time: 0 };
    this.transposition = 0;
    this.noteDuration = 0x80;
    this.delay = 0;
    this.duration = 0;
    this.instrument = null;
    this.velocity = 0;
    this.pan = 0.5;
    this.value = 0;
    this.bend = 1;
    this.script.reset(address);
  }

  disable(): void {
    this.release();
    this.enabled = false;
    this.finished = true;
  }

  release(): void {
    if (!this.note) return;
    this.channel.player.emit({ type: 'noteOff', note: this.note.id });
    this.note = null;
  }

  /** Runs one tick of the layer (seq_channel_layer_process_script). /slop */
  tick(): void {
    if (!this.enabled) return;
    if (this.delay > 1) {
      this.delay--;
      if (!this.released && this.delay <= this.duration) {
        this.release();
        this.released = true;
      }
      return;
    }
    if (!this.continuousNotes) this.release();
    if (this.portamento.mode === 1 || this.portamento.mode === 2) this.portamento.mode = 0;

    const player = this.channel.player;
    for (let count = 0; ; count++) {
      // [COPY] [USER-FACING] /slop
      if (count > MAX_COMMANDS_PER_TICK) throw new ScriptError(`The ${this.script.owner} script does not wait.`);
      const command = this.script.u8();
      if (command < 0xc0) {
        if (this.playNote(command)) break;
        continue;
      }
      if (player.runCommand(player.commands.layer, 'layer', this, command)) break;
    }
    if (!this.enabled) return;
    if (this.released && (this.note || this.continuousNotes)) this.release();
  }

  /**
   * Reads a note command and starts the note (the second part of seq_channel_layer_process_script). Gives false if /slop
   * the layer reads its next command in the same tick. /slop
   */
  private playNote(command: number): boolean {
    const channel = this.channel;
    const player = channel.player;
    const script = this.script;
    const kind = command & 0xc0;
    let length: number;
    this.released = false;

    if (channel.largeNotes) {
      if (kind === 0x00) {
        length = script.compressedU16();
        this.velocity = script.u8();
        this.noteDuration = script.u8();
        this.playPercentage = length;
      } else if (kind === 0x40) {
        length = script.compressedU16();
        this.velocity = script.u8();
        this.noteDuration = 0;
        this.playPercentage = length;
      } else {
        length = this.playPercentage;
        this.velocity = script.u8();
        this.noteDuration = script.u8();
      }
    } else if (kind === 0x00) {
      length = script.compressedU16();
      this.playPercentage = length;
    } else if (kind === 0x40) {
      length = this.shortNoteDefaultPlayPercentage;
    } else {
      length = this.playPercentage;
    }

    this.delay = length;
    this.duration = Math.floor((this.noteDuration * length) / 256);
    if (length === 0 && player.commands.zeroDelayNotesUseSampleLength) {
      // [COPY] [USER-FACING] /slop
      player.warn('A note has a delay of 0, so in the game it sounds for the length of its sample. The playback does not know that length.');
    }
    if (channel.muted) {
      this.release();
      this.released = true;
      return !(player.commands.zeroDelayDoesNotWait && length === 0);
    }
    if (player.commands.notesNeedChannelInstrument) {
      if (!channel.hasInstrument) {
        this.released = true;
        return true;
      }
    } else if (this.instrument === null && !channel.hasInstrument) {
      // The note does nothing: the note of the layer continues if it is legato. /slop
      return true;
    }

    const pitch = command - kind;
    const drums = (this.instrument ?? channel.instrument) === DRUM_INSTRUMENT;
    let semitone: number;
    let glide: Glide | undefined;
    if (drums) {
      semitone = (pitch + channel.transposition + this.transposition) & 0xff;
    } else {
      semitone = (pitch + player.transposition + channel.transposition + this.transposition) & 0xff;
      if (semitone >= 0x80) {
        this.released = true;
        return true;
      }
      if (this.portamento.mode !== 0) {
        const glided = this.glide(semitone);
        semitone = glided.semitone;
        glide = glided.glide;
      }
    }

    const key = semitone + EAD_KEY_OFFSET;
    if (key > 127) {
      // [COPY] [USER-FACING] /slop
      player.warn(`A note is above MIDI key 127, so the playback left it out.`);
      this.released = true;
      return true;
    }
    const velocity = Math.min(this.velocity, 127);
    const legato = this.continuousNotes && this.note !== null;
    this.release();
    if (velocity === 0) return true;

    const track = player.trackFor(channel, this, drums);
    const id = player.nextNoteId++;
    const pan = channel.panChannelWeight < 1 ? this.notePan() : undefined;
    player.emit({
      type: 'noteOn',
      track,
      note: id,
      key,
      velocity,
      ...(pan !== undefined && { pan }),
      ...(legato && { legato }),
      ...(glide && { glide }),
    });
    this.note = { id, track, key };
    return true;
  }

  /** Gives the key that the note ends on and the glide to it, from the portamento settings. /slop */
  private glide(semitone: number): { semitone: number; glide?: Glide } {
    const player = this.channel.player;
    const { mode, special, target, time } = this.portamento;
    let from: number;
    let to: number;
    if (mode === 1 || mode === 3 || mode === 5) {
      from = target;
      to = semitone;
    } else if (!player.commands.glidesFromNoteToTarget) {
      return { semitone };
    } else if (mode === 2 || mode === 4) {
      from = semitone;
      to = target;
    } else {
      // [COPY] [USER-FACING] /slop
      player.warn(`The portamento mode ${mode} is not known, so the playback did not glide.`);
      return { semitone };
    }
    if (mode === 5) this.portamento.target = semitone;
    // The game moves the pitch in audio updates. These are the same times in ticks. /slop
    const ticks = special ? (this.delay * time) / 256 : (time * player.playingTempo()) / player.commands.maxTempo;
    if (from === to) return { semitone: to };
    return { semitone: to, glide: { fromKey: from + EAD_KEY_OFFSET, length: Math.max(1, Math.round(ticks)) } };
  }

  private notePan(): number {
    const channel = this.channel;
    const pan = this.pan * (1 - channel.panChannelWeight) + channel.pan * channel.panChannelWeight;
    return clamp(Math.round(pan * 128), 0, 127);
  }

  key(): unknown[] {
    return [
      this.script.key(),
      this.enabled,
      this.finished,
      this.delay,
      this.duration,
      this.released,
      this.continuousNotes,
      this.portamento,
      this.transposition,
      this.noteDuration,
      this.velocity,
      this.pan,
      this.value,
      this.bend,
      this.instrument,
      this.playPercentage,
      this.shortNoteDefaultPlayPercentage,
      this.note && [this.note.track, this.note.key],
    ];
  }
}

/** The settings of a channel that sequence_channel_init sets. /slop */
class ChannelSettings {
  hasInstrument = false;
  instrument = 0;
  bank = 0;
  transposition = 0;
  largeNotes = false;
  volume = 1;
  volumeScale = 1;
  freqScale = 1;
  pan = 0.5;
  panChannelWeight = 1;
  reverb = 0;
  vibratoExtent = 0;
  vibratoRate = 0x800;
  vibratoDelay = 0;
  muteBehavior = 0;
  /** If true, the layers of the channel play no notes (Majora's Mask). /slop */
  muted = false;
  /** Values of envelope, release and sustain commands, by command number, as model events. /slop */
  formatSpecific = new Map<number, FormatSpecificEvent>();
  io: number[] = new Array<number>(8).fill(-1);
}

export class Channel extends ChannelSettings {
  readonly script: ScriptState;
  /** False until the sequence allocates the channel ("init channels"). /slop */
  valid = false;
  enabled = false;
  finished = false;
  stopScript = false;
  delay = 0;
  value = 0;
  dynTable = 0;
  /** A value of 16 bits that a script can write into the data (Star Fox 64 and later). /slop */
  storedValue = 0;
  readonly layers: (Layer | null)[] = [null, null, null, null];
  /** The tracks that this channel started, by id. /slop */
  readonly tracks = new Set<string>();
  readonly player: EadPlayback;
  readonly index: number;

  constructor(player: EadPlayback, index: number) {
    super();
    this.player = player;
    this.index = index;
    this.script = new ScriptState(player, `channel ${index}`);
  }

  /** Allocates the channel and sets all settings to their start values (sequence_channel_init). /slop */
  init(): void {
    this.disable();
    Object.assign(this, new ChannelSettings());
    this.valid = true;
    this.enabled = false;
    this.finished = false;
    this.stopScript = false;
    this.delay = 0;
    this.bank = this.player.params.banks?.[0] ?? 0;
    this.muteBehavior = this.player.muteBehavior;
    this.player.channelChanged(this);
  }

  /** Starts the script at an address. The settings stay (sequence_channel_enable). /slop */
  enable(address: number): void {
    if (!this.valid) return;
    this.player.checkAddress(address, this.script.owner);
    this.enabled = true;
    this.finished = false;
    this.script.reset(address);
    this.delay = 0;
    for (let index = 0; index < this.layers.length; index++) this.freeLayer(index);
  }

  disable(): void {
    for (let index = 0; index < this.layers.length; index++) this.freeLayer(index);
    this.enabled = false;
    this.finished = true;
  }

  /** Disables the channel and gives it back to the pool (sequence_player_disable_channels). /slop */
  free(): void {
    if (this.valid) this.disable();
    this.valid = false;
  }

  freeLayer(index: number): void {
    this.layers[index]?.disable();
    this.layers[index] = null;
  }

  setLayer(index: number, address: number): void {
    this.player.checkAddress(address, this.script.owner);
    const layer = (this.layers[index] ??= new Layer(this, index));
    layer.start(address);
  }

  dynTableEntry(index: number): number {
    const address = this.dynTable + 2 * index;
    this.player.checkAddress(address + 1, this.script.owner);
    return (this.player.data[address]! << 8) | this.player.data[address + 1]!;
  }

  /** Runs one tick of the channel and its layers (sequence_channel_process_script). /slop */
  tick(): void {
    if (!this.enabled) return;
    if (!this.stopScript) {
      if (this.delay !== 0) this.delay--;
      if (this.delay === 0) this.runScript();
    }
    for (const layer of this.layers) layer?.tick();
  }

  private runScript(): void {
    const player = this.player;
    for (let count = 0; ; count++) {
      // [COPY] [USER-FACING] /slop
      if (count > MAX_COMMANDS_PER_TICK) throw new ScriptError(`The ${this.script.owner} script does not wait.`);
      if (player.runCommand(player.commands.channel, 'channel', this, this.script.u8())) return;
    }
  }

  setInstrument(instrument: number): void {
    this.instrument = instrument;
    this.hasInstrument = true;
    if (instrument >= 0x80) {
      // [COPY] [USER-FACING] /slop
      this.player.warn('A channel uses a synthetic wave instrument (0x80 or more). The instrument number is not a bank instrument.');
    }
    this.player.channelChanged(this);
  }

  /** Sets mute behavior, note allocation, priority, transposition, pan, pan weight, reverb and reverb index. /slop */
  setParams(values: ArrayLike<number>): void {
    this.muteBehavior = values[0]!;
    this.transposition = s8(values[3]!);
    this.pan = values[4]! / 128;
    this.panChannelWeight = values[5]! / 128;
    this.reverb = values[6]!;
    this.player.channelChanged(this);
  }

  /** Reads the arguments of a command that the model keeps as data only (for example an envelope). /slop */
  setFormatSpecific(command: number, name: string, length: number): void {
    const start = this.script.pc;
    for (let index = 0; index < length; index++) this.script.u8();
    const data = this.player.data.slice(start, start + length);
    this.formatSpecific.set(command, { type: 'formatSpecific', tick: 0, format: 'ead', command, name, data });
    this.player.channelChanged(this);
  }

  key(): unknown[] {
    return [
      this.valid,
      this.enabled,
      this.finished,
      this.stopScript,
      this.script.key(),
      this.delay,
      this.value,
      this.dynTable,
      this.storedValue,
      this.hasInstrument,
      this.instrument,
      this.bank,
      this.transposition,
      this.largeNotes,
      this.volume,
      this.volumeScale,
      this.freqScale,
      this.pan,
      this.panChannelWeight,
      this.reverb,
      this.vibratoExtent,
      this.vibratoRate,
      this.vibratoDelay,
      this.muteBehavior,
      this.muted,
      [...this.formatSpecific.values()].map((event) => [event.command, [...event.data]]),
      this.io,
      this.layers.map((layer) => layer?.key() ?? null),
    ];
  }
}

/** The values that the model events of a track had last, so that the playback sends only changes. /slop */
interface TrackState {
  channel: Channel;
  layer: number;
  sent: Map<string, unknown>;
}

export class EadPlayback implements SequencePlayback {
  /** A copy of the data, because a script can change it ("write sequence", C7). /slop */
  readonly data: Uint8Array;
  readonly channels: Channel[];
  readonly script: ScriptState;
  readonly muteBehavior = 0xe0;
  readonly params: EadParams;
  readonly commands: EadCommandSet;
  nextNoteId = 0;
  tempo = 120 * EAD_TICKS_PER_BEAT;
  /** A change that the driver adds to the tempo on each audio update (Star Fox 64 and later). /slop */
  tempoChange = 0;
  transposition = 0;
  enabled = true;
  delay = 0;
  value = 0;
  fadeVolume = 1;
  fadeVolumeScale = 1;
  fadeMode: number = FADE_MODE.normal;
  /** The number of audio updates that a volume change takes. /slop */
  fadeTime = 0;
  /** The tick where a fade to stop ends the sequence. /slop */
  stopTick: number | null = null;
  shortNoteVelocities = -1;
  shortNoteDurations = -1;
  /** The number of commands that the version does not have, which the playback read. /slop */
  unknownCommands = 0;
  tick = 0;
  private variation: number | null = null;
  /** The ports of the sequence. Null until the playback reads the input of the port or a script writes the port. /slop */
  private readonly ports: (number | null)[] = new Array<number | null>(PORT_COUNT).fill(null);
  /** If set, the volume changes that the playback sends now are ramps of this number of ticks. /slop */
  private volumeRamp: number | undefined;
  private readonly writes = new Map<number, number>();
  private readonly tracks = new Map<string, TrackState>();
  private events: PlaybackEvent[] = [];
  private warnings: string[] = [];
  private sentTempo = -1;
  private readonly environment: SequenceEnvironment;

  constructor(data: Uint8Array, params: EadParams, environment: SequenceEnvironment, commands: EadCommandSet) {
    this.params = params;
    this.environment = environment;
    this.commands = commands;
    this.data = data.slice();
    this.script = new ScriptState(this, 'sequence');
    this.channels = Array.from({ length: 16 }, (_, index) => new Channel(this, index));
  }

  step(): PlaybackTick {
    this.events = [];
    this.warnings = [];
    if (!this.enabled) return { events: [], finished: true };
    let stateKey: string | undefined;
    try {
      if (this.stopTick !== null && this.tick >= this.stopTick) {
        this.enabled = false;
        for (const channel of this.channels) channel.free();
        return { events: this.events, finished: true };
      }
      const ranScript = this.runSequence();
      for (const channel of this.channels) {
        if (!this.enabled) channel.free();
        else if (channel.valid) channel.tick();
      }
      this.sendTempo();
      if (ranScript && this.enabled) stateKey = this.stateKey();
    } catch (error) {
      if (!(error instanceof ScriptError)) throw error;
      return { events: this.events, finished: true, error: error.message, warnings: this.warnings };
    } finally {
      this.tick++;
    }
    return {
      events: this.events,
      finished: !this.enabled,
      ...(stateKey !== undefined && { stateKey }),
      ...(this.warnings.length > 0 && { warnings: this.warnings }),
    };
  }

  /** Runs a command of a script. Gives true if the script stops for this tick. /slop */
  runCommand<Target>(commands: Commands<Target>, kind: ScriptKind, target: Target, command: number): boolean {
    const run = commands[command];
    if (!run) {
      this.unknownCommand(kind, command);
      return false;
    }
    return run(target, command) === true;
  }

  /** Counts a command that the version does not have. The game does nothing for it and reads no arguments. /slop */
  unknownCommand(kind: ScriptKind, command: number): void {
    this.unknownCommands++;
    // [COPY] [USER-FACING] /slop
    this.warn(`The ${kind} command ${hex(command)} is not in the ${this.commands.name} command set, so the playback did nothing for it.`);
  }

  emit(event: PlaybackEvent): void {
    this.events.push(event);
  }

  warn(message: string): void {
    if (!this.warnings.includes(message)) this.warnings.push(message);
  }

  checkAddress(address: number, owner: string): void {
    if (address < 0 || address >= this.data.length) {
      // [COPY] [USER-FACING] /slop
      throw new ScriptError(`The ${owner} script uses the address ${hex(address)}, which is outside the sequence.`);
    }
  }

  write(address: number, value: number, owner: string): void {
    this.checkAddress(address, owner);
    this.data[address] = value;
    this.writes.set(address, value);
  }

  bank(index: number): number | undefined {
    const banks = this.params.banks;
    if (!banks) {
      // [COPY] [USER-FACING] /slop
      this.warn('The sequence selects a sound bank, but the bank list is not known.');
      return undefined;
    }
    const bank = banks[index];
    // [COPY] [USER-FACING] /slop
    if (bank === undefined) this.warn(`The sequence selects bank ${index}, but it has only ${banks.length} banks.`);
    return bank;
  }

  shortNoteVelocity(index: number): number {
    return this.tableValue(this.shortNoteVelocities, index, DEFAULT_SHORT_NOTE_VELOCITIES);
  }

  shortNoteDuration(index: number): number {
    return this.tableValue(this.shortNoteDurations, index, DEFAULT_SHORT_NOTE_DURATIONS);
  }

  private tableValue(table: number, index: number, defaults: readonly number[]): number {
    if (table < 0) return defaults[index]!;
    this.checkAddress(table + index, 'layer');
    return this.data[table + index]!;
  }

  /** The game sets the variation when the sequence starts. The input gives it (see EadCommandSet.inputs). /slop */
  readVariation(): number {
    const input = this.environment.input(VARIATION_INPUT);
    this.variation ??= this.commands.inputs === 'variationOnOff' ? (input ? -128 : 0) : s8(input);
    return this.variation;
  }

  /** Reads a port of the sequence. Until a script writes the port, the input of the port gives its value. /slop */
  readPort(port: number): number {
    if (port >= PORT_COUNT) return -1;
    this.ports[port] ??= s8(this.environment.input(portInput(port)));
    return this.ports[port];
  }

  writePort(port: number, value: number): void {
    if (port < PORT_COUNT) this.ports[port] = s8(value);
  }

  /** A random number of 32 bits, as the audio random number of the driver. /slop */
  random32(): number {
    return Math.floor(this.environment.random() * 2 ** 32) >>> 0;
  }

  setVariation(value: number): void {
    this.variation = s8(value);
  }

  /** Gives the tempo that the sequence plays at: the tempo with its change, at most one tick for each update. /slop */
  playingTempo(): number {
    return clamp(this.tempo + this.tempoChange, 1, this.commands.maxTempo);
  }

  /** Gives the number of ticks of a time in audio updates, at the tempo now. /slop */
  updatesToTicks(updates: number): number {
    return Math.max(1, Math.round((updates * this.playingTempo()) / this.commands.maxTempo));
  }

  /** Sets the volume of the sequence. If `updates` is set, the volume changes gradually over that time. /slop */
  setVolume(volume: number, updates = 0): void {
    this.fadeVolume = clamp(volume, 0, 1);
    this.volumeRamp = updates > 0 ? this.updatesToTicks(updates) : undefined;
    for (const channel of this.channels) this.channelChanged(channel);
    this.volumeRamp = undefined;
  }

  /** Gives the track of a layer, and starts it if it is new. /slop */
  trackFor(channel: Channel, layer: Layer, drums: boolean): string {
    const id = `${channel.index}:${layer.index}${drums ? ':drums' : ''}`;
    if (!this.tracks.has(id)) {
      this.emit({
        type: 'trackStart',
        track: id,
        // [COPY] [USER-FACING] /slop
        name: `Channel ${channel.index}, layer ${layer.index}${drums ? ' (drums)' : ''}`,
        ...(drums && { percussion: true }),
        pitchBendRange: EAD_PITCH_BEND_RANGE,
      });
      this.tracks.set(id, { channel, layer: layer.index, sent: new Map() });
      channel.tracks.add(id);
    }
    this.sync(id);
    return id;
  }

  /** Sends the changed settings of a channel to its tracks. /slop */
  channelChanged(channel: Channel): void {
    for (const id of channel.tracks) this.sync(id);
  }

  private sync(id: string): void {
    const track = this.tracks.get(id)!;
    const channel = track.channel;
    const layer = channel.layers[track.layer];
    const send = (name: string, value: unknown, event: PlaybackTrackEvent['event']) => {
      const sentValue = track.sent.get(name);
      if (sentValue !== undefined && JSON.stringify(sentValue) === JSON.stringify(value)) return;
      track.sent.set(name, value);
      this.emit({ type: 'trackEvent', track: id, event });
    };

    if (channel.hasInstrument) {
      const program = layer?.instrument ?? channel.instrument;
      const bank = this.params.banks ? channel.bank : undefined;
      send('instrument', [program, bank], { type: 'instrument', program, ...(bank !== undefined && { bank }) });
    }
    const control = (name: 'expression' | 'pan' | 'reverb' | 'modulation' | 'vibratoRate' | 'vibratoDelay', value: number) =>
      send(name, value, { type: 'control', control: name, value });
    const volume = clamp(Math.round(127 * channel.volume * this.fadeVolume * this.fadeVolumeScale), 0, 127);
    send('volume', volume, { type: 'control', control: 'volume', value: volume, ...(this.volumeRamp && { rampLength: this.volumeRamp }) });
    control('expression', clamp(Math.round(127 * channel.volumeScale), 0, 127));
    control('pan', clamp(Math.round(channel.pan * 128), 0, 127));
    control('reverb', clamp(channel.reverb, 0, 127));
    control('modulation', clamp(channel.vibratoExtent / 8, 0, 127));
    if (channel.vibratoExtent > 0) {
      control('vibratoRate', clamp(Math.round(channel.vibratoRate / 32), 0, 127));
      control('vibratoDelay', clamp(Math.round(channel.vibratoDelay / 16), 0, 127));
    }
    const freqScale = channel.freqScale * (layer?.bend ?? 1);
    const semitones = 12 * Math.log2(freqScale > 0 ? freqScale : 1);
    const amount = clamp(semitones / EAD_PITCH_BEND_RANGE, -1, 1);
    send('pitchBend', amount, { type: 'pitchBend', amount });
    for (const event of channel.formatSpecific.values()) {
      const { tick: _tick, ...rest } = event;
      send(`format:${event.command}`, [...event.data], rest);
    }
  }

  private sendTempo(): void {
    const tempo = this.playingTempo();
    if (tempo === this.sentTempo) return;
    this.sentTempo = tempo;
    this.emit({ type: 'tempo', beatsPerMinute: tempo / EAD_TICKS_PER_BEAT });
  }

  /** Runs one tick of the sequence script. Gives true if the script ran commands in this tick. /slop */
  private runSequence(): boolean {
    if (this.delay > 1) {
      this.delay--;
      return false;
    }
    for (let count = 0; ; count++) {
      // [COPY] [USER-FACING] /slop
      if (count > MAX_COMMANDS_PER_TICK) throw new ScriptError('The sequence script does not wait.');
      if (this.runCommand(this.commands.sequence, 'sequence', this, this.script.u8())) return true;
    }
  }

  private stateKey(): string {
    return JSON.stringify([
      this.script.key(),
      this.delay,
      this.tempo,
      this.tempoChange,
      this.transposition,
      this.value,
      this.variation,
      this.ports,
      this.fadeVolume,
      this.shortNoteVelocities,
      this.shortNoteDurations,
      this.fadeMode,
      this.fadeTime,
      this.fadeVolumeScale,
      this.stopTick === null ? null : this.stopTick - this.tick,
      [...this.writes].sort((a, b) => a[0] - b[0]),
      this.channels.map((channel) => channel.key()),
    ]);
  }
}
