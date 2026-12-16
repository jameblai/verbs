import { expect, test } from "bun:test";
import { z } from "zod";
import {
  connectClient,
  createProvider,
  defineAction,
  fail,
  fromJsonSchema,
} from "../src/index.ts";
import { describeDBus } from "./bus.ts";
import { FakeBroker } from "./fake-broker.ts";

describeDBus("examples", () => {
  test("hello world", async () => {
    const broker = await FakeBroker.start();
    broker.forwardInvokes();
    try {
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
      const client = await connectClient();
      const result = await client.invoke("org.example.Hello", "greet", {
        name: "Ada",
      });
      if (result.success) console.log(result.data.content);
      else console.error(result.error.message);

      expect(result).toEqual({
        success: true,
        data: { content: [{ type: "text", text: "Hello, Ada!" }] },
      });
      expect(
        await client.invoke("org.example.Hello", "greet", { name: "" }),
      ).toEqual({
        success: true,
        data: {
          content: [{ type: "text", text: "Who should I greet?" }],
          isError: true,
        },
      });

      await client.close();
      await provider.close();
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
      const client = await connectClient();
      expect(
        await client.invoke("org.example.Calculator", "add", { a: 1, b: 2 }),
      ).toEqual({
        success: true,
        data: {
          content: [{ type: "text", text: '{"sum":3}' }],
          structuredContent: { sum: 3 },
        },
      });
      const invalid = await client.invoke("org.example.Calculator", "add", {
        a: "1",
      });
      expect(invalid.success && invalid.data.isError).toBe(true);
      await client.close();
      await provider.close();
    } finally {
      await broker.stop();
    }
  });
});
