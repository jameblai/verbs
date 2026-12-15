import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { isPlainObject } from "./actions.ts";
import {
  BROKER_BUS_NAME,
  BROKER_INTERFACE,
  BROKER_OBJECT_PATH,
  FinishedStatus,
} from "./constants.ts";
import {
  callBusDaemon,
  callMethod,
  DBusError,
  MessageType,
  NameOwnerWatcher,
  openBus,
  Variant,
  type Bus,
  type BusOptions,
  type DBusMessage,
  type VariantValue,
} from "./dbus.ts";
import { VerbsDBusError, VerbsRequestError } from "./errors.ts";
import type { ActionDefinition, CallToolResult, JsonObject } from "./types.ts";

/** Options for {@link connectClient}. */
export interface ClientOptions extends BusOptions {
  /**
   * App ID to claim with `SetName` (Section 3), claimed again if the broker
   * restarts. Unsandboxed clients that do not run in a systemd unit of their
   * own, such as command-line tools, should set it. Sandboxed clients must not.
   */
  name?: string;
}

/** A provider as listed by `ListApps` (Section 6.4). */
export interface AppInfo {
  appId: string;
  /** Display name from the desktop file. */
  name: string;
  icon: string | undefined;
  /** Whether this client is connected to the provider. */
  connected: boolean;
  /** Undefined when the broker does not tell this client. */
  running: boolean | undefined;
  /** Whether new or less strict actions are waiting for approval. Undefined when the broker does not tell this client. */
  pending: boolean | undefined;
}

/** Options for {@link Client.requestConnection}. */
export interface RequestConnectionOptions {
  /** Why the client wants to connect, shown as the client's claim. At most 256 characters. */
  reason?: string;
  /** Activation token for the prompt window. */
  activationToken?: string;
  /** Aborting sends `Cancel` and rejects with reason `cancelled`. */
  signal?: AbortSignal;
}

/** Options for {@link Client.invoke}. */
export interface InvokeOptions {
  /** Why the client calls the action, shown in an `always` prompt as the client's claim. At most 256 characters. */
  reason?: string;
  /** Activation token, passed only to the provider so it can raise a window. */
  activationToken?: string;
  /** Aborting sends `Cancel` and rejects with reason `cancelled`. */
  signal?: AbortSignal;
}

/** Events emitted by {@link Client}. */
export interface ClientEvents {
  /** The actions this client can see from a provider changed. */
  actionsChanged: [appId: string];
  /** A connection was created or revoked. */
  connectionChanged: [appId: string, connected: boolean];
  /** The broker's unique name changed; `""` while it is not running. Open requests have failed. */
  brokerChanged: [owner: string];
}

/** A connection to the Verbs broker. */
export interface Client extends AsyncDisposable {
  /** Unique name of the broker, or `""` while it is not running. */
  readonly brokerOwner: string;
  /** Lists installed providers. */
  listApps(): Promise<AppInfo[]>;
  /**
   * Asks the user to connect this client to a provider, or, with an empty
   * app ID, to pick a provider. Resolves with the connected provider's app
   * ID once connected; rejects with {@link VerbsRequestError} otherwise.
   */
  requestConnection(
    appId: string,
    options?: RequestConnectionOptions,
  ): Promise<{ appId: string }>;
  /** Removes this client's connection to a provider, if any. */
  disconnect(appId: string): Promise<void>;
  /** The approved action definitions of a connected provider; empty while it is not running. */
  listActions(appId: string): Promise<ActionDefinition[]>;
  /**
   * Calls an action and resolves with its result, which may have
   * `isError: true`. `args` is an object, or a JSON string sent unchanged to
   * keep big numbers exact. Rejects with {@link VerbsDBusError} if the broker
   * refuses the call and {@link VerbsRequestError} if the request fails.
   */
  invoke(
    appId: string,
    action: string,
    args?: JsonObject | string,
    options?: InvokeOptions,
  ): Promise<CallToolResult>;
  on<E extends keyof ClientEvents>(
    event: E,
    listener: (...args: ClientEvents[E]) => void,
  ): this;
  off<E extends keyof ClientEvents>(
    event: E,
    listener: (...args: ClientEvents[E]) => void,
  ): this;
  /** Fails open requests and disconnects. */
  close(): Promise<void>;
}

type Results = Record<string, VariantValue>;

