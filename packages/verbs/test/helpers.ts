/** Test-only helpers for D-Bus tests, which run inside `dbus-run-session`. */
import { describe } from "bun:test";
import { BROKER_BUS_NAME, BROKER_INTERFACE, BROKER_OBJECT_PATH } from "../src/constants.ts";
import { callBusDaemon, callMethod, isMethodCall, Message, openBus, replyError, replyReturn, type Bus, type DBusMessage } from "../src/dbus.ts";

/** D-Bus tests run only when VERBS_DBUS_TESTS=1, set by `bun run test:dbus`, never against a real session. */
export const describeDBus = process.env["VERBS_DBUS_TESTS"] === "1" ? describe : describe.skip;

export async function newBus(): Promise<Bus> {
  return (await openBus({})).bus;
}

export async function ownName(bus: Bus, name: string): Promise<void> {
  const reply = await callBusDaemon(bus, "RequestName", "su", [name, 4]);
  if (reply.body[0] !== 1) throw new Error(`could not own ${name}`);
}

export async function releaseName(bus: Bus, name: string): Promise<void> {
  await callBusDaemon(bus, "ReleaseName", "s", [name]);
}

export async function nameOwner(bus: Bus, name: string): Promise<string> {
  return String((await callBusDaemon(bus, "GetNameOwner", "s", [name])).body[0]);
}

/** Sends a unicast signal on the broker path and interface. */
export function sendBrokerSignal(bus: Bus, destination: string, member: string, signature: string, body: unknown[]): void {
  const sig = Message.newSignal(BROKER_OBJECT_PATH, BROKER_INTERFACE, member, signature, body);
  sig.destination = destination;
  bus.send(sig);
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

/**
 * A minimal stand-in that owns nz.blair.Verbs and records calls. Each method
 * replies with an empty return unless a test sets a handler. It is not a
 * broker implementation.
 */
export class FakeBroker {
  calls: DBusMessage[] = [];
  handlers: Record<string, BrokerMethod> = {};

  private constructor(readonly bus: Bus) {}

  static async start(): Promise<FakeBroker> {
    const broker = new FakeBroker(await newBus());
    broker.bus.addMethodHandler((msg: DBusMessage) => {
      if (!isMethodCall(msg) || msg.path !== BROKER_OBJECT_PATH || msg.interface !== BROKER_INTERFACE) return false;
      broker.calls.push(msg);
      const h = broker.handlers[msg.member];
      if (h) h(msg, broker);
      else if (msg.member === "ListApps") replyReturn(broker.bus, msg, "a(sa{sv})", [[]]);
      else if (msg.member === "ListActions") replyReturn(broker.bus, msg, "s", ["[]"]);
      else replyReturn(broker.bus, msg);
      return true;
    });
    await ownName(broker.bus, BROKER_BUS_NAME);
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

  finished(destination: string, requestId: string, status: number, results: Record<string, unknown>): void {
    sendBrokerSignal(this.bus, destination, "Finished", "sua{sv}", [requestId, status, results]);
  }

  /** Calls a method on a provider as the broker. */
  callProvider(destination: string, path: string, member: string, signature: string, body: unknown[], iface = "nz.blair.VerbsProvider1"): Promise<DBusMessage> {
    return callMethod(this.bus, { destination, path, interface: iface, member, signature, body });
  }

  async stop(): Promise<void> {
    await releaseName(this.bus, BROKER_BUS_NAME).catch(() => undefined);
    this.bus.disconnect();
  }
}

/** Minimal parser for D-Bus introspection XML: interfaces with methods, signals and properties. */
export interface IfaceShape {
  methods: Record<string, { name: string; type: string; direction: string }[]>;
  signals: Record<string, { name: string; type: string }[]>;
  properties: Record<string, { type: string; access: string }>;
}

export function parseIntrospection(xml: string): Record<string, IfaceShape> {
  const clean = xml.replace(/<!--[\s\S]*?-->/g, "").replace(/<\?[\s\S]*?\?>/g, "").replace(/<!DOCTYPE[^>]*>/g, "");
  const out: Record<string, IfaceShape> = {};
  let iface: IfaceShape | undefined;
  let member: { kind: "method" | "signal"; name: string } | undefined;
  for (const m of clean.matchAll(/<(\/?)([\w:]+)([^>]*?)(\/?)>/g)) {
    const [, close, tag, attrText, selfClose] = m as unknown as [string, string, string, string, string];
    const attrs = Object.fromEntries([...attrText.matchAll(/([\w:]+)="([^"]*)"/g)].map((a) => [a[1], a[2]])) as Record<string, string>;
    if (close) {
      if (tag === "interface") iface = undefined;
      if (tag === "method" || tag === "signal") member = undefined;
      continue;
    }
    if (tag === "interface") {
      iface = out[attrs["name"]!] = { methods: {}, signals: {}, properties: {} };
      if (selfClose) iface = undefined;
    } else if ((tag === "method" || tag === "signal") && iface) {
      const name = attrs["name"]!;
      if (tag === "method") iface.methods[name] = [];
      else iface.signals[name] = [];
      member = selfClose ? undefined : { kind: tag, name };
    } else if (tag === "arg" && iface && member) {
      if (member.kind === "method") {
        iface.methods[member.name]!.push({ name: attrs["name"]!, type: attrs["type"]!, direction: attrs["direction"] ?? "in" });
      } else {
        iface.signals[member.name]!.push({ name: attrs["name"]!, type: attrs["type"]! });
      }
    } else if (tag === "property" && iface) {
      iface.properties[attrs["name"]!] = { type: attrs["type"]!, access: attrs["access"]! };
    }
  }
  return out;
}
