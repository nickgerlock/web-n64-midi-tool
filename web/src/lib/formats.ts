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
} as const satisfies Record<string, string>;

// Currently unused: maps each converter to a long description which was written by AI and fucking sucks.
export const CONVERTERS_LONG = {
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
} as const satisfies Record<string, string>;

export const FORMAT_TYPES = [
  'Aidyn', 'ARISng', 'ArmySarge2Sng', 'ArmySargeSng', 'ASMICSng', 'AVL_0Sng', 'BanjoKazooie',
  'BanjoTooie', 'BlitzSng', 'DCM', 'DonkeyKong', 'DuckDodgers', 'EADMario', 'EADStarFox', 'EADZelda',
  'Factor5LZGCStyle', 'Factor5Zlb', 'Factor5ZlbGCStyle', 'Factor5ZlbNoHeaderGCStyle', 'FLA2Sng',
  'GoldenEye', 'HexenSng', 'ImpulseTracker', 'Konami', 'LZSamplesDCM', 'LZSS_0BSng', 'LZSS_0Sng',
  'MarioParty', 'MarioPartyMBF0', 'MarioTennisSng', 'Midi', 'Midi,392E8,39B20', 'MidiLZSSWilliams',
  'MIDx', 'MKPROTOSSEQ', 'MultiPartTigSng', 'MultipartZLibXMFastTracker2', 'N64WavePtrTableV2',
  'PaperMario', 'PerfectDark', 'Quake2Sng', 'RNCMidi', 'RNCSeq', 'RNCSng', 'RNCSngOffset',
  'RobotechN64Midi', 'RugratsSng', 'SmpOffsetAidDebug', 'Sng', 'SnowSng', 'SSEQ', 'TazSng',
  'TitusMidi', 'Uncompressed', 'ViewpointSng', 'VigilanteSng', 'Yay0Sng', 'Yaz0EADZelda', 'ZipSng',
  'ZLibEADZelda', 'ZLibIndexedSng', 'ZLibSng', 'ZLIBSSEQ', 'ZTRK',
] as const;
export type FormatType = (typeof FORMAT_TYPES)[number];

const FORMAT_TYPE_SET: ReadonlySet<string> = new Set(FORMAT_TYPES);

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
} as const satisfies Partial<Record<FormatType, string>>;

export type Converter = keyof typeof CONVERTERS;

function allTo<const K extends readonly string[], V>(keys: K, value: V): Record<K[number], V> {
  return Object.fromEntries(keys.map((k) => [k, value])) as Record<K[number], V>;
}

function asExtracted<const T extends Record<string, string>>(table: T): { [K in keyof T]: { extracted: T[K] } } {
  return Object.fromEntries(Object.entries(table).map(([k, v]) => [k, { extracted: v }])) as { [K in keyof T]: { extracted: T[K] } };
}

const UNSUPPORTED = {
  ...allTo(FORMAT_TYPES, null),
  ZipSng: 'needs 7z.exe',
} as const satisfies Record<FormatType, string | null>;

const EAD_TYPES = [
  'EADMario', 'EADStarFox', 'EADZelda', 'Yaz0EADZelda', 'ZLibEADZelda',
] as const satisfies readonly FormatType[];

const FACTOR5_TYPES = [
  'Factor5Zlb', 'Factor5ZlbGCStyle', 'Factor5LZGCStyle', 'Factor5ZlbNoHeaderGCStyle',
] as const satisfies readonly FormatType[];
const FACTOR5_FAMILY: ReadonlySet<FormatType> = new Set<FormatType>(FACTOR5_TYPES);

const SNG_TYPES = [
  'Sng', 'BlitzSng', 'RNCSng', 'ASMICSng', 'SnowSng', 'ARISng', 'ArmySargeSng', 'ArmySarge2Sng',
  'Quake2Sng', 'TazSng', 'FLA2Sng', 'RNCSngOffset', 'LZSS_0BSng', 'LZSS_0Sng', 'AVL_0Sng',
  'VigilanteSng', 'ViewpointSng', 'RugratsSng', 'MultiPartTigSng', 'ZLibSng', 'ZLibIndexedSng',
  'MarioTennisSng', 'Yay0Sng', 'ZipSng',
] as const satisfies readonly FormatType[];
export const SNG_FAMILY: ReadonlySet<FormatType> = new Set<FormatType>(SNG_TYPES);

type ExportMethod = Converter | { extracted: string };

const TYPE_EXPORT = {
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
  ...allTo(EAD_TYPES, 'EADMusicToMidi'),
  ...allTo(FACTOR5_TYPES, 'Factor5ToMidi'),
  ...allTo(SNG_TYPES, 'SngToMidi'),
  HexenSng: 'SngToMidi', // converted as Sng, but not in the dialog's Sng list
  // Not matched by any branch of ExportToMidi, so they get its final branch.
  ...allTo([
    'BanjoKazooie', 'DonkeyKong', 'GoldenEye', 'MarioParty', 'MarioPartyMBF0', 'N64WavePtrTableV2',
    'PerfectDark', 'Uncompressed',
    // Golden Nugget 64's entry reads "type=Midi,392E8,39B20"; the original compares the whole text, so not "Midi".
    'Midi,392E8,39B20',
  ] as const satisfies readonly FormatType[], 'GEMidiToMidi'),
  ...asExtracted(EXTRACTED),
} as const satisfies Record<FormatType, ExportMethod>;

// The converter is kept for the tests and for reference; the page doesn't show it.
export interface FormatInfo {
  converter: Converter | null;
  description: string;
  /** Why the web build can't convert it, if it can't. */
  unsupported: string | null;
}

export function parseFormatType(s: string): FormatType {
  if (!FORMAT_TYPE_SET.has(s)) throw new Error(`Unknown format type "${s}" (add it to FORMAT_TYPES in formats.ts)`);
  return s as FormatType; // checked just above
}


export function describeFormat(type: FormatType): FormatInfo {
  const how: ExportMethod = TYPE_EXPORT[type];
  const unsupported = UNSUPPORTED[type];
  if (typeof how === 'string') return { converter: how, description: CONVERTERS[how], unsupported };
  return { converter: null, description: how.extracted, unsupported };
}

export type OptionVisibility = Record<'separateByInstrument' | 'writeOutLoops' | 'extendTracks' | 'pitchBend' | 'debugText', boolean>;

export function visibleOptions(type: FormatType): OptionVisibility {
  return {
    separateByInstrument: SNG_FAMILY.has(type) || type === 'Konami' || type === 'PaperMario' || FACTOR5_FAMILY.has(type),
    writeOutLoops: type === 'Konami',
    extendTracks: !SNG_FAMILY.has(type),
    pitchBend: type === 'BanjoKazooie' || type === 'BanjoTooie' || type === 'DonkeyKong',
    debugText: true,
  };
}
