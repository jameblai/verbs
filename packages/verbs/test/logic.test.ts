import { toStandardJsonSchema } from "@valibot/to-json-schema";
import { type } from "arktype";
import { describe, expect, test } from "bun:test";
import * as v from "valibot";
import { z } from "zod";
import {
  appIdToObjectPath,
  parseActionList,
  parseAppId,
} from "../src/actions.ts";
import {
  AccessDenied,
  defineAction,
  Denied,
  desktopEntry,
  fail,
  fromJsonSchema,
  InvalidAppId,
  RequestFailed,
  type ActionContext,
  type ObjectSchema,
} from "../src/index.ts";
import { checkArguments } from "../src/json.ts";
import { err } from "../src/result.ts";
import { thrown, unwrap } from "./helpers.ts";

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
  for (const [text, valid] of cases)
    test(JSON.stringify(text), () =>
      expect(checkArguments(text).ok).toBe(valid),
    );

  test("1 MiB limit counts UTF-8 bytes", () => {
    const fill = (n: number) => `{"a":"${"é".repeat(n)}"}`;
    const overhead = 8;
    expect(checkArguments(fill((1024 * 1024 - overhead) / 2)).ok).toBe(true);
    expect(checkArguments(fill((1024 * 1024 - overhead) / 2 + 1)).ok).toBe(
      false,
    );
  });
});

describe("parseActionList", () => {
  const parse = (list: unknown[]) => parseActionList(JSON.stringify(list));
  test("keeps unknown fields and order, and leaves out known fields of the wrong type", () => {
    const annotations = { title: "B", readOnlyHint: true, custom: 1 };
    expect(
      parse([
        {
          name: "b",
          title: 5,
          description: "d",
          inputSchema: schema,
          outputSchema: "junk",
          annotations,
          icons: [{ src: "x" }],
          execution: {},
        },
        {
          name: "a",
          inputSchema: schema,
          outputSchema: schema,
          annotations: { readOnlyHint: "yes" },
          confirmation: 3,
        },
        { name: "c", inputSchema: schema, confirmation: "prompt" },
      ]),
    ).toEqual([
      {
        name: "b",
        description: "d",
        inputSchema: schema,
        annotations,
        icons: [{ src: "x" }],
        execution: {},
      },
      { name: "a", inputSchema: schema, outputSchema: schema },
      { name: "c", inputSchema: schema, confirmation: "prompt" },
    ]);
  });
  test("a duplicate with a bad inputSchema still drops its twin", () => {
    expect(parse([{ name: "a", inputSchema: schema }, { name: "a" }])).toEqual(
      [],
    );
  });
  test("non-string names, arrays and null are dropped", () => {
    expect(
      parse([
        null,
        [],
        { name: 1, inputSchema: schema },
        { name: "", inputSchema: schema },
        { name: "x", inputSchema: [] },
      ]),
    ).toEqual([]);
  });
  test("anything but a JSON array is refused", () => {
    for (const text of ["{}", "", "[", "null"])
      expect(parseActionList(text)).toBeUndefined();
  });
});

describe("defineAction", () => {
  const sum = defineAction({
    title: "Sum",
    input: z.object({ a: z.number(), b: z.number() }),
    output: z.object({ sum: z.number() }),
    confirmation: "none",
    handler: ({ a, b }) => {
      if (a < 0) return fail("negative numbers are not supported");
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
    expect(
      parseActionList(JSON.stringify([{ name: "bare", ...bare.definition }])),
    ).toEqual([{ name: "bare", ...bare.definition }]);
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

  test("invalid arguments and fail give isError results", async () => {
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

test("app IDs are parsed, and their object path maps . to / and - to _ (Section 4.1)", () => {
  const path = (appId: string) => appIdToObjectPath(unwrap(parseAppId(appId)));
  expect(path("org.example.Mail")).toBe("/org/example/Mail");
  expect(path("org.example.my-app")).toBe("/org/example/my_app");
  expect(parseAppId("firefox")).toEqual(err(new InvalidAppId("firefox")));
});

describe("desktopEntry", () => {
  test("declares the provider interface first and escapes values", () => {
    expect(
      desktopEntry({
        appId: "org.example.Mail",
        name: "Mail\nApp",
        exec: ["mail", "%u"],
        icon: "mail",
        comment: "Read\\write",
        noDisplay: true,
        dbusActivatable: true,
        implements: ["org.freedesktop.Application", "nz.blair.VerbsProvider1"],
      }),
    ).toEqual(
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

  test("quotes Exec arguments that need it and keeps field codes", () => {
    const entry = desktopEntry({
      appId: "org.example.Mail",
      name: "Mail",
      exec: ["/opt/my apps/mail", 'say "$HOME"', "50%", "%U"],
    });
    expect(entry).toContain(
      'Exec="/opt/my apps/mail" "say \\\\"\\\\$HOME\\\\"" 50%% %U\n',
    );
  });

  test("refuses app IDs that are not bus names", () => {
    for (const appId of ["firefox", "org.example.2048", ":1.4", "", "a..b"]) {
      const error = thrown(() =>
        desktopEntry({ appId, name: "x", exec: ["x"] }),
      );
      expect(error).toBeInstanceOf(InvalidAppId);
      expect(error).toMatchObject({ appId });
    }
  });
});

test("errors carry a tag, structured fields and a message", () => {
  const denied = new Denied("Invoke");
  expect([denied._tag, denied.method, denied.message]).toEqual([
    "Denied",
    "Invoke",
    "the user denied Invoke",
  ]);
  const failed = new RequestFailed("RequestConnection", "failed", "no app");
  expect([failed._tag, failed.reason, failed.message]).toEqual([
    "RequestFailed",
    "failed",
    "RequestConnection ended: failed: no app",
  ]);
  expect(new AccessDenied("ListActions", "").message).toBe(
    "the broker denied ListActions",
  );
});
