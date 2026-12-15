import { expect, test } from "bun:test";
import { z } from "zod";
import {
  connectClient,
  createProvider,
  defineAction,
  fromJsonSchema,
} from "../src/index.ts";
import { describeDBus, FakeBroker } from "./helpers.ts";

describeDBus("examples", () => {
  test("hello world", async () => {
    const broker = await FakeBroker.start();
    broker.forwardInvokes();
    try {
      const greet = defineAction({
        description: "Say hello to someone",
        input: z.object({ name: z.string() }),
        confirmation: "none",
        handler: ({ name }) => `Hello, ${name}!`,
      });
      await using _provider = await createProvider({
        appId: "org.example.Hello",
        actions: { greet },
      });
      await using client = await connectClient();
      expect(
        await client.invoke("org.example.Hello", "greet", { name: "Ada" }),
      ).toEqual({ content: [{ type: "text", text: "Hello, Ada!" }] });
    } finally {
      await broker.stop();
    }
  });

  test("an action with raw JSON Schema", async () => {
    const broker = await FakeBroker.start();
    broker.forwardInvokes();
    try {
      const add = defineAction({
        input: fromJsonSchema<{ a: number; b: number }>({
          type: "object",
          properties: { a: { type: "number" }, b: { type: "number" } },
          required: ["a", "b"],
        }),
        output: fromJsonSchema<{ sum: number }>({
          type: "object",
          properties: { sum: { type: "number" } },
          required: ["sum"],
        }),
        handler: ({ a, b }) => ({ sum: a + b }),
      });
      await using _provider = await createProvider({
        appId: "org.example.Calculator",
        actions: { add },
      });
      await using client = await connectClient();
      expect(
        await client.invoke("org.example.Calculator", "add", { a: 1, b: 2 }),
      ).toEqual({
        content: [{ type: "text", text: '{"sum":3}' }],
        structuredContent: { sum: 3 },
      });
      const invalid = await client.invoke("org.example.Calculator", "add", {
        a: "1",
      });
      expect(invalid.isError).toBe(true);
    } finally {
      await broker.stop();
    }
  });
});
