import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeSample, decodeVadpcm, type AdpcmBook } from '../src/banks/samples.ts';
import { lazySample } from '../src/banks/sound-bank.ts';
import { expectSuccess } from './expect-success.ts';

/** A book of order 2 with one predictor: `second[0]` is the coefficient of the newer sample for the first output. /slop */
const book = (second0 = 0, first0 = 0): AdpcmBook => {
  const coefficients = new Int16Array(16);
  coefficients[0] = first0;
  coefficients[8] = second0;
  return { order: 2, predictorCount: 1, coefficients };
};
const frame = (header: number, ...bytes: number[]) => Uint8Array.from([header, ...bytes, ...new Array(8 - bytes.length).fill(0)]);
const history = (older: number, newer: number) => {
  const samples = new Int16Array(16);
  samples[14] = older;
  samples[15] = newer;
  return samples;
};
const decode = (data: Uint8Array, adpcmBook: AdpcmBook, options = {}) => [...expectSuccess(decodeVadpcm(data, adpcmBook, options)).value];

test('without prediction, a sample is its residual: the 4-bit value shifted by the scale', () => {
  // Scale 1: 7 → 14, 0xF (−1) → −2, 1 → 2, 8 (−8) → −16. /slop
  assert.deepEqual(decode(frame(0x10, 0x7f, 0x18), book()), [14, -2, 2, -16, ...new Array(12).fill(0)]);
});

test('the prediction uses the history and the residuals, and rounds down', () => {
  // 1 × 2048 + 1024 × 100 = 104448, and 104448 / 2048 = 51. The next sample adds 1024 × residual 0 only: 0.5 → 0. /slop
  assert.deepEqual(decode(frame(0x00, 0x10), book(1024), { history: history(0, 100) }).slice(0, 3), [51, 0, 0]);
  // −101376 / 2048 = −49.5, which rounds down to −50. /slop
  assert.deepEqual(decode(frame(0x00, 0x10), book(1024), { history: history(0, -101) }).slice(0, 1), [-50]);
  assert.deepEqual(decode(frame(0x00, 0x00), book(0, 2048), { history: history(300, 0) }).slice(0, 1), [300]);
});

test('the second half of a frame uses samples 6 and 7 of the first half as its history', () => {
  const output = decode(frame(0x00, 0, 0, 0, 0x01), book(2048));
  assert.deepEqual(output.slice(6, 10), [0, 1, 1, 0]);
});

test('samples are clamped to 16 bits, and a scale above 12 acts as 12', () => {
  const data = frame(0xc0, 0x78);
  // 28672 + 32767 is above 32767. The next sample is −32768 + 28672 (the first residual, × 2048 / 2048). /slop
  assert.deepEqual(decode(data, book(2048), { history: history(0, 32767) }).slice(0, 2), [32767, -4096]);
  assert.deepEqual(decode(frame(0xc0, 0x80), book(2048), { history: history(0, -32768) }).slice(0, 1), [-32768]);
  assert.deepEqual(decode(frame(0xf0, 0x78), book()), decode(data, book()));
});

test('two-bit frames have 4 bytes of residuals', () => {
  // Scale 1: 1 → 2, 3 (−1) → −2, 2 (−2) → −4, 0 → 0. /slop
  const output = decode(Uint8Array.from([0x10, 0x78, 0, 0, 0]), book(), { twoBit: true });
  assert.deepEqual(output, [2, -2, -4, ...new Array(13).fill(0)]);
});

test('a book of order 1 has only the row for the newer sample', () => {
  const coefficients = new Int16Array(8);
  coefficients[0] = 1024;
  const orderOne = { order: 1, predictorCount: 1, coefficients };
  assert.deepEqual(decode(frame(0x00, 0x10), orderOne, { history: history(5000, 100) }).slice(0, 1), [51]);
});

test('bytes after the last whole frame are not used', () => {
  const data = Uint8Array.from([...frame(0x10, 0x70), 0xff]);
  assert.equal(decode(data, book()).length, 16);
});

test('a predictor that the book does not have, or an order above 2, is an error', () => {
  assert.equal(decodeVadpcm(frame(0x01), book()).ok, false);
  assert.equal(decodeVadpcm(frame(0x00), { order: 3, predictorCount: 1, coefficients: new Int16Array(24) }).ok, false);
  assert.equal(decodeVadpcm(frame(0x00), { order: 2, predictorCount: 2, coefficients: new Int16Array(16) }).ok, false);
});

test('PCM samples decode as signed values', () => {
  assert.deepEqual([...expectSuccess(decodeSample({ codec: 'pcm16', data: Uint8Array.from([0x7f, 0xff, 0x80, 0x00, 0xff, 0xfe]) })).value], [32767, -32768, -2]);
  assert.deepEqual([...expectSuccess(decodeSample({ codec: 'pcm8', data: Uint8Array.from([0x7f, 0x80, 0xff]) })).value], [32512, -32768, -256]);
  assert.equal(decodeSample({ codec: 'vadpcm', data: frame(0x00) }).ok, false);
});

test('a lazy sample decodes one time', () => {
  const sample = lazySample({ id: 'test', rate: 22050, length: 16 }, { codec: 'vadpcm', data: frame(0x10, 0x70), book: book() });
  const first = expectSuccess(sample.decode()).value;
  assert.equal(first[0], 14);
  assert.equal(expectSuccess(sample.decode()).value, first);
});
