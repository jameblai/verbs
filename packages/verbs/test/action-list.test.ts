import { describe, expect, test } from "bun:test";
import { parseActionList } from "../src/actions.ts";
import type { ObjectSchema } from "../src/index.ts";
import { unwrap, unwrapErr } from "./result-assertions.ts";

const schema: ObjectSchema = { type: "object" };

describe("parseActionList", () => {
  const parse = (list: unknown[]) =>
    unwrap(parseActionList(JSON.stringify(list)));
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
      expect(unwrapErr(parseActionList(text))._tag).toBe("InvalidReply");
  });
});
