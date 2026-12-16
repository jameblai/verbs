/**
 * The outcome of a client call that can fail in an expected way, in the
 * shape of Zod's `safeParse`. Check `success` before reading `data` or
 * `error`.
 *
 * @template T - The success value.
 * @template E - The expected failure, a union of tagged errors.
 */
export type Result<T, E> =
  | { readonly success: true; readonly data: T }
  | { readonly success: false; readonly error: E };

/**
 * Makes a successful result.
 *
 * @param data - The success value; leave out for `Result<void, E>`.
 * @returns The success value wrapped as a successful {@link Result}.
 */
export function ok(): { readonly success: true; readonly data: void };
export function ok<T>(data: T): { readonly success: true; readonly data: T };
export function ok<T>(data?: T): {
  readonly success: true;
  readonly data: T | undefined;
} {
  return { success: true, data };
}

/**
 * Makes a failed result.
 *
 * @param error - The expected failure.
 * @returns The failure wrapped as a failed {@link Result}.
 */
export function err<E>(error: E): {
  readonly success: false;
  readonly error: E;
} {
  return { success: false, error };
}
