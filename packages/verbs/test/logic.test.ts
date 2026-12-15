import { describe, expect, test } from "bun:test";
import {
  appIdToObjectPath,
  checkArguments,
  desktopEntry,
  filterActions,
  findActionListProblems,
  isRecommendedActionName,
  isValidBusName,
  type ActionDefinition,
} from "../src/index.ts";

const schema = { type: "object" as const };

describe("checkArguments extra cases", () => {
  const cases: [string, boolean][] = [
    [" {} ", true],
    ['{"a":[1,2,{"b":null}],"c":true,"d":-0.5e-3}', true],
    ['{"a":01}', false],
    ['{"a":1,}', false],
    ['{"a":"\u0001"}', false],
    ['{"a":"\\x"}', false],
    ['{"a":"\ud800"}', false],
    ['{"a":"😀"}', true],
    ['{"a":1} x', false],
    ["﻿{}", false],
    ['"s"', false],
    ["", false],
    ['{"a":NaN}', false],
  ];
  for (const [text, ok] of cases) test(JSON.stringify(text), () => expect(checkArguments(text).ok).toBe(ok));

  test("1 MiB limit counts UTF-8 bytes", () => {
    const fill = (n: number) => `{"a":"${"é".repeat(n)}"}`; // é is 2 bytes
    const overhead = 8;
    expect(checkArguments(fill((1024 * 1024 - overhead) / 2)).ok).toBe(true);
    expect(checkArguments(fill((1024 * 1024 - overhead) / 2 + 1)).ok).toBe(false);
  });

  // Corrected versions of the malformed "depth 64"/"depth 65" conformance cases.
  test("64 nested objects are accepted, 65 rejected", () => {
    const nest = (n: number) => '{"a":'.repeat(n - 1) + '{"a":1' + "}".repeat(n);
    expect(JSON.parse(nest(64))).toBeTruthy();
    expect(checkArguments(nest(64)).ok).toBe(true);
    expect(checkArguments(nest(65)).ok).toBe(false);
  });
  test("arrays count as levels; scalars do not", () => {
    const nest = (n: number) => "[".repeat(n) + "1" + "]".repeat(n);
    expect(checkArguments(`{"a":${nest(63)}}`).ok).toBe(true);
    expect(checkArguments(`{"a":${nest(64)}}`).ok).toBe(false);
  });
});

describe("filterActions", () => {
  test("keeps unknown fields, other schemas and order", () => {
    const list = [
      { name: "b", inputSchema: schema, outputSchema: "junk", icons: [{ src: "x" }], execution: {} },
      { name: "a", inputSchema: schema, confirmation: 3 },
    ];
    const kept = filterActions(list);
    expect(kept.map((k) => k.definition)).toEqual(list as never);
    expect(kept.map((k) => k.confirmation)).toEqual(["always", "always"]);
  });
  test("a duplicate with a bad inputSchema still drops its twin", () => {
    expect(filterActions([{ name: "a", inputSchema: schema }, { name: "a" }])).toEqual([]);
  });
  test("non-string names, arrays and null are dropped", () => {
    expect(filterActions([null, [], { name: 1, inputSchema: schema }, { name: "x", inputSchema: [] }])).toEqual([]);
  });
});

describe("findActionListProblems", () => {
  const ok: ActionDefinition = { name: "send", inputSchema: { type: "object", $schema: "https://json-schema.org/draft/2020-12/schema" } };
  test("valid list", () => expect(findActionListProblems([ok])).toEqual([]));
  test("finds every kind of problem", () => {
    const bad = [
      ok,
      ok,
      { name: "", inputSchema: schema },
      { name: "s", inputSchema: { type: "object", $schema: "http://json-schema.org/draft-07/schema#" } },
      { name: "r", inputSchema: { type: "object", properties: { x: { $ref: "https://example.org/s.json" } } } },
      { name: "o", inputSchema: schema, outputSchema: { type: "array" } },
      { name: "c", inputSchema: schema, confirmation: "sometimes" },
    ] as unknown as ActionDefinition[];
    expect(findActionListProblems(bad)).toHaveLength(6);
  });
  test("internal $ref is fine", () => {
    const a = { name: "x", inputSchema: { type: "object", $defs: { s: { type: "string" } }, properties: { y: { $ref: "#/$defs/s" } } } };
    expect(findActionListProblems([a as unknown as ActionDefinition])).toEqual([]);
  });
});

describe("names and paths", () => {
  test("object path from app ID (Section 4.1)", () => {
    expect(appIdToObjectPath("org.example.Mail")).toBe("/org/example/Mail");
    expect(appIdToObjectPath("org.example.my-app")).toBe("/org/example/my_app");
    expect(() => appIdToObjectPath("firefox")).toThrow();
  });
  test("bus names", () => {
    expect(isValidBusName("org.example.Mail")).toBe(true);
    expect(isValidBusName("org.example.2048")).toBe(false);
    expect(isValidBusName(":1.4")).toBe(false);
    expect(isValidBusName("a")).toBe(false);
  });
  test("recommended action names", () => {
    expect(isRecommendedActionName("send_email.v2-x")).toBe(true);
    expect(isRecommendedActionName("mail:send")).toBe(false);
  });
});

test("desktopEntry declares the provider interface", () => {
  const text = desktopEntry({ appId: "org.example.Mail", name: "Mail", exec: "mail %u", icon: "mail", implements: ["org.freedesktop.Application"] });
  expect(text).toContain("\nImplements=nz.blair.VerbsProvider1;org.freedesktop.Application;\n");
  expect(text.startsWith("[Desktop Entry]\nType=Application\nName=Mail\n")).toBe(true);
  expect(() => desktopEntry({ appId: "firefox", name: "x", exec: "x" })).toThrow();
});
