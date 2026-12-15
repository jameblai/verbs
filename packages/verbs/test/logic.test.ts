import { describe, expect, test } from "bun:test";
import { z } from "zod";
import {
  appIdToObjectPath,
  filterActions,
  isValidBusName,
} from "../src/actions.ts";
import {
  ActionError,
  defineAction,
  desktopEntry,
  fromJsonSchema,
  type ActionContext,
  type ObjectSchema,
} from "../src/index.ts";
import { checkArguments } from "../src/json.ts";

const schema = { type: "object" as const };
const DIALECT = "https://json-schema.org/draft/2020-12/schema";
const context: ActionContext = {
  callerAppId: "org.example.Client",
  activationToken: undefined,
  rawArguments: "{}",
  signal: new AbortController().signal,
};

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
  for (const [text, ok] of cases)
    test(JSON.stringify(text), () => expect(checkArguments(text).ok).toBe(ok));

  test("1 MiB limit counts UTF-8 bytes", () => {
    const fill = (n: number) => `{"a":"${"é".repeat(n)}"}`;
    const overhead = 8;
    expect(checkArguments(fill((1024 * 1024 - overhead) / 2)).ok).toBe(true);
    expect(checkArguments(fill((1024 * 1024 - overhead) / 2 + 1)).ok).toBe(
      false,
    );
  });

  test("64 nested objects are accepted, 65 rejected", () => {
    const nest = (n: number) =>
      '{"a":'.repeat(n - 1) + '{"a":1' + "}".repeat(n);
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
      {
        name: "b",
        inputSchema: schema,
        outputSchema: "junk",
        icons: [{ src: "x" }],
        execution: {},
      },
      { name: "a", inputSchema: schema, confirmation: 3 },
    ];
    const kept = filterActions(list);
    expect(kept.map((k) => k.definition)).toEqual(list as never);
    expect(kept.map((k) => k.confirmation)).toEqual(["always", "always"]);
  });
  test("a duplicate with a bad inputSchema still drops its twin", () => {
    expect(
      filterActions([{ name: "a", inputSchema: schema }, { name: "a" }]),
    ).toEqual([]);
  });
  test("non-string names, arrays and null are dropped", () => {
    expect(
      filterActions([
        null,
        [],
        { name: 1, inputSchema: schema },
        { name: "x", inputSchema: [] },
      ]),
    ).toEqual([]);
  });
});

describe("defineAction", () => {
  const sum = defineAction({
    title: "Sum",
    input: z.object({ a: z.number(), b: z.number() }),
    output: z.object({ sum: z.number() }),
    confirmation: "none",
    handler: ({ a, b }) => {
      if (a < 0) throw new ActionError("negative numbers are not supported");
      if (a > 100) throw new Error("secret detail");
      return { sum: a + b };
    },
  });

  test("builds the definition with 2020-12 object schemas", () => {
    expect(sum.definition).toMatchObject({
      title: "Sum",
      confirmation: "none",
      inputSchema: { $schema: DIALECT, type: "object", required: ["a", "b"] },
      outputSchema: { $schema: DIALECT, type: "object", required: ["sum"] },
    });
  });

  test("structured results carry a JSON text copy", async () => {
    expect(await sum.run({ a: 1, b: 2 }, context)).toEqual({
      content: [{ type: "text", text: '{"sum":3}' }],
      structuredContent: { sum: 3 },
    });
  });

  test("strings become text results", async () => {
    const hi = defineAction({ input: z.object({}), handler: () => "hi" });
    expect(await hi.run({}, context)).toEqual({
      content: [{ type: "text", text: "hi" }],
    });
  });

  test("invalid arguments and ActionError give isError results", async () => {
    const invalid = await sum.run({ a: "1", b: 2 }, context);
    expect(invalid.isError).toBe(true);
    expect(invalid.content[0]!["text"]).toStartWith("Invalid arguments: a: ");
    expect(await sum.run({ a: -1, b: 2 }, context)).toEqual({
      content: [{ type: "text", text: "negative numbers are not supported" }],
      isError: true,
    });
  });

  test("other errors and invalid results reject", async () => {
    await expect(sum.run({ a: 101, b: 0 }, context)).rejects.toThrow(
      "secret detail",
    );
    const bad = defineAction({
      input: z.object({}),
      output: z.object({ n: z.number() }),
      handler: () => ({ n: "one" }) as never,
    });
    await expect(bad.run({}, context)).rejects.toThrow(/output schema/);
    const untyped = defineAction({
      input: z.object({}),
      handler: () => ({ n: 1 }) as never,
    });
    await expect(untyped.run({}, context)).rejects.toThrow(/no output schema/);
  });

  test("rejects schemas without an object root and unknown confirmation levels", () => {
    expect(() =>
      defineAction({ input: z.string(), handler: () => "" }),
    ).toThrow(/type "object"/);
    expect(() =>
      defineAction({
        input: z.object({}),
        output: z.array(z.number()),
        handler: () => "",
      }),
    ).toThrow(/output schema/);
    expect(() =>
      defineAction({
        input: z.object({}),
        confirmation: "sometimes" as never,
        handler: () => "",
      }),
    ).toThrow(/confirmation/);
  });
});

