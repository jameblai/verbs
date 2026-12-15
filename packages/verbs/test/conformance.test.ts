import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseActionList } from "../src/actions.ts";
import { Variant } from "../src/dbus.ts";
import {
  connectClient,
  createProvider,
  defineAction,
  fromJsonSchema,
} from "../src/index.ts";
import { checkArguments } from "../src/json.ts";
import { describeDBus, FakeBroker, nameOwner, unwrap } from "./helpers.ts";

const dir = join(import.meta.dir, "../../../spec/conformance");
const load = <T>(file: string): T =>
  JSON.parse(readFileSync(join(dir, file), "utf8")) as T;

const { cases: argumentCases } = load<{
  cases: { name: string; arguments: string; ok: boolean }[];
}>("arguments.json");

describe("conformance: arguments.json (Section 9.3)", () => {
  test("has cases", () => expect(argumentCases.length).toBeGreaterThan(0));
  for (const c of argumentCases) {
    test(c.name, () => expect(checkArguments(c.arguments).ok).toBe(c.ok));
  }
});

describeDBus("conformance: arguments.json over D-Bus (Section 9.3)", () => {
  test("the client sends every case to the broker unchanged", async () => {
    const broker = await FakeBroker.start();
    broker.handlers["Invoke"] = (msg, br) => {
      br.reply(msg);
      br.finished(msg.sender, msg.body[0], 0, {
        result: new Variant("s", '{"content":[]}'),
      });
    };
    try {
      await using client = unwrap(await connectClient());
      for (const c of argumentCases) {
        unwrap(await client.invoke("org.example.Mail", "send", c.arguments));
        expect(broker.calls.at(-1)!.body[3]).toBe(c.arguments);
      }
    } finally {
      await broker.stop();
    }
  });

  test("the provider runs the handler with every accepted case, exactly as written", async () => {
    const broker = await FakeBroker.start();
    const seen: string[] = [];
    try {
      await using provider = unwrap(
        await createProvider({
          appId: "org.example.Conformance",
          actions: {
            raw: defineAction({
              input: fromJsonSchema({ type: "object" }),
              handler: (_, { rawArguments }) => {
                seen.push(rawArguments);
                return "ok";
              },
            }),
          },
        }),
      );
      const owner = await nameOwner(broker.bus, provider.appId);
      const accepted = argumentCases.filter((c) => c.ok);
      for (const c of accepted) {
        const reply = await broker.callProvider(
          owner,
          provider.objectPath,
          "Invoke",
          "sssa{sv}",
          ["call", "raw", c.arguments, {}],
        );
        expect(JSON.parse(reply.body[0]).isError).toBeUndefined();
      }
      expect(seen).toEqual(accepted.map((c) => c.arguments));
    } finally {
      await broker.stop();
    }
  });
});

describe("conformance: actions.json (Section 5.2)", () => {
  const { cases } = load<{
    cases: { name: string; actions: unknown[]; kept: Record<string, string> }[];
  }>("actions.json");
  test("has cases", () => expect(cases.length).toBeGreaterThan(0));
  for (const c of cases) {
    test(c.name, () => {
      const kept: Record<string, string> = Object.fromEntries(
        (parseActionList(JSON.stringify(c.actions)) ?? []).map((k) => [
          k.name,
          k.confirmation ?? "always",
        ]),
      );
      expect(kept).toEqual(c.kept);
    });
  }
});
