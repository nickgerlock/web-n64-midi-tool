import { commandRange, type Command, type Commands, type EadCommandSet } from './command-set.ts';
import { DRUM_INSTRUMENT, EAD_TICKS_PER_BEAT, s8, type Channel, type EadPlayback, type Layer, type ScriptState } from './playback.ts';

/**
 * The command set of the EAD driver in Super Mario 64 (Japan and US), from the Super Mario 64 decompilation. /slop
 * Later versions start from these commands (see changeCommands). /slop
 */

/** A script that has a value register, for branches. /slop */
interface ScriptWithValue {
  script: ScriptState;
  value: number;
}

/** The control flow commands that all three kinds of script have. /slop */
export function flowCommands<Target extends { script: ScriptState }>(): Commands<Target> {
  return {
    0xfc: ({ script }) => script.call(script.u16()),
    0xf8: ({ script }) => script.loopStart(script.u8()),
    0xf7: ({ script }) => script.loopEnd(),
    0xfb: ({ script }) => script.jump(script.u16()),
  };
}

/** A branch to an absolute address if the condition on the value is true. /slop */
export function branch<Target extends ScriptWithValue>(condition: (value: number) => boolean): Command<Target> {
  return (target) => {
    const address = target.script.u16();
    if (condition(target.value)) target.script.jump(address);
  };
}

/** The branches of the sequence and channel scripts. /slop */
function branchCommands<Target extends ScriptWithValue>(): Commands<Target> {
  return {
    0xfa: branch((value) => value === 0),
    0xf9: branch((value) => value < 0),
    0xf5: branch((value) => value >= 0),
  };
}

/** A command with a one-byte argument that has no effect on the model. /slop */
export function skipU8<Target extends { script: ScriptState }>(): Command<Target> {
  return ({ script }) => {
    script.u8();
  };
}

/** A command with no argument and no effect on the model. /slop */
export const nothing: Command<unknown> = () => {};

const sequence: Commands<EadPlayback> = {
  ...flowCommands<EadPlayback>(),
  ...branchCommands<EadPlayback>(),
  0xff: (player) => {
    if (!player.script.end()) return false;
    player.enabled = false;
    return true;
  },
  0xfd: (player) => {
    player.delay = player.script.compressedU16();
    return true;
  },
  0xfe: (player) => {
    player.delay = 1;
    return true;
  },
  // Reserve notes, and free them. /slop
  0xf2: skipU8(),
  0xf1: nothing,
  0xdf: (player) => {
    player.transposition = s8(player.script.u8());
  },
  0xde: (player) => {
    player.transposition += s8(player.script.u8());
  },
  0xdd: (player) => setTempo(player, player.script.u8() * EAD_TICKS_PER_BEAT),
  0xdc: (player) => setTempo(player, player.tempo + s8(player.script.u8()) * EAD_TICKS_PER_BEAT),
  0xdb: (player) => player.setVolume(player.script.u8() / 127),
  0xda: (player) => player.setVolume(player.fadeVolume + s8(player.script.u8()) / 127),
  0xd7: (player) => {
    const mask = player.script.u16();
    for (let index = 0; index < 16; index++) if (mask & (1 << index)) player.channels[index]!.init();
  },
  0xd6: (player) => {
    const mask = player.script.u16();
    for (let index = 0; index < 16; index++) if (mask & (1 << index)) player.channels[index]!.free();
  },
  // Mute scale, mute behavior and note allocation. /slop
  0xd5: skipU8(),
  0xd3: skipU8(),
  0xd0: skipU8(),
  // [COPY] [USER-FACING] /slop
  0xd4: (player) => player.warn('The sequence mutes itself (D4). The playback does not mute.'),
  0xd2: (player) => {
    player.shortNoteVelocities = player.script.u16();
  },
  0xd1: (player) => {
    player.shortNoteDurations = player.script.u16();
  },
  0xcc: (player) => {
    player.value = player.script.u8();
  },
  0xc9: (player) => {
    player.value &= player.script.u8();
  },
  0xc8: (player) => {
    player.value -= player.script.u8();
  },
  ...commandRange<EadPlayback>(0x00, 16, (player, command) => {
    const channel = player.channels[command & 0xf]!;
    if (channel.valid) player.value = channel.finished ? 1 : 0;
  }),
  ...commandRange<EadPlayback>(0x50, 16, (player) => {
    player.value -= player.readVariation();
  }),
  ...commandRange<EadPlayback>(0x70, 16, (player) => player.setVariation(player.value)),
  ...commandRange<EadPlayback>(0x80, 16, (player) => {
    player.value = player.readVariation();
  }),
  ...commandRange<EadPlayback>(0x90, 16, (player, command) => player.channels[command & 0xf]!.enable(player.script.u16())),
  // These commands do nothing in the driver. /slop
  ...commandRange<EadPlayback>(0x10, 16, nothing),
  ...commandRange<EadPlayback>(0x20, 16, nothing),
  ...commandRange<EadPlayback>(0x40, 16, nothing),
  ...commandRange<EadPlayback>(0x60, 16, nothing),
  ...commandRange<EadPlayback>(0xa0, 16, nothing),
};

