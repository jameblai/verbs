import dbus from "@particle/dbus-next";
import { existsSync } from "node:fs";
import { BusFailed } from "./errors.ts";
import { isPlainObject } from "./json.ts";
import { err, ok, type Result } from "./result.ts";

/** The dbus-next classes this library uses. */
export const { Message, Variant, MessageType, DBusError } = dbus;
/** A connection to a message bus. */
export type Bus = dbus.MessageBus;
/** A D-Bus message. */
export type DBusMessage = dbus.Message;
/** A D-Bus variant. */
export type VariantValue = dbus.Variant;

const DBUS_NAME = "org.freedesktop.DBus";
const DBUS_PATH = "/org/freedesktop/DBus";

/** Options for connecting to the D-Bus session bus. */
export interface BusOptions {
  /**
   * Address of the bus to connect to. Defaults to `DBUS_SESSION_BUS_ADDRESS`,
   * then to the user bus socket in `XDG_RUNTIME_DIR` or `/run/user/<uid>`,
   * for programs started with a reduced environment.
   */
  readonly busAddress?: string;
}

/** Connects to the session bus. */
export function openBus({
  busAddress,
}: BusOptions): Promise<Result<Bus, BusFailed>> {
  return new Promise((resolve) => {
    let bus: Bus;
    try {
      const address = busAddress ?? defaultBusAddress();
      bus = dbus.sessionBus(
        address === undefined ? {} : { busAddress: address },
      );
    } catch (error) {
      resolve(err(new BusFailed("connect", error)));
      return;
    }
    const onError = (error: unknown): void => {
      resolve(err(new BusFailed("connect", error)));
    };
    bus.once("connect", () => {
      bus.removeListener("error", onError);
      bus.setMaxListeners(0);
      resolve(ok(bus));
    });
    bus.once("error", onError);
  });
}

function defaultBusAddress(): string | undefined {
  if (process.env["DBUS_SESSION_BUS_ADDRESS"]) return undefined;
  const runtimeDir =
    process.env["XDG_RUNTIME_DIR"] ?? `/run/user/${process.getuid?.() ?? ""}`;
  const socket = `${runtimeDir}/bus`;
  return existsSync(socket) ? `unix:path=${socket}` : undefined;
}

/** A parsed `a{sv}` dictionary. */
export type Vardict = ReadonlyMap<string, VariantValue>;

function parseVardict(value: unknown): Vardict | undefined {
  if (!isPlainObject(value)) return undefined;
  const entries: [string, VariantValue][] = [];
  for (const [key, item] of Object.entries(value)) {
    if (!(item instanceof Variant)) return undefined;
    entries.push([key, item]);
  }
  return new Map(entries);
}

/** The value of a key of type `s`, or undefined when it is missing or of another type. */
export function vardictString(dict: Vardict, key: string): string | undefined {
  const variant = dict.get(key);
  const value: unknown = variant?.value;
  return variant?.signature === "s" && typeof value === "string"
    ? value
    : undefined;
}

/** The value of a key of type `b`, or undefined when it is missing or of another type. */
export function vardictBoolean(
  dict: Vardict,
  key: string,
): boolean | undefined {
  const variant = dict.get(key);
  const value: unknown = variant?.value;
  return variant?.signature === "b" && typeof value === "boolean"
    ? value
    : undefined;
}

interface Bodies {
  "": readonly [];
  s: readonly [string];
  u: readonly [number];
  sb: readonly [string, boolean];
  ss: readonly [string, string];
  sss: readonly [string, string, string];
  ssv: readonly [string, string, VariantValue];
  "a{sv}": readonly [Vardict];
  "sua{sv}": readonly [string, number, Vardict];
  "sssa{sv}": readonly [string, string, string, Vardict];
  "a(sa{sv})": readonly [ReadonlyArray<readonly [string, Vardict]>];
}

/** A D-Bus signature whose message bodies {@link parseBody} can parse. */
export type BodySignature = keyof Bodies;

/** The parsed body of a message with signature `S`. */
export type Body<S extends BodySignature> = Bodies[S];

