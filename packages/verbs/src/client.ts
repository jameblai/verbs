/**
 * Client side: call nz.blair.Verbs1 on the broker (Sections 6 and 9).
 */
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { BROKER_BUS_NAME, BROKER_INTERFACE, BROKER_OBJECT_PATH, FinishedStatus } from "./constants.ts";
import {
  addMatch,
  callMethod,
  DBusError,
  isSignal,
  NameOwnerWatcher,
  openBus,
  removeMatch,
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
   * App ID to claim with `SetName` (Section 3). Unsandboxed clients that do
   * not run in a systemd unit of their own, such as command-line tools,
   * should set it. Sandboxed clients must not. It is claimed again
   * automatically if the broker restarts.
   */
  name?: string;
}

/** A provider as listed by `ListApps` (Section 6.4). */
export interface AppInfo {
  appId: string;
  /** Display name from the desktop file. */
  name: string;
  /** Icon name from the desktop file, if any. */
  icon: string | undefined;
  /** Whether this client is connected to the provider. */
  connected: boolean;
  /** Whether the provider is running. Undefined when the broker does not tell this client. */
  running: boolean | undefined;
  /** Whether new or less strict actions are waiting for approval. Undefined when not told. */
  pending: boolean | undefined;
  /** Every key the broker sent, unwrapped, including ones this library does not know. */
  details: Record<string, unknown>;
}

/** Options for {@link Client.requestConnection}. */
export interface RequestConnectionOptions {
  /** Why the client wants to connect, shown as the client's claim. At most 256 characters. */
  reason?: string;
  /** Activation token for the prompt window. */
  activationToken?: string;
  /** Aborting cancels the request with `Cancel` and rejects with reason `cancelled`. */
  signal?: AbortSignal;
}

/** Options for {@link Client.invoke}. */
export interface InvokeOptions {
  /** Why the client calls the action, shown in an `always` prompt as the client's claim. At most 256 characters. */
  reason?: string;
  /** Activation token, passed only to the provider so it can raise a window. */
  activationToken?: string;
  /** Aborting cancels the request with `Cancel` and rejects with reason `cancelled`. */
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
export interface Client {
  /** The bus connection in use. */
  readonly bus: Bus;
  /** Unique name of the broker, or `""` while it is not running. */
  readonly brokerOwner: string;
  /** Lists installed providers. */
  listApps(): Promise<AppInfo[]>;
  /**
   * Asks the user to connect this client to a provider, or, with an empty
   * app ID, to pick a running provider. Resolves with the provider's app ID.
   */
  requestConnection(appId: string, options?: RequestConnectionOptions): Promise<string>;
  /** Removes this client's connection to a provider, if any. */
  disconnect(appId: string): Promise<void>;
  /** The approved action definitions of a connected provider; empty while it is not running. */
  listActions(appId: string): Promise<ActionDefinition[]>;
  /**
   * Calls an action and resolves with its result once the broker sends
   * `Finished`. `args` is an object, or a JSON string sent unchanged (to keep
   * big numbers exact). A result may have `isError: true`. Rejects with
   * {@link VerbsDBusError} if the broker refuses the call and
   * {@link VerbsRequestError} if the request ends without success.
   */
  invoke(appId: string, action: string, args?: JsonObject | string, options?: InvokeOptions): Promise<CallToolResult>;
  on<E extends keyof ClientEvents>(event: E, listener: (...args: ClientEvents[E]) => void): this;
  off<E extends keyof ClientEvents>(event: E, listener: (...args: ClientEvents[E]) => void): this;
  /** Fails open requests and closes the bus if this client opened it. */
  close(): Promise<void>;
}

interface PendingRequest {
  resolve(results: Record<string, VariantValue>): void;
  reject(error: Error): void;
}

const SIGNAL_RULE = `type='signal',sender='${BROKER_BUS_NAME}',path='${BROKER_OBJECT_PATH}',interface='${BROKER_INTERFACE}'`;

/** A request ID nobody else can guess (Section 9.1). */
function newRequestId(): string {
  return randomBytes(16).toString("hex");
}

function toVerbsError(error: unknown): Error {
  if (error instanceof DBusError) return new VerbsDBusError(error.type, error.text);
  return error instanceof Error ? error : new Error(String(error));
}

function unwrap(dict: Record<string, VariantValue> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, variant] of Object.entries(dict ?? {})) out[key] = variant?.value;
  return out;
}

function stringOption(options: Record<string, VariantValue>, key: string, value: string | undefined): void {
  if (value !== undefined) options[key] = new Variant("s", value);
}

