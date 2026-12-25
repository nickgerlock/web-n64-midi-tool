import { failure, success } from '../../result.ts';
import type { FormatSpecificEvent, Glide } from '../../song.ts';
import type { ProgramSequenceFormat } from '../sequence-format.ts';
import type {
  PlaybackEvent,
  PlaybackTick,
  PlaybackTrackEvent,
  SequenceEnvironment,
  SequencePlayback,
  SequenceProgram,
} from '../sequence-program.ts';

/**
 * The music sequences of the EAD sound driver (Music Macro Language). /slop
 *
 * The data is a program: a sequence script starts up to 16 channel scripts, and each channel script starts up to 4 /slop
 * layer scripts, which play the notes. The playback runs the scripts tick by tick, as the game does. /slop
 * The driver changed between games, so the playback has a version of the command set (EadVersion). /slop
 */
export interface EadParams {
  /**
   * The ids of the sound banks of the sequence. Bank 0 is the default bank. The command "set bank" (C6 n) selects /slop
   * bank n. If you do not set this, the instruments have no bank number. /slop
   */
  banks?: readonly number[];
  /** The version of the command set. The default is "sm64". /slop */
  version?: EadVersion;
}

/**
 * The versions of the command set, from the oldest: /slop
 * - `sm64`: the driver of Super Mario 64 (Japan and US). /slop
 * - `mk64`: the driver of Mario Kart 64. The European Super Mario 64 has almost the same driver. It changes the /slop
 *   meaning of some commands of `sm64` (for example 6X is a short delay, not a note priority) and adds others. /slop
 */
export type EadVersion = 'sm64' | 'mk64';

/** All versions, from the oldest. /slop */
export const EAD_VERSIONS: readonly EadVersion[] = ['sm64', 'mk64'];

/**
 * The driver runs at most one tick for each audio update, so the tempo has a maximum (in BPM × 48). It is the number /slop
 * of audio updates in a minute, divided by 60. Super Mario 64 has 4 updates in each frame, Mario Kart 64 has 3. /slop
 * These are the values for NTSC (60 frames each second). /slop
 */
const MAX_TEMPO = { sm64: 14360, mk64: 10770 } as const satisfies Record<EadVersion, number>;

export const EAD_TICKS_PER_BEAT = 48;

/** The MIDI key of EAD note 0. N64MidiTool and the soundbank tool of the same project use this offset. /slop */
export const EAD_KEY_OFFSET = 21;

/** The pitch bend range of each track, in semitones. The EAD pitch bend command goes up to one octave. /slop */
export const EAD_PITCH_BEND_RANGE = 12;

/** The instrument number that selects the drums of the bank. /slop */
const DRUM_INSTRUMENT = 0x7f;

/** The scripts must wait before they run this number of commands in one tick. /slop */
const MAX_COMMANDS_PER_TICK = 10_000;

const MAX_STACK_DEPTH = 4;

/** The fade modes of the sequence volume in later versions (the "state" of the sequence player in the decompilations). /slop */
const FADE_MODE = { normal: 0, fadeOut: 1, fadeToStop: 2 } as const satisfies Record<string, number>;

const DEFAULT_SHORT_NOTE_VELOCITIES = [12, 25, 38, 51, 57, 64, 71, 76, 83, 89, 96, 102, 109, 115, 121, 127] as const;
const DEFAULT_SHORT_NOTE_DURATIONS = [229, 203, 177, 151, 139, 126, 113, 100, 87, 74, 61, 48, 36, 23, 10, 0] as const;

const VARIATION_INPUT = 'variation';

export const eadFormat: ProgramSequenceFormat<EadParams> = {
  id: 'ead',
  load(data, params) {
    if (data.length === 0) return failure('The sequence has no data.');
    const program: SequenceProgram = {
      ticksPerBeat: EAD_TICKS_PER_BEAT,
      inputs: [
        {
          id: VARIATION_INPUT,
          name: 'Variation (the game selects it when the sequence starts)',
          defaultValue: 0,
          minimum: 0,
          maximum: 1,
        },
      ],
      start: (environment) => new EadPlayback(data, params, environment),
    };
    return success(program);
  },
};

