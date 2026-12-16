import type { Result } from "../src/result.ts";

export function unwrap<T, E>(result: Result<T, E>): T {
  if (!result.success) throw result.error;
  return result.data;
}

export function unwrapErr<T, E>(result: Result<T, E>): E {
  if (result.success)
    throw new Error(`expected an error, got ${JSON.stringify(result.data)}`);
  return result.error;
}

export function defined<T>(value: T | undefined | null, what: string): T {
  if (value === undefined || value === null)
    throw new Error(`expected ${what}`);
  return value;
}

export function stringAt(values: readonly unknown[], index: number): string {
  const value = values[index];
  if (typeof value !== "string")
    throw new Error(`expected a string at ${index}, got ${String(value)}`);
  return value;
}

export async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

export function thrown(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected a throw");
}
