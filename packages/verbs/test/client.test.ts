import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  connectClient,
  type CallToolResult,
  type Client,
  type InvokeError,
  type ListAppsError,
  type Result,
} from "../src/index.ts";
import { ok } from "../src/result.ts";
import { BROKER_BUS_NAME } from "../src/constants.ts";
import { Variant, type Bus, type DBusMessage } from "../src/dbus.ts";
import {
  describeDBus,
  newBus,
  relayBus,
  releaseName,
  sendBrokerSignal,
  tick,
  until,
} from "./bus.ts";
import { FakeBroker } from "./fake-broker.ts";
import {
  defined,
  rejection,
  stringAt,
  unwrap,
  unwrapErr,
} from "./result-assertions.ts";

const s = (v: string) => new Variant("s", v);
const b = (v: boolean) => new Variant("b", v);
const text = (t: string) =>
  s(JSON.stringify({ content: [{ type: "text", text: t }] }));
const textOf = (result: Result<CallToolResult, unknown>) =>
  unwrap(result).content[0]?.["text"];
const requestId = (held: readonly DBusMessage[], index = 0) =>
  stringAt(defined(held[index], "a held request").body, 0);

describeDBus("client", () => {
  let broker: FakeBroker;
  let client: Client;
  let rogue: Bus;
  const clientName = () => defined(broker.calls[0], "a call").sender;

  beforeEach(async () => {
    broker = await FakeBroker.start();
    rogue = await newBus();
    client = await connectClient({ name: "org.example.Cli" });
  });

  afterEach(async () => {
    await client.close();
    await broker.stop();
    rogue.disconnect();
  });

  function finishWith(
    member: string,
    status: number,
    results: Record<string, unknown>,
  ): void {
    broker.handlers[member] = (msg, br) => {
      br.reply(msg);
      br.finished(msg.sender, stringAt(msg.body, 0), status, results);
    };
  }

  function holdRequests(): DBusMessage[] {
    const held: DBusMessage[] = [];
    broker.handlers["Invoke"] = (msg, br) => {
      held.push(msg);
      br.reply(msg);
    };
    return held;
  }

  test("calls SetName first and only once, then ListApps to receive signals", async () => {
    unwrap(await client.listApps());
    unwrap(await client.listApps());
    expect(broker.members()).toEqual([
      "SetName",
      "ListApps",
      "ListApps",
      "ListApps",
    ]);
    expect(defined(broker.calls[0], "SetName").body).toEqual([
      "org.example.Cli",
    ]);
    expect(client.brokerOwner).toBe(broker.uniqueName);
  });

  test("listApps reads the known keys and ignores the rest", async () => {
    broker.handlers["ListApps"] = (msg, br) =>
      br.reply(msg, "a(sa{sv})", [
        [
          [
            "org.example.Mail",
            {
              name: s("Mail"),
              icon: s("mail"),
              connected: b(true),
              running: b(true),
              pending: b(false),
              extra: s("x"),
            },
          ],
          ["org.example.Files", {}],
        ],
      ]);
    expect(unwrap(await client.listApps())).toEqual([
      {
        appId: "org.example.Mail",
        name: "Mail",
        icon: "mail",
        connected: true,
        running: true,
        pending: false,
      },
      {
        appId: "org.example.Files",
        name: "org.example.Files",
        icon: undefined,
        connected: false,
        running: undefined,
        pending: undefined,
      },
    ]);
  });

  test("a reply with the wrong signature or a non-array action list is InvalidReply", async () => {
    broker.handlers["ListApps"] = (msg, br) => br.reply(msg, "s", ["[]"]);
    const wrong = unwrapErr(await client.listApps());
    expect(wrong._tag).toBe("InvalidReply");
    expect(wrong.message).toMatch(/signature/);
    broker.handlers["ListActions"] = (msg, br) => br.reply(msg, "s", ["{}"]);
    const notArray = unwrapErr(await client.listActions("a.b"));
    expect(notArray._tag).toBe("InvalidReply");
    expect(notArray.message).toMatch(/JSON array/);
    broker.handlers["ListApps"] = (msg, br) =>
      br.reply(msg, "a(sa{sv})", [[["org.example.Mail", {}]]]);
    expect(unwrap(await client.listApps())).toHaveLength(1);
  });

  test("malformed app IDs are InvalidAppId without calling the broker", async () => {
    unwrap(await client.listApps());
    const before = broker.calls.length;
    const tags = [
      unwrapErr(await client.invoke("firefox", "x"))._tag,
      unwrapErr(await client.listActions(""))._tag,
      unwrapErr(await client.disconnect("a..b"))._tag,
      unwrapErr(await client.requestConnection(":1.4"))._tag,
      unwrapErr(await client.requestConnection(""))._tag,
    ];
    expect(tags).toEqual(Array(5).fill("InvalidAppId"));
    expect(broker.calls.length).toBe(before);
  });

  test("invoke sends the arguments string unchanged with its options and resolves with the result", async () => {
    finishWith("Invoke", 0, { result: text("done") });
    const result = await client.invoke(
      "org.example.Mail",
      "send",
      '{"id":123456789012345678901234567890}',
      { reason: "because", activationToken: "t" },
    );
    expect(result).toEqual(ok({ content: [{ type: "text", text: "done" }] }));
    const call = defined(broker.callsTo("Invoke")[0], "Invoke");
    expect(call.signature).toBe("ssssa{sv}");
    expect(call.body[0]).toMatch(/^[0-9a-f]{32}$/);
    expect(call.body.slice(1, 4)).toEqual([
      "org.example.Mail",
      "send",
      '{"id":123456789012345678901234567890}',
    ]);
    expect(call.body[4].reason.value).toBe("because");
    expect(call.body[4].activation_token.value).toBe("t");
    unwrap(await client.invoke("org.example.Mail", "send"));
    expect(broker.lastCall().body.slice(3)).toEqual(["{}", {}]);
  });

  test("request IDs are distinct and each Finished settles only its own request", async () => {
    const held = holdRequests();
    const first = client.invoke("a.b", "x");
    const second = client.invoke("a.b", "x");
    await until(() => held.length === 2);
    const id1 = requestId(held, 0);
    const id2 = requestId(held, 1);
    expect(id1).not.toBe(id2);
    broker.finished(clientName(), "unknown", 0, { result: text("stray") });
    sendBrokerSignal(broker.bus, clientName(), "Finished", "sa{sv}", [id1, {}]);
    broker.finished(clientName(), id2, 0, { result: text("two") });
    broker.finished(clientName(), id1, 0, { result: text("one") });
    broker.finished(clientName(), id1, 0, { result: text("again") });
    expect(textOf(await first)).toBe("one");
    expect(textOf(await second)).toBe("two");
  });

  test("a Finished that arrives before the method reply still settles the request", async () => {
    broker.handlers["Invoke"] = (msg, br) => {
      br.finished(msg.sender, stringAt(msg.body, 0), 0, {
        result: text("early"),
      });
      br.reply(msg);
    };
    expect(textOf(await client.invoke("a.b", "x"))).toBe("early");
  });

  test("denial and every failure reason end with their own error, ignoring unknown result keys", async () => {
    finishWith("Invoke", 1, { future: s("x") });
    const denied = unwrapErr(await client.invoke("a.b", "x"));
    expect([denied._tag, denied.message]).toEqual([
      "Denied",
      "the user denied Invoke",
    ]);
    const reasons: [string, string][] = [
      ["not_running", "NotRunning"],
      ["prompt_unavailable", "PromptUnavailable"],
      ["cancelled", "Cancelled"],
      ["failed", "RequestFailed"],
      ["from_the_future", "RequestFailed"],
    ];
    for (const [reason, tag] of reasons) {
      finishWith("Invoke", 2, {
        reason: s(reason),
        error_message: s("open it"),
        future: s("x"),
      });
      const e = unwrapErr(await client.invoke("a.b", "x"));
      expect(e).toMatchObject({ _tag: tag, detail: "open it" });
    }
    finishWith("RequestConnection", 2, { reason: s("from_the_future") });
    expect(unwrapErr(await client.requestConnection("a.b"))).toMatchObject({
      _tag: "RequestFailed",
      method: "RequestConnection",
      reason: "from_the_future",
      detail: undefined,
    });
  });

  test("a success without a valid result or app ID, or an unknown status, is InvalidReply", async () => {
    for (const results of [
      {},
      { result: s("[]") },
      { result: s("{") },
      { result: s("{}") },
      { result: s('{"content":[{"text":"no type"}]}') },
      { result: s('{"content":[],"isError":"yes"}') },
      { result: b(true) },
    ]) {
      finishWith("Invoke", 0, results);
      expect(unwrapErr(await client.invoke("a.b", "x"))._tag).toBe(
        "InvalidReply",
      );
    }
    finishWith("Invoke", 7, {});
    expect(unwrapErr(await client.invoke("a.b", "x"))._tag).toBe(
      "InvalidReply",
    );
    finishWith("RequestConnection", 0, {});
    expect(unwrapErr(await client.requestConnection("a.b"))._tag).toBe(
      "InvalidReply",
    );
  });

  test("D-Bus errors from the broker become the error the spec gives them", async () => {
    const refuse = (name: string) => {
      broker.handlers["Invoke"] = (msg, br) => br.error(msg, name, "no");
      broker.handlers["ListApps"] = (msg, br) => br.error(msg, name, "no");
    };
    const cases: [string, InvokeError["_tag"], ListAppsError["_tag"]][] = [
      [
        "org.freedesktop.DBus.Error.AccessDenied",
        "AccessDenied",
        "AccessDenied",
      ],
      ["org.freedesktop.DBus.Error.InvalidArgs", "InvalidArgs", "BrokerError"],
      [
        "org.freedesktop.DBus.Error.LimitsExceeded",
        "LimitsExceeded",
        "BrokerError",
      ],
      ["org.freedesktop.DBus.Error.Failed", "BrokerError", "BrokerError"],
    ];
    for (const [name, invokeTag, listAppsTag] of cases) {
      refuse(name);
      expect(unwrapErr(await client.invoke("a.b", "x"))._tag).toBe(invokeTag);
      const listed = unwrapErr(await client.listApps());
      expect(listed._tag).toBe(listAppsTag);
      if (listed._tag === "BrokerError") expect(listed.dbusName).toBe(name);
    }
  });

  test("ignores Finished from anyone but the broker's current unique owner", async () => {
    const held = holdRequests();
    let settled = false;
    const p = client.invoke("a.b", "x").finally(() => (settled = true));
    await until(() => held.length === 1);
    sendBrokerSignal(rogue, clientName(), "Finished", "sua{sv}", [
      requestId(held),
      0,
      { result: text("fake") },
    ]);
    await tick(100);
    expect(settled).toBe(false);
    broker.finished(clientName(), requestId(held), 0, {
      result: text("real"),
    });
    expect(textOf(await p)).toBe("real");
  });

  test("ignores signals from a former broker owner", async () => {
    const name = clientName();
    const former = broker;
    await releaseName(former.bus, BROKER_BUS_NAME);
    broker = await FakeBroker.start();
    await until(() => client.brokerOwner === broker.uniqueName);
    const held = holdRequests();
    const events: string[] = [];
    client.on("actionsChanged", (id) => events.push(id));
    const p = client.invoke("a.b", "x");
    await until(() => held.length === 1);
    former.finished(name, requestId(held), 0, { result: text("stale") });
    sendBrokerSignal(former.bus, name, "ActionsChanged", "s", ["evil.App"]);
    await tick(100);
    broker.finished(name, requestId(held), 0, { result: text("current") });
    expect(textOf(await p)).toBe("current");
    expect(events).toEqual([]);
    await former.stop();
  });

  test("abort sends Cancel and ends with Cancelled; an aborted signal sends nothing", async () => {
    const held = holdRequests();
    const controller = new AbortController();
    const p = client.invoke("a.b", "x", {}, { signal: controller.signal });
    await until(() => held.length === 1);
    controller.abort();
    expect(unwrapErr(await p)._tag).toBe("Cancelled");
    await until(() => broker.members().includes("Cancel"));
    expect(defined(broker.callsTo("Cancel")[0], "Cancel").body[0]).toBe(
      requestId(held),
    );
    const before = broker.calls.length;
    const e2 = unwrapErr(
      await client.invoke("a.b", "x", {}, { signal: AbortSignal.abort() }),
    );
    expect(e2._tag).toBe("Cancelled");
    expect(broker.calls.length).toBe(before);
  });

  test("aborting after the request finished sends no Cancel", async () => {
    finishWith("RequestConnection", 0, { app_id: s("org.example.Mail") });
    const controller = new AbortController();
    unwrap(
      await client.requestConnection("org.example.Mail", {
        signal: controller.signal,
      }),
    );
    controller.abort();
    await tick();
    expect(broker.members()).not.toContain("Cancel");
  });

  test("requestConnection and chooseApp resolve with the connected app ID; listActions and disconnect pass the app ID", async () => {
    finishWith("RequestConnection", 0, { app_id: s("org.example.Mail") });
    expect(await client.chooseApp("help")).toEqual(
      ok({ appId: "org.example.Mail" }),
    );
    const chosen = broker.lastCall();
    expect(chosen.member).toBe("RequestConnection");
    expect(chosen.body[1]).toBe("");
    expect(chosen.body[2].reason.value).toBe("help");
    expect(await client.requestConnection("org.example.Mail")).toEqual(
      ok({ appId: "org.example.Mail" }),
    );
    expect(broker.lastCall().body[1]).toBe("org.example.Mail");
    const definitions = [
      { name: "a", inputSchema: { type: "object" as const }, execution: {} },
    ];
    broker.handlers["ListActions"] = (msg, br) =>
      br.reply(msg, "s", [JSON.stringify(definitions)]);
    expect(await client.listActions("org.example.Mail")).toEqual(
      ok(definitions),
    );
    expect(broker.lastCall().body).toEqual(["org.example.Mail", {}]);
    expect(await client.disconnect("org.example.Mail")).toEqual(ok());
    expect(broker.lastCall().body).toEqual(["org.example.Mail"]);
  });

  test("openSettings calls OpenSettings, also without an app ID, and returns the broker's refusal", async () => {
    expect(await client.openSettings()).toEqual(ok());
    expect(broker.lastCall().member).toBe("OpenSettings");
    await using anonymous = await connectClient();
    expect(await anonymous.openSettings()).toEqual(ok());
    expect(broker.callsTo("OpenSettings")).toHaveLength(2);
    broker.handlers["OpenSettings"] = (msg, br) =>
      br.error(msg, "org.freedesktop.DBus.Error.Failed", "no display");
    expect(unwrapErr(await client.openSettings())).toMatchObject({
      _tag: "BrokerError",
      method: "OpenSettings",
    });
  });

  test("emits ActionsChanged and ConnectionChanged from the broker only", async () => {
    const events: unknown[] = [];
    client.on("actionsChanged", (id) => events.push(["actions", id]));
    client.on("connectionChanged", (id, c) =>
      events.push(["connection", id, c]),
    );
    sendBrokerSignal(rogue, clientName(), "ActionsChanged", "s", ["evil.App"]);
    sendBrokerSignal(rogue, clientName(), "ConnectionChanged", "sb", [
      "evil.App",
      true,
    ]);
    sendBrokerSignal(broker.bus, clientName(), "ActionsChanged", "s", [
      "org.example.Mail",
    ]);
    sendBrokerSignal(broker.bus, clientName(), "ConnectionChanged", "sb", [
      "org.example.Mail",
      false,
    ]);
    await until(() => events.length >= 2);
    await tick();
    expect(events).toEqual([
      ["actions", "org.example.Mail"],
      ["connection", "org.example.Mail", false],
    ]);
  });

  test("a broker restart ends open requests with RequestFailed and SetName and ListApps are called again, once", async () => {
    holdRequests();
    const changes: (string | undefined)[] = [];
    client.on("brokerChanged", (o) => changes.push(o));
    const p = client.invoke("a.b", "x");
    await until(() => broker.members().includes("Invoke"));
    await broker.stop();
    expect(unwrapErr(await p)).toMatchObject({
      _tag: "RequestFailed",
      method: "Invoke",
      reason: "failed",
    });
    expect(unwrapErr(await client.listApps())).toMatchObject({
      _tag: "BrokerGone",
      reason: "not-running",
    });
    broker = await FakeBroker.start();
    await until(() => broker.members().includes("ListApps"));
    for (const r of await Promise.all([client.listApps(), client.listApps()]))
      unwrap(r);
    expect(broker.members()).toEqual([
      "SetName",
      "ListApps",
      "ListApps",
      "ListApps",
    ]);
    expect(changes).toEqual([undefined, broker.uniqueName]);
  });

  test("aborting while SetName is in flight cancels the request before it is sent", async () => {
    await broker.stop();
    const setName = Promise.withResolvers<DBusMessage>();
    broker = await FakeBroker.start({
      SetName: (msg) => setName.resolve(msg),
    });
    const msg = await setName.promise;
    const controller = new AbortController();
    const p = client.invoke("a.b", "x", {}, { signal: controller.signal });
    await tick();
    controller.abort();
    broker.reply(msg);
    expect(unwrapErr(await p)._tag).toBe("Cancelled");
    expect(broker.members()).not.toContain("Invoke");
  });

  test("close ends open requests and later calls with ClientClosed", async () => {
    holdRequests();
    const p = client.invoke("a.b", "x");
    await until(() => broker.members().includes("Invoke"));
    await client.close();
    expect(unwrapErr(await p)._tag).toBe("ClientClosed");
    expect(unwrapErr(await client.listApps())._tag).toBe("ClientClosed");
    expect(unwrapErr(await client.invoke("a.b", "x"))._tag).toBe(
      "ClientClosed",
    );
  });
});