describe("fromJsonSchema", () => {
  const point: ObjectSchema = {
    type: "object",
    properties: { "x/y": { type: "number" } },
    required: ["x/y"],
  };

  test("validates with JSON Schema and reports paths", async () => {
    const s = fromJsonSchema(point);
    expect(await s["~standard"].validate({ "x/y": 1 })).toEqual({
      value: { "x/y": 1 },
    });
    const result = await s["~standard"].validate({ "x/y": "1" });
    expect(result.issues?.[0]?.path).toEqual(["x/y"]);
  });

  test("gives the schema back for 2020-12 only", () => {
    const s = fromJsonSchema(point);
    expect(s["~standard"].jsonSchema.input({ target: "draft-2020-12" })).toBe(
      point,
    );
    expect(() =>
      s["~standard"].jsonSchema.output({ target: "draft-07" }),
    ).toThrow();
  });

  test("is compiled by Ajv at definition time", () => {
    expect(() =>
      fromJsonSchema({
        type: "object",
        properties: { x: { $ref: "https://example.org/s.json" } },
      }),
    ).toThrow();
  });
});

test("defineAction rejects other dialects and external $ref", () => {
  const action = (json: Record<string, unknown>) => () =>
    defineAction({
      input: {
        "~standard": {
          version: 1,
          vendor: "test",
          validate: (value) => ({ value }),
          jsonSchema: { input: () => json, output: () => json },
        },
      },
      handler: () => "",
    });
  expect(
    action({
      type: "object",
      $schema: "http://json-schema.org/draft-07/schema#",
    }),
  ).toThrow(/must use/);
  expect(
    action({
      type: "object",
      properties: { x: { $ref: "https://example.org/s.json" } },
    }),
  ).toThrow(/outside/);
  expect(
    action({
      type: "object",
      $defs: { s: { type: "string" } },
      properties: { y: { $ref: "#/$defs/s" } },
    }),
  ).not.toThrow();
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
    expect(isValidBusName("")).toBe(false);
  });
});

test("desktopEntry declares the provider interface", () => {
  const text = desktopEntry({
    appId: "org.example.Mail",
    name: "Mail",
    exec: "mail %u",
    icon: "mail",
    implements: ["org.freedesktop.Application"],
  });
  expect(text).toContain(
    "\nImplements=nz.blair.VerbsProvider1;org.freedesktop.Application;\n",
  );
  expect(
    text.startsWith("[Desktop Entry]\nType=Application\nName=Mail\n"),
  ).toBe(true);
  expect(() =>
    desktopEntry({ appId: "firefox", name: "x", exec: "x" }),
  ).toThrow();
});
