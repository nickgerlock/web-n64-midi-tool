import { changeCommands, type EadCommandSet } from './command-set.ts';
import { dataU16, ocarinaOfTimeCommands, randomPointer } from './ocarina-of-time.ts';
import { s8, type Channel, type EadPlayback, type Layer } from './playback.ts';
import { skipU8 } from './super-mario-64.ts';

/**
 * The command set of the EAD driver in Majora's Mask, from the Majora's Mask decompilation (its "MML" version). /slop
 * These are the changes from Ocarina of Time. /slop
 */

const sequence = changeCommands<EadPlayback>(ocarinaOfTimeCommands.sequence, {
  // Jumps to an address from a table, at the index of the value. /slop
  0xc2: (player) => {
    const table = player.script.u16();
    if (player.value !== -1) player.script.jump(dataU16(player, table + player.value * 2, player.script.owner));
  },
  // Mutes the channels from a mask in a table, at the index of the value: bit 0 is channel 0. /slop
  0xc3: (player) => {
    const table = player.script.u16();
    if (player.value === -1) return;
    const mask = dataU16(player, table + player.value * 2, player.script.owner);
    player.channels.forEach((channel, index) => {
      channel.muted = ((mask >> index) & 1) === 1;
    });
  },
});

const channel = changeCommands<Channel>(ocarinaOfTimeCommands.channel, {
  // A channel delay of 0 does not wait: the script continues. /slop
  0x00: (channel) => {
    channel.delay = 0;
  },
  // Jumps to an address from the dynamic table, at the index of the value. /slop
  0xc5: (channel) => {
    if (channel.value !== -1) channel.script.jump(channel.dynTableEntry(channel.value));
  },
  // A0 to A3 read and write the state of a sound effect channel. Music channels have no such state, so these /slop
  // commands do nothing. /slop
  0xa0: ({ script }) => {
    script.u16();
  },
  0xa1: () => {},
  0xa2: ({ script }) => {
    script.u16();
  },
  0xa3: () => {},
  // Surround effect: it has no effect on the model. /slop
  0xa4: skipU8(),
  0xa5: (channel) => {
    channel.value = s8(channel.value + channel.index);
  },
  // Writes the value plus an amount into the data, at an address plus the number of the channel. /slop
  0xa6: (channel) => {
    const add = channel.script.u8();
    const address = (channel.script.u16() + channel.index) & 0xffff;
    channel.player.write(address, (channel.value + add) & 0xff, channel.script.owner);
  },
  // Shifts the value: bits 0 to 3 give the distance, bit 7 shifts right, bit 6 keeps the sign bit. /slop
  0xa7: (channel) => {
    const argument = channel.script.u8();
    const value = channel.value & 0xff;
    let shifted = (argument & 0x80 ? value >> (argument & 0xf) : value << (argument & 0xf)) & 0xff;
    if (argument & 0x40) shifted = (shifted & 0x7f) | (value & 0x80);
    channel.value = s8(shifted);
  },
  0xa8: randomPointer,
  // The start position in the sample: it has no effect on the model. /slop
  0xbd: ({ script }) => {
    script.u16();
  },
  // Calls a function of the game code, which can change the value. The playback keeps the value. /slop
  0xbe: (channel) => {
    const index = channel.script.u8();
    // [COPY] [USER-FACING] /slop
    channel.player.warn(`A channel calls function ${index} of the game (BE). The playback does not know what the function does.`);
  },
});

const layer = changeCommands<Layer>(ocarinaOfTimeCommands.layer, {
  // A layer delay of 0 does not wait: the script continues. /slop
  0xc0: (layer) => {
    layer.delay = layer.script.compressedU16();
    layer.released = true;
    return layer.delay !== 0;
  },
  // These commands have no effect on the model. /slop
  0xf0: ({ script }) => {
    script.u16();
  },
  0xf1: skipU8(),
});

export const majorasMaskCommands: EadCommandSet = {
  ...ocarinaOfTimeCommands,
  name: "Majora's Mask",
  sequence,
  channel,
  layer,
  zeroDelayDoesNotWait: true,
};
