/**
 * Thin internal layer over @particle/dbus-next (pure JS, no method-call
 * timeouts). Not part of the public API.
 */
import dbus from "@particle/dbus-next";

export const { Message, Variant, MessageType, MessageFlag, DBusError } = dbus;
export type Bus = dbus.MessageBus;
export type DBusMessage = dbus.Message;
export type VariantValue = dbus.Variant;

const DBUS_NAME = "org.freedesktop.DBus";
const DBUS_PATH = "/org/freedesktop/DBus";

/** Options for connecting to a bus. */
export interface BusOptions {
  /**
   * An already-connected dbus-next `MessageBus` to use. It is not closed by
   * this library. Defaults to a new connection to the session bus.
   */
  bus?: Bus;
  /** Address of the bus to connect to. Defaults to `DBUS_SESSION_BUS_ADDRESS`. */
  busAddress?: string;
}

/** Opens a new session bus connection and waits for its unique name. */
export async function openBus(options: BusOptions): Promise<{ bus: Bus; owned: boolean }> {
  if (options.bus) {
    if (!(options.bus as { name?: string | null }).name) await waitForConnect(options.bus);
    return { bus: options.bus, owned: false };
  }
  const bus = dbus.sessionBus(options.busAddress === undefined ? {} : { busAddress: options.busAddress });
  await waitForConnect(bus);
  return { bus, owned: true };
}

function waitForConnect(bus: Bus): Promise<void> {
  return new Promise((resolve, reject) => {
    const onConnect = (): void => {
      bus.removeListener("error", onError);
      resolve();
    };
    const onError = (err: unknown): void => {
      bus.removeListener("connect", onConnect);
      reject(err instanceof Error ? err : new Error(String(err)));
    };
    bus.once("connect", onConnect);
    bus.once("error", onError);
  });
}

/** Fields of a method call. */
export interface MethodCall {
  destination: string;
  path: string;
  interface: string;
  member: string;
  signature?: string;
  body?: unknown[];
  /** Do not start the destination by D-Bus activation. */
  noAutoStart?: boolean;
}

/** Calls a method and resolves with the reply. Waits without a timeout. */
export async function callMethod(bus: Bus, call: MethodCall): Promise<DBusMessage> {
  const msg = new Message({
    destination: call.destination,
    path: call.path,
    interface: call.interface,
    member: call.member,
    ...(call.signature ? { signature: call.signature, body: call.body ?? [] } : {}),
    ...(call.noAutoStart ? { flags: MessageFlag.NO_AUTO_START } : {}),
  });
  const reply = await bus.call(msg);
  if (!reply) throw new Error("no reply");
  return reply;
}

/** Calls a method on the bus daemon itself. */
export function callBusDaemon(bus: Bus, member: string, signature = "", body: unknown[] = []): Promise<DBusMessage> {
  return callMethod(bus, { destination: DBUS_NAME, path: DBUS_PATH, interface: DBUS_NAME, member, signature, body });
}

/** Adds a match rule so the bus daemon routes matching signals to us. */
export async function addMatch(bus: Bus, rule: string): Promise<void> {
  await callBusDaemon(bus, "AddMatch", "s", [rule]);
}

/** Removes a match rule added with {@link addMatch}. Errors are ignored. */
export async function removeMatch(bus: Bus, rule: string): Promise<void> {
  await callBusDaemon(bus, "RemoveMatch", "s", [rule]).catch(() => undefined);
}

/** Replies to a method call with a D-Bus error. */
export function replyError(bus: Bus, call: DBusMessage, name: string, text: string): void {
  // The typings declare the first argument as a string; it is the call message.
  bus.send(Message.newError(call as unknown as string, name, text));
}

/** Replies to a method call with a method return. */
export function replyReturn(bus: Bus, call: DBusMessage, signature = "", body: unknown[] = []): void {
  bus.send(Message.newMethodReturn(call, signature, body));
}

/** Whether a message is a method call. */
export function isMethodCall(msg: DBusMessage): boolean {
  return msg.type === MessageType.METHOD_CALL;
}

/** Whether a message is a signal. */
export function isSignal(msg: DBusMessage): boolean {
  return msg.type === MessageType.SIGNAL;
}

/**
 * Follows the unique-name owner of a well-known bus name with
 * `GetNameOwner` and `NameOwnerChanged`. The owner is `""` while the name has
 * none. Only `NameOwnerChanged` signals sent by the bus daemon are trusted.
 */
export class NameOwnerWatcher {
  #owner = "";
  readonly #bus: Bus;
  readonly #name: string;
  readonly #rule: string;
  readonly #onChange: (newOwner: string, oldOwner: string) => void;
  readonly #listener = (msg: DBusMessage): void => {
    if (
      isSignal(msg) &&
      msg.sender === DBUS_NAME &&
      msg.path === DBUS_PATH &&
      msg.interface === DBUS_NAME &&
      msg.member === "NameOwnerChanged" &&
      msg.body[0] === this.#name
    ) {
      this.#set(String(msg.body[2]));
    }
  };

  constructor(bus: Bus, name: string, onChange: (newOwner: string, oldOwner: string) => void) {
    this.#bus = bus;
    this.#name = name;
    this.#onChange = onChange;
    this.#rule = `type='signal',sender='${DBUS_NAME}',path='${DBUS_PATH}',interface='${DBUS_NAME}',member='NameOwnerChanged',arg0='${name}'`;
  }

  /** The current unique owner, or `""`. */
  get owner(): string {
    return this.#owner;
  }

  /** Subscribes first, then asks for the current owner, so no change is missed. */
  async start(): Promise<void> {
    this.#bus.on("message", this.#listener);
    await addMatch(this.#bus, this.#rule);
    try {
      const reply = await callBusDaemon(this.#bus, "GetNameOwner", "s", [this.#name]);
      this.#set(String(reply.body[0]));
    } catch (e) {
      if (!(e instanceof DBusError && e.type === "org.freedesktop.DBus.Error.NameHasNoOwner")) throw e;
      this.#set("");
    }
  }

  async stop(): Promise<void> {
    this.#bus.removeListener("message", this.#listener);
    await removeMatch(this.#bus, this.#rule);
  }

  #set(owner: string): void {
    if (owner === this.#owner) return;
    const old = this.#owner;
    this.#owner = owner;
    this.#onChange(owner, old);
  }
}
