/** A successful {@link Result}. */
export type Ok<T> = { readonly _tag: "ok"; readonly value: T };

/** A failed {@link Result}. */
export type Err<E> = { readonly _tag: "err"; readonly error: E };

/**
 * The outcome of an operation that can fail in an expected way. Check
 * `_tag` before reading `value` or `error`.
 *
 * @template T - The success value.
 * @template E - The expected failure, usually a union of tagged errors.
 */
export type Result<T, E> = Ok<T> | Err<E>;

/**
 * Makes a successful result.
 *
 * @param value - The success value; leave out for `Result<void, E>`.
 * @returns The success value wrapped as an {@link Ok}.
 */
export function ok(): Ok<void>;
export function ok<T>(value: T): Ok<T>;
export function ok<T>(value?: T): Ok<T | undefined> {
  return { _tag: "ok", value };
}

/**
 * Makes a failed result.
 *
 * @param error - The expected failure.
 * @returns The failure wrapped as an {@link Err}.
 */
export function err<E>(error: E): Err<E> {
  return { _tag: "err", error };
}
