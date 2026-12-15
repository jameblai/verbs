import { toStandardJsonSchema } from "@valibot/to-json-schema";
import { type } from "arktype";
import { describe, expect, test } from "bun:test";
import * as v from "valibot";
import { z } from "zod";
import { appIdToObjectPath, filterActions } from "../src/actions.ts";
import {
  ActionError,
  DBusErrorName,
  defineAction,
  desktopEntry,
  FinishedStatus,
  fromJsonSchema,
  VerbsDBusError,
  VerbsRequestError,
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

  test("leaves out unset fields, so confirmation defaults to always", () => {
    const bare = defineAction({ input: z.object({}), handler: () => "" });
    expect(Object.keys(bare.definition)).toEqual(["inputSchema"]);
    expect(filterActions([{ name: "bare", ...bare.definition }])).toEqual([
      {
        definition: { name: "bare", ...bare.definition },
        confirmation: "always",
      },
    ]);
  });

  test("structured results carry a JSON text copy", async () => {
    expect(await sum.run({ a: 1, b: 2 }, context)).toEqual({
      content: [{ type: "text", text: '{"sum":3}' }],
      structuredContent: { sum: 3 },
    });
  });

  test("strings become text results, also from async handlers", async () => {
    const hi = defineAction({
      input: z.object({}),
      handler: async () => "hi",
    });
    expect(await hi.run({}, context)).toEqual({
      content: [{ type: "text", text: "hi" }],
    });
  });

  test("the handler gets the parsed arguments and structuredContent is the parsed result", async () => {
    const action = defineAction({
      input: z.object({ n: z.string().transform(Number) }),
      output: z.object({ n: z.number(), unit: z.string().default("m") }),
      handler: ({ n }) => ({ n: n * 2 }),
    });
    expect(action.definition.inputSchema.properties).toEqual({
      n: { type: "string" },
    });
    expect((await action.run({ n: "21" }, context)).structuredContent).toEqual({
      n: 42,
      unit: "m",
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
    for (const value of [{ n: 1 }, undefined, 5]) {
      const untyped = defineAction({
        input: z.object({}),
        handler: () => value as never,
      });
      await expect(untyped.run({}, context)).rejects.toThrow(
        /no output schema/,
      );
    }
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

  test("rejects other dialects and $ref outside the schema", () => {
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
    for (const keyword of ["$ref", "$dynamicRef"])
      expect(
        action({
          type: "object",
          properties: { x: { [keyword]: "https://example.org/s.json" } },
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
});

describe("other Standard Schema libraries", () => {
  test("ArkType", async () => {
    const action = defineAction({
      input: type({ name: "string", "count?": "string.numeric.parse" }),
      output: type({ greeting: "string" }),
      handler: ({ name, count }) => ({
        greeting: `Hello, ${name}${"!".repeat(count ?? 1)}`,
      }),
    });
    expect(action.definition.inputSchema).toMatchObject({
      $schema: DIALECT,
      type: "object",
      required: ["name"],
    });
    expect(action.definition.outputSchema).toMatchObject({ type: "object" });
    expect(
      (await action.run({ name: "Ada", count: "2" }, context))
        .structuredContent,
    ).toEqual({ greeting: "Hello, Ada!!" });
    const invalid = await action.run({ name: 1 }, context);
    expect(invalid.isError).toBe(true);
    expect(invalid.content[0]!["text"]).toStartWith(
      "Invalid arguments: name: ",
    );
    expect(() =>
      defineAction({ input: type("string"), handler: () => "" }),
    ).toThrow(/type "object"/);
  });

  test("Valibot through toStandardJsonSchema", async () => {
    const action = defineAction({
      input: toStandardJsonSchema(
        v.object({ items: v.array(v.object({ id: v.string() })) }),
      ),
      handler: ({ items }) => items.map((item) => item.id).join(","),
    });
    expect(action.definition.inputSchema).toMatchObject({
      $schema: DIALECT,
      type: "object",
      required: ["items"],
    });
    expect(
      await action.run({ items: [{ id: "a" }, { id: "b" }] }, context),
    ).toEqual({ content: [{ type: "text", text: "a,b" }] });
    const invalid = await action.run({ items: [{ id: 1 }] }, context);
    expect(invalid.content[0]!["text"]).toStartWith(
      "Invalid arguments: items.0.id: ",
    );
  });
});

describe("fromJsonSchema", () => {
  const point: ObjectSchema = {
    type: "object",
    properties: { "x/y~": { type: "number" } },
    required: ["x/y~"],
  };

  test("validates with JSON Schema and reports unescaped paths", async () => {
    const s = fromJsonSchema(point);
    expect(await s["~standard"].validate({ "x/y~": 1 })).toEqual({
      value: { "x/y~": 1 },
    });
    const result = await s["~standard"].validate({ "x/y~": "1" });
    expect(result.issues?.[0]?.path).toEqual(["x/y~"]);
  });

  test("gives the schema back for 2020-12 only", () => {
    const s = fromJsonSchema(point);
    expect(s["~standard"].jsonSchema.input({ target: "draft-2020-12" })).toBe(
      point,
    );
    expect(s["~standard"].jsonSchema.output({ target: "draft-2020-12" })).toBe(
      point,
    );
    expect(() =>
      s["~standard"].jsonSchema.output({ target: "draft-07" }),
    ).toThrow();
  });

  test("throws for schemas Ajv cannot compile", () => {
    for (const json of [
      { type: "object", properties: { x: { $ref: "https://example.org/s" } } },
      { type: "object", properties: 5 },
      { type: "object", $schema: "http://json-schema.org/draft-07/schema#" },
    ])
      expect(() => fromJsonSchema(json as ObjectSchema)).toThrow();
  });

  test("a schema with a non-object root is refused by defineAction", () => {
    const input = fromJsonSchema({ type: "string" } as never);
    expect(() => defineAction({ input, handler: () => "" })).toThrow(
      /type "object"/,
    );
  });

  test("schemas with the same $id can be wrapped more than once", async () => {
    const make = () =>
      fromJsonSchema({
        $id: "https://example.org/point.json",
        type: "object",
        $defs: { n: { type: "number" } },
        properties: { x: { $ref: "#/$defs/n" } },
      });
    for (const wrapped of [make(), make()])
      expect(
        (await wrapped["~standard"].validate({ x: "1" })).issues,
      ).toHaveLength(1);
  });
});

test("appIdToObjectPath maps . to / and - to _ (Section 4.1)", () => {
  expect(appIdToObjectPath("org.example.Mail")).toBe("/org/example/Mail");
  expect(appIdToObjectPath("org.example.my-app")).toBe("/org/example/my_app");
  expect(() => appIdToObjectPath("firefox")).toThrow();
});

describe("desktopEntry", () => {
  test("declares the provider interface first and escapes values", () => {
    expect(
      desktopEntry({
        appId: "org.example.Mail",
        name: "Mail\nApp",
        exec: "mail %u",
        icon: "mail",
        comment: "Read\\write",
        noDisplay: true,
        dbusActivatable: true,
        implements: ["org.freedesktop.Application", "nz.blair.VerbsProvider1"],
      }),
    ).toBe(
      [
        "[Desktop Entry]",
        "Type=Application",
        "Name=Mail\\nApp",
        "Exec=mail %u",
        "Icon=mail",
        "Comment=Read\\\\write",
        "NoDisplay=true",
        "DBusActivatable=true",
        "Implements=nz.blair.VerbsProvider1;org.freedesktop.Application;",
        "",
      ].join("\n"),
    );
  });

  test("refuses app IDs that are not bus names", () => {
    for (const appId of ["firefox", "org.example.2048", ":1.4", "", "a..b"])
      expect(() => desktopEntry({ appId, name: "x", exec: "x" })).toThrow(
        /bus name/,
      );
  });
});

test("VerbsRequestError describes denials and other endings", () => {
  const denied = new VerbsRequestError(FinishedStatus.Denied);
  expect([denied.denied, denied.message]).toEqual([
    true,
    "Verbs request denied by the user",
  ]);
  const failed = new VerbsRequestError(
    FinishedStatus.Other,
    "not_running",
    "open it",
  );
  expect([failed.denied, failed.message]).toEqual([
    false,
    "Verbs request ended: not_running (open it)",
  ]);
  expect(new VerbsDBusError(DBusErrorName.AccessDenied, "no").message).toBe(
    "org.freedesktop.DBus.Error.AccessDenied: no",
  );
});
