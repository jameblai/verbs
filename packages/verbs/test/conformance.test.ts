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
import { describeDBus, nameOwner } from "./bus.ts";
import { FakeBroker } from "./fake-broker.ts";
import { stringAt, unwrap } from "./result-assertions.ts";

const dir = join(import.meta.dir, "../../../interfaces/conformance");
const load = (file: string): unknown[] => {
  const parsed: unknown = JSON.parse(readFileSync(join(dir, file), "utf8"));
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("cases" in parsed) ||
    !Array.isArray(parsed.cases)
  )
    throw new Error(`${file} has no cases`);
  return parsed.cases;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const argumentCases = load("arguments.json").map((c) => {
  if (
    !isRecord(c) ||
    typeof c["arguments"] !== "string" ||
    typeof c["ok"] !== "boolean"
  )
    throw new Error("arguments.json has a malformed case");
  return { arguments: c["arguments"], ok: c["ok"] };
});

const actionCases = load("actions.json").map((c) => {
  if (
    !isRecord(c) ||
    typeof c["name"] !== "string" ||
    !Array.isArray(c["actions"]) ||
    !isRecord(c["kept"])
  )
    throw new Error("actions.json has a malformed case");
  return { name: c["name"], actions: c["actions"], kept: c["kept"] };
});

describeDBus("conformance: arguments.json over D-Bus (Section 9.3)", () => {
  test("the client sends every case to the broker unchanged", async () => {
    const broker = await FakeBroker.start();
    broker.handlers["Invoke"] = (msg, br) => {
      br.reply(msg);
      br.finished(msg.sender, stringAt(msg.body, 0), 0, {
        result: new Variant("s", '{"content":[]}'),
      });
    };
    try {
      await using client = await connectClient();
      for (const c of argumentCases) {
        unwrap(await client.invoke("org.example.Mail", "send", c.arguments));
        expect(broker.lastCall().body[3]).toBe(c.arguments);
      }
    } finally {
      await broker.stop();
    }
  });

  test("the provider runs the handler with every accepted case, exactly as written", async () => {
    const broker = await FakeBroker.start();
    const seen: string[] = [];
    try {
      await using provider = await createProvider({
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
      });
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
  test("has cases", () => expect(actionCases.length).toBeGreaterThan(0));
  for (const c of actionCases) {
    test(c.name, () => {
      const kept: Record<string, unknown> = Object.fromEntries(
        unwrap(parseActionList(JSON.stringify(c.actions))).map((k) => [
          k.name,
          k.confirmation ?? "always",
        ]),
      );
      expect(kept).toEqual(c.kept);
    });
  }
});
