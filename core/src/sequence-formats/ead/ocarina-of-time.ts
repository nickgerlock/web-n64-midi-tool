import { changeCommands, commandRange, type Command, type CommandChanges, type EadCommandSet } from './command-set.ts';
import { relativeBranch } from './mario-kart-64.ts';
import { s8, type Channel, type EadPlayback, type Layer, type ScriptState } from './playback.ts';
import { starFox64Commands } from './star-fox-64.ts';
import { branch, bendFrequencyScale, nothing, skipU8 } from './super-mario-64.ts';

/**
 * The command set of the EAD driver in Ocarina of Time, from the Ocarina of Time decompilation (its "MML" version). /slop
 * These are the changes from Star Fox 64. The commands below 0xC0 of the channel script have a new layout, and the /slop
 * sequence has eight ports, which the game sets, in place of the variation. /slop
 */

/** The value that a load command writes to a port when the load is done. /slop */
const LOAD_DONE = 0;
/** The value that the sample load command writes to a port when the sample is loaded. /slop */
const SAMPLE_LOADED = 1;

/** Removes the commands from `first` up to (but not including) `end`. /slop */
function removeRange<Target>(first: number, end: number): CommandChanges<Target> {
  const changes: Record<number, null> = {};
  for (let number = first; number < end; number++) changes[number] = null;
  return changes;
}

/** A channel command that the version does not have, but whose arguments the driver reads (it does nothing). /slop */
export function unknownWithArguments(length: number): Command<Channel> {
  return (channel, command) => {
    channel.player.unknownCommand('channel', command);
    for (let index = 0; index < length; index++) channel.script.u8();
  };
}

/** A random value as the driver gives it: the low 16 bits of the random number, or the remainder by `divisor`. /slop */
export function randomValue(player: EadPlayback, divisor: number): number {
  const random = player.random32();
  return divisor === 0 ? random & 0xffff : random % divisor;
}

/** The control flow commands that all scripts have in this version (they share one function in the driver). /slop */
function flowCommands<Target extends { script: ScriptState; value: number }>(): CommandChanges<Target> {
  return {
    0xf6: ({ script }) => script.pop(),
    0xf5: branch((value) => value >= 0),
    0xf9: branch((value) => value < 0),
    0xfa: branch((value) => value === 0),
    0xf4: relativeBranch(() => true),
    0xf3: relativeBranch((value) => value === 0),
    0xf2: relativeBranch((value) => value < 0),
  };
}

const sequence = changeCommands<EadPlayback>(starFox64Commands.sequence, {
  ...removeRange<EadPlayback>(0x00, 0xc0),
  ...flowCommands<EadPlayback>(),
  0xf1: skipU8(),
  0xf0: nothing,
  // In this version the value of the sequence script has 8 bits (in earlier versions it has 32 bits). /slop
  0xcc: (player) => {
    player.value = s8(player.script.u8());
  },
  0xc9: (player) => {
    player.value = s8(player.value & player.script.u8());
  },
  0xc8: (player) => {
    player.value = s8(player.value - player.script.u8());
  },
  // Frees no channels in this version: the driver only reads the argument. /slop
  0xd6: ({ script }) => {
    script.u16();
  },
  0xcd: (player) => {
    const table = player.script.u16();
    if (player.value === -1 || player.script.stack.length === 3) return;
    player.script.call(dataU16(player, table + player.value * 2, player.script.owner));
  },
  0xce: (player) => {
    const divisor = player.script.u8();
    const random = player.random32() >>> 2;
    player.value = s8(divisor === 0 ? random & 0xff : random % divisor);
  },
  0xc7: (player) => {
    const add = player.script.u8();
    const address = player.script.u16();
    player.write(address, (player.value + add) & 0xff, player.script.owner);
  },
  // Stops the sequence script. Then the driver does not run the channels either, so the sequence ends. /slop
  0xc6: (player) => {
    // [COPY] [USER-FACING] /slop
    player.warn('The sequence stops its script (C6). The playback ends the sequence there.');
    player.enabled = false;
    return true;
  },
  // The script counter has no effect on the model. /slop
  0xc5: ({ script }) => {
    script.u16();
  },
  0xef: ({ script }) => {
    script.u16();
    script.u8();
  },
  // Starts a sequence on a sequence player. On the same player (0xFF), the new sequence replaces this one. /slop
  0xc4: (player) => {
    const target = player.script.u8();
    const sequenceId = player.script.u8();
    // [COPY] [USER-FACING] /slop
    player.warn(`The sequence starts sequence ${sequenceId} (C4). The playback does not play other sequences.`);
    if (target !== 0xff) return false;
    player.enabled = false;
    return true;
  },
  ...commandRange<EadPlayback>(0x00, 16, (player, command) => {
    player.value = player.channels[command & 0xf]!.enabled ? 0 : 1;
  }),
  ...commandRange<EadPlayback>(0x40, 16, (player, command) => player.channels[command & 0xf]!.disable()),
  ...commandRange<EadPlayback>(0x50, 16, (player, command) => {
    player.value = s8(player.value - player.readPort(command & 0xf));
  }),
  ...commandRange<EadPlayback>(0x70, 16, (player, command) => player.writePort(command & 0xf, player.value)),
  ...commandRange<EadPlayback>(0x80, 16, (player, command) => {
    const port = command & 0xf;
    player.value = player.readPort(port);
    if (port < 2) player.writePort(port, -1);
  }),
  ...commandRange<EadPlayback>(0x90, 16, (player, command) => player.channels[command & 0xf]!.enable(player.script.u16())),
  ...commandRange<EadPlayback>(0xa0, 16, (player, command) => {
    const offset = player.script.s16();
    player.channels[command & 0xf]!.enable(player.script.pc + offset);
  }),
  // Loads a sound bank or another sequence. The playback takes the load as done at once. /slop
  ...commandRange<EadPlayback>(0x60, 16, (player, command) => {
    player.script.u8();
    player.script.u8();
    player.writePort(command & 0xf, LOAD_DONE);
  }),
  ...commandRange<EadPlayback>(0xb0, 16, (player, command) => {
    const sequenceId = player.script.u8();
    player.script.u16();
    // [COPY] [USER-FACING] /slop
    player.warn(`The sequence loads sequence ${sequenceId} into its data (BX). The playback does not do this.`);
    player.writePort(command & 0xf, LOAD_DONE);
  }),
});