/** The frequency scale of a pitch bend command: the value is from -127 to 127, for up to `semitones` semitones. /slop */
export function bendFrequencyScale(value: number, semitones: number): number {
  return 2 ** ((Math.max(s8(value), -127) / 127) * (semitones / 12));
}

export function setTempo(player: EadPlayback, tempo: number): void {
  player.tempo = tempo > player.commands.maxTempo ? player.commands.maxTempo : tempo <= 0 ? 1 : tempo;
}

/** A channel command that sets a setting and sends the change to the tracks. /slop */
function setting(change: (channel: Channel) => void): Command<Channel> {
  return (channel) => {
    change(channel);
    channel.player.channelChanged(channel);
  };
}

const channel: Commands<Channel> = {
  ...flowCommands<Channel>(),
  ...branchCommands<Channel>(),
  0xff: (channel) => {
    if (!channel.script.end()) return false;
    channel.disable();
    return true;
  },
  0xfe: () => true,
  0xfd: (channel) => {
    channel.delay = channel.script.compressedU16();
    return true;
  },
  0xf3: (channel) => {
    channel.stopScript = true;
    return true;
  },
  0xf6: ({ script }) => script.pop(),
  // Reserve notes, and free them. /slop
  0xf2: skipU8(),
  0xf1: nothing,
  0xc2: (channel) => {
    channel.dynTable = channel.script.u16();
  },
  0xc5: (channel) => {
    if (channel.value !== -1) channel.dynTable = channel.dynTableEntry(channel.value);
  },
  0xc1: (channel) => channel.setInstrument(channel.script.u8()),
  0xc3: (channel) => {
    channel.largeNotes = false;
  },
  0xc4: (channel) => {
    channel.largeNotes = true;
  },
  0xdf: setting((channel) => {
    channel.volume = channel.script.u8() / 127;
  }),
  0xe0: setting((channel) => {
    channel.volumeScale = channel.script.u8() / 128;
  }),
  0xde: setting((channel) => {
    channel.freqScale = channel.script.u16() / 32768;
  }),
  0xd3: setting((channel) => {
    channel.freqScale = bendFrequencyScale(channel.script.u8(), 12);
  }),
  0xdd: setting((channel) => {
    channel.pan = channel.script.u8() / 128;
  }),
  0xdc: (channel) => {
    channel.panChannelWeight = channel.script.u8() / 128;
  },
  0xdb: (channel) => {
    channel.transposition = s8(channel.script.u8());
  },
  0xda: (channel, command) => channel.setFormatSpecific(command, 'envelope', 2),
  0xd9: (channel, command) => channel.setFormatSpecific(command, 'release rate', 1),
  0xd2: (channel, command) => channel.setFormatSpecific(command, 'sustain', 1),
  0xd8: setting((channel) => {
    channel.vibratoExtent = channel.script.u8() * 8;
  }),
  0xd7: setting((channel) => {
    channel.vibratoRate = channel.script.u8() * 32;
  }),
  // A gradual change of vibrato extent or rate. The model keeps only the target value. /slop
  0xe2: setting((channel) => {
    channel.script.u8();
    channel.vibratoExtent = channel.script.u8() * 8;
    channel.script.u8();
  }),
  0xe1: setting((channel) => {
    channel.script.u8();
    channel.vibratoRate = channel.script.u8() * 32;
    channel.script.u8();
  }),
  0xe3: setting((channel) => {
    channel.vibratoDelay = channel.script.u8() * 16;
  }),
  // Updates per frame, stereo effects and note allocation: they have no effect on the model. /slop
  0xd6: skipU8(),
  0xd0: skipU8(),
  0xd1: skipU8(),
  0xd4: setting((channel) => {
    channel.reverb = channel.script.u8();
  }),
  0xc6: (channel) => {
    const bank = channel.player.bank(channel.script.u8());
    if (bank === undefined) return;
    channel.bank = bank;
    channel.player.channelChanged(channel);
  },
  0xc7: (channel) => {
    const add = channel.script.u8();
    const address = channel.script.u16();
    channel.player.write(address, (channel.value + add) & 0xff, channel.script.owner);
  },
  0xc8: (channel) => {
    channel.value = s8(channel.value - channel.script.u8());
  },
  0xc9: (channel) => {
    channel.value = s8(channel.value & s8(channel.script.u8()));
  },
  0xcc: (channel) => {
    channel.value = s8(channel.script.u8());
  },
  0xca: (channel) => {
    channel.muteBehavior = channel.script.u8();
  },
  0xcb: (channel) => {
    const address = (channel.script.u16() + channel.value) & 0xffff;
    channel.player.checkAddress(address, channel.script.owner);
    channel.value = s8(channel.player.data[address]!);
  },
  0xe4: (channel) => {
    if (channel.value !== -1) channel.script.call(channel.dynTableEntry(channel.value));
  },
  ...commandRange<Channel>(0x00, 16, (channel, command) => {
    const layer = (command & 0xf) < 4 ? channel.layers[command & 0xf] : null;
    if (layer) channel.value = layer.finished ? 1 : 0;
  }),
  ...commandRange<Channel>(0x70, 16, (channel, command) => {
    if ((command & 0xf) < 8) channel.io[command & 0xf] = channel.value;
  }),
  ...commandRange<Channel>(0x80, 16, (channel, command) => {
    const port = command & 0xf;
    if (port >= 8) return;
    channel.value = channel.io[port]!;
    if (port < 4) channel.io[port] = -1;
  }),
  ...commandRange<Channel>(0x50, 16, (channel, command) => {
    if ((command & 0xf) < 8) channel.value = s8(channel.value - channel.io[command & 0xf]!);
  }),
  ...commandRange<Channel>(0x90, 16, (channel, command) => {
    const address = channel.script.u16();
    if ((command & 0xf) < 4) channel.setLayer(command & 0xf, address);
  }),
  ...commandRange<Channel>(0xa0, 16, (channel, command) => {
    if ((command & 0xf) < 4) channel.freeLayer(command & 0xf);
  }),
  ...commandRange<Channel>(0xb0, 16, (channel, command) => {
    if (channel.value !== -1 && (command & 0xf) < 4) channel.setLayer(command & 0xf, channel.dynTableEntry(channel.value));
  }),
  // Note priority: it has no effect on the model. /slop
  ...commandRange<Channel>(0x60, 16, nothing),
  ...commandRange<Channel>(0x10, 16, (channel, command) => channel.player.channels[command & 0xf]!.enable(channel.script.u16())),
  ...commandRange<Channel>(0x20, 16, (channel, command) => channel.player.channels[command & 0xf]!.disable()),
  ...commandRange<Channel>(0x30, 16, (channel, command) => {
    const port = channel.script.u8();
    if (port < 8) channel.player.channels[command & 0xf]!.io[port] = channel.value;
  }),
  ...commandRange<Channel>(0x40, 16, (channel, command) => {
    const port = channel.script.u8();
    if (port < 8) channel.value = channel.player.channels[command & 0xf]!.io[port]!;
  }),
};

