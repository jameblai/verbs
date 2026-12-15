import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  connectClient,
  VerbsDBusError,
  VerbsRequestError,
  type Client,
} from "../src/index.ts";
import { Variant, type Bus, type DBusMessage } from "../src/dbus.ts";
import {
  describeDBus,
  FakeBroker,
  newBus,
  sendBrokerSignal,
  tick,
  until,
} from "./helpers.ts";

const s = (v: string) => new Variant("s", v);
const b = (v: boolean) => new Variant("b", v);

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

  test("calls SetName first and only once", async () => {
    await client.listApps();
    await client.listApps();
    expect(broker.members()).toEqual(["SetName", "ListApps", "ListApps"]);
    expect(broker.calls[0]!.body).toEqual(["org.example.Cli"]);
    expect(client.brokerOwner).toBe(broker.uniqueName);
  });

  test("listApps reads the known keys", async () => {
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
          ["org.example.Files", { name: s("Files"), connected: b(false) }],
        ],
      ]);
    const apps = await client.listApps();
    expect(apps[0]).toEqual({
      appId: "org.example.Mail",
      name: "Mail",
      icon: "mail",
      connected: true,
      running: true,
      pending: false,
    });
    expect(apps[1]).toMatchObject({
      appId: "org.example.Files",
      icon: undefined,
      running: undefined,
      pending: undefined,
    });
  });

  test("invoke resolves with the result from Finished", async () => {
    finishWith("Invoke", 0, {
      result: s('{"content":[{"type":"text","text":"done"}]}'),
    });
    const result = await client.invoke(
      "org.example.Mail",
      "send",
      '{"id":123456789012345678901234567890}',
      { reason: "because", activationToken: "t" },
    );
    expect(result).toEqual({ content: [{ type: "text", text: "done" }] });
    const call = broker.calls.find((c) => c.member === "Invoke")!;
    expect(call.body[0]).toMatch(/^[0-9a-f]{32}$/);
    expect(call.body.slice(1, 4)).toEqual([
      "org.example.Mail",
      "send",
      '{"id":123456789012345678901234567890}',
    ]);
    expect(call.body[4].reason.value).toBe("because");
    expect(call.body[4].activation_token.value).toBe("t");
  });

  test("request IDs are unpredictable and distinct", async () => {
    finishWith("Invoke", 0, { result: s('{"content":[]}') });
    await Promise.all([
      client.invoke("a.b", "x", {}),
      client.invoke("a.b", "x", {}),
    ]);
    const ids = broker.calls
      .filter((c) => c.member === "Invoke")
      .map((c) => c.body[0]);
    expect(new Set(ids).size).toBe(2);
  });

  test("denial and failures reject with VerbsRequestError", async () => {
    finishWith("Invoke", 1, {});
    const denied = await client.invoke("a.b", "x").catch((e: unknown) => e);
    expect(denied).toBeInstanceOf(VerbsRequestError);
    expect((denied as VerbsRequestError).denied).toBe(true);

    finishWith("Invoke", 2, {
      reason: s("not_running"),
      error_message: s("open it"),
    });
    const failed = (await client
      .invoke("a.b", "x")
      .catch((e: unknown) => e)) as VerbsRequestError;
    expect([failed.status, failed.reason, failed.errorMessage]).toEqual([
      2,
      "not_running",
      "open it",
    ]);
  });

  test("D-Bus errors from the broker reject with VerbsDBusError", async () => {
    broker.handlers["Invoke"] = (msg, br) =>
      br.error(msg, "org.freedesktop.DBus.Error.AccessDenied", "no");
    const e = (await client
      .invoke("a.b", "x")
      .catch((x: unknown) => x)) as VerbsDBusError;
    expect(e).toBeInstanceOf(VerbsDBusError);
    expect(e.dbusName).toBe("org.freedesktop.DBus.Error.AccessDenied");
  });

  test("ignores Finished from anyone but the broker's unique owner", async () => {
    let call: DBusMessage | undefined;
    broker.handlers["Invoke"] = (msg, br) => {
      call = msg;
      br.reply(msg);
    };
    let settled = false;
    const p = client.invoke("a.b", "x").finally(() => (settled = true));
    await until(() => call !== undefined);
    sendBrokerSignal(rogue, clientName(), "Finished", "sua{sv}", [
      call!.body[0],
      0,
      { result: s('{"content":[{"type":"text","text":"fake"}]}') },
    ]);
    await tick(100);
    expect(settled).toBe(false);
    broker.finished(clientName(), call!.body[0], 0, {
      result: s('{"content":[{"type":"text","text":"real"}]}'),
    });
    expect((await p).content[0]!["text"]).toBe("real");
  });

  test("abort sends Cancel and rejects with cancelled", async () => {
    broker.handlers["Invoke"] = (msg, br) => br.reply(msg);
    const controller = new AbortController();
    const p = client.invoke("a.b", "x", {}, { signal: controller.signal });
    await until(() => broker.members().includes("Invoke"));
    controller.abort();
    const e = (await p.catch((x: unknown) => x)) as VerbsRequestError;
    expect(e.reason).toBe("cancelled");
    await until(() => broker.members().includes("Cancel"));
    const invokeId = broker.calls.find((c) => c.member === "Invoke")!.body[0];
    expect(broker.calls.find((c) => c.member === "Cancel")!.body[0]).toBe(
      invokeId,
    );
    const before = broker.calls.length;
    const e2 = (await client
      .invoke("a.b", "x", {}, { signal: AbortSignal.abort() })
      .catch((x: unknown) => x)) as VerbsRequestError;
    expect(e2.reason).toBe("cancelled");
    expect(broker.calls.length).toBe(before);
  });

  test("requestConnection resolves on success; listActions parses", async () => {
    finishWith("RequestConnection", 0, { app_id: s("org.example.Mail") });
    expect(await client.requestConnection("", { reason: "help" })).toEqual({
      appId: "org.example.Mail",
    });
    const rc = broker.calls.find((c) => c.member === "RequestConnection")!;
    expect(rc.body[1]).toBe("");
    expect(rc.body[2].reason.value).toBe("help");
    broker.handlers["ListActions"] = (msg, br) =>
      br.reply(msg, "s", ['[{"name":"a","inputSchema":{"type":"object"}}]']);
    expect(await client.listActions("org.example.Mail")).toEqual([
      { name: "a", inputSchema: { type: "object" } },
    ]);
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
    sendBrokerSignal(broker.bus, clientName(), "ActionsChanged", "s", [
      "org.example.Mail",
    ]);
    sendBrokerSignal(broker.bus, clientName(), "ConnectionChanged", "sb", [
      "org.example.Mail",
      false,
    ]);
    await until(() => events.length >= 2);
    await tick(50);
    expect(events).toEqual([
      ["actions", "org.example.Mail"],
      ["connection", "org.example.Mail", false],
    ]);
  });

  test("a broker restart fails open requests and SetName is called again", async () => {
    broker.handlers["Invoke"] = (msg, br) => br.reply(msg);
    const changes: string[] = [];
    client.on("brokerChanged", (o) => changes.push(o));
    const p = client.invoke("a.b", "x");
    await until(() => broker.members().includes("Invoke"));
    await broker.stop();
    const e = (await p.catch((x: unknown) => x)) as VerbsRequestError;
    expect([e.status, e.reason]).toEqual([2, "failed"]);
    broker = await FakeBroker.start();
    await until(() => client.brokerOwner === broker.uniqueName);
    await client.listApps();
    expect(broker.members()).toEqual(["SetName", "ListApps"]);
    expect(changes).toEqual(["", broker.uniqueName]);
  });
});

describeDBus("client without a name", () => {
  test("never calls SetName", async () => {
    const broker = await FakeBroker.start();
    const client = await connectClient();
    try {
      await client.listApps();
      expect(broker.members()).toEqual(["ListApps"]);
    } finally {
      await client.close();
      await broker.stop();
    }
  });
});
