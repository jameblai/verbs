import { expect, test } from "bun:test";
import { z } from "zod";
import {
  connectClient,
  createProvider,
  defineAction,
  fail,
} from "../src/index.ts";
import { describeDBus } from "./bus.ts";
import { FakeBroker } from "./fake-broker.ts";

describeDBus("examples", () => {
  test("the README's hello world runs from client to provider", async () => {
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
});
