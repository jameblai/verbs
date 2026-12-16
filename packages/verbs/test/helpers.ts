import { describe } from "bun:test";
import { createServer, connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appIdToObjectPath, parseAppId } from "../src/actions.ts";
import {
  BROKER_BUS_NAME,
  BROKER_INTERFACE,
  BROKER_OBJECT_PATH,
  PROVIDER_INTERFACE,
} from "../src/constants.ts";
import {
  Message,
  MessageType,
  openBus,
  replyError,
  replyReturn,
  Variant,
  type Bus,
  type DBusMessage,
  type MethodCall,
} from "../src/dbus.ts";
import type { Result } from "../src/result.ts";

/** Returns the data of a successful result and throws the error of a failed one. */
export function unwrap<T, E>(result: Result<T, E>): T {
  if (!result.success) throw result.error;
  return result.data;
}

/** Returns the error of a failed result and throws for a successful one. */
export function unwrapErr<T, E>(result: Result<T, E>): E {
  if (result.success)
    throw new Error(`expected an error, got ${JSON.stringify(result.data)}`);
  return result.error;
}

/** Returns what a promise rejects with and throws if it resolves. */
export async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

/** Returns what a function throws and throws if it returns. */
export function thrown(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected a throw");
}

/** Calls a method and rejects with the DBusError for an error reply, as dbus-next does. */
export async function rawCall(
  bus: Bus,
  { signature, body, ...call }: MethodCall,
): Promise<DBusMessage> {
  const reply = await bus.call(
    new Message({
      ...call,
      ...(signature ? { signature, body: [...(body ?? [])] } : {}),
    }),
  );
  if (!reply) throw new Error("no reply");
  return reply;
}

export const rawDaemon = (
  bus: Bus,
  member: string,
  signature = "",
  body: unknown[] = [],
): Promise<DBusMessage> =>
  rawCall(bus, {
    destination: "org.freedesktop.DBus",
    path: "/org/freedesktop/DBus",
    interface: "org.freedesktop.DBus",
    member,
    signature,
    body,
  });

/** D-Bus tests run only inside `bun run test:dbus`, which sets VERBS_DBUS_TESTS=1, never against a real session. */
export const describeDBus =
  process.env["VERBS_DBUS_TESTS"] === "1" ? describe : describe.skip;

export const newBus = async (): Promise<Bus> => unwrap(await openBus({}));

export async function releaseName(bus: Bus, name: string): Promise<void> {
  await rawDaemon(bus, "ReleaseName", "s", [name]);
}

export async function nameOwner(bus: Bus, name: string): Promise<string> {
  return String((await rawDaemon(bus, "GetNameOwner", "s", [name])).body[0]);
}

export function sendBrokerSignal(
  bus: Bus,
  destination: string,
  member: string,
  signature: string,
  body: unknown[],
): void {
  const sig = Message.newSignal(
    BROKER_OBJECT_PATH,
    BROKER_INTERFACE,
    member,
    signature,
    body,
  );
  sig.destination = destination;
  bus.send(sig);
}

/** A bus address that relays to the test bus until `cut` drops every connection made through it. */
export async function relayBus(): Promise<{ busAddress: string; cut(): void }> {
  const target = /unix:path=([^,]+)/.exec(
    process.env["DBUS_SESSION_BUS_ADDRESS"] ?? "",
  )?.[1];
  if (!target) throw new Error("the test bus has no unix:path address");
  const path = join(tmpdir(), `verbs-relay-${process.pid}-${Date.now()}`);
  const sockets: Socket[] = [];
  const server = createServer((down) => {
    const up = connect(target);
    sockets.push(down, up);
    for (const s of [down, up]) s.on("error", () => undefined);
    down.pipe(up).pipe(down);
  });
  await new Promise<void>((resolve) => server.listen(path, resolve));
  return {
    busAddress: `unix:path=${path}`,
    cut() {
      for (const s of sockets) s.destroy();
      server.close();
    },
  };
}

export const tick = (ms = 50) => new Promise((r) => setTimeout(r, ms));

export async function until(cond: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out waiting for condition");
    await tick(5);
  }
}

type BrokerMethod = (msg: DBusMessage, broker: FakeBroker) => void;

export class FakeBroker {
  calls: DBusMessage[] = [];
  handlers: Record<string, BrokerMethod> = {};

  private constructor(readonly bus: Bus) {}