/** The number of ticks that findEadVersion plays of each sequence: 500 beats. /slop */
const VERSION_TEST_TICKS = 500 * EAD_TICKS_PER_BEAT;

export interface FoundEadVersion {
  version: EadVersion;
  /** The number of commands that the version does not have, in all sequences. 0 if the version knows all commands. /slop */
  unknownCommands: number;
  /** The number of sequences that stopped with an error in the data. /slop */
  errors: number;
}

/**
 * Finds the version of the command set of a game from its sequences. /slop
 * Each later version gives new meanings to some commands, so data of an older version often plays without errors in a /slop
 * later version. But data of a later version usually has commands that an older version does not have. Thus the /slop
 * function gives the oldest version that plays all sequences with no unknown commands and no errors. If no version /slop
 * does, it gives the version with the fewest problems. /slop
 * The function plays at most 500 beats of each sequence, with the default inputs. /slop
 */
export function findEadVersion(sequences: readonly Uint8Array[]): FoundEadVersion {
  let best: FoundEadVersion | undefined;
  for (const version of EAD_VERSIONS) {
    const found: FoundEadVersion = { version, unknownCommands: 0, errors: 0 };
    for (const data of sequences) {
      if (data.length === 0) continue;
      const playback = new EadPlayback(data, { version }, { input: () => 0, random: () => 0 });
      for (let tick = 0; tick < VERSION_TEST_TICKS; tick++) {
        const played = playback.step();
        if (played.error !== undefined) found.errors++;
        if (played.finished) break;
      }
      found.unknownCommands += playback.unknownCommands;
      // A version with a problem cannot be the result if a later version has none. /slop
      if (found.unknownCommands > 0 || found.errors > 0) break;
    }
    if (found.unknownCommands === 0 && found.errors === 0) return found;
    if (!best || found.unknownCommands + found.errors < best.unknownCommands + best.errors) best = found;
  }
  return best!;
}

/** An error in the data. The playback stops when it occurs. /slop */
class ScriptError extends Error {}

const s8 = (value: number) => (value << 24) >> 24;
const clamp = (value: number, minimum: number, maximum: number) => Math.min(Math.max(value, minimum), maximum);
const hex = (value: number) => `0x${value.toString(16).toUpperCase()}`;

/** The position of a script in the data, with its call stack and loop counters. /slop */
class ScriptState {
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
    if (depth === 0) throw new ScriptError(`The ${this.owner} script has a loop end without a loop start.`);
    // A count of 0 gives 256 loops, as in the game (the counter has 8 bits). /slop
    const remaining = (this.loopCounts[depth - 1]! - 1) & 0xff;
    this.loopCounts[depth - 1] = remaining;
    if (remaining !== 0) this.pc = this.stack[depth - 1]!;
    else this.stack.pop();
  }

  /** Removes the top of the stack, for a loop break. /slop */
  pop(): void {
    if (this.stack.length === 0) throw new ScriptError(`The ${this.owner} script has a loop break outside a loop.`);
    this.stack.pop();
  }

  private push(address: number): void {
    if (this.stack.length >= MAX_STACK_DEPTH) {
      throw new ScriptError(`The ${this.owner} script uses more than ${MAX_STACK_DEPTH} levels of calls and loops.`);
    }
    this.stack.push(address);
  }

  key(): unknown[] {
    return [this.pc, this.stack, this.loopCounts.slice(0, this.stack.length)];
  }
}