type BodyParsers = {
  readonly [S in BodySignature]: (
    body: readonly unknown[],
  ) => Bodies[S] | undefined;
};

const isString = (value: unknown): value is string => typeof value === "string";

const BODY_PARSERS: BodyParsers = {
  "": (body) => (body.length === 0 ? [] : undefined),
  s: ([a, ...more]) => (more.length === 0 && isString(a) ? [a] : undefined),
  u: ([a, ...more]) =>
    more.length === 0 && typeof a === "number" ? [a] : undefined,
  sb: ([a, b, ...more]) =>
    more.length === 0 && isString(a) && typeof b === "boolean"
      ? [a, b]
      : undefined,
  ss: ([a, b, ...more]) =>
    more.length === 0 && isString(a) && isString(b) ? [a, b] : undefined,
  sss: ([a, b, c, ...more]) =>
    more.length === 0 && isString(a) && isString(b) && isString(c)
      ? [a, b, c]
      : undefined,
  ssv: ([a, b, c, ...more]) =>
    more.length === 0 && isString(a) && isString(b) && c instanceof Variant
      ? [a, b, c]
      : undefined,
  "a{sv}": ([a, ...more]) => {
    const dict = parseVardict(a);
    return more.length === 0 && dict ? [dict] : undefined;
  },
  "sua{sv}": ([a, b, c, ...more]) => {
    const dict = parseVardict(c);
    return more.length === 0 && isString(a) && typeof b === "number" && dict
      ? [a, b, dict]
      : undefined;
  },
  "sssa{sv}": ([a, b, c, d, ...more]) => {
    const dict = parseVardict(d);
    return more.length === 0 &&
      isString(a) &&
      isString(b) &&
      isString(c) &&
      dict
      ? [a, b, c, dict]
      : undefined;
  },
  "a(sa{sv})": ([a, ...more]) => {
    if (more.length > 0 || !Array.isArray(a)) return undefined;
    const apps: (readonly [string, Vardict])[] = [];
    for (const item of a) {
      if (!Array.isArray(item) || item.length !== 2) return undefined;
      const [id, details]: unknown[] = item;
      const dict = parseVardict(details);
      if (!isString(id) || !dict) return undefined;
      apps.push([id, dict]);
    }
    return [apps];
  },
};

/**
 * Parses a message body, checking its signature and shape. Returns
 * undefined when the message has another signature.
 */
export function parseBody<S extends BodySignature>(
  msg: DBusMessage,
  signature: S,
): Body<S> | undefined {
  const body: readonly unknown[] = msg.body;
  if ((msg.signature ?? "") !== signature) return undefined;
  const parse = BODY_PARSERS[signature];
  return parse(body);
}

/** A method call to send. */
export interface MethodCall {
  readonly destination: string;
  readonly path: string;
  readonly interface: string;
  readonly member: string;
  readonly signature?: string;
  readonly body?: readonly unknown[];
}

/** How a method call ended: a reply, a D-Bus error reply, or a failure of the bus connection. */
export type MethodOutcome =
  | { readonly _tag: "reply"; readonly message: DBusMessage }
  | { readonly _tag: "error"; readonly name: string; readonly text: string }
  | { readonly _tag: "bus-failed"; readonly cause: unknown };

/** Calls a method; an error reply or a failure of the bus becomes a value. */
export function callMethod(
  bus: Bus,
  { signature, body, ...call }: MethodCall,
): Promise<MethodOutcome> {
  return new Promise((resolve) => {
    const onError = (cause: unknown): void =>
      resolve({ _tag: "bus-failed", cause });
    bus.once("error", onError);
    const message = new Message({
      ...call,
      ...(signature ? { signature, body: [...(body ?? [])] } : {}),
    });
    bus
      .call(message)
      .then(
        (reply) =>
          resolve(
            reply === null
              ? { _tag: "bus-failed", cause: new Error("no reply") }
              : { _tag: "reply", message: reply },
          ),
        (error: unknown) =>
          resolve(
            error instanceof DBusError
              ? { _tag: "error", name: error.type, text: error.text }
              : { _tag: "bus-failed", cause: error },
          ),
      )
      .finally(() => bus.removeListener("error", onError))
      .catch(() => undefined);
  });
}

