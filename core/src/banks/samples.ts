import { failure, success, type Result } from '../result.ts';

/**
 * How the data of a sample is stored in the ROM. /slop
 * - `vadpcm`: Nintendo VADPCM, 9-byte frames of 16 samples (4 bits for each sample). /slop
 * - `vadpcmTwoBit`: VADPCM with 5-byte frames of 16 samples (2 bits for each sample). Used by: EAD (Ocarina of /slop
 *   Time and later). /slop
 * - `pcm16`: signed 16-bit samples, big-endian. /slop
 * - `pcm8`: signed 8-bit samples. /slop
 */
export type SampleCodec = 'vadpcm' | 'vadpcmTwoBit' | 'pcm16' | 'pcm8';

/**
 * The prediction coefficients of a VADPCM sample (the "book"). /slop
 * `coefficients` has `predictorCount` predictors. Each predictor has `order` rows of 8 coefficients, in the order of the /slop
 * ROM: the first row is for the oldest sample of the history. A coefficient of 2048 is 1.0. /slop
 */
export interface AdpcmBook {
  order: number;
  predictorCount: number;
  coefficients: Int16Array;
}

/** The data of a sample as the ROM stores it. /slop */
export interface EncodedSample {
  codec: SampleCodec;
  data: Uint8Array;
  /** The prediction coefficients. Only VADPCM samples have them. /slop */
  book?: AdpcmBook;
}

/** The number of samples in one VADPCM frame. /slop */
export const ADPCM_FRAME_SAMPLES = 16;

/** The number of bytes in one frame of each codec. /slop */
const FRAME_BYTES = {
  vadpcm: 9,
  vadpcmTwoBit: 5,
} as const satisfies Record<string, number>;

/**
 * Decodes a sample into signed 16-bit samples. A VADPCM sample gives only whole frames: bytes after the last whole frame /slop
 * are not used (the data of many samples has 1 more byte, for alignment). /slop
 */
export function decodeSample(encoded: EncodedSample): Result<Int16Array> {
  switch (encoded.codec) {
    case 'vadpcm':
    case 'vadpcmTwoBit':
      // [COPY] [USER-FACING] /slop
      if (!encoded.book) return failure('The VADPCM sample has no prediction coefficients.');
      return decodeVadpcm(encoded.data, encoded.book, { twoBit: encoded.codec === 'vadpcmTwoBit' });
    case 'pcm16': {
      const samples = new Int16Array(encoded.data.length >> 1);
      const view = new DataView(encoded.data.buffer, encoded.data.byteOffset, encoded.data.byteLength);
      for (let index = 0; index < samples.length; index++) samples[index] = view.getInt16(index * 2);
      return success(samples);
    }
    case 'pcm8': {
      const samples = new Int16Array(encoded.data.length);
      for (let index = 0; index < samples.length; index++) samples[index] = ((encoded.data[index]! << 24) >> 24) * 256;
      return success(samples);
    }
  }
}

export interface VadpcmOptions {
  /** True for frames with 2 bits for each sample (`vadpcmTwoBit`). /slop */
  twoBit?: boolean;
  /**
   * The 16 decoded samples before the first frame. The decoder uses the last 2. The default is 16 zeros, as at the /slop
   * start of a sample. At the start of a loop, the game uses the loop state of the sample. /slop
   */
  history?: Int16Array;
}

/**
 * Decodes VADPCM frames as the audio microcode of the N64 (RSP) does (see adpcm_compute_residuals in the RSP emulation /slop
 * of mupen64plus-rsp-hle). /slop
 *
 * The first byte of a frame has the scale (high 4 bits) and the predictor (low 4 bits). Each other 4-bit (or 2-bit) /slop
 * value is a residual: the microcode puts it in the high bits of a 16-bit value and shifts it right by 12 − scale /slop
 * (14 − scale for 2 bits), but not by less than 0. Then for each half frame of 8 samples, with the history l1 (older) /slop
 * and l2 (newer), sample i is: /slop
 *   (residual[i] × 2048 + row1[i] × l1 + row2[i] × l2 + Σ(k < i) row2[k] × residual[i − 1 − k]) >> 11 /slop
 * clamped to 16 bits. The sum uses the residuals, not the decoded samples. /slop
 *
 * The microcode adds in a 48-bit accumulator. This function adds exactly (JavaScript numbers are exact to 53 bits), /slop
 * so it gives the same result. /slop
 */