const layer: Commands<Layer> = {
  ...flowCommands<Layer>(),
  0xff: (layer) => {
    if (!layer.script.end()) return false;
    layer.disable();
    return true;
  },
  0xc0: (layer) => {
    layer.delay = layer.script.compressedU16();
    layer.released = true;
    return true;
  },
  0xc1: (layer) => {
    layer.velocity = layer.script.u8();
  },
  0xca: (layer) => {
    layer.pan = layer.script.u8() / 128;
  },
  0xc2: (layer) => {
    layer.transposition = s8(layer.script.u8());
  },
  0xc9: (layer) => {
    layer.noteDuration = layer.script.u8();
  },
  0xc4: (layer) => {
    layer.continuousNotes = true;
    layer.release();
  },
  0xc5: (layer) => {
    layer.continuousNotes = false;
    layer.release();
  },
  0xc3: (layer) => {
    layer.shortNoteDefaultPlayPercentage = layer.script.compressedU16();
  },
  // A layer cannot select drums or synthetic waves in this version. /slop
  0xc6: (layer) => {
    const instrument = layer.script.u8();
    if (instrument < DRUM_INSTRUMENT) layer.instrument = instrument;
  },
  0xc7: (layer) => {
    const player = layer.channel.player;
    const mode = layer.script.u8();
    let target = (layer.script.u8() + layer.channel.transposition + layer.transposition + player.transposition) & 0xff;
    if (target >= 0x80) target = 0;
    const special = (mode & 0x80) !== 0;
    const time = special ? layer.script.u8() : layer.script.compressedU16();
    layer.portamento = { mode: mode & 0x7f, special, target, time };
  },
  0xc8: (layer) => {
    layer.portamento.mode = 0;
  },
  ...commandRange<Layer>(0xd0, 16, (layer, command) => {
    layer.velocity = layer.channel.player.shortNoteVelocity(command & 0xf);
  }),
  ...commandRange<Layer>(0xe0, 16, (layer, command) => {
    layer.noteDuration = layer.channel.player.shortNoteDuration(command & 0xf);
  }),
};

export const superMario64Commands: EadCommandSet = {
  // [COPY] [USER-FACING] /slop
  name: 'Super Mario 64',
  sequence,
  channel,
  layer,
  // 4 audio updates in each frame, 60 frames each second (NTSC). /slop
  maxTempo: 14360,
  notesNeedChannelInstrument: true,
  glidesFromNoteToTarget: true,
  inputs: 'variationOnOff',
};
