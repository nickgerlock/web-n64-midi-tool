import type { Channel, EadPlayback, Layer } from './playback.ts';

/**
 * A command of a script. It reads its arguments from the script of the target. It gives true if the script stops /slop
 * for this tick (for example a delay or the end of the script). /slop
 */
export type Command<Target> = (target: Target, command: number) => boolean | void;

/** The commands of one kind of script, by command number. A command number that is not here is not known. /slop */
export type Commands<Target> = Readonly<Partial<Record<number, Command<Target>>>>;

/** The changes of a later version: new or changed commands, and null for a command that the version removed. /slop */
export type CommandChanges<Target> = Readonly<Partial<Record<number, Command<Target> | null>>>;

/** One version of the EAD command set. /slop */
export interface EadCommandSet {
  /** The name for messages, for example "Super Mario 64". /slop */
  name: string;
  sequence: Commands<EadPlayback>;
  channel: Commands<Channel>;
  /** The layer commands from 0xC0. The commands below 0xC0 are notes. /slop */
  layer: Commands<Layer>;
  /**
   * The driver runs at most one tick for each audio update, so the tempo has a maximum (in BPM × 48). It is the number /slop
   * of audio updates in a minute, divided by 60. /slop
   */
  maxTempo: number;
  /**
   * If true, a note of a channel with no instrument releases the note of the layer. If false, the note does nothing, /slop
   * and a layer with its own instrument plays the note. /slop
   */
  notesNeedChannelInstrument: boolean;
  /** If true, portamento modes 2 and 4 glide from the note to the target. If false, they do not glide. /slop */
  glidesFromNoteToTarget: boolean;
  /**
   * The values that the game gives to the sequence, which become inputs: /slop
   * - `variationOnOff`: the variation is 0, or -128 if the game plays the variation (Super Mario 64). The input is 0 or 1. /slop
   * - `variationByte`: the variation is any value from -128 to 127, and -1 if the game did not set it. /slop
   * - `ports`: eight ports (0 to 7), each from -128 to 127, and -1 if the game did not set it (Ocarina of Time). /slop
   */
  inputs: 'variationOnOff' | 'variationByte' | 'ports';
  /** If true, a note with a delay of 0 sounds for the length of its sample, which the playback does not know. /slop */
  zeroDelayNotesUseSampleLength?: boolean;
  /** If true, a layer that does not play a note and has a delay of 0 reads its next command (Majora's Mask). /slop */
  zeroDelayDoesNotWait?: boolean;
}

/** Gives the same command for `count` command numbers from `first`. /slop */
export function commandRange<Target>(first: number, count: number, command: Command<Target>): Commands<Target> {
  const commands: Record<number, Command<Target>> = {};
  for (let number = first; number < first + count; number++) commands[number] = command;
  return commands;
}

/** Gives the commands of a later version: the commands of the earlier version with the changes. /slop */
export function changeCommands<Target>(earlier: Commands<Target>, changes: CommandChanges<Target>): Commands<Target> {
  const commands: Partial<Record<number, Command<Target>>> = { ...earlier };
  for (const [number, command] of Object.entries(changes)) {
    if (command === null) delete commands[Number(number)];
    else if (command) commands[Number(number)] = command;
  }
  return commands;
}