const SIGNAL_RULE = `type='signal',sender='${BROKER_BUS_NAME}',path='${BROKER_OBJECT_PATH}',interface='${BROKER_INTERFACE}'`;

function valueOf<T>(
  dict: Results,
  key: string,
  type: "string" | "boolean",
): T | undefined {
  const value: unknown = dict[key]?.value;
  return typeof value === type ? (value as T) : undefined;
}

const requestFailed = (reason: string, message: string): VerbsRequestError =>
  new VerbsRequestError(FinishedStatus.Other, reason, message);

class ClientImpl extends EventEmitter implements Client {
  readonly #bus: Bus;
  readonly #name: string | undefined;
  readonly #broker: NameOwnerWatcher;
  readonly #pending = new Map<
    string,
    { resolve(results: Results): void; reject(error: Error): void }
  >();
  #nameAcceptedBy = "";
  #nameInFlight: Promise<void> | undefined;
  #closed = false;

  constructor(bus: Bus, name: string | undefined) {
    super();
    this.#bus = bus;
    this.#name = name;
    bus.on("error", (error: unknown) =>
      this.#failAll(requestFailed("failed", `bus error: ${String(error)}`)),
    );
    this.#broker = new NameOwnerWatcher(bus, BROKER_BUS_NAME, (owner, old) => {
      // Section 3: a new broker owner fails open requests, but requests sent while none ran are held by the next owner.
      if (old !== "")
        this.#failAll(
          requestFailed("failed", "the broker restarted or exited"),
        );
      this.emit("brokerChanged", owner);
    });
  }

  get brokerOwner(): string {
    return this.#broker.owner;
  }

  readonly #onMessage = (msg: DBusMessage): void => {
    if (
      msg.type !== MessageType.SIGNAL ||
      this.#broker.owner === "" ||
      msg.sender !== this.#broker.owner ||
      msg.path !== BROKER_OBJECT_PATH ||
      msg.interface !== BROKER_INTERFACE
    ) {
      return;
    }
    const { member, signature, body } = msg;
    if (member === "Finished" && signature === "sua{sv}") {
      const [requestId, status, results] = body as [string, number, Results];
      const pending = this.#pending.get(requestId);
      if (!pending) return;
      this.#pending.delete(requestId);
      if (status === FinishedStatus.Success) return pending.resolve(results);
      pending.reject(
        new VerbsRequestError(
          status,
          valueOf(results, "reason", "string"),
          valueOf(results, "error_message", "string"),
        ),
      );
    } else if (member === "ActionsChanged" && signature === "s") {
      this.emit("actionsChanged", body[0]);
    } else if (member === "ConnectionChanged" && signature === "sb") {
      this.emit("connectionChanged", body[0], body[1]);
    }
  };

  // Section 9.1: subscribe before the first request, as the broker sends signals only to subscribers.
  async start(): Promise<void> {
    this.#bus.on("message", this.#onMessage);
    await callBusDaemon(this.#bus, "AddMatch", "s", [SIGNAL_RULE]);
    await this.#broker.start();
    await this.#ensureName();
  }

  #failAll(error: Error): void {
    const pending = [...this.#pending.values()];
    this.#pending.clear();
    for (const p of pending) p.reject(error);
  }

  #ensureName(): Promise<void> {
    if (
      this.#name === undefined ||
      (this.#nameAcceptedBy !== "" &&
        this.#nameAcceptedBy === this.#broker.owner)
    )
      return Promise.resolve();
    this.#nameInFlight ??= this.#callBroker("SetName", "s", [this.#name])
      .then((reply) => {
        this.#nameAcceptedBy = reply.sender;
      })
      .finally(() => {
        this.#nameInFlight = undefined;
      });
    return this.#nameInFlight;
  }

  async #callBroker(
    member: string,
    signature: string,
    body: unknown[],
  ): Promise<DBusMessage> {
    try {
      return await callMethod(this.#bus, {
        destination: BROKER_BUS_NAME,
        path: BROKER_OBJECT_PATH,
        interface: BROKER_INTERFACE,
        member,
        signature,
        body,
      });
    } catch (error) {
      throw error instanceof DBusError
        ? new VerbsDBusError(error.type, error.text)
        : error;
    }
  }

  async #call(
    member: string,
    signature: string,
    body: unknown[],
    replySignature = "",
  ): Promise<DBusMessage> {
    if (this.#closed) throw new Error("client is closed");
    await this.#ensureName();
    const reply = await this.#callBroker(member, signature, body);
    if ((reply.signature ?? "") !== replySignature) {
      throw new TypeError(
        `broker replied to ${member} with signature "${reply.signature ?? ""}", expected "${replySignature}"`,
      );
    }
    return reply;
  }

  async listApps(): Promise<AppInfo[]> {
    const reply = await this.#call("ListApps", "a{sv}", [{}], "a(sa{sv})");
    return (reply.body[0] as [string, Results][]).map(([appId, details]) => ({
      appId,
      name: valueOf<string>(details, "name", "string") ?? appId,
      icon: valueOf<string>(details, "icon", "string"),
      connected: valueOf<boolean>(details, "connected", "boolean") ?? false,
      running: valueOf<boolean>(details, "running", "boolean"),
      pending: valueOf<boolean>(details, "pending", "boolean"),
    }));
  }

  async #request(
    member: string,
    signature: string,
    makeBody: (requestId: string) => unknown[],
    options: InvokeOptions,
  ): Promise<Results> {
    const { signal } = options;
    if (this.#closed) throw new Error("client is closed");
    if (signal?.aborted)
      throw requestFailed("cancelled", "aborted by the client");
    await this.#ensureName();
    const requestId = randomBytes(16).toString("hex");
    const requestOptions: Results = {};
    if (options.reason !== undefined)
      requestOptions["reason"] = new Variant("s", options.reason);
    if (options.activationToken !== undefined)
      requestOptions["activation_token"] = new Variant(
        "s",
        options.activationToken,
      );
    const onAbort = (): void => {
      const pending = this.#pending.get(requestId);
      if (!pending) return;
      this.#pending.delete(requestId);
      pending.reject(requestFailed("cancelled", "aborted by the client"));
      this.#call("Cancel", "s", [requestId]).catch(() => undefined);
    };
    const finished = new Promise<Results>((resolve, reject) =>
      this.#pending.set(requestId, { resolve, reject }),
    );
    finished.catch(() => undefined);
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      await this.#call(member, signature, [
        ...makeBody(requestId),
        requestOptions,
      ]).catch((error: unknown) => {
        this.#pending.delete(requestId);
        throw error;
      });
      return await finished;
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  }

  async requestConnection(
    appId: string,
    options: RequestConnectionOptions = {},
  ): Promise<{ appId: string }> {
    const results = await this.#request(
      "RequestConnection",
      "ssa{sv}",
      (id) => [id, appId],
      options,
    );
    const connected = results["app_id"]?.value;
    if (typeof connected !== "string")
      throw requestFailed("failed", "the broker sent no app ID");
    return { appId: connected };
  }

  async disconnect(appId: string): Promise<void> {
    await this.#call("Disconnect", "s", [appId]);
  }

  async listActions(appId: string): Promise<ActionDefinition[]> {
    const reply = await this.#call("ListActions", "sa{sv}", [appId, {}], "s");
    const parsed: unknown = JSON.parse(reply.body[0] as string);
    if (!Array.isArray(parsed))
      throw new TypeError(
        "broker returned an action list that is not a JSON array",
      );
    return parsed as ActionDefinition[];
  }

  async invoke(
    appId: string,
    action: string,
    args: JsonObject | string = {},
    options: InvokeOptions = {},
  ): Promise<CallToolResult> {
    const argumentsJson =
      typeof args === "string" ? args : JSON.stringify(args);
    const results = await this.#request(
      "Invoke",
      "ssssa{sv}",
      (id) => [id, appId, action, argumentsJson],
      options,
    );
    let result: unknown;
    try {
      result = JSON.parse(results["result"]?.value as string);
    } catch {}
    if (!isPlainObject(result))
      throw requestFailed("failed", "the broker sent no valid result");
    return result as CallToolResult;
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#failAll(requestFailed("failed", "the client was closed"));
    this.#bus.disconnect();
  }

  [Symbol.asyncDispose](): Promise<void> {
    return this.close();
  }
}

/**
 * Connects to the broker, subscribing to its signals before anything else,
 * then calls `SetName` if a name is given. The broker need not be running;
 * method calls start it by D-Bus activation where it is installed.
 */
export async function connectClient(
  options: ClientOptions = {},
): Promise<Client> {
  const client = new ClientImpl(await openBus(options), options.name);
  try {
    await client.start();
  } catch (error) {
    await client.close();
    throw error;
  }
  return client;
}
