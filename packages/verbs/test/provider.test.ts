import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  createProvider,
  defineAction,
  fail,
  type ActionContext,
  type ActionFailure,
  type Provider,
} from "../src/index.ts";
import {
  DBusError,
  Message,
  Variant,
  type Bus,
  type DBusMessage,
} from "../src/dbus.ts";
import {
  describeDBus,
  nameOwner,
  newBus,
  rawCall,
  rawDaemon,
  relayBus,
  releaseName,
  tick,
  until,
} from "./bus.ts";
import { FakeBroker } from "./fake-broker.ts";
import { parseIntrospection } from "./introspection.ts";
import { defined, rejection, stringAt } from "./result-assertions.ts";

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
  if (!(error instanceof DBusError))
    throw new Error(`expected a DBusError, got ${String(error)}`);
  expect(error.type).toBe(name);
}

const gated = () => {
  const started = Promise.withResolvers<ActionContext>();
  const gate = Promise.withResolvers<string>();
  const action = defineAction({
    input: z.object({}),
    handler: (_, context) => {
      started.resolve(context);
      return gate.promise;
    },
  });
  return { action, started: started.promise, release: gate.resolve };
};

describeDBus("provider", () => {
  let broker: FakeBroker;
  let provider: Provider;
  let other: Bus;
  let owner: string;
  let errors: [unknown, string | undefined][];
  let seen: { args: unknown; context: ActionContext }[];
  let typedResult: () => { n: number } | ActionFailure;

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
    output: z.object({ n: z.number().int() }),
    confirmation: "prompt",
    handler: () => typedResult(),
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
      onError: (e, action) => errors.push([e, action]),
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
    rawCall(bus, {
      destination: owner,
      path: PATH,
      interface: iface,
      member,
      signature,
      body,
    });
  const list = async (
    options: Record<string, unknown> = {},
  ): Promise<{ name: unknown }[]> => {
    const reply = await callAs(broker.bus, "ListActions", "a{sv}", [options]);
    const parsed: unknown = JSON.parse(stringAt(reply.body, 0));
    if (!Array.isArray(parsed)) throw new Error("the action list is no array");
    return parsed.map((action: unknown) => {
      if (typeof action !== "object" || action === null || !("name" in action))
        throw new Error("an action has no name");
      return action;
    });
  };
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

  test("owns the app ID and lists its actions to the broker, ignoring unknown options", async () => {
    expect(provider.objectPath).toBe(PATH);
    const actions = await list({ future: new Variant("s", "x") });
    expect(actions.map((a) => a.name)).toEqual(["echo", "typed", "boom"]);
    expect(actions[0]).toEqual({ name: "echo", ...echo.definition });
  });

  test("rejects method calls from anyone but the broker owner", async () => {
    const denied = "org.freedesktop.DBus.Error.AccessDenied";
    await expectDBusError(callAs(other, "ListActions", "a{sv}", [{}]), denied);
    await expectDBusError(
      callAs(other, "Invoke", "sssa{sv}", ["x", "echo", "{}", {}]),
      denied,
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
      denied,
    );
    expect(seen).toHaveLength(0);
  });

  test("anyone may read version; it is read-only and the only property", async () => {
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
    await expectDBusError(
      props("Get", "ss", [IFACE, "other"]),
      "org.freedesktop.DBus.Error.UnknownProperty",
    );
  });

  test("a provider interface call with the wrong signature is UnknownMethod", async () => {
    await expectDBusError(
      callAs(broker.bus, "Invoke", "ss", ["echo", "{}"]),
      "org.freedesktop.DBus.Error.UnknownMethod",
    );
  });

  test("invokes handlers with parsed arguments and the call context", async () => {
    const reply = await invoke("echo", '{"text":"hi"}', {
      caller_app_id: new Variant("s", "org.example.Client"),
      activation_token: new Variant("s", "tok"),
      future_key: new Variant("u", 7),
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
    await invoke("echo", '{"text":"again"}');
    expect(defined(seen[1], "a second call").context).toMatchObject({
      callerAppId: "",
      activationToken: undefined,
    });
  });

  test("arguments that fail the input schema give an isError result without calling the handler", async () => {
    expect((await invokeResult("echo", '{"text":5}')).isError).toBe(true);
    expect(seen).toHaveLength(0);
  });

  test("unknown actions and non-object arguments are InvalidArgs", async () => {
    const cases: [string, string][] = [
      ["nope", "{}"],
      ["echo", "[1]"],
      ["echo", "not json"],
    ];
    for (const [action, args] of cases)
      await expectDBusError(
        invoke(action, args),
        "org.freedesktop.DBus.Error.InvalidArgs",
      );
  });

  test("a throwing handler fails the call without leaking its message and reports it with the action's name", async () => {
    const error = await invoke("boom", "{}").catch((e: unknown) => e);
    if (!(error instanceof DBusError)) throw new Error("expected a DBusError");
    expect(error.type).toBe("org.freedesktop.DBus.Error.Failed");
    expect(error.message).not.toContain("secret");
    expect(errors).toHaveLength(1);
    const [reported, action] = defined(errors[0], "a reported error");
    expect(reported).toBeInstanceOf(Error);
    expect(reported).toMatchObject({ message: "secret detail" });
    expect(action).toBe("boom");
  });

  test("an onError that throws does not stop the reply", async () => {
    await using throwing = await createProvider({
      appId: `${APP_ID}.Throwing`,
      actions: { boom },
      onError: () => {
        throw new Error("onError failed");
      },
    });
    await expectDBusError(
      broker.callProvider(
        await nameOwner(other, throwing.appId),
        throwing.objectPath,
        "Invoke",
        "sssa{sv}",
        ["c", "boom", "{}", {}],
      ),
      "org.freedesktop.DBus.Error.Failed",
    );
  });

  test("results are checked against the output schema", async () => {
    expect((await invokeResult("typed")).structuredContent).toEqual({ n: 1 });
    typedResult = () => ({ n: 1.5 });
    await expectDBusError(
      invoke("typed", "{}"),
      "org.freedesktop.DBus.Error.Failed",
    );
    typedResult = () => fail("ran but failed");
    expect(await invokeResult("typed")).toEqual({
      content: [{ type: "text", text: "ran but failed" }],
      isError: true,
    });
    expect(errors.map(([, action]) => action)).toEqual(["typed"]);
  });

  test("a result over 1 MiB of JSON fails the call and goes to onError", async () => {
    await provider.setActions({
      huge: defineAction({
        input: z.object({}),
        handler: () => "x".repeat(1024 * 1024),
      }),
    });
    await expectDBusError(
      invoke("huge", "{}"),
      "org.freedesktop.DBus.Error.Failed",
    );
    expect(errors[0]).toMatchObject([
      { _tag: "ResultTooLarge", action: "huge" },
      "huge",
    ]);
  });

  test("setActions notifies the broker from the provider's unique name", async () => {
    await provider.setActions({ echo });
    await until(() => broker.members().includes("NotifyActionsChanged"));
    expect(
      defined(broker.callsTo("NotifyActionsChanged")[0], "a notification")
        .sender,
    ).toBe(owner);
    expect(await list()).toHaveLength(1);
  });

  test("setActions rejects names the spec forbids and lists over 4 MiB, keeping the old actions", async () => {
    for (const name of ["", "a\u0000b", "é".repeat(512) + "x"])
      expect(
        await rejection(provider.setActions({ [name]: echo, ok: echo })),
      ).toMatchObject({ _tag: "InvalidActionNames", names: [name] });
    const huge = defineAction({
      description: "x".repeat(4 * 1024 * 1024),
      input: z.object({}),
      handler: () => "",
    });
    expect(await rejection(provider.setActions({ huge }))).toMatchObject({
      _tag: "ActionListTooLarge",
      limit: 4194304,
    });
    expect((await list()).map((a) => a.name)).toEqual([
      "echo",
      "typed",
      "boom",
    ]);
    await provider.setActions({ ["é".repeat(512)]: echo, "mail:send": echo });
    expect(await list()).toHaveLength(2);
  });

  test("setActions while a call runs lets the call finish with the old handler", async () => {
    const wait = gated();
    await provider.setActions({ wait: wait.action });
    const reply = invoke("wait", "{}");
    await wait.started;
    await provider.setActions({ echo });
    wait.release("finished");
    expect(JSON.parse((await reply).body[0]).content[0].text).toBe("finished");
    await expectDBusError(
      invoke("wait", "{}"),
      "org.freedesktop.DBus.Error.InvalidArgs",
    );
  });

  test("closing with a call open aborts its signal and reports the undeliverable reply", async () => {
    const wait = gated();
    const closing = await createProvider({
      appId: `${APP_ID}.Closing`,
      actions: { wait: wait.action },
      onError: (e, action) => errors.push([e, action]),
    });
    broker
      .callProvider(
        await nameOwner(other, closing.appId),
        closing.objectPath,
        "Invoke",
        "sssa{sv}",
        ["c", "wait", "{}", {}],
      )
      .catch(() => undefined);
    const context = await wait.started;
    await closing.close();
    expect(context.signal.aborted).toBe(true);
    wait.release("late");
    await until(() => errors.length > 0);
    expect(defined(errors[0], "a reported error")[1]).toBe("wait");
  });

  test("close releases the app ID and can be called twice", async () => {
    await provider.close();
    await provider.close();
    await expect(nameOwner(other, APP_ID)).rejects.toThrow();
    provider = await createProvider({ appId: APP_ID, actions: {} });
  });

  test("follows changes of the broker owner and aborts running calls", async () => {
    const wait = gated();
    await provider.setActions({ wait: wait.action });
    void invoke("wait", "{}").catch(() => undefined);
    const context = await wait.started;
    await broker.stop();
    await until(() => context.signal.aborted);
    await provider.setActions({ echo, typed });
    broker = await FakeBroker.start();
    expect(await list()).toHaveLength(2);
    await expectDBusError(
      callAs(other, "ListActions", "a{sv}", [{}]),
      "org.freedesktop.DBus.Error.AccessDenied",
    );
  });

  test("a broker that released the name is no longer accepted", async () => {
    await releaseName(broker.bus, "nz.blair.Verbs");
    await expectDBusError(
      callAs(broker.bus, "ListActions", "a{sv}", [{}]),
      "org.freedesktop.DBus.Error.AccessDenied",
    );
  });

  test("a lost bus connection goes to onError without an action name, and setActions and close still return", async () => {
    const relay = await relayBus();
    const busErrors: [unknown, string | undefined][] = [];
    const cutOff = await createProvider({
      appId: `${APP_ID}.CutOff`,
      busAddress: relay.busAddress,
      actions: {},
      onError: (e, action) => busErrors.push([e, action]),
    });
    relay.cut();
    await tick(200);
    expect(await cutOff.setActions({})).toBeUndefined();
    expect(busErrors.length).toBeGreaterThan(0);
    expect(defined(busErrors[0], "a bus error")[1]).toBeUndefined();
    await cutOff.close();
  });

  test("introspection matches interfaces/dbus/nz.blair.VerbsProvider1.xml", async () => {
    const specXml = readFileSync(
      join(
        import.meta.dir,
        "../../../interfaces/dbus/nz.blair.VerbsProvider1.xml",
      ),
      "utf8",
    );
    const expected = defined(
      parseIntrospection(specXml)[IFACE],
      "the provider interface in the spec",
    );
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
    expect(exported[IFACE]).toEqual(expected);
    expect(Object.keys(exported)).toContain("org.freedesktop.DBus.Properties");
  });
});

describeDBus("createProvider", () => {
  test("answers ListActions as soon as the app ID has an owner", async () => {
    const broker = await FakeBroker.start();
    const appeared = Promise.withResolvers<DBusMessage>();
    broker.bus.on("message", (msg: DBusMessage) => {
      if (msg.member === "NameOwnerChanged" && msg.body[0] === APP_ID)
        broker
          .callProvider(msg.body[2], PATH, "ListActions", "a{sv}", [{}])
          .then(appeared.resolve, appeared.reject);
    });
    await rawDaemon(broker.bus, "AddMatch", "s", [
      `type='signal',member='NameOwnerChanged',arg0='${APP_ID}'`,
    ]);
    try {
      await using _provider = await createProvider({
        appId: APP_ID,
        actions: {},
      });
      expect((await appeared.promise).body[0]).toBe("[]");
    } finally {
      await broker.stop();
    }
  });

  test("fails with InvalidActionNames, InvalidAppId, NameTaken and BusFailed", async () => {
    const action = defineAction({ input: z.object({}), handler: () => "" });
    expect(
      await rejection(
        createProvider({ appId: APP_ID, actions: { "": action } }),
      ),
    ).toMatchObject({ _tag: "InvalidActionNames", names: [""] });
    expect(
      await rejection(createProvider({ appId: "firefox", actions: {} })),
    ).toMatchObject({ _tag: "InvalidAppId", appId: "firefox" });
    await using first = await createProvider({ appId: APP_ID, actions: {} });
    expect(
      await rejection(createProvider({ appId: APP_ID, actions: {} })),
    ).toMatchObject({ _tag: "NameTaken", appId: APP_ID });
    expect(first.appId).toBe(APP_ID);
    expect(
      await rejection(
        createProvider({
          appId: APP_ID,
          actions: {},
          busAddress: "unix:path=/nonexistent",
        }),
      ),
    ).toMatchObject({ _tag: "BusFailed" });
  });
});