interface Portamento {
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

class Layer {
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
    const script = this.script;
    let command: number;
    for (let count = 0; ; count++) {
      if (count > MAX_COMMANDS_PER_TICK) throw new ScriptError(`The ${script.owner} script does not wait.`);
      command = script.u8();
      if (command <= 0xc0) break;
      switch (command) {
        case 0xff:
          if (script.end()) {
            this.disable();
            return;
          }
          break;
        case 0xfc:
          script.call(script.u16());
          break;
        case 0xf8:
          script.loopStart(script.u8());
          break;
        case 0xf7:
          script.loopEnd();
          break;
        case 0xfb:
          script.jump(script.u16());
          break;
        case 0xf4:
          if (player.version === 'sm64') player.unknownCommand('layer', command);
          else script.jumpRelative(s8(script.u8()));
          break;
        case 0xcb:
          // An envelope (s16 address) and a release rate. The model does not keep envelopes of layers. /slop
          if (player.version === 'sm64') player.unknownCommand('layer', command);
          else {
            script.u16();
            script.u8();
          }
          break;
        case 0xcc:
          // "Ignore the pan of the drum." The model does not use drum pans. /slop
          if (player.version === 'sm64') player.unknownCommand('layer', command);
          break;
        case 0xc1:
          this.velocity = script.u8();
          break;
        case 0xca:
          this.pan = script.u8() / 128;
          break;
        case 0xc2:
          this.transposition = s8(script.u8());
          break;
        case 0xc9:
          this.noteDuration = script.u8();
          break;
        case 0xc4:
        case 0xc5:
          this.continuousNotes = command === 0xc4;
          this.release();
          break;
        case 0xc3:
          this.shortNoteDefaultPlayPercentage = script.compressedU16();
          break;
        case 0xc6: {
          // In `sm64`, a layer cannot select drums or synthetic waves. /slop
          const instrument = script.u8();
          if (instrument < DRUM_INSTRUMENT || player.version !== 'sm64') this.instrument = instrument;
          break;
        }
        case 0xc7: {
          const mode = script.u8();
          let target = (script.u8() + this.channel.transposition + this.transposition + player.transposition) & 0xff;
          if (target >= 0x80) target = 0;
          const special = (mode & 0x80) !== 0;
          const time = special ? script.u8() : script.compressedU16();
          this.portamento = { mode: mode & 0x7f, special, target, time };
          break;
        }
        case 0xc8:
          this.portamento.mode = 0;
          break;
        default:
          if ((command & 0xf0) === 0xd0) this.velocity = player.shortNoteVelocity(command & 0xf);
          else if ((command & 0xf0) === 0xe0) this.noteDuration = player.shortNoteDuration(command & 0xf);
          else player.unknownCommand('layer', command);
      }
    }

    if (command === 0xc0) {
      this.delay = script.compressedU16();
      this.released = true;
    } else {
      this.playNote(command);
    }

    if (this.released && (this.note || this.continuousNotes)) this.release();
  }

  /** Reads a note command and starts the note (the second part of seq_channel_layer_process_script). /slop */
  private playNote(command: number): void {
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
    if (player.version === 'sm64' && !channel.hasInstrument) {
      this.released = true;
      return;
    }
    // Later versions use the instrument of the layer if it has one. With no instrument, they start no note and do not /slop
    // release the note of the layer. /slop
    if (player.version !== 'sm64' && this.instrument === null && !channel.hasInstrument) return;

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
        return;
      }
      if (this.portamento.mode !== 0) {
        const glided = this.glide(semitone);
        semitone = glided.semitone;
        glide = glided.glide;
      }
    }

    const key = semitone + EAD_KEY_OFFSET;
    if (key > 127) {
      player.warn(`A note is above MIDI key 127, so the playback left it out.`);
      this.released = true;
      return;
    }
    const velocity = Math.min(this.velocity, 127);
    const legato = this.continuousNotes && this.note !== null;
    this.release();
    if (velocity === 0) return;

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
    } else if (player.version !== 'sm64') {
      // In later versions, the other modes give no glide: the start and the end of the glide are the same. /slop
      return { semitone };
    } else if (mode === 2 || mode === 4) {
      from = semitone;
      to = target;
    } else {
      player.warn(`The portamento mode ${mode} is not known, so the playback did not glide.`);
      return { semitone };
    }
    if (mode === 5) this.portamento.target = semitone;
    // The game moves the pitch in audio updates. These are the same times in ticks. /slop
    const ticks = special ? (this.delay * time) / 256 : (time * player.tempo) / player.maxTempo;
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
  /** Values of envelope, release and sustain commands, by command number, as model events. /slop */
  formatSpecific = new Map<number, FormatSpecificEvent>();
  io: number[] = new Array<number>(8).fill(-1);
}

