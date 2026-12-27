import { changeCommands, commandRange, type Command, type EadCommandSet } from './command-set.ts';
import { FADE_MODE, s8, type Channel, type EadPlayback, type Layer, type ScriptState } from './playback.ts';
import { nothing, skipU8, superMario64Commands } from './super-mario-64.ts';

/**
 * The command set of the EAD driver in Mario Kart 64, from the Mario Kart 64 decompilation. The European Super Mario /slop
 * 64 has almost the same driver. These are the changes from Super Mario 64. /slop
 */

/** A branch by an offset from the position after the command, if the condition on the value is true. /slop */
export function relativeBranch<Target extends { script: ScriptState; value: number }>(
  condition: (value: number) => boolean,
): Command<Target> {
  return (target) => {
    const offset = s8(target.script.u8());
    if (condition(target.value)) target.script.jumpRelative(offset);
  };
}

/** The relative branches, and the commands that reserve notes and free them. /slop */
function relativeBranchCommands<Target extends { script: ScriptState; value: number }>() {
  return {
    0xf4: relativeBranch<Target>(() => true),
    0xf3: relativeBranch<Target>((value) => value === 0),
    0xf2: relativeBranch<Target>((value) => value < 0),
    0xf1: skipU8<Target>(),
    0xf0: nothing,
  };
}

/** The fade modes (DA): 0 and 1 set the time of the volume changes that follow; 2 fades out and then stops. /slop */
function setFadeMode(player: EadPlayback): void {
  const mode = player.script.u8();
  const updates = player.script.u16();
  if (mode === FADE_MODE.normal || mode === FADE_MODE.fadeOut) {
    if (player.fadeMode === FADE_MODE.fadeToStop) return;
    player.fadeTime = updates;
    player.fadeMode = mode;
  } else if (mode === FADE_MODE.fadeToStop) {
    player.fadeMode = mode;
    // With a time of 0, the game does not fade and does not stop. /slop
    if (updates === 0) return;
    player.setVolume(0, updates);
    player.stopTick = player.tick + player.updatesToTicks(updates);
  }
}

/** The volume (DB): it changes over the time that DA set. /slop */
function fadeTo(player: EadPlayback): void {
  const volume = player.script.u8() / 127;
  if (player.fadeMode === FADE_MODE.fadeToStop) return;
  if (player.fadeMode === FADE_MODE.fadeOut) {
    player.fadeMode = FADE_MODE.normal;
    player.setVolume(0);
  }
  player.setVolume(volume, player.fadeTime);
}

const sequence = changeCommands<EadPlayback>(superMario64Commands.sequence, {
  ...relativeBranchCommands<EadPlayback>(),
  0xdb: fadeTo,
  0xda: setFadeMode,
  0xd9: (player) => {
    player.fadeVolumeScale = s8(player.script.u8()) / 127;
    player.setVolume(player.fadeVolume);
  },
  // The driver does not check the channel: a channel that is not allocated gives 0. /slop
  ...commandRange<EadPlayback>(0x00, 16, (player, command) => {
    const channel = player.channels[command & 0xf]!;
    player.value = channel.valid && channel.finished ? 1 : 0;
  }),
});

const channel = changeCommands<Channel>(superMario64Commands.channel, {
  ...relativeBranchCommands<Channel>(),
  0xea: (channel) => {
    channel.stopScript = true;
    return true;
  },
  0xd6: null,
  // Note priority, reverb index and sample book: they have no effect on the model. /slop
  0xe9: skipU8(),
  0xe5: skipU8(),
  0xe6: skipU8(),
  // This command has no effect. /slop
  0xef: ({ script }) => {
    script.u16();
    script.u8();
  },
  // Eight settings from the data at an address. /slop
  0xe7: (channel) => {
    const address = channel.script.u16();
    channel.player.checkAddress(address + 7, channel.script.owner);
    channel.setParams(channel.player.data.subarray(address, address + 8));
  },
  0xe8: (channel) => channel.setParams(Array.from({ length: 8 }, () => channel.script.u8())),
  0xeb: (channel) => {
    const bank = channel.player.bank(channel.script.u8());
    if (bank !== undefined) channel.bank = bank;
    channel.setInstrument(channel.script.u8());
  },
  0xec: (channel) => {
    channel.vibratoExtent = 0;
    channel.vibratoRate = 0;
    channel.freqScale = 1;
    channel.player.channelChanged(channel);
  },
  // A layer that does not exist gives -1. /slop
  ...commandRange<Channel>(0x00, 16, (channel, command) => {
    const layer = (command & 0xf) < 4 ? channel.layers[command & 0xf] : null;
    channel.value = layer ? (layer.finished ? 1 : 0) : -1;
  }),
  // A short delay. /slop
  ...commandRange<Channel>(0x60, 16, (channel, command) => {
    channel.delay = command & 0xf;
    return true;
  }),
});

const layer = changeCommands<Layer>(superMario64Commands.layer, {
  0xf4: (layer) => layer.script.jumpRelative(s8(layer.script.u8())),
  // An envelope (address) and a release rate. The model does not keep envelopes of layers. /slop
  0xcb: ({ script }) => {
    script.u16();
    script.u8();
  },
  // "Ignore the pan of the drum." The model does not use drum pans. /slop
  0xcc: nothing,
  // A layer can select drums (0x7F) and synthetic waves. /slop
  0xc6: (layer) => {
    layer.instrument = layer.script.u8();
  },
});

export const marioKart64Commands: EadCommandSet = {
  // [COPY] [USER-FACING] /slop
  name: 'Mario Kart 64',
  sequence,
  channel,
  layer,
  // 3 audio updates in each frame, 60 frames each second (NTSC). /slop
  maxTempo: 10770,
  notesNeedChannelInstrument: false,
  glidesFromNoteToTarget: false,
  inputs: 'variationByte',
};