export function decodeVadpcm(data: Uint8Array, book: AdpcmBook, options: VadpcmOptions = {}): Result<Int16Array> {
  const rows = predictorRows(book);
  if (!rows.ok) return rows;
  const twoBit = options.twoBit ?? false;
  const frameBytes = twoBit ? FRAME_BYTES.vadpcmTwoBit : FRAME_BYTES.vadpcm;
  const frameCount = Math.floor(data.length / frameBytes);
  const output = new Int16Array(frameCount * ADPCM_FRAME_SAMPLES);
  const residuals = new Int16Array(ADPCM_FRAME_SAMPLES);
  let older = options.history?.[14] ?? 0;
  let newer = options.history?.[15] ?? 0;

  for (let frame = 0; frame < frameCount; frame++) {
    const at = frame * frameBytes;
    const header = data[at]!;
    const scale = header >> 4;
    const predictor = header & 0x0f;
    if (predictor >= book.predictorCount) {
      // [COPY] [USER-FACING] /slop
      return failure(`Frame ${frame} of the VADPCM sample uses the predictor ${predictor}, but the sample has only ${book.predictorCount}.`);
    }
    readResiduals(data, at + 1, scale, twoBit, residuals);
    const { first, second } = rows.value[predictor]!;

    for (let half = 0; half < 2; half++) {
      const base = frame * ADPCM_FRAME_SAMPLES + half * 8;
      for (let index = 0; index < 8; index++) {
        let sum = residuals[half * 8 + index]! * 2048 + first[index]! * older + second[index]! * newer;
        for (let k = 0; k < index; k++) sum += second[k]! * residuals[half * 8 + index - 1 - k]!;
        output[base + index] = Math.min(Math.max(Math.floor(sum / 2048), -32768), 32767);
      }
      older = output[base + 6]!;
      newer = output[base + 7]!;
    }
  }
  return success(output);
}

/**
 * Gives the two rows of 8 coefficients of each predictor: `first` for the older sample of the history and `second` for /slop
 * the newer one. The microcode uses an order of 2. A book of order 1 has only the row for the newer sample. /slop
 */
function predictorRows(book: AdpcmBook): Result<{ first: Int16Array; second: Int16Array }[]> {
  if (book.order !== 1 && book.order !== 2) {
    // [COPY] [USER-FACING] /slop
    return failure(`The VADPCM sample has prediction coefficients of order ${book.order}, but the N64 uses only order 2 (or 1).`);
  }
  const rowsLength = book.order * 8;
  if (book.predictorCount < 1 || book.coefficients.length < book.predictorCount * rowsLength) {
    // [COPY] [USER-FACING] /slop
    return failure(`The VADPCM sample has ${book.coefficients.length} prediction coefficients, but ${book.predictorCount} predictors need ${book.predictorCount * rowsLength}.`);
  }
  const rows: { first: Int16Array; second: Int16Array }[] = [];
  for (let predictor = 0; predictor < book.predictorCount; predictor++) {
    const start = predictor * rowsLength;
    const second = book.coefficients.subarray(start + rowsLength - 8, start + rowsLength);
    const first = book.order === 2 ? book.coefficients.subarray(start, start + 8) : new Int16Array(8);
    rows.push({ first, second });
  }
  return success(rows);
}

/** Reads the 16 residuals of a frame, as the microcode does (see decodeVadpcm). /slop */
function readResiduals(data: Uint8Array, at: number, scale: number, twoBit: boolean, residuals: Int16Array): void {
  const bits = twoBit ? 2 : 4;
  const shift = Math.max(16 - bits - scale, 0);
  const perByte = 8 / bits;
  for (let index = 0; index < ADPCM_FRAME_SAMPLES; index++) {
    const byte = data[at + Math.floor(index / perByte)] ?? 0;
    const value = (byte >> (8 - bits * ((index % perByte) + 1))) & ((1 << bits) - 1);
    const signed = (value << (32 - bits)) >> (32 - bits);
    // Put the value in the high bits of a signed 16-bit number, then shift it right with its sign. /slop
    residuals[index] = (signed << (16 - bits)) >> shift;
  }
}