/** Calls a method of the bus daemon. */
export function callBusDaemon(
  bus: Bus,
  member: string,
  signature = "",
  body: readonly unknown[] = [],
): Promise<MethodOutcome> {
  return callMethod(bus, {
    destination: DBUS_NAME,
    path: DBUS_PATH,
    interface: DBUS_NAME,
    member,
    signature,
    body,
  });
}

/** Calls a method of the bus daemon and parses its reply; any failure is a {@link BusFailed}. */
export async function callBusDaemonFor<S extends BodySignature>(
  bus: Bus,
  member: string,
  signature: string,
  body: readonly unknown[],
  replySignature: S,
): Promise<Result<Body<S>, BusFailed>> {
  const outcome = await callBusDaemon(bus, member, signature, body);
  switch (outcome._tag) {
    case "bus-failed":
      return err(new BusFailed(member, outcome.cause));
    case "error":
      return err(new BusFailed(member, new Error(outcome.text), outcome.name));
    case "reply": {
      const parsed = parseBody(outcome.message, replySignature);
      return parsed
        ? ok(parsed)
        : err(
            new BusFailed(
              member,
              new Error(
                `unexpected reply signature "${outcome.message.signature}"`,
              ),
            ),
          );
    }
  }
}

/** Replies to a method call with a D-Bus error. */
export function replyError(
  bus: Bus,
  call: DBusMessage,
  name: string,
  text: string,
): void {
  // SAFETY: @particle/dbus-next declares the first argument of newError as a string, but it takes the method call message and reads its serial and sender; passing a string would produce an error reply to nobody.
  bus.send(Message.newError(call as unknown as string, name, text));
}

/** Replies to a method call with a return value. */
export function replyReturn(
  bus: Bus,
  call: DBusMessage,
  signature = "",
  body: readonly unknown[] = [],
): void {
  bus.send(Message.newMethodReturn(call, signature, [...body]));
}

/** Follows the unique owner of a well-known bus name; `""` while it has none. */
export class NameOwnerWatcher {
  #owner = "";
  readonly #rule: string;

  constructor(
    readonly bus: Bus,
    readonly name: string,
    readonly onChange: (newOwner: string, oldOwner: string) => void = () =>
      undefined,
  ) {
    this.#rule = `type='signal',sender='${DBUS_NAME}',path='${DBUS_PATH}',interface='${DBUS_NAME}',member='NameOwnerChanged',arg0='${name}'`;
  }

  get owner(): string {
    return this.#owner;
  }

  readonly #listener = (msg: DBusMessage): void => {
    if (
      msg.type !== MessageType.SIGNAL ||
      msg.sender !== DBUS_NAME ||
      msg.path !== DBUS_PATH ||
      msg.interface !== DBUS_NAME ||
      msg.member !== "NameOwnerChanged"
    )
      return;
    const body = parseBody(msg, "sss");
    if (body && body[0] === this.name) this.#set(body[2]);
  };

  // Subscribing before GetNameOwner means no owner change is missed.
  async start(): Promise<Result<void, BusFailed>> {
    this.bus.on("message", this.#listener);
    const added = await callBusDaemonFor(
      this.bus,
      "AddMatch",
      "s",
      [this.#rule],
      "",
    );
    if (!added.success) return added;
    const owner = await callBusDaemonFor(
      this.bus,
      "GetNameOwner",
      "s",
      [this.name],
      "s",
    );
    if (owner.success) this.#set(owner.data[0]);
    else if (
      owner.error.dbusName !== "org.freedesktop.DBus.Error.NameHasNoOwner"
    )
      return owner;
    return ok();
  }

  #set(owner: string): void {
    if (owner === this.#owner) return;
    const old = this.#owner;
    this.#owner = owner;
    this.onChange(owner, old);
  }
}
