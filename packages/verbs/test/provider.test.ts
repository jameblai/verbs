import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  ActionError,
  createProvider,
  defineAction,
  type Provider,
} from "../src/index.ts";
import {
  callMethod,
  DBusError,
  Message,
  Variant,
  type Bus,
} from "../src/dbus.ts";
import {
  describeDBus,
  FakeBroker,
  nameOwner,
  newBus,
  parseIntrospection,
  releaseName,
  until,
} from "./helpers.ts";

const APP_ID = "org.example.Test-App";
const PATH = "/org/example/Test_App";
const IFACE = "nz.blair.VerbsProvider1";

async function expectDBusError(
  p: Promise<unknown>,
  name: string,
): Promise<void> {
  const error = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(DBusError);
  expect((error as InstanceType<typeof DBusError>).type).toBe(name);
}

describeDBus("provider", () => {
  let broker: FakeBroker;
  let provider: Provider;
  let other: Bus;
  let owner: string;
  let errors: unknown[];
  let seen: { args: unknown; context: unknown }[];
  let typedResult: () => unknown;

  const echo = defineAction({
    title: "Echo",
    input: z.object({ text: z.string() }),
    confirmation: "none",
    handler: (args, context) => {
      seen.push({ args, context });
      return args.text;
    },
  });
  const typed = defineAction({
    input: z.object({}),
    output: z.object({ n: z.number() }),
    confirmation: "prompt",
    handler: () => typedResult() as never,
  });
  const boom = defineAction({
    input: z.object({}),
    handler: () => {
      throw new Error("secret detail");
    },
  });

  beforeEach(async () => {
    broker = await FakeBroker.start();
    other = await newBus();
    errors = [];
    seen = [];
    typedResult = () => ({ n: 1 });
    provider = await createProvider({
      appId: APP_ID,
      actions: { echo, typed, boom },
      onError: (e) => errors.push(e),
    });
    owner = await nameOwner(other, APP_ID);
  });

  afterEach(async () => {
    await provider.close();
    await broker.stop();
    other.disconnect();
  });

  const callAs = (
    bus: Bus,
    member: string,
    signature: string,
    body: unknown[],
    iface = IFACE,
  ) =>
    callMethod(bus, {
      destination: owner,
      path: PATH,
      interface: iface,
      member,
      signature,
      body,
    });
  const list = (bus: Bus) => callAs(bus, "ListActions", "a{sv}", [{}]);
  const invoke = (
    action: string,
    args: string,
    context: Record<string, unknown> = {},
  ) =>
    broker.callProvider(owner, PATH, "Invoke", "sssa{sv}", [
      "call-1",
      action,
      args,
      context,
    ]);
  const invokeResult = async (action: string, args = "{}") =>
    JSON.parse((await invoke(action, args)).body[0]);

  test("owns the app ID and lists its actions to the broker", async () => {
    expect(provider.objectPath).toBe(PATH);
    const actions = JSON.parse((await list(broker.bus)).body[0]);
    expect(actions.map((a: { name: string }) => a.name)).toEqual([
      "echo",
      "typed",
      "boom",
    ]);
    expect(actions[0]).toEqual({ name: "echo", ...echo.definition });
  });

  test("rejects method calls from anyone but the broker owner", async () => {
    await expectDBusError(
      list(other),
      "org.freedesktop.DBus.Error.AccessDenied",
    );
    await expectDBusError(
      callAs(other, "Invoke", "sssa{sv}", ["x", "echo", "{}", {}]),
      "org.freedesktop.DBus.Error.AccessDenied",
    );
    await expectDBusError(
      other.call(
        new Message({
          destination: owner,
          path: PATH,
          member: "ListActions",
          signature: "a{sv}",
          body: [{}],
        }),
      ),
      "org.freedesktop.DBus.Error.AccessDenied",
    );
  });

  test("anyone may read version; it is read-only", async () => {
    const props = (member: string, signature: string, body: unknown[]) =>
      callAs(other, member, signature, body, "org.freedesktop.DBus.Properties");
    expect((await props("Get", "ss", [IFACE, "version"])).body[0].value).toBe(
      1,
    );
    expect((await props("GetAll", "s", [IFACE])).body[0].version.value).toBe(1);
    await expectDBusError(
      props("Set", "ssv", [IFACE, "version", new Variant("u", 2)]),
      "org.freedesktop.DBus.Error.PropertyReadOnly",
    );
  });

  test("invokes handlers with parsed arguments and context", async () => {
    const reply = await invoke("echo", '{"text":"hi"}', {
      caller_app_id: new Variant("s", "org.example.Client"),
      activation_token: new Variant("s", "tok"),
    });
    expect(JSON.parse(reply.body[0])).toEqual({
      content: [{ type: "text", text: "hi" }],
    });
    expect(seen[0]).toMatchObject({
      args: { text: "hi" },
      context: {
        callerAppId: "org.example.Client",
        activationToken: "tok",
        rawArguments: '{"text":"hi"}',
      },
    });
  });

  test("arguments that fail the input schema give an isError result without calling the handler", async () => {
    expect((await invokeResult("echo", '{"text":5}')).isError).toBe(true);
    expect(seen).toHaveLength(0);
  });

  test("unknown actions and non-object arguments are InvalidArgs", async () => {
    await expectDBusError(
      invoke("nope", "{}"),
      "org.freedesktop.DBus.Error.InvalidArgs",
    );
    await expectDBusError(
      invoke("echo", "[1]"),
      "org.freedesktop.DBus.Error.InvalidArgs",
    );
  });

  test("a throwing handler fails the call without leaking its message", async () => {
    const error = await invoke("boom", "{}").catch((e: Error) => e);
    expect((error as InstanceType<typeof DBusError>).type).toBe(
      "org.freedesktop.DBus.Error.Failed",
    );
    expect(String((error as Error).message)).not.toContain("secret");
    expect(errors).toHaveLength(1);
  });

  test("a reply after close goes to onError instead of crashing the process", async () => {
    const slowId = `${APP_ID}.Slow`;
    const started = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const slowErrors: unknown[] = [];
    const slowProvider = await createProvider({
      appId: slowId,
      actions: {
        slow: defineAction({
          input: z.object({}),
          handler: async () => {
            started.resolve();
            await gate.promise;
            return "late";
          },
        }),
      },
      onError: (e) => slowErrors.push(e),
    });
    const slowOwner = await nameOwner(other, slowId);
    broker
      .callProvider(slowOwner, `${PATH}/Slow`, "Invoke", "sssa{sv}", [
        "c",
        "slow",
        "{}",
        {},
      ])
      .catch(() => undefined);
    await started.promise;
    await slowProvider.close();
    gate.resolve();
    await Bun.sleep(50);
    expect(slowErrors.length).toBeGreaterThan(0);
  });

  test("results are checked against the output schema", async () => {
    expect((await invokeResult("typed")).structuredContent).toEqual({ n: 1 });
    typedResult = () => ({ n: "one" });
    await expectDBusError(
      invoke("typed", "{}"),
      "org.freedesktop.DBus.Error.Failed",
    );
    typedResult = () => {
      throw new ActionError("ran but failed");
    };
    expect(await invokeResult("typed")).toEqual({
      content: [{ type: "text", text: "ran but failed" }],
      isError: true,
    });
  });

  test("setActions notifies the broker from the provider's unique name", async () => {
    await provider.setActions({ echo });
    await until(() => broker.members().includes("NotifyActionsChanged"));
    expect(
      broker.calls.find((c) => c.member === "NotifyActionsChanged")!.sender,
    ).toBe(owner);
    expect(JSON.parse((await list(broker.bus)).body[0])).toHaveLength(1);
    await expect(provider.setActions({ "": echo })).rejects.toThrow(
      /invalid action names/,
    );
    expect(JSON.parse((await list(broker.bus)).body[0])).toHaveLength(1);
  });

  test("follows changes of the broker owner and aborts running calls", async () => {
    let signal: AbortSignal | undefined;
    await provider.setActions({
      wait: defineAction({
        input: z.object({}),
        handler: (_, context) => {
          signal = context.signal;
          return new Promise<string>(() => undefined);
        },
      }),
    });
    void invoke("wait", "{}").catch(() => undefined);
    await until(() => signal !== undefined);
    await broker.stop();
    broker = await FakeBroker.start();
    await until(() => signal!.aborted);
    expect(JSON.parse((await list(broker.bus)).body[0])).toHaveLength(1);
    await expectDBusError(
      list(other),
      "org.freedesktop.DBus.Error.AccessDenied",
    );
  });

  test("a broker that released the name is no longer accepted", async () => {
    await releaseName(broker.bus, "nz.blair.Verbs");
    await expectDBusError(
      list(broker.bus),
      "org.freedesktop.DBus.Error.AccessDenied",
    );
  });

  test("introspection matches spec/dbus/nz.blair.VerbsProvider1.xml", async () => {
    const specXml = readFileSync(
      join(import.meta.dir, "../../../spec/dbus/nz.blair.VerbsProvider1.xml"),
      "utf8",
    );
    const expected = parseIntrospection(specXml)[IFACE];
    expect(expected).toBeDefined();
    const exported = parseIntrospection(
      (
        await callAs(
          other,
          "Introspect",
          "",
          [],
          "org.freedesktop.DBus.Introspectable",
        )
      ).body[0],
    );
    expect(exported[IFACE]).toEqual(expected!);
    expect(Object.keys(exported)).toContain("org.freedesktop.DBus.Properties");
    expect(Object.keys(exported)).toContain(
      "org.freedesktop.DBus.Introspectable",
    );
  });
});

describeDBus("createProvider errors", () => {
  test("rejects invalid action names and taken names", async () => {
    const action = defineAction({ input: z.object({}), handler: () => "" });
    await expect(
      createProvider({ appId: APP_ID, actions: { "": action } }),
    ).rejects.toThrow(/name/);
    await expect(
      createProvider({ appId: "firefox", actions: {} }),
    ).rejects.toThrow();
    await using first = await createProvider({ appId: APP_ID, actions: {} });
    await expect(
      createProvider({ appId: APP_ID, actions: {} }),
    ).rejects.toThrow(/owned/);
    expect(first.appId).toBe(APP_ID);
  });
});