class ClientImpl extends EventEmitter implements Client {
  readonly bus: Bus;
  readonly #ownsBus: boolean;
  readonly #name: string | undefined;
  readonly #broker: NameOwnerWatcher;
  readonly #pending = new Map<string, PendingRequest>();
  /** Broker unique name that accepted our SetName. */
  #nameAcceptedBy = "";
  #nameInFlight: Promise<void> | undefined;
  #closed = false;

  constructor(bus: Bus, ownsBus: boolean, name: string | undefined) {
    super();
    this.bus = bus;
    this.#ownsBus = ownsBus;
    this.#name = name;
    this.#broker = new NameOwnerWatcher(bus, BROKER_BUS_NAME, (owner, old) => this.#onBrokerChanged(owner, old));
  }

  get brokerOwner(): string {
    return this.#broker.owner;
  }

  readonly #onMessage = (msg: DBusMessage): void => {
    // Section 9.1: only signals from the current unique owner of the broker name count.
    if (
      !isSignal(msg) ||
      this.#broker.owner === "" ||
      msg.sender !== this.#broker.owner ||
      msg.path !== BROKER_OBJECT_PATH ||
      msg.interface !== BROKER_INTERFACE
    ) {
      return;
    }
    const body = msg.body;
    if (msg.member === "Finished" && msg.signature === "sua{sv}") {
      const pending = this.#pending.get(body[0] as string);
      if (!pending) return;
      this.#pending.delete(body[0] as string);
      const status = body[1] as number;
      const results = (body[2] ?? {}) as Record<string, VariantValue>;
      if (status === FinishedStatus.Success) {
        pending.resolve(results);
      } else {
        const reason = results["reason"]?.value;
        const message = results["error_message"]?.value;
        pending.reject(
          new VerbsRequestError(status, typeof reason === "string" ? reason : undefined, typeof message === "string" ? message : undefined),
        );
      }
    } else if (msg.member === "ActionsChanged" && msg.signature === "s") {
      this.emit("actionsChanged", body[0]);
    } else if (msg.member === "ConnectionChanged" && msg.signature === "sb") {
      this.emit("connectionChanged", body[0], body[1]);
    }
  };

  async start(): Promise<void> {
    // Subscribe before any request (Section 9.1).
    this.bus.on("message", this.#onMessage);
    await addMatch(this.bus, SIGNAL_RULE);
    await this.#broker.start();
    await this.#ensureName();
  }

  #onBrokerChanged(owner: string, old: string): void {
    // Section 3: open requests end with reason `failed` when the broker
    // changes. Requests sent while no broker ran are held by the next owner.
    if (old !== "") this.#failAll(() => new VerbsRequestError(FinishedStatus.Other, "failed", "the broker restarted or exited"));
    this.emit("brokerChanged", owner);
  }

  #failAll(makeError: () => Error): void {
    const pending = [...this.#pending.values()];
    this.#pending.clear();
    for (const p of pending) p.reject(makeError());
  }

  /** Calls SetName if a name is configured and the current broker has not accepted it yet. */
  #ensureName(): Promise<void> {
    if (this.#name === undefined) return Promise.resolve();
    if (this.#nameAcceptedBy !== "" && this.#nameAcceptedBy === this.#broker.owner) return Promise.resolve();
    this.#nameInFlight ??= (async () => {
      try {
        const reply = await callMethod(this.bus, {
          destination: BROKER_BUS_NAME,
          path: BROKER_OBJECT_PATH,
          interface: BROKER_INTERFACE,
          member: "SetName",
          signature: "s",
          body: [this.#name],
        });
        this.#nameAcceptedBy = reply.sender;
      } catch (error) {
        throw toVerbsError(error);
      } finally {
        this.#nameInFlight = undefined;
      }
    })();
    return this.#nameInFlight;
  }

  async #call(member: string, signature: string, body: unknown[], replySignature = ""): Promise<DBusMessage> {
    if (this.#closed) throw new Error("client is closed");
    await this.#ensureName();
    let reply: DBusMessage;
    try {
      reply = await callMethod(this.bus, {
        destination: BROKER_BUS_NAME,
        path: BROKER_OBJECT_PATH,
        interface: BROKER_INTERFACE,
        member,
        signature,
        body,
      });
    } catch (error) {
      throw toVerbsError(error);
    }
    if ((reply.signature ?? "") !== replySignature) {
      throw new TypeError(`broker replied to ${member} with signature "${reply.signature ?? ""}", expected "${replySignature}"`);
    }
    return reply;
  }

  async listApps(): Promise<AppInfo[]> {
    const reply = await this.#call("ListApps", "a{sv}", [{}], "a(sa{sv})");
    const apps = reply.body[0] as [string, Record<string, VariantValue>][];
    return apps.map(([appId, dict]) => {
      const details = unwrap(dict);
      const bool = (key: string): boolean | undefined => (typeof details[key] === "boolean" ? (details[key] as boolean) : undefined);
      return {
        appId,
        name: typeof details["name"] === "string" ? details["name"] : appId,
        icon: typeof details["icon"] === "string" ? details["icon"] : undefined,
        connected: bool("connected") ?? false,
        running: bool("running"),
        pending: bool("pending"),
        details,
      };
    });
  }

  /**
   * Opens a request: registers for its `Finished` before calling, cancels
   * on abort, and resolves with the `Finished` results.
   */
  async #request(
    member: string,
    signature: string,
    makeBody: (requestId: string) => unknown[],
    signal: AbortSignal | undefined,
  ): Promise<Record<string, VariantValue>> {
    if (this.#closed) throw new Error("client is closed");
    if (signal?.aborted) throw new VerbsRequestError(FinishedStatus.Other, "cancelled", "aborted by the client");
    await this.#ensureName();
    const requestId = newRequestId();
    let onAbort: (() => void) | undefined;
    const finished = new Promise<Record<string, VariantValue>>((resolve, reject) => {
      this.#pending.set(requestId, { resolve, reject });
      if (signal) {
        onAbort = () => {
          if (!this.#pending.delete(requestId)) return;
          reject(new VerbsRequestError(FinishedStatus.Other, "cancelled", "aborted by the client"));
          this.#call("Cancel", "s", [requestId]).catch(() => undefined);
        };
        signal.addEventListener("abort", onAbort, { once: true });
      }
    });
    try {
      await this.#call(member, signature, makeBody(requestId));
    } catch (error) {
      this.#pending.delete(requestId);
      if (onAbort) signal?.removeEventListener("abort", onAbort);
      finished.catch(() => undefined);
      throw error;
    }
    try {
      return await finished;
    } finally {
      if (onAbort) signal?.removeEventListener("abort", onAbort);
    }
  }

  async requestConnection(appId: string, options: RequestConnectionOptions = {}): Promise<string> {
    const opts: Record<string, VariantValue> = {};
    stringOption(opts, "reason", options.reason);
    stringOption(opts, "activation_token", options.activationToken);
    const results = await this.#request("RequestConnection", "ssa{sv}", (id) => [id, appId, opts], options.signal);
    const connected = results["app_id"]?.value;
    return typeof connected === "string" ? connected : appId;
  }

  async disconnect(appId: string): Promise<void> {
    await this.#call("Disconnect", "s", [appId]);
  }

  async listActions(appId: string): Promise<ActionDefinition[]> {
    const reply = await this.#call("ListActions", "sa{sv}", [appId, {}], "s");
    const parsed: unknown = JSON.parse(reply.body[0] as string);
    if (!Array.isArray(parsed)) throw new TypeError("broker returned an action list that is not a JSON array");
    return parsed as ActionDefinition[];
  }

  async invoke(appId: string, action: string, args: JsonObject | string = {}, options: InvokeOptions = {}): Promise<CallToolResult> {
    const argumentsJson = typeof args === "string" ? args : JSON.stringify(args);
    const opts: Record<string, VariantValue> = {};
    stringOption(opts, "reason", options.reason);
    stringOption(opts, "activation_token", options.activationToken);
    const results = await this.#request(
      "Invoke",
      "ssssa{sv}",
      (id) => [id, appId, action, argumentsJson, opts],
      options.signal,
    );
    const json = results["result"]?.value;
    let result: unknown;
    try {
      result = typeof json === "string" ? JSON.parse(json) : undefined;
    } catch {
      result = undefined;
    }
    if (typeof result !== "object" || result === null || Array.isArray(result)) {
      throw new VerbsRequestError(FinishedStatus.Other, "failed", "the broker sent no valid result");
    }
    return result as CallToolResult;
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#failAll(() => new VerbsRequestError(FinishedStatus.Other, "failed", "the client was closed"));
    this.bus.removeListener("message", this.#onMessage);
    await removeMatch(this.bus, SIGNAL_RULE);
    await this.#broker.stop().catch(() => undefined);
    if (this.#ownsBus) this.bus.disconnect();
  }
}

/**
 * Connects to the broker. Subscribes to the broker's signals and starts
 * following its owner before anything else, then calls `SetName` if a name
 * is given. Does not require the broker to be running; method calls start
 * it by D-Bus activation where it is installed.
 */
export async function connectClient(options: ClientOptions = {}): Promise<Client> {
  const { bus, owned } = await openBus(options);
  const client = new ClientImpl(bus, owned, options.name);
  try {
    await client.start();
  } catch (error) {
    await client.close().catch(() => undefined);
    throw error;
  }
  return client;
}
