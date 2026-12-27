import { changeCommands, commandRange, type EadCommandSet } from './command-set.ts';
import { marioKart64Commands } from './mario-kart-64.ts';
import { EAD_TICKS_PER_BEAT, s8, type Channel, type EadPlayback, type Layer } from './playback.ts';
import { bendFrequencyScale, skipU8 } from './super-mario-64.ts';

/**
 * The command set of the EAD driver in Star Fox 64, from the Star Fox 64 decompilation. These are the changes from /slop
 * Mario Kart 64. /slop
 */

/** The value that the sample load command writes to the port when the sample is loaded. /slop */
const SAMPLE_LOADED = 1;

const sequence = changeCommands<EadPlayback>(marioKart64Commands.sequence, {
  // A change that the driver adds to the tempo, not a change of the tempo itself. /slop
  0xdc: (player) => {
    player.tempoChange = s8(player.script.u8()) * EAD_TICKS_PER_BEAT;
  },
});

const channel = changeCommands<Channel>(marioKart64Commands.channel, {
  // Stops another channel. /slop
  0xcd: (channel) => {
    const index = channel.script.u8();
    if (index < 16) channel.player.channels[index]!.disable();
  },
  // A value of 16 bits, and a command that writes it into the sequence data. /slop
  0xce: (channel) => {
    channel.storedValue = channel.script.u16();
  },
  0xcf: (channel) => {
    const address = channel.script.u16();
    channel.player.write(address, channel.storedValue >> 8, channel.script.owner);
    channel.player.write(address + 1, channel.storedValue & 0xff, channel.script.owner);
  },
  // Reverb index: it has no effect on the model. /slop
  0xed: skipU8(),
  // A pitch bend of up to 2 semitones. /slop
  0xee: (channel) => {
    channel.freqScale = bendFrequencyScale(channel.script.u8(), 2);
    channel.player.channelChanged(channel);
  },
  // Loads a sample of the bank. The playback takes the load as done at once. /slop
  ...commandRange<Channel>(0x10, 16, (channel, command) => {
    if ((command & 0xf) < 8) channel.io[command & 0xf] = SAMPLE_LOADED;
  }),
  // Starts another channel: in earlier versions this was 1X, and 2X stopped a channel. /slop
  ...commandRange<Channel>(0x20, 16, (channel, command) => channel.player.channels[command & 0xf]!.enable(channel.script.u16())),
});

const layer = changeCommands<Layer>(marioKart64Commands.layer, {
  // Stereo effects: they have no effect on the model. /slop
  0xcd: skipU8(),
});

export const starFox64Commands: EadCommandSet = {
  // [COPY] [USER-FACING] /slop
  name: 'Star Fox 64',
  sequence,
  channel,
  layer,
  // 3 audio updates in each frame, 60 frames each second (NTSC). /slop
  maxTempo: 10770,
  notesNeedChannelInstrument: false,
  glidesFromNoteToTarget: true,
  inputs: 'variationByte',
};
