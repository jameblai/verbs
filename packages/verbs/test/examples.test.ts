import { expect, test } from "bun:test";
import { z } from "zod";
import {
  connectClient,
  createProvider,
  defineAction,
  fail,
  fromJsonSchema,
} from "../src/index.ts";
import { describeDBus, FakeBroker } from "./helpers.ts";

describeDBus("examples", () => {
  test("hello world", async () => {
    const broker = await FakeBroker.start();
    broker.forwardInvokes();
    try {
      // Provider
      const greet = defineAction({
        description: "Say hello to someone",
        input: z.object({ name: z.string() }),
        confirmation: "none",
        handler: ({ name }) =>
          name === "" ? fail("Who should I greet?") : `Hello, ${name}!`,
      });
      const provider = await createProvider({
        appId: "org.example.Hello",
        actions: { greet },
      });
      if (provider._tag === "err") throw provider.error;
      await using _provider = provider.value;

      // Client
      const connected = await connectClient();
      if (connected._tag === "err") throw connected.error;
      await using client = connected.value;
      const result = await client.invoke("org.example.Hello", "greet", {
        name: "Ada",
      });
      if (result._tag === "err") throw result.error;
      expect(result.value).toEqual({
        content: [{ type: "text", text: "Hello, Ada!" }],
      });

      expect(
        await client.invoke("org.example.Hello", "greet", { name: "" }),
      ).toEqual({
        _tag: "ok",
        value: {
          content: [{ type: "text", text: "Who should I greet?" }],
          isError: true,
        },
      });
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
      const provider = await createProvider({
        appId: "org.example.Calculator",
        actions: { add },
      });
      if (provider._tag === "err") throw provider.error;
      await using _provider = provider.value;
      const connected = await connectClient();
      if (connected._tag === "err") throw connected.error;
      await using client = connected.value;
      expect(
        await client.invoke("org.example.Calculator", "add", { a: 1, b: 2 }),
      ).toEqual({
        _tag: "ok",
        value: {
          content: [{ type: "text", text: '{"sum":3}' }],
          structuredContent: { sum: 3 },
        },
      });
      const invalid = await client.invoke("org.example.Calculator", "add", {
        a: "1",
      });
      expect(invalid._tag === "ok" && invalid.value.isError).toBe(true);
    } finally {
      await broker.stop();
    }
  });
});