class Channel extends ChannelSettings {
  readonly script: ScriptState;
  /** False until the sequence allocates the channel ("init channels"). /slop */
  valid = false;
  enabled = false;
  finished = false;
  stopScript = false;
  delay = 0;
  value = 0;
  dynTable = 0;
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
    const script = this.script;
    for (let count = 0; ; count++) {
      if (count > MAX_COMMANDS_PER_TICK) throw new ScriptError(`The ${script.owner} script does not wait.`);
      const command = script.u8();
      if (command === 0xff) {
        if (script.end()) {
          this.disable();
          return;
        }
        continue;
      }
      if (command === 0xfe) return;
      if (command === 0xfd) {
        this.delay = script.compressedU16();
        return;
      }
      if (command === (this.player.version === 'sm64' ? 0xf3 : 0xea)) {
        this.stopScript = true;
        return;
      }
      if (command > 0xc0) this.runHighCommand(command);
      else if (this.runLowCommand(command)) return;
    }
  }

  private runHighCommand(command: number): void {
    const player = this.player;
    const script = this.script;
    switch (command) {
      case 0xfc:
        script.call(script.u16());
        break;
      case 0xf8:
        script.loopStart(script.u8());
        break;
      case 0xf7:
        script.loopEnd();
        break;
      case 0xf6:
        script.pop();
        break;
      case 0xfb:
      case 0xfa:
      case 0xf9:
      case 0xf5: {
        const target = script.u16();
        if (command === 0xfa && this.value !== 0) break;
        if (command === 0xf9 && this.value >= 0) break;
        if (command === 0xf5 && this.value < 0) break;
        script.jump(target);
        break;
      }
      case 0xf2:
      case 0xf3:
      case 0xf4:
      case 0xf1:
      case 0xf0:
        this.runNoteReservationOrRelativeJump(command);
        break;
      case 0xc2:
        this.dynTable = script.u16();
        break;
      case 0xc5:
        if (this.value !== -1) this.dynTable = this.dynTableEntry(this.value);
        break;
      case 0xc1:
        this.setInstrument(script.u8());
        break;
      case 0xc3:
        this.largeNotes = false;
        break;
      case 0xc4:
        this.largeNotes = true;
        break;
      case 0xdf:
        this.volume = script.u8() / 127;
        player.channelChanged(this);
        break;
      case 0xe0:
        this.volumeScale = script.u8() / 128;
        player.channelChanged(this);
        break;
      case 0xde:
        this.freqScale = script.u16() / 32768;
        player.channelChanged(this);
        break;
      case 0xd3:
        // The value is from -127 to 127. The frequency scale is 2^(value / 127): up to one octave. /slop
        this.freqScale = 2 ** (Math.max(s8(script.u8()), -127) / 127);
        player.channelChanged(this);
        break;
      case 0xdd:
        this.pan = script.u8() / 128;
        player.channelChanged(this);
        break;
      case 0xdc:
        this.panChannelWeight = script.u8() / 128;
        break;
      case 0xdb:
        this.transposition = s8(script.u8());
        break;
      case 0xda:
        this.setFormatSpecific(command, 'envelope', 2);
        break;
      case 0xd9:
        this.setFormatSpecific(command, 'release rate', 1);
        break;
      case 0xd2:
        this.setFormatSpecific(command, 'sustain', 1);
        break;
      case 0xd8:
        this.vibratoExtent = script.u8() * 8;
        player.channelChanged(this);
        break;
      case 0xd7:
        this.vibratoRate = script.u8() * 32;
        player.channelChanged(this);
        break;
      case 0xe2:
        // A gradual change of vibrato extent. The model keeps only the target value. /slop
        script.u8();
        this.vibratoExtent = script.u8() * 8;
        script.u8();
        player.channelChanged(this);
        break;
      case 0xe1:
        script.u8();
        this.vibratoRate = script.u8() * 32;
        script.u8();
        player.channelChanged(this);
        break;
      case 0xe3:
        this.vibratoDelay = script.u8() * 16;
        player.channelChanged(this);
        break;
      case 0xd6:
        // "Updates per frame", which has no effect. Later versions do not have it. /slop
        if (player.version === 'sm64') script.u8();
        else player.unknownCommand('channel', command);
        break;
      case 0xd0:
      case 0xd1:
        script.u8();
        break;
      case 0xd4:
        this.reverb = script.u8();
        player.channelChanged(this);
        break;
      case 0xc6: {
        const index = script.u8();
        const bank = player.bank(index);
        if (bank !== undefined) {
          this.bank = bank;
          player.channelChanged(this);
        }
        break;
      }
      case 0xc7: {
        const add = script.u8();
        const address = script.u16();
        player.write(address, (this.value + add) & 0xff, script.owner);
        break;
      }
      case 0xc8:
        this.value = s8(this.value - script.u8());
        break;
      case 0xc9:
        this.value = s8(this.value & s8(script.u8()));
        break;
      case 0xcc:
        this.value = s8(script.u8());
        break;
      case 0xca:
        this.muteBehavior = script.u8();
        break;
      case 0xcb: {
        const address = (script.u16() + this.value) & 0xffff;
        player.checkAddress(address, script.owner);
        this.value = s8(player.data[address]!);
        break;
      }
      case 0xe4:
        if (this.value !== -1) {
          const target = this.dynTableEntry(this.value);
          script.call(target);
        }
        break;
      default:
        if (player.version === 'sm64' || !this.runLaterCommand(command)) player.unknownCommand('channel', command);
    }
  }

  /** The commands F0 to F4: in `sm64`, F2 and F1 reserve notes; in later versions, F1 and F0 do, and F2 to F4 jump. /slop */
  private runNoteReservationOrRelativeJump(command: number): void {
    const script = this.script;
    if (this.player.version === 'sm64') {
      if (command === 0xf2) script.u8();
      else if (command !== 0xf1) this.player.unknownCommand('channel', command);
      return;
    }
    if (command === 0xf1) script.u8();
    if (command < 0xf2) return;
    const offset = s8(script.u8());
    if (command === 0xf3 && this.value !== 0) return;
    if (command === 0xf2 && this.value >= 0) return;
    script.jumpRelative(offset);
  }

  /** The channel commands that only later versions have. Gives false for a command that is not one of them. /slop */
  private runLaterCommand(command: number): boolean {
    const player = this.player;
    const script = this.script;
    switch (command) {
      case 0xe9:
      case 0xe5:
      case 0xe6:
        // Note priority, reverb index and sample book: they have no effect on the model. /slop
        script.u8();
        return true;
      case 0xef:
        // This command has no effect. /slop
        script.u16();
        script.u8();
        return true;
      case 0xe7: {
        // Eight settings from the data at an address. /slop
        const address = script.u16();
        player.checkAddress(address + 7, script.owner);
        this.setParams(player.data.subarray(address, address + 8));
        return true;
      }
      case 0xe8: {
        const values = Array.from({ length: 8 }, () => script.u8());
        this.setParams(values);
        return true;
      }
      case 0xeb: {
        const bank = player.bank(script.u8());
        if (bank !== undefined) this.bank = bank;
        this.setInstrument(script.u8());
        return true;
      }
      case 0xec:
        this.vibratoExtent = 0;
        this.vibratoRate = 0;
        this.freqScale = 1;
        player.channelChanged(this);
        return true;
      default:
        return false;
    }
  }

  /** Sets mute behavior, note allocation, priority, transposition, pan, pan weight, reverb and reverb index. /slop */
  private setParams(values: ArrayLike<number>): void {
    this.muteBehavior = values[0]!;
    this.transposition = s8(values[3]!);
    this.pan = values[4]! / 128;
    this.panChannelWeight = values[5]! / 128;
    this.reverb = values[6]!;
    this.player.channelChanged(this);
  }

  /** Runs a command from 0x00 to 0xC0. Gives true if the script must stop for this tick. /slop */
  private runLowCommand(command: number): boolean {
    const player = this.player;
    const script = this.script;
    const low = command & 0xf;
    switch (command & 0xf0) {
      case 0x00: {
        const layer = low < 4 ? this.layers[low] : null;
        // Later versions give -1 if the layer does not exist. /slop
        if (layer) this.value = layer.finished ? 1 : 0;
        else if (player.version !== 'sm64') this.value = -1;
        break;
      }
      case 0x70:
        if (low < 8) this.io[low] = this.value;
        break;
      case 0x80:
        if (low < 8) {
          this.value = this.io[low]!;
          if (low < 4) this.io[low] = -1;
        }
        break;
      case 0x50:
        if (low < 8) this.value = s8(this.value - this.io[low]!);
        break;
      case 0x90: {
        const address = script.u16();
        if (low < 4) this.setLayer(low, address);
        break;
      }
      case 0xa0:
        if (low < 4) this.freeLayer(low);
        break;
      case 0xb0:
        if (this.value !== -1 && low < 4) this.setLayer(low, this.dynTableEntry(this.value));
        break;
      case 0x60:
        // `sm64`: the note priority, which has no effect on the model. Later versions: a short delay. /slop
        if (player.version !== 'sm64') {
          this.delay = low;
          return true;
        }
        break;
      case 0x10:
        player.channels[low]!.enable(script.u16());
        break;
      case 0x20:
        player.channels[low]!.disable();
        break;
      case 0x30: {
        const port = script.u8();
        if (port < 8) player.channels[low]!.io[port] = this.value;
        break;
      }
      case 0x40: {
        const port = script.u8();
        if (port < 8) this.value = player.channels[low]!.io[port]!;
        break;
      }
    }
    return false;
  }

  private setInstrument(instrument: number): void {
    this.instrument = instrument;
    this.hasInstrument = true;
    if (instrument >= 0x80) {
      this.player.warn('A channel uses a synthetic wave instrument (0x80 or more). The instrument number is not a bank instrument.');
    }
    this.player.channelChanged(this);
  }

  private setFormatSpecific(command: number, name: string, length: number): void {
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

class EadPlayback implements SequencePlayback {
  /** A copy of the data, because a script can change it ("write sequence", C7). /slop */
  readonly data: Uint8Array;
  readonly channels: Channel[];
  readonly script: ScriptState;
  readonly muteBehavior = 0xe0;
  nextNoteId = 0;
  tempo = 120 * EAD_TICKS_PER_BEAT;
  transposition = 0;
  private enabled = true;
  private delay = 0;
  private value = 0;
  private variation: number | null = null;
  private fadeVolume = 1;
  private fadeVolumeScale = 1;
  private fadeMode: number = FADE_MODE.normal;
  /** The number of audio updates that a volume change takes (later versions). /slop */
  private fadeTime = 0;
  /** The tick where a fade to stop ends the sequence. /slop */
  private stopTick: number | null = null;
  /** If set, the volume changes that the playback sends now are ramps of this number of ticks. /slop */
  private volumeRamp: number | undefined;
  /** The number of commands that the version does not have, which the playback read. /slop */
  unknownCommands = 0;
  readonly version: EadVersion;
  readonly maxTempo: number;
  private shortNoteVelocities = -1;
  private shortNoteDurations = -1;
  private readonly writes = new Map<number, number>();
  private readonly tracks = new Map<string, TrackState>();
  private events: PlaybackEvent[] = [];
  private warnings: string[] = [];
  private tick = 0;
  private sentTempo = -1;
  readonly params: EadParams;
  private readonly environment: SequenceEnvironment;

  constructor(data: Uint8Array, params: EadParams, environment: SequenceEnvironment) {
    this.params = params;
    this.environment = environment;
    this.version = params.version ?? 'sm64';
    this.maxTempo = MAX_TEMPO[this.version];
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

  emit(event: PlaybackEvent): void {
    this.events.push(event);
  }

  warn(message: string): void {
    if (!this.warnings.includes(message)) this.warnings.push(message);
  }

  checkAddress(address: number, owner: string): void {
    if (address < 0 || address >= this.data.length) {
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
      this.warn('The sequence selects a sound bank, but the bank list is not known.');
      return undefined;
    }
    const bank = banks[index];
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

  /** Gives the track of a layer, and starts it if it is new. /slop */
  trackFor(channel: Channel, layer: Layer, drums: boolean): string {
    const id = `${channel.index}:${layer.index}${drums ? ':drums' : ''}`;
    if (!this.tracks.has(id)) {
      this.emit({
        type: 'trackStart',
        track: id,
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
    const control = (name: 'volume' | 'expression' | 'pan' | 'reverb' | 'modulation' | 'vibratoRate' | 'vibratoDelay', value: number) =>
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
    const semitones = 12 * Math.log2(channel.freqScale > 0 ? channel.freqScale : 1);
    const amount = clamp(semitones / EAD_PITCH_BEND_RANGE, -1, 1);
    send('pitchBend', amount, { type: 'pitchBend', amount });
    for (const event of channel.formatSpecific.values()) {
      const { tick: _tick, ...rest } = event;
      send(`format:${event.command}`, [...event.data], rest);
    }
  }

  private sendTempo(): void {
    const tempo = Math.min(this.tempo, this.maxTempo);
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
    const script = this.script;
    for (let count = 0; ; count++) {
      if (count > MAX_COMMANDS_PER_TICK) throw new ScriptError('The sequence script does not wait.');
      const command = script.u8();
      if (command === 0xff) {
        if (script.end()) {
          this.enabled = false;
          return true;
        }
        continue;
      }
      if (command === 0xfd) {
        this.delay = script.compressedU16();
        return true;
      }
      if (command === 0xfe) {
        this.delay = 1;
        return true;
      }
      if (command >= 0xc0) this.runHighCommand(command);
      else this.runLowCommand(command);
    }
  }

  private runHighCommand(command: number): void {
    const script = this.script;
    switch (command) {
      case 0xfc:
        script.call(script.u16());
        break;
      case 0xf8:
        script.loopStart(script.u8());
        break;
      case 0xf7:
        script.loopEnd();
        break;
      case 0xfb:
      case 0xfa:
      case 0xf9:
      case 0xf5: {
        const target = script.u16();
        if (command === 0xfa && this.value !== 0) break;
        if (command === 0xf9 && this.value >= 0) break;
        if (command === 0xf5 && this.value < 0) break;
        script.jump(target);
        break;
      }
      case 0xf2:
      case 0xf3:
      case 0xf4:
      case 0xf1:
      case 0xf0:
        this.runNoteReservationOrRelativeJump(command);
        break;
      case 0xdf:
        this.transposition = s8(script.u8());
        break;
      case 0xde:
        this.transposition += s8(script.u8());
        break;
      case 0xdd:
      case 0xdc: {
        const value = script.u8();
        this.tempo = command === 0xdd ? value * EAD_TICKS_PER_BEAT : this.tempo + s8(value) * EAD_TICKS_PER_BEAT;
        if (this.tempo > this.maxTempo) this.tempo = this.maxTempo;
        if (this.tempo <= 0) this.tempo = 1;
        break;
      }
      case 0xdb:
        if (this.version === 'sm64') this.setVolume(script.u8() / 127);
        else this.fadeTo(script.u8());
        break;
      case 0xda:
        if (this.version === 'sm64') this.setVolume(this.fadeVolume + s8(script.u8()) / 127);
        else this.setFadeMode(script.u8(), script.u16());
        break;
      case 0xd9:
        if (this.version === 'sm64') this.unknownCommand('sequence', command);
        else {
          this.fadeVolumeScale = s8(script.u8()) / 127;
          this.setVolume(this.fadeVolume);
        }
        break;
      case 0xd7: {
        const mask = script.u16();
        for (let index = 0; index < 16; index++) if (mask & (1 << index)) this.channels[index]!.init();
        break;
      }
      case 0xd6: {
        const mask = script.u16();
        for (let index = 0; index < 16; index++) if (mask & (1 << index)) this.channels[index]!.free();
        break;
      }
      case 0xd5:
      case 0xd3:
      case 0xd0:
        script.u8();
        break;
      case 0xd4:
        this.warn('The sequence mutes itself (D4). The playback does not mute.');
        break;
      case 0xd2:
        this.shortNoteVelocities = script.u16();
        break;
      case 0xd1:
        this.shortNoteDurations = script.u16();
        break;
      case 0xcc:
        this.value = script.u8();
        break;
      case 0xc9:
        this.value &= script.u8();
        break;
      case 0xc8:
        this.value -= script.u8();
        break;
      default:
        this.unknownCommand('sequence', command);
    }
  }

  /** The commands F0 to F4: in `sm64`, F2 and F1 reserve notes; in later versions, F1 and F0 do, and F2 to F4 jump. /slop */
  private runNoteReservationOrRelativeJump(command: number): void {
    const script = this.script;
    if (this.version === 'sm64') {
      if (command === 0xf2) script.u8();
      else if (command !== 0xf1) this.unknownCommand('sequence', command);
      return;
    }
    if (command === 0xf1) script.u8();
    if (command < 0xf2) return;
    const offset = s8(script.u8());
    if (command === 0xf3 && this.value !== 0) return;
    if (command === 0xf2 && this.value >= 0) return;
    script.jumpRelative(offset);
  }

  /**
   * Sets the volume of the sequence. If `frames` is set, the volume changes gradually over that number of audio /slop
   * updates. /slop
   */
  private setVolume(volume: number, frames = 0): void {
    this.fadeVolume = clamp(volume, 0, 1);
    this.volumeRamp = frames > 0 ? Math.max(1, Math.round((frames * this.tempo) / this.maxTempo)) : undefined;
    for (const channel of this.channels) this.channelChanged(channel);
    this.volumeRamp = undefined;
  }

  /**
   * The fade modes of later versions (DA): 0 and 1 set the time of the volume changes that follow; 2 fades the /slop
   * sequence out over the time and then stops it. /slop
   */
  private setFadeMode(mode: number, frames: number): void {
    if (mode === FADE_MODE.normal || mode === FADE_MODE.fadeOut) {
      if (this.fadeMode !== FADE_MODE.fadeToStop) {
        this.fadeTime = frames;
        this.fadeMode = mode;
      }
    } else if (mode === FADE_MODE.fadeToStop) {
      this.fadeMode = mode;
      // With a time of 0, the game does not fade and does not stop. /slop
      if (frames === 0) return;
      this.setVolume(0, frames);
      this.stopTick = this.tick + Math.max(1, Math.round((frames * this.tempo) / this.maxTempo));
    }
  }

  /** The volume command of later versions (DB): it changes the volume over the time that DA set. /slop */
  private fadeTo(value: number): void {
    if (this.fadeMode === FADE_MODE.fadeToStop) return;
    if (this.fadeMode === FADE_MODE.fadeOut) {
      this.fadeMode = FADE_MODE.normal;
      this.setVolume(0);
    }
    this.setVolume(value / 127, this.fadeTime);
  }

  /** Counts a command that the version does not have. The game does nothing for it and reads no arguments. /slop */
  unknownCommand(kind: 'sequence' | 'channel' | 'layer', command: number): void {
    this.unknownCommands++;
    this.warn(`The ${kind} command ${hex(command)} is not in the "${this.version}" command set, so the playback did nothing for it.`);
  }

  private runLowCommand(command: number): void {
    const low = command & 0xf;
    switch (command & 0xf0) {
      case 0x00: {
        const channel = this.channels[low]!;
        // Later versions do not check the channel: a channel that is not allocated gives 0. /slop
        if (channel.valid) this.value = channel.finished ? 1 : 0;
        else if (this.version !== 'sm64') this.value = 0;
        break;
      }
      case 0x50:
        this.value -= this.readVariation();
        break;
      case 0x70:
        this.variation = s8(this.value);
        break;
      case 0x80:
        this.value = this.readVariation();
        break;
      case 0x90:
        this.channels[low]!.enable(this.script.u16());
        break;
    }
  }

  /** The game sets the variation when the sequence starts: 0, or -128 for the variation. /slop */
  private readVariation(): number {
    this.variation ??= this.environment.input(VARIATION_INPUT) ? -128 : 0;
    return this.variation;
  }

  private stateKey(): string {
    return JSON.stringify([
      this.script.key(),
      this.delay,
      this.tempo,
      this.transposition,
      this.value,
      this.variation,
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
