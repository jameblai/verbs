import type { Result } from "@verbs/verbs";

export type { Result };

/** Makes a successful result. */
export const ok = <T>(data: T): Result<T, never> => ({ success: true, data });

/** Makes a failed result. */
export const err = <E>(error: E): Result<never, E> => ({
  success: false,
  error,
});
