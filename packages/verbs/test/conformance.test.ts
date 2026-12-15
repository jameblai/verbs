import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { filterActions } from "../src/actions.ts";
import { checkArguments } from "../src/json.ts";

const dir = join(import.meta.dir, "../../../spec/conformance");
const load = <T>(file: string): T =>
  JSON.parse(readFileSync(join(dir, file), "utf8")) as T;

describe("conformance: arguments.json (Section 9.3)", () => {
  const { cases } = load<{
    cases: { name: string; arguments: string; ok: boolean }[];
  }>("arguments.json");
  test("has cases", () => expect(cases.length).toBeGreaterThan(0));
  for (const c of cases) {
    test(c.name, () => expect(checkArguments(c.arguments).ok).toBe(c.ok));
  }
});

describe("conformance: actions.json (Section 5.2)", () => {
  const { cases } = load<{
    cases: { name: string; actions: unknown[]; kept: Record<string, string> }[];
  }>("actions.json");
  test("has cases", () => expect(cases.length).toBeGreaterThan(0));
  for (const c of cases) {
    test(c.name, () => {
      const kept: Record<string, string> = Object.fromEntries(
        filterActions(c.actions).map((k) => [
          k.definition.name,
          k.confirmation,
        ]),
      );
      expect(kept).toEqual(c.kept);
    });
  }
});
