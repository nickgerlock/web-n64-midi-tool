import { failure, success } from '../../result.ts';
import type { ProgramSequenceFormat } from '../sequence-format.ts';
import type { SequenceInput, SequenceProgram } from '../sequence-program.ts';
import type { EadCommandSet } from './command-set.ts';
import { marioKart64Commands } from './mario-kart-64.ts';
import { EAD_TICKS_PER_BEAT, EadPlayback, PORT_COUNT, portInput, VARIATION_INPUT } from './playback.ts';
import { majorasMaskCommands } from './majoras-mask.ts';
import { ocarinaOfTimeCommands } from './ocarina-of-time.ts';
import { starFox64Commands } from './star-fox-64.ts';
import { superMario64Commands } from './super-mario-64.ts';

export { EAD_KEY_OFFSET, EAD_PITCH_BEND_RANGE, EAD_TICKS_PER_BEAT } from './playback.ts';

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
  /** The version of the command set. The default is "superMario64". /slop */
  version?: EadVersion;
}

/**
 * The versions of the command set, from the oldest. Each version has the name of the first game that uses it: /slop
 * - `superMario64`: Super Mario 64 (Japan and US). /slop
 * - `marioKart64`: Mario Kart 64, and almost the same in the European Super Mario 64. It changes the meaning of some /slop
 *   commands (for example 6X is a short delay, not a note priority) and adds others. /slop
 * - `starFox64`: Star Fox 64. It changes the commands that start and stop other channels, and the tempo change. /slop
 * - `ocarinaOfTime`: Ocarina of Time. It has a new layout of the channel commands below 0xC0, random numbers, and /slop
 *   eight ports of the sequence in place of the variation. /slop
 * - `majorasMask`: Majora's Mask. It adds commands that mute channels and change the value, and delays of 0 do not wait. /slop
 */
export type EadVersion = 'superMario64' | 'marioKart64' | 'starFox64' | 'ocarinaOfTime' | 'majorasMask';

const COMMAND_SETS = {
  superMario64: superMario64Commands,
  marioKart64: marioKart64Commands,
  starFox64: starFox64Commands,
  ocarinaOfTime: ocarinaOfTimeCommands,
  majorasMask: majorasMaskCommands,
} as const satisfies Record<EadVersion, EadCommandSet>;

/** All versions, from the oldest. /slop */
export const EAD_VERSIONS = Object.keys(COMMAND_SETS) as readonly EadVersion[];

/** Gives the name of a version for messages, for example "Super Mario 64". /slop */
export function eadVersionName(version: EadVersion): string {
  return COMMAND_SETS[version].name;
}

export const eadFormat: ProgramSequenceFormat<EadParams> = {
  id: 'ead',
  load(data, params) {
    // [COPY] [USER-FACING] /slop
    if (data.length === 0) return failure('The sequence has no data.');
    const commands = COMMAND_SETS[params.version ?? 'superMario64'];
    const program: SequenceProgram = {
      ticksPerBeat: EAD_TICKS_PER_BEAT,
      inputs: inputsOf(commands),
      start: (environment) => new EadPlayback(data, params, environment, commands),
    };
    return success(program);
  },
};

/** The inputs of a sequence: the values that the game gives to it (see EadCommandSet.inputs). /slop */
function inputsOf(commands: EadCommandSet): SequenceInput[] {
  // The driver sets these values to -1 when the game starts. The game can change them with a command. /slop
  const byte = (id: string, name: string): SequenceInput => ({ id, name, defaultValue: -1, minimum: -128, maximum: 127 });
  switch (commands.inputs) {
    case 'variationOnOff':
      // [COPY] [USER-FACING] /slop
      return [{ id: VARIATION_INPUT, name: 'Variation (the game selects it when the sequence starts)', defaultValue: 0, minimum: 0, maximum: 1 }];
    case 'variationByte':
      return [byte(VARIATION_INPUT, 'Variation value (the game can set it before or while the sequence plays)')];
    case 'ports':
      return Array.from({ length: PORT_COUNT }, (_, port) => byte(portInput(port), `Port ${port} (the game can set it before or while the sequence plays)`));
  }
}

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
  for (const version of EAD_VERSIONS) {
    const found = testVersion(version, sequences, true);
    if (found.unknownCommands === 0 && found.errors === 0) return found;
  }
  // No version is free of problems: count all problems of each version, to compare them. /slop
  const problems = (found: FoundEadVersion) => found.unknownCommands + found.errors;
  return EAD_VERSIONS.map((version) => testVersion(version, sequences, false)).reduce((best, found) =>
    problems(found) < problems(best) ? found : best,
  );
}

/** Plays the sequences with a version. If `stopAtProblem` is true, it stops at the first sequence with a problem. /slop */
function testVersion(version: EadVersion, sequences: readonly Uint8Array[], stopAtProblem: boolean): FoundEadVersion {
  const found: FoundEadVersion = { version, unknownCommands: 0, errors: 0 };
  for (const data of sequences) {
    if (data.length === 0) continue;
    const playback = new EadPlayback(data, { version }, { input: () => 0, random: () => 0 }, COMMAND_SETS[version]);
    for (let tick = 0; tick < VERSION_TEST_TICKS; tick++) {
      const played = playback.step();
      if (played.error !== undefined) found.errors++;
      if (played.finished) break;
    }
    found.unknownCommands += playback.unknownCommands;
    if (stopAtProblem && (found.unknownCommands > 0 || found.errors > 0)) break;
  }
  return found;
}