  static async start(): Promise<FakeBroker> {
    const broker = new FakeBroker(await newBus());
    broker.bus.addMethodHandler((msg: DBusMessage) => {
      if (
        msg.type !== MessageType.METHOD_CALL ||
        msg.path !== BROKER_OBJECT_PATH ||
        msg.interface !== BROKER_INTERFACE
      )
        return false;
      broker.calls.push(msg);
      const h = broker.handlers[msg.member];
      if (h) h(msg, broker);
      else if (msg.member === "ListApps")
        replyReturn(broker.bus, msg, "a(sa{sv})", [[]]);
      else if (msg.member === "ListActions")
        replyReturn(broker.bus, msg, "s", ["[]"]);
      else replyReturn(broker.bus, msg);
      return true;
    });
    const reply = await rawDaemon(broker.bus, "RequestName", "su", [
      BROKER_BUS_NAME,
      4,
    ]);
    if (reply.body[0] !== 1)
      throw new Error(`could not own ${BROKER_BUS_NAME}`);
    return broker;
  }

  get uniqueName(): string {
    return (this.bus as unknown as { name: string }).name;
  }

  members(): string[] {
    return this.calls.map((c) => c.member);
  }

  reply(msg: DBusMessage, signature = "", body: unknown[] = []): void {
    replyReturn(this.bus, msg, signature, body);
  }

  error(msg: DBusMessage, name: string, text: string): void {
    replyError(this.bus, msg, name, text);
  }

  finished(
    destination: string,
    requestId: string,
    status: number,
    results: Record<string, unknown>,
  ): void {
    sendBrokerSignal(this.bus, destination, "Finished", "sua{sv}", [
      requestId,
      status,
      results,
    ]);
  }

  callProvider(
    destination: string,
    path: string,
    member: string,
    signature: string,
    body: unknown[],
  ): Promise<DBusMessage> {
    return rawCall(this.bus, {
      destination,
      path,
      interface: PROVIDER_INTERFACE,
      member,
      signature,
      body,
    });
  }

  forwardInvokes(): void {
    this.handlers["Invoke"] = async (msg) => {
      this.reply(msg);
      const [requestId, appId, action, args] = msg.body as string[];
      try {
        const owner = await nameOwner(this.bus, appId!);
        const context = {
          caller_app_id: new Variant("s", "org.example.Client"),
        };
        const reply = await this.callProvider(
          owner,
          appIdToObjectPath(unwrap(parseAppId(appId!))),
          "Invoke",
          "sssa{sv}",
          ["call-1", action, args, context],
        );
        this.finished(msg.sender, requestId!, 0, {
          result: new Variant("s", reply.body[0]),
        });
      } catch {
        this.finished(msg.sender, requestId!, 2, {
          reason: new Variant("s", "failed"),
        });
      }
    };
  }

  async stop(): Promise<void> {
    await releaseName(this.bus, BROKER_BUS_NAME).catch(() => undefined);
    this.bus.disconnect();
  }
}

export interface IfaceShape {
  methods: Record<string, { name: string; type: string; direction: string }[]>;
  signals: Record<string, { name: string; type: string }[]>;
  properties: Record<string, { type: string; access: string }>;
}

export function parseIntrospection(xml: string): Record<string, IfaceShape> {
  const clean = xml
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<\?[\s\S]*?\?>/g, "")
    .replace(/<!DOCTYPE[^>]*>/g, "");
  const out: Record<string, IfaceShape> = {};
  let iface: IfaceShape | undefined;
  let member: { kind: "method" | "signal"; name: string } | undefined;
  for (const m of clean.matchAll(/<(\/?)([\w:]+)([^>]*?)(\/?)>/g)) {
    const [, close, tag, attrText, selfClose] = m as unknown as [
      string,
      string,
      string,
      string,
      string,
    ];
    const attrs = Object.fromEntries(
      [...attrText.matchAll(/([\w:]+)="([^"]*)"/g)].map((a) => [a[1], a[2]]),
    ) as Record<string, string>;
    if (close) {
      if (tag === "interface") iface = undefined;
      if (tag === "method" || tag === "signal") member = undefined;
      continue;
    }
    if (tag === "interface") {
      iface = out[attrs["name"]!] = {
        methods: {},
        signals: {},
        properties: {},
      };
      if (selfClose) iface = undefined;
    } else if ((tag === "method" || tag === "signal") && iface) {
      const name = attrs["name"]!;
      if (tag === "method") iface.methods[name] = [];
      else iface.signals[name] = [];
      member = selfClose ? undefined : { kind: tag, name };
    } else if (tag === "arg" && iface && member) {
      if (member.kind === "method") {
        iface.methods[member.name]!.push({
          name: attrs["name"]!,
          type: attrs["type"]!,
          direction: attrs["direction"] ?? "in",
        });
      } else {
        iface.signals[member.name]!.push({
          name: attrs["name"]!,
          type: attrs["type"]!,
        });
      }
    } else if (tag === "property" && iface) {
      iface.properties[attrs["name"]!] = {
        type: attrs["type"]!,
        access: attrs["access"]!,
      };
    }
  }
  return out;
}
