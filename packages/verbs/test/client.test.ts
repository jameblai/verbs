import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  connectClient,
  VerbsDBusError,
  VerbsRequestError,
  type Client,
} from "../src/index.ts";
import { BROKER_BUS_NAME } from "../src/constants.ts";
import { Variant, type Bus, type DBusMessage } from "../src/dbus.ts";
import {
  describeDBus,
  FakeBroker,
  newBus,
  relayBus,
  releaseName,
  sendBrokerSignal,
  tick,
  until,
} from "./helpers.ts";

const s = (v: string) => new Variant("s", v);
const b = (v: boolean) => new Variant("b", v);
const text = (t: string) =>
  s(JSON.stringify({ content: [{ type: "text", text: t }] }));
const settle = (p: Promise<unknown>) =>
  p.then(
    () => undefined,
    (e: unknown) => e,
  );

describeDBus("client", () => {
  let broker: FakeBroker;
  let client: Client;
  let rogue: Bus;
  const clientName = () => broker.calls[0]!.sender;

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
      br.finished(msg.sender, msg.body[0], status, results);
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

  test("calls SetName first and only once", async () => {
    await client.listApps();
    await client.listApps();
    expect(broker.members()).toEqual(["SetName", "ListApps", "ListApps"]);
    expect(broker.calls[0]!.body).toEqual(["org.example.Cli"]);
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
    expect(await client.listApps()).toEqual([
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

  test("a reply with the wrong signature or a non-array action list is an error", async () => {
    broker.handlers["ListApps"] = (msg, br) => br.reply(msg, "s", ["[]"]);
    await expect(client.listApps()).rejects.toThrow(/signature/);
    broker.handlers["ListActions"] = (msg, br) => br.reply(msg, "s", ["{}"]);
    await expect(client.listActions("a.b")).rejects.toThrow(/JSON array/);
  });

  test("invoke sends the arguments string unchanged with its options and resolves with the result", async () => {
    finishWith("Invoke", 0, { result: text("done") });
    const result = await client.invoke(
      "org.example.Mail",
      "send",
      '{"id":123456789012345678901234567890}',
      { reason: "because", activationToken: "t" },
    );
    expect(result).toEqual({ content: [{ type: "text", text: "done" }] });
    const call = broker.calls.find((c) => c.member === "Invoke")!;
    expect(call.signature).toBe("ssssa{sv}");
    expect(call.body[0]).toMatch(/^[0-9a-f]{32}$/);
    expect(call.body.slice(1, 4)).toEqual([
      "org.example.Mail",
      "send",
      '{"id":123456789012345678901234567890}',
    ]);
    expect(call.body[4].reason.value).toBe("because");
    expect(call.body[4].activation_token.value).toBe("t");
    await client.invoke("org.example.Mail", "send");
    expect(broker.calls.at(-1)!.body.slice(3)).toEqual(["{}", {}]);
  });

  test("request IDs are distinct and each Finished settles only its own request", async () => {
    const held = holdRequests();
    const first = client.invoke("a.b", "x");
    const second = client.invoke("a.b", "x");
    await until(() => held.length === 2);
    const [id1, id2] = held.map((m) => m.body[0] as string);
    expect(id1).not.toBe(id2);
    broker.finished(clientName(), "unknown", 0, { result: text("stray") });
    sendBrokerSignal(broker.bus, clientName(), "Finished", "sa{sv}", [id1, {}]);
    broker.finished(clientName(), id2!, 0, { result: text("two") });
    broker.finished(clientName(), id1!, 0, { result: text("one") });
    broker.finished(clientName(), id1!, 0, { result: text("again") });
    expect((await first).content[0]!["text"]).toBe("one");
    expect((await second).content[0]!["text"]).toBe("two");
  });

  test("a Finished that arrives before the method reply still settles the request", async () => {
    broker.handlers["Invoke"] = (msg, br) => {
      br.finished(msg.sender, msg.body[0], 0, { result: text("early") });
      br.reply(msg);
    };
    expect((await client.invoke("a.b", "x")).content[0]!["text"]).toBe("early");
  });

  test("denial and failures reject with VerbsRequestError, ignoring unknown result keys", async () => {
    finishWith("Invoke", 1, { future: s("x") });
    const denied = await settle(client.invoke("a.b", "x"));
    expect(denied).toBeInstanceOf(VerbsRequestError);
    expect((denied as VerbsRequestError).denied).toBe(true);

    finishWith("Invoke", 2, {
      reason: s("not_running"),
      error_message: s("open it"),
      future: s("x"),
    });
    const failed = (await settle(
      client.invoke("a.b", "x"),
    )) as VerbsRequestError;
    expect([failed.status, failed.reason, failed.errorMessage]).toEqual([
      2,
      "not_running",
      "open it",
    ]);
    expect(failed.denied).toBe(false);
  });

  test("a success without a JSON object result or app ID rejects with reason failed", async () => {
    for (const results of [{}, { result: s("[]") }, { result: s("{") }]) {
      finishWith("Invoke", 0, results);
      const e = (await settle(client.invoke("a.b", "x"))) as VerbsRequestError;
      expect([e.status, e.reason]).toEqual([2, "failed"]);
    }
    finishWith("RequestConnection", 0, {});
    const e = (await settle(
      client.requestConnection("a.b"),
    )) as VerbsRequestError;
    expect(e.reason).toBe("failed");
  });

  test("D-Bus errors from the broker reject with VerbsDBusError", async () => {
    broker.handlers["Invoke"] = (msg, br) =>
      br.error(msg, "org.freedesktop.DBus.Error.AccessDenied", "no");
    const e = (await settle(client.invoke("a.b", "x"))) as VerbsDBusError;
    expect(e).toBeInstanceOf(VerbsDBusError);
    expect(e.dbusName).toBe("org.freedesktop.DBus.Error.AccessDenied");
  });

  test("ignores Finished from anyone but the broker's current unique owner", async () => {
    const held = holdRequests();
    let settled = false;
    const p = client.invoke("a.b", "x").finally(() => (settled = true));
    await until(() => held.length === 1);
    sendBrokerSignal(rogue, clientName(), "Finished", "sua{sv}", [
      held[0]!.body[0],
      0,
      { result: text("fake") },
    ]);
    await tick(100);
    expect(settled).toBe(false);
    broker.finished(clientName(), held[0]!.body[0], 0, {
      result: text("real"),
    });
    expect((await p).content[0]!["text"]).toBe("real");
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
    former.finished(name, held[0]!.body[0], 0, { result: text("stale") });
    sendBrokerSignal(former.bus, name, "ActionsChanged", "s", ["evil.App"]);
    await tick(100);
    broker.finished(name, held[0]!.body[0], 0, { result: text("current") });
    expect((await p).content[0]!["text"]).toBe("current");
    expect(events).toEqual([]);
    await former.stop();
  });

  test("abort sends Cancel and rejects with cancelled; an aborted signal sends nothing", async () => {
    const held = holdRequests();
    const controller = new AbortController();
    const p = settle(
      client.invoke("a.b", "x", {}, { signal: controller.signal }),
    );
    await until(() => held.length === 1);
    controller.abort();
    const e = (await p) as VerbsRequestError;
    expect([e.status, e.reason]).toEqual([2, "cancelled"]);
    await until(() => broker.members().includes("Cancel"));
    expect(broker.calls.find((c) => c.member === "Cancel")!.body[0]).toBe(
      held[0]!.body[0],
    );
    const before = broker.calls.length;
    const e2 = (await settle(
      client.invoke("a.b", "x", {}, { signal: AbortSignal.abort() }),
    )) as VerbsRequestError;
    expect(e2.reason).toBe("cancelled");
    expect(broker.calls.length).toBe(before);
  });

  test("aborting after the request finished sends no Cancel", async () => {
    finishWith("RequestConnection", 0, { app_id: s("org.example.Mail") });
    const controller = new AbortController();
    await client.requestConnection("org.example.Mail", {
      signal: controller.signal,
    });
    controller.abort();
    await tick();
    expect(broker.members()).not.toContain("Cancel");
  });

  test("requestConnection resolves with the app ID; listActions and disconnect pass the app ID", async () => {
    finishWith("RequestConnection", 0, { app_id: s("org.example.Mail") });
    expect(await client.requestConnection("", { reason: "help" })).toEqual({
      appId: "org.example.Mail",
    });
    const rc = broker.calls.find((c) => c.member === "RequestConnection")!;
    expect(rc.body[1]).toBe("");
    expect(rc.body[2].reason.value).toBe("help");
    const definitions = [
      { name: "a", inputSchema: { type: "object" as const }, execution: {} },
    ];
    broker.handlers["ListActions"] = (msg, br) =>
      br.reply(msg, "s", [JSON.stringify(definitions)]);
    expect(await client.listActions("org.example.Mail")).toEqual(definitions);
    expect(broker.calls.at(-1)!.body).toEqual(["org.example.Mail", {}]);
    await client.disconnect("org.example.Mail");
    expect(broker.calls.at(-1)!.body).toEqual(["org.example.Mail"]);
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

  test("a broker restart fails open requests and SetName is called again, once", async () => {
    holdRequests();
    const changes: string[] = [];
    client.on("brokerChanged", (o) => changes.push(o));
    const p = settle(client.invoke("a.b", "x"));
    await until(() => broker.members().includes("Invoke"));
    await broker.stop();
    const e = (await p) as VerbsRequestError;
    expect([e.status, e.reason]).toEqual([2, "failed"]);
    broker = await FakeBroker.start();
    await until(() => client.brokerOwner === broker.uniqueName);
    await Promise.all([client.listApps(), client.listApps()]);
    expect(broker.members()).toEqual(["SetName", "ListApps", "ListApps"]);
    expect(changes).toEqual(["", broker.uniqueName]);
  });

  test("aborting while SetName is in flight cancels the request before it is sent", async () => {
    await broker.stop();
    broker = await FakeBroker.start();
    await until(() => client.brokerOwner === broker.uniqueName);
    const setName = Promise.withResolvers<DBusMessage>();
    broker.handlers["SetName"] = (msg) => setName.resolve(msg);
    const controller = new AbortController();
    const p = settle(
      client.invoke("a.b", "x", {}, { signal: controller.signal }),
    );
    const msg = await setName.promise;
    controller.abort();
    broker.reply(msg);
    expect(((await p) as VerbsRequestError).reason).toBe("cancelled");
    expect(broker.members()).toEqual(["SetName"]);
  });

  test("close fails open requests, and later calls reject", async () => {
    holdRequests();
    const p = settle(client.invoke("a.b", "x"));
    await until(() => broker.members().includes("Invoke"));
    await client.close();
    const e = (await p) as VerbsRequestError;
    expect([e.status, e.reason]).toEqual([2, "failed"]);
    await expect(client.listApps()).rejects.toThrow(/closed/);
    await expect(client.invoke("a.b", "x")).rejects.toThrow(/closed/);
  });
});

describeDBus("client lifecycle", () => {
  test("connects without a broker, never calls SetName without a name, and reports the broker appearing", async () => {
    await using client = await connectClient();
    expect(client.brokerOwner).toBe("");
    const changes: string[] = [];
    client.on("brokerChanged", (o) => changes.push(o));
    const broker = await FakeBroker.start();
    try {
      await until(() => changes.length === 1);
      expect(changes).toEqual([broker.uniqueName]);
      await client.listApps();
      expect(broker.members()).toEqual(["ListApps"]);
    } finally {
      await broker.stop();
    }
  });

  test("connectClient rejects when the broker refuses SetName", async () => {
    const broker = await FakeBroker.start();
    broker.handlers["SetName"] = (msg, br) =>
      br.error(msg, "org.freedesktop.DBus.Error.InvalidArgs", "bad name");
    try {
      const e = (await settle(
        connectClient({ name: "org.example.Bad" }),
      )) as VerbsDBusError;
      expect(e).toBeInstanceOf(VerbsDBusError);
      expect(e.dbusName).toBe("org.freedesktop.DBus.Error.InvalidArgs");
    } finally {
      await broker.stop();
    }
  });

  test("an error on the bus connection fails open requests", async () => {
    const broker = await FakeBroker.start();
    broker.handlers["Invoke"] = (msg, br) => br.reply(msg);
    const relay = await relayBus();
    const client = await connectClient({ busAddress: relay.busAddress });
    try {
      const p = settle(client.invoke("a.b", "x"));
      await until(() => broker.members().includes("Invoke"));
      relay.cut();
      await tick(200);
      await expect(client.listApps()).rejects.toThrow();
      const e = (await p) as VerbsRequestError;
      expect([e.status, e.reason]).toEqual([2, "failed"]);
    } finally {
      await client.close();
      await broker.stop();
    }
  });
});