/** The number of layers of a channel in this version. /slop */
const LAYER_COUNT = 4;

/**
 * The index of the layer of a command from 0x78 to 0x9F. The commands for layers 4 to 7 use layer 0, because the /slop
 * channel has only four layers. /slop
 */
function layerIndex(channel: Channel, command: number): number {
  const index = command & 7;
  if (index < LAYER_COUNT) return index;
  // [COPY] [USER-FACING] /slop
  channel.player.warn(`A channel uses layer ${index}, but a channel has only ${LAYER_COUNT} layers. As in the game, the playback uses layer 0.`);
  return 0;
}

/** Reads a u16 of the sequence data, for the script of `owner`. /slop */
export function dataU16(player: EadPlayback, address: number, owner: string): number {
  address &= 0xffff;
  player.checkAddress(address + 1, owner);
  return (player.data[address]! << 8) | player.data[address + 1]!;
}

/** Sets the 16-bit pointer register to a random value in a range, plus 0x8000 (the high byte gets 0x80 added). /slop */
export const randomPointer: Command<Channel> = (channel) => {
  const divisor = channel.script.u16();
  const add = channel.script.u16();
  const value = (randomValue(channel.player, divisor) + add) & 0xffff;
  channel.storedValue = ((((value >> 8) + 0x80) & 0xff) << 8) | (value & 0xff);
};

