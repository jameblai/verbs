import dbus from "@particle/dbus-next";

export const { Message, Variant, MessageType, DBusError } = dbus;
export type Bus = dbus.MessageBus;
export type DBusMessage = dbus.Message;
export type VariantValue = dbus.Variant;

const DBUS_NAME = "org.freedesktop.DBus";
const DBUS_PATH = "/org/freedesktop/DBus";

export interface BusOptions {
  /** Address of the bus to connect to. Defaults to `DBUS_SESSION_BUS_ADDRESS`. */
  busAddress?: string;
}

export function openBus({ busAddress }: BusOptions): Promise<Bus> {
  const bus = dbus.sessionBus(busAddress === undefined ? {} : { busAddress });
  return new Promise((resolve, reject) => {
    bus.once("connect", () => {
      bus.removeListener("error", reject);
      bus.setMaxListeners(0);
      resolve(bus);
    });
    bus.once("error", reject);
  });
}

export interface MethodCall {
  destination: string;
  path: string;
  interface: string;
  member: string;
  signature?: string;
  body?: unknown[];
}

export async function callMethod(
  bus: Bus,
  { signature, body, ...call }: MethodCall,
): Promise<DBusMessage> {
  let onError!: (error: unknown) => void;
  const failed = new Promise<never>((_, reject) => (onError = reject));
  bus.once("error", onError);
  try {
    const reply = await Promise.race([
      bus.call(
        new Message({
          ...call,
          ...(signature ? { signature, body: body ?? [] } : {}),
        }),
      ),
      failed,
    ]);
    return reply!;
  } finally {
    bus.removeListener("error", onError);
  }
}

export function callBusDaemon(
  bus: Bus,
  member: string,
  signature = "",
  body: unknown[] = [],
): Promise<DBusMessage> {
  return callMethod(bus, {
    destination: DBUS_NAME,
    path: DBUS_PATH,
    interface: DBUS_NAME,
    member,
    signature,
    body,
  });
}

export function replyError(
  bus: Bus,
  call: DBusMessage,
  name: string,
  text: string,
): void {
  // The typings declare the first argument as a string; it is the call message.
  bus.send(Message.newError(call as unknown as string, name, text));
}

export function replyReturn(
  bus: Bus,
  call: DBusMessage,
  signature = "",
  body: unknown[] = [],
): void {
  bus.send(Message.newMethodReturn(call, signature, body));
}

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
      msg.type === MessageType.SIGNAL &&
      msg.sender === DBUS_NAME &&
      msg.path === DBUS_PATH &&
      msg.interface === DBUS_NAME &&
      msg.member === "NameOwnerChanged" &&
      msg.body[0] === this.name
    ) {
      this.#set(String(msg.body[2]));
    }
  };

  // Subscribing before GetNameOwner means no owner change is missed.
  async start(): Promise<void> {
    this.bus.on("message", this.#listener);
    await callBusDaemon(this.bus, "AddMatch", "s", [this.#rule]);
    try {
      this.#set(
        String(
          (await callBusDaemon(this.bus, "GetNameOwner", "s", [this.name]))
            .body[0],
        ),
      );
    } catch (e) {
      if (!(
        e instanceof DBusError &&
        e.type === "org.freedesktop.DBus.Error.NameHasNoOwner"
      ))
        throw e;
    }
  }

  #set(owner: string): void {
    if (owner === this.#owner) return;
    const old = this.#owner;
    this.#owner = owner;
    this.onChange(owner, old);
  }
}
