import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createProvider, errorResult, textResult, type ActionDefinition, type Provider } from "../src/index.ts";
import { DBusError, Variant, type Bus } from "../src/dbus.ts";
import { describeDBus, FakeBroker, newBus, nameOwner, parseIntrospection, until } from "./helpers.ts";

const APP_ID = "org.example.Test-App";
const PATH = "/org/example/Test_App";
const IFACE = "nz.blair.VerbsProvider1";

const echo: ActionDefinition = {
  name: "echo",
  title: "Echo",
  inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"], additionalProperties: false },
  confirmation: "none",
};
const typed: ActionDefinition = {
  name: "typed",
  inputSchema: { type: "object" },
  outputSchema: { type: "object", properties: { n: { type: "number" } }, required: ["n"] },
  confirmation: "prompt",
};
const boom: ActionDefinition = { name: "boom", inputSchema: { type: "object" } };

async function expectDBusError(p: Promise<unknown>, name: string): Promise<void> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(DBusError);
    expect((e as InstanceType<typeof DBusError>).type).toBe(name);
    return;
  }
  throw new Error(`expected ${name}`);
}

describeDBus("provider", () => {
  let broker: FakeBroker;
  let provider: Provider;
  let other: Bus;
  let owner: string;
  let errors: unknown[];
  let seen: { args: unknown; ctx: unknown }[];
  let typedResult: unknown;

  beforeEach(async () => {
    broker = await FakeBroker.start();
    other = await newBus();
    errors = [];
    seen = [];
    typedResult = textResult("ok", { n: 1 });
    provider = await createProvider({
      appId: APP_ID,
      actions: [echo, typed, boom],
      handlers: {
        echo: (args, ctx) => {
          seen.push({ args, ctx });
          return textResult(String(args["text"]));
        },
        typed: () => typedResult as never,
        boom: () => {
          throw new Error("secret detail");
        },
      },
      onError: (e) => errors.push(e),
    });
    owner = await nameOwner(other, APP_ID);
  });

  afterEach(async () => {
    await provider.close();
    await broker.stop();
    other.disconnect();
  });

  const list = (b: FakeBroker | Bus) =>
    b instanceof FakeBroker
      ? b.callProvider(owner, PATH, "ListActions", "a{sv}", [{}])
      : import("../src/dbus.ts").then(({ callMethod }) =>
          callMethod(b, { destination: owner, path: PATH, interface: IFACE, member: "ListActions", signature: "a{sv}", body: [{}] }),
        );

  const invoke = (action: string, args: string, context: Record<string, unknown> = {}) =>
    broker.callProvider(owner, PATH, "Invoke", "sssa{sv}", ["call-1", action, args, context]);

  test("owns the app ID and lists its actions to the broker", async () => {
    expect(provider.objectPath).toBe(PATH);
    const reply = await list(broker);
    expect(JSON.parse(reply.body[0])).toEqual([echo, typed, boom]);
  });

  test("rejects method calls from anyone but the broker owner", async () => {
    await expectDBusError(list(other), "org.freedesktop.DBus.Error.AccessDenied");
    const { callMethod } = await import("../src/dbus.ts");
    await expectDBusError(
      callMethod(other, { destination: owner, path: PATH, interface: IFACE, member: "Invoke", signature: "sssa{sv}", body: ["x", "echo", "{}", {}] }),
      "org.freedesktop.DBus.Error.AccessDenied",
    );
    // Without an interface field too.
    const { Message } = await import("../src/dbus.ts");
    await expectDBusError(
      other.call(new Message({ destination: owner, path: PATH, member: "ListActions", signature: "a{sv}", body: [{}] })),
      "org.freedesktop.DBus.Error.AccessDenied",
    );
  });

  test("anyone may read version; it is read-only", async () => {
    const { callMethod } = await import("../src/dbus.ts");
    const props = (member: string, signature: string, body: unknown[]) =>
      callMethod(other, { destination: owner, path: PATH, interface: "org.freedesktop.DBus.Properties", member, signature, body });
    expect((await props("Get", "ss", [IFACE, "version"])).body[0].value).toBe(1);
    expect((await props("GetAll", "s", [IFACE])).body[0].version.value).toBe(1);
    await expectDBusError(props("Set", "ssv", [IFACE, "version", new Variant("u", 2)]), "org.freedesktop.DBus.Error.PropertyReadOnly");
  });

  test("invokes handlers with parsed arguments and context", async () => {
    const reply = await invoke("echo", '{"text":"hi"}', { caller_app_id: new Variant("s", "org.example.Client"), activation_token: new Variant("s", "tok") });
    expect(JSON.parse(reply.body[0])).toEqual({ content: [{ type: "text", text: "hi" }] });
    expect(seen[0]).toEqual({
      args: { text: "hi" },
      ctx: { callId: "call-1", callerAppId: "org.example.Client", activationToken: "tok", rawArguments: '{"text":"hi"}' },
    });
  });

  test("arguments that fail inputSchema give an isError result without calling the handler", async () => {
    const reply = await invoke("echo", '{"text":5}');
    const result = JSON.parse(reply.body[0]);
    expect(result.isError).toBe(true);
    expect(seen).toHaveLength(0);
  });

  test("unknown actions and non-object arguments are InvalidArgs", async () => {
    await expectDBusError(invoke("nope", "{}"), "org.freedesktop.DBus.Error.InvalidArgs");
    await expectDBusError(invoke("echo", "[1]"), "org.freedesktop.DBus.Error.InvalidArgs");
  });

  test("a throwing handler fails the call without leaking its message", async () => {
    try {
      await invoke("boom", "{}");
      throw new Error("expected failure");
    } catch (e) {
      expect((e as InstanceType<typeof DBusError>).type).toBe("org.freedesktop.DBus.Error.Failed");
      expect(String((e as Error).message)).not.toContain("secret");
    }
    expect(errors).toHaveLength(1);
  });

  test("results are checked against outputSchema", async () => {
    expect(JSON.parse((await invoke("typed", "{}")).body[0]).structuredContent).toEqual({ n: 1 });
    typedResult = textResult("bad", { n: "one" } as never);
    await expectDBusError(invoke("typed", "{}"), "org.freedesktop.DBus.Error.Failed");
    typedResult = errorResult("ran but failed");
    expect(JSON.parse((await invoke("typed", "{}")).body[0]).isError).toBe(true);
    typedResult = { nope: true };
    await expectDBusError(invoke("typed", "{}"), "org.freedesktop.DBus.Error.Failed");
  });

  test("setActions notifies the broker from the provider's unique name", async () => {
    await provider.setActions([echo]);
    await until(() => broker.members().includes("NotifyActionsChanged"));
    const call = broker.calls.find((c) => c.member === "NotifyActionsChanged")!;
    expect(call.sender).toBe(owner);
    expect(JSON.parse((await list(broker)).body[0])).toEqual([echo]);
    await expect(provider.setActions([echo, echo])).rejects.toThrow(/duplicate/);
    await expect(provider.setActions([{ name: "x", inputSchema: { type: "object" } }])).rejects.toThrow(/no handler/);
    expect(JSON.parse((await list(broker)).body[0])).toEqual([echo]);
  });

  test("follows changes of the broker owner", async () => {
    await broker.stop();
    const next = await FakeBroker.start();
    try {
      await until(() => true);
      // The old connection is gone; the new owner is accepted, others are not.
      const reply = await next.callProvider(owner, PATH, "ListActions", "a{sv}", [{}]);
      expect(JSON.parse(reply.body[0])).toHaveLength(3);
      await expectDBusError(list(other), "org.freedesktop.DBus.Error.AccessDenied");
    } finally {
      broker = next; // stopped in afterEach
    }
  });

  test("a broker that released the name is no longer accepted", async () => {
    const { releaseName } = await import("./helpers.ts");
    await releaseName(broker.bus, "nz.blair.Verbs");
    await expectDBusError(list(broker), "org.freedesktop.DBus.Error.AccessDenied");
  });

  test("introspection matches spec/dbus/nz.blair.VerbsProvider1.xml", async () => {
    const specXml = readFileSync(join(import.meta.dir, "../../../spec/dbus/nz.blair.VerbsProvider1.xml"), "utf8");
    const expected = parseIntrospection(specXml)[IFACE];
    expect(expected).toBeDefined();
    const { callMethod } = await import("../src/dbus.ts");
    const reply = await callMethod(other, {
      destination: owner,
      path: PATH,
      interface: "org.freedesktop.DBus.Introspectable",
      member: "Introspect",
    });
    const exported = parseIntrospection(reply.body[0]);
    expect(exported[IFACE]).toEqual(expected!);
    expect(Object.keys(exported)).toContain("org.freedesktop.DBus.Properties");
    expect(Object.keys(exported)).toContain("org.freedesktop.DBus.Introspectable");
  });
});

describeDBus("createProvider errors", () => {
  test("rejects invalid action lists and taken names", async () => {
    await expect(createProvider({ appId: APP_ID, actions: [{ name: "", inputSchema: { type: "object" } }], handlers: { "": () => textResult("") } })).rejects.toThrow(/name/);
    await expect(createProvider({ appId: "firefox", actions: [], handlers: {} })).rejects.toThrow();
    const first = await createProvider({ appId: APP_ID, actions: [], handlers: {} });
    try {
      await expect(createProvider({ appId: APP_ID, actions: [], handlers: {} })).rejects.toThrow(/owned/);
    } finally {
      await first.close();
    }
  });
});