const channel = changeCommands<Channel>(starFox64Commands.channel, {
  ...removeRange<Channel>(0x00, 0xc0),
  ...flowCommands<Channel>(),
  // The driver reads one argument for these commands and does nothing. /slop
  0xd5: unknownWithArguments(1),
  0xd6: unknownWithArguments(1),
  0xef: unknownWithArguments(3),
  // Gain: it has no effect on the model. /slop
  0xed: skipU8(),
  0xec: (channel) => {
    channel.vibratoExtent = 0;
    channel.vibratoRate = 0;
    channel.freqScale = 1;
    channel.formatSpecific.delete(0xd2);
    channel.player.channelChanged(channel);
  },
  // Filters: they have no effect on the model. /slop
  0xb0: ({ script }) => {
    script.u16();
  },
  0xb1: nothing,
  0xb3: skipU8(),
  0xbb: ({ script }) => {
    script.u8();
    script.u16();
  },
  // Commands of the 16-bit pointer register (storedValue). /slop
  0xb2: (channel) => {
    channel.storedValue = dataU16(channel.player, channel.script.u16() + channel.value * 2, channel.script.owner);
  },
  0xb4: (channel) => {
    channel.dynTable = channel.storedValue;
  },
  0xb5: (channel) => {
    channel.storedValue = dataU16(channel.player, channel.dynTable + channel.value * 2, channel.script.owner);
  },
  0xb6: (channel) => {
    const address = (channel.dynTable + channel.value) & 0xffff;
    channel.player.checkAddress(address, channel.script.owner);
    channel.value = s8(channel.player.data[address]!);
  },
  0xb7: (channel) => {
    channel.storedValue = randomValue(channel.player, channel.script.u16()) & 0xffff;
  },
  0xb8: (channel) => {
    channel.value = s8(randomValue(channel.player, channel.script.u8()));
  },
  0xbc: (channel) => {
    channel.storedValue = (channel.storedValue + channel.script.u16()) & 0xffff;
  },
  0xbd: randomPointer,
  // Random changes of velocity and gate time. The playback does not change notes at random: it gives the notes /slop
  // as the data has them. /slop
  0xb9: skipU8(),
  0xba: skipU8(),
  ...commandRange<Channel>(0x00, 16, (channel, command) => {
    channel.delay = command & 0xf;
    return true;
  }),
  ...commandRange<Channel>(0x10, 16, (channel, command) => {
    channel.io[(command & 0xf) % 8] = SAMPLE_LOADED;
  }),
  ...commandRange<Channel>(0x20, 16, (channel, command) => channel.player.channels[command & 0xf]!.enable(channel.script.u16())),
  ...commandRange<Channel>(0x30, 16, (channel, command) => {
    const port = channel.script.u8();
    if (port < 8) channel.player.channels[command & 0xf]!.io[port] = channel.value;
  }),
  ...commandRange<Channel>(0x40, 16, (channel, command) => {
    const port = channel.script.u8();
    if (port < 8) channel.value = channel.player.channels[command & 0xf]!.io[port]!;
  }),
  ...commandRange<Channel>(0x50, 16, (channel, command) => {
    if ((command & 0xf) < 8) channel.value = s8(channel.value - channel.io[command & 0xf]!);
  }),
  ...commandRange<Channel>(0x60, 16, (channel, command) => {
    const port = command & 0xf;
    if (port >= 8) return;
    channel.value = channel.io[port]!;
    if (port < 2) channel.io[port] = -1;
  }),
  ...commandRange<Channel>(0x70, 8, (channel, command) => {
    channel.io[command & 7] = channel.value;
  }),
  // Starts a layer at an address relative to the position after the command. /slop
  ...commandRange<Channel>(0x78, 8, (channel, command) => {
    const offset = channel.script.s16();
    channel.setLayer(layerIndex(channel, command), channel.script.pc + offset);
  }),
  ...commandRange<Channel>(0x80, 8, (channel, command) => {
    const layer = channel.layers[layerIndex(channel, command)];
    channel.value = layer ? (layer.finished ? 1 : 0) : -1;
  }),
  ...commandRange<Channel>(0x88, 8, (channel, command) => channel.setLayer(layerIndex(channel, command), channel.script.u16())),
  ...commandRange<Channel>(0x90, 8, (channel, command) => channel.freeLayer(layerIndex(channel, command))),
  ...commandRange<Channel>(0x98, 8, (channel, command) => {
    if (channel.value !== -1) channel.setLayer(layerIndex(channel, command), channel.dynTableEntry(channel.value));
  }),
});

/** A layer command that ends the script of the layer: in this version, a delay in a layer script disables the layer. /slop */
const disableLayer: Command<Layer> = (layer) => {
  layer.disable();
  return true;
};

const layer = changeCommands<Layer>(starFox64Commands.layer, {
  ...flowCommands<Layer>(),
  0xfd: disableLayer,
  0xfe: disableLayer,
  0xce: (layer) => {
    layer.bend = bendFrequencyScale(layer.script.u8(), 2);
    layer.channel.player.channelChanged(layer.channel);
  },
  // Release rate: it has no effect on the model. /slop
  0xcf: skipU8(),
});

export const ocarinaOfTimeCommands: EadCommandSet = {
  // [COPY] [USER-FACING] /slop
  name: 'Ocarina of Time',
  sequence,
  channel,
  layer,
  // 3 audio updates in each frame, 60 frames each second (NTSC). /slop
  maxTempo: 10770,
  notesNeedChannelInstrument: false,
  glidesFromNoteToTarget: true,
  inputs: 'ports',
  zeroDelayNotesUseSampleLength: true,
};
