// Format types (the ini's `:type=` values) and what the library does with
// each, taken from CMidiParse::ExportToMidi (vendor/.../MidiParse.cpp).
// Each type uses one converter; many types share a converter and differ only
// in how the data is stored or compressed in the ROM.

const CONVERTERS = {
  GEMidiToMidi: 'MIDI-based sequences in which repeated passages are stored as back-references, with a 16-track header (the layout of the N64 SDK\'s sequence format). Used by Rare and many other developers.',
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

// Types the library doesn't convert: it extracts a file stored in the ROM.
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

// Types whose export needs a program the web build can't run.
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
