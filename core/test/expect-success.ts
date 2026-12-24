import assert from 'node:assert/strict';
import type { Result } from '../src/result.ts';

/** Makes sure that a result is a success, and gives its value and warnings. /slop */
export function expectSuccess<T>(result: Result<T>): { value: T; warnings: string[] } {
  if (!result.ok) assert.fail(`expected a success, but got the error: ${result.error}`);
  return { value: result.value, warnings: result.warnings };
}
