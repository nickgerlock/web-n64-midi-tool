/**
 * The result of an operation that can fail because of its data. /slop
 * Both cases have warnings: problems that did not stop the operation. /slop
 * Errors in the calling code (for example, an argument that is not valid) are not results. They throw. /slop
 */
export type Result<T> =
  | { ok: true; value: T; warnings: string[] }
  | { ok: false; error: string; warnings: string[] };

export function success<T>(value: T, warnings: string[] = []): Result<T> {
  return { ok: true, value, warnings };
}

export function failure<T>(error: string, warnings: string[] = []): Result<T> {
  return { ok: false, error, warnings };
}