describeDBus("client lifecycle", () => {
  test("connects without a broker, never calls SetName without a name, and calls ListApps when the broker appears", async () => {
    await using client = await connectClient();
    expect(client.brokerOwner).toBeUndefined();
    const changes: (string | undefined)[] = [];
    client.on("brokerChanged", (o) => changes.push(o));
    const broker = await FakeBroker.start();
    try {
      await until(() => broker.members().length === 1);
      expect(changes).toEqual([broker.uniqueName]);
      unwrap(await client.listApps());
      expect(broker.members()).toEqual(["ListApps", "ListApps"]);
    } finally {
      await broker.stop();
    }
  });

  test("connectClient fails with NameRejected when the broker refuses SetName, and InvalidAppId for a malformed name", async () => {
    const broker = await FakeBroker.start();
    try {
      for (const dbusName of [
        "org.freedesktop.DBus.Error.InvalidArgs",
        "org.freedesktop.DBus.Error.AccessDenied",
      ]) {
        broker.handlers["SetName"] = (msg, br) =>
          br.error(msg, dbusName, "bad name");
        expect(
          await rejection(connectClient({ name: "org.example.Bad" })),
        ).toMatchObject({
          _tag: "NameRejected",
          appId: "org.example.Bad",
          dbusName,
          detail: "bad name",
        });
      }
      expect(await rejection(connectClient({ name: "firefox" }))).toMatchObject(
        { _tag: "InvalidAppId", appId: "firefox" },
      );
    } finally {
      await broker.stop();
    }
  });

  test("a failing ListApps does not fail connectClient", async () => {
    const broker = await FakeBroker.start({
      ListApps: (msg, br) =>
        br.error(msg, "org.freedesktop.DBus.Error.AccessDenied", "no"),
    });
    try {
      await using client = await connectClient({ name: "org.example.Cli" });
      expect(client.brokerOwner).toBe(broker.uniqueName);
      expect(broker.members()).toEqual(["SetName", "ListApps"]);
    } finally {
      await broker.stop();
    }
  });

  test("connectClient with a name fails with BrokerGone when no broker can be started", async () => {
    expect(
      await rejection(connectClient({ name: "org.example.Cli" })),
    ).toMatchObject({ _tag: "BrokerGone", reason: "not-running" });
  });

  test("connectClient fails with BusFailed when the bus cannot be reached", async () => {
    expect(
      await rejection(connectClient({ busAddress: "unix:path=/nonexistent" })),
    ).toMatchObject({ _tag: "BusFailed" });
  });

  test("an error on the bus connection fails open requests", async () => {
    const broker = await FakeBroker.start();
    broker.handlers["Invoke"] = (msg, br) => br.reply(msg);
    const relay = await relayBus();
    const client = await connectClient({ busAddress: relay.busAddress });
    try {
      const p = client.invoke("a.b", "x");
      await until(() => broker.members().includes("Invoke"));
      relay.cut();
      await tick(200);
      expect(unwrapErr(await client.listApps())._tag).toBe("BusFailed");
      expect(unwrapErr(await p)._tag).toBe("BusFailed");
    } finally {
      await client.close();
      await broker.stop();
    }
  });
});
