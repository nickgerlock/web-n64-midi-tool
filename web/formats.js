// A dictionary with the following mapping:
// - each key is a converter (a function in the N64MIDITool library which converts certain formats)
// - each value is a short, human-readable name representing the format that converter handles
const CONVERTERS = {
  GEMidiToMidi: 'Compressed MIDI',
  BTMidiToMidi: "Compressed-MIDI (Banjo Tooie's variant)",
  EADMusicToMidi: "Nintendo EAD sequence format (Mario, Zelda, Star Fox).",
  SngToMidi: 'SNG format',
  Factor5ToMidi: "Factor 5's MusyX format.",
  KonamiToMidi: "Konami",
  PaperMarioToMidi: "Paper Mario's format",
  SSEQToMidi: 'SSEQ',
  MKProtoSSEQToMidi: 'SSEQ (early prototype variant).',
  MIDxMidiToMidi: 'MIDx sequence format.',
  DuckDodgersMidiToMidi: "Duck Dodgers' sequence format.",
  ZTRKToMidi: 'ZTRK sequence format.',
};

// Currently unused: maps each converter to a long description which was written by AI and fucking sucks.
const CONVERTERS_LONG = {
  GEMidiToMidi: 'Compressed MIDI-based sequences following the N64 SDK\'s sequence format. Used by Rare and many other developers.',
  BTMidiToMidi: "Banjo-Tooie's variant of the compressed-MIDI format, with a variable number of tracks.",
  EADMusicToMidi: "Nintendo EAD's own sequence format (Mario, Zelda, Star Fox).",
  SngToMidi: 'Sng sequence format, shared by many third-party games. The variants differ in how the data is stored or compressed.',
  Factor5ToMidi: "Factor 5's MusyX song format.",
  KonamiToMidi: "Konami's sequence format.",
  PaperMarioToMidi: "Paper Mario's music format.",
  SSEQToMidi: 'SSEQ sequence format.',
  MKProtoSSEQToMidi: 'SSEQ sequence format (early prototype variant).',
  MIDxMidiToMidi: 'MIDx sequence format.',
  DuckDodgersMidiToMidi: "Duck Dodgers' sequence format.",
  ZTRKToMidi: 'ZTRK sequence format.',
};

// A dictionary listing format types which N64MIDITool does not need to convert.
const EXTRACTED = {
  Midi: 'Standard MIDI file stored in the ROM; extracted as-is.',
  MidiLZSSWilliams: 'Standard MIDI file, LZSS-compressed in the ROM; extracted.',
  TitusMidi: 'MIDI data as stored by Titus games; extracted.',
  DCM: 'DCM tracker module stored in the ROM; extracted (.dcm).',
  LZSamplesDCM: 'DCM tracker module with LZ-compressed samples; extracted (.dcm).',
  Aidyn: 'DCM tracker module (Aidyn Chronicles); extracted (.dcm).',
  SmpOffsetAidDebug: 'DCM tracker module (Aidyn Chronicles debug variant); extracted (.dcm).',
  ImpulseTracker: 'Impulse Tracker module stored in the ROM; extracted (.it).',
  MultipartZLibXMFastTracker2: 'FastTracker 2 module, zlib-compressed in parts; extracted (.xm).',
};

// A dictionary listing types which are yet unsupported by this web tool.
// TODO: I think this may be innaccurate, as I don't think seq64 is actually used for anything by N64MIDITool anymore.
const UNSUPPORTED = {
  Seq64Mario: 'needs seq64.exe',
  Seq64Zelda: 'needs seq64.exe',
  Yaz0Seq64: 'needs seq64.exe',
  ZipSng: 'needs 7z.exe',
};

const TYPE_CONVERTER = {
  BanjoTooie: 'BTMidiToMidi',
  DuckDodgers: 'DuckDodgersMidiToMidi',
  Konami: 'KonamiToMidi',
  MIDx: 'MIDxMidiToMidi',
  MKPROTOSSEQ: 'MKProtoSSEQToMidi',
  PaperMario: 'PaperMarioToMidi',
  SSEQ: 'SSEQToMidi',
  ZLIBSSEQ: 'SSEQToMidi',
  ZTRK: 'ZTRKToMidi',
  RNCMidi: 'GEMidiToMidi',
  RNCSeq: 'GEMidiToMidi',
  RobotechN64Midi: 'GEMidiToMidi',
};
for (const t of ['EADMario', 'EADStarFox', 'EADZelda', 'Yaz0EADZelda', 'ZLibEADZelda', 'Seq64Mario', 'Seq64Zelda'])
  TYPE_CONVERTER[t] = 'EADMusicToMidi';
for (const t of ['Factor5Zlb', 'Factor5ZlbGCStyle', 'Factor5LZGCStyle', 'Factor5ZlbNoHeaderGCStyle'])
  TYPE_CONVERTER[t] = 'Factor5ToMidi';

// The Sng family, as the original dialog lists it for its option rules.
export const SNG_FAMILY = new Set([
  'Sng', 'BlitzSng', 'RNCSng', 'ASMICSng', 'SnowSng', 'ARISng', 'ArmySargeSng', 'ArmySarge2Sng',
  'Quake2Sng', 'TazSng', 'FLA2Sng', 'RNCSngOffset', 'LZSS_0BSng', 'LZSS_0Sng', 'AVL_0Sng',
  'VigilanteSng', 'ViewpointSng', 'RugratsSng', 'MultiPartTigSng', 'ZLibSng', 'ZLibIndexedSng',
  'MarioTennisSng', 'Yay0Sng', 'ZipSng',
]);
for (const t of SNG_FAMILY) TYPE_CONVERTER[t] = 'SngToMidi';
TYPE_CONVERTER.HexenSng = 'SngToMidi';

// Returns { converter, description, unsupported } for a format type
// (the converter is kept for the tests and for reference; the page doesn't show it).
// Types not matched by any branch of ExportToMidi (Uncompressed, GoldenEye,
// PerfectDark, BanjoKazooie, DonkeyKong, MarioParty, ...) fall through to its
// final branch, which uses GEMidiToMidi.
export function describeFormat(type) {
  if (EXTRACTED[type]) return { converter: null, description: EXTRACTED[type], unsupported: null };
  const converter = TYPE_CONVERTER[type] || 'GEMidiToMidi';
  return { converter, description: CONVERTERS[converter], unsupported: UNSUPPORTED[type] || null };
}

// Which export options the original dialog shows for a format type
// (N64MidiToolDlg.cpp, after "Load ROM"). Hidden options use their defaults.
export function visibleOptions(type) {
  return {
    separateByInstrument: SNG_FAMILY.has(type) || ['Konami', 'PaperMario', 'Factor5Zlb', 'Factor5ZlbGCStyle', 'Factor5LZGCStyle', 'Factor5ZlbNoHeaderGCStyle'].includes(type),
    writeOutLoops: type === 'Konami',
    extendTracks: !SNG_FAMILY.has(type),
    pitchBend: ['BanjoKazooie', 'BanjoTooie', 'DonkeyKong'].includes(type),
    debugText: true,
  };
}
