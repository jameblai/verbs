import { describe } from "bun:test";
import { createServer, connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BROKER_INTERFACE, BROKER_OBJECT_PATH } from "../src/constants.ts";
import {
  Message,
  openBus,
  type Bus,
  type DBusMessage,
  type MethodCall,
} from "../src/dbus.ts";
import { stringAt, unwrap } from "./result-assertions.ts";

export const describeDBus =
  process.env["VERBS_DBUS_TESTS"] === "1" ? describe : describe.skip;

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

export const newBus = async (): Promise<Bus> => unwrap(await openBus({}));

export async function releaseName(bus: Bus, name: string): Promise<void> {
  await rawDaemon(bus, "ReleaseName", "s", [name]);
}

export async function nameOwner(bus: Bus, name: string): Promise<string> {
  return stringAt((await rawDaemon(bus, "GetNameOwner", "s", [name])).body, 0);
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
