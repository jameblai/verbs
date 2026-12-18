import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { parseActionList } from "./actions.ts";
import { parseAppId, type AppId } from "./app-id.ts";
import {
  BROKER_BUS_NAME,
  BROKER_INTERFACE,
  BROKER_OBJECT_PATH,
  DBusErrorName,
  FinishedStatus,
} from "./constants.ts";
import {
  callBusDaemonFor,
  callMethod,
  MessageType,
  NameOwnerWatcher,
  openBus,
  parseBody,
  Variant,
  vardictBoolean,
  vardictString,
  type Body,
  type BodySignature,
  type Bus,
  type BusOptions,
  type DBusMessage,
  type Vardict,
  type VariantValue,
} from "./dbus.ts";
import {
  AccessDenied,
  BrokerError,
  BrokerGone,
  BusFailed,
  Cancelled,
  ClientClosed,
  Denied,
  InvalidArgs,
  InvalidReply,
  LimitsExceeded,
  NameRejected,
  NotRunning,
  PromptUnavailable,
  RequestFailed,
  type BrokerMethod,
  InvalidAppId,
  type RequestMethod,
} from "./errors.ts";
import { isJsonObject, parseJson } from "./json.ts";
import { err, ok, type Result } from "./result.ts";
import type {
  ActionDefinition,
  CallToolResult,
  ContentBlock,
  JsonObject,
} from "./types.ts";

/** Options for {@link connectClient}. */
export interface ClientOptions extends BusOptions {
  /**
   * App ID to claim with `SetName`, claimed again if the broker
   * restarts. Unsandboxed clients that do not run in a systemd unit of their
   * own, such as command-line tools, should set it. A Flatpak client may set it
   * only to its own app ID.
   */
  readonly name?: string;
}

/** A provider as listed by `ListApps`. */
export interface AppInfo {
  /** The provider's app ID. */
  readonly appId: string;
  /** Display name from the desktop file, or the app ID when there is none. */
  readonly name: string;
  /** Icon name from the desktop file, if any. */
  readonly icon: string | undefined;
  /** Whether this client is connected to the provider. */
  readonly connected: boolean;
  /** Undefined when the broker does not tell this client. */
  readonly running: boolean | undefined;
  /** Whether new or less strict actions are waiting for approval. Undefined when the broker does not tell this client. */
  readonly pending: boolean | undefined;
}

/** A provider this client is connected to, as {@link Client.requestConnection} returns it. */
export interface Connection {
  /** The provider's app ID; with {@link Client.chooseApp}, the one the user picked. */
  readonly appId: string;
}

/** Options for {@link Client.requestConnection}. */
export interface RequestConnectionOptions {
  /** Why the client wants to connect, shown as the client's claim. At most 256 characters. */
  readonly reason?: string;
  /** Activation token for the prompt window. */
  readonly activationToken?: string;
  /** Aborting sends `Cancel` and ends the request with {@link Cancelled}. */
  readonly signal?: AbortSignal;
}

/** Options for {@link Client.invoke}. */
export interface InvokeOptions {
  /** Why the client calls the action, shown in an `always` prompt as the client's claim. At most 256 characters. */
  readonly reason?: string;
  /** Activation token, passed only to the provider so it can raise a window. */
  readonly activationToken?: string;
  /** Aborting sends `Cancel` and ends the request with {@link Cancelled}. */
  readonly signal?: AbortSignal;
}

/** Options for {@link Client.chooseApp}. */
export type ChooseAppOptions = Omit<RequestConnectionOptions, "reason">;

/** Events emitted by {@link Client}. */
export interface ClientEvents {
  /** The actions this client can see from a provider changed. */
  actionsChanged: [appId: string];
  /** A connection was created or revoked. */
  connectionChanged: [appId: string, connected: boolean];
  /**
   * The broker's unique name changed; `undefined` while it is not running.
   * Requests open with the previous broker have ended with
   * {@link RequestFailed}.
   */
  brokerChanged: [owner: string | undefined];
}

/** Failures any call to the broker can end with. */
export type BrokerFailure =
  | BusFailed
  | BrokerGone
  | BrokerError
  | InvalidReply
  | ClientClosed
  | NameRejected;

/** How a request can end other than in success. */
export type RequestOutcomeError =
  Denied | NotRunning | PromptUnavailable | Cancelled | RequestFailed;

/** Errors {@link connectClient} throws. */
export type ConnectClientError =
  | InvalidAppId
  | BusFailed
  | BrokerGone
  | BrokerError
  | InvalidReply
  | NameRejected;

/**
 * Whether a value thrown by {@link connectClient} is one of its documented errors.
 *
 * @param error - The thrown value.
 * @returns `true` for a {@link ConnectClientError}.
 */
export function isConnectClientError(
  error: unknown,
): error is ConnectClientError {
  return [
    InvalidAppId,
    BusFailed,
    BrokerGone,
    BrokerError,
    InvalidReply,
    NameRejected,
  ].some((type) => error instanceof type);
}

/** Failures of {@link Client.listApps}. */
export type ListAppsError = BrokerFailure | AccessDenied;

/** Failures of {@link Client.disconnect}. */
export type DisconnectError = BrokerFailure | AccessDenied | InvalidAppId;

/** Failures of {@link Client.openSettings}. */
export type OpenSettingsError = BrokerFailure | AccessDenied;

/** Failures of {@link Client.listActions}. */
export type ListActionsError = BrokerFailure | AccessDenied | InvalidAppId;

/** Failures of {@link Client.requestConnection}. */
export type RequestConnectionError =
  | BrokerFailure
  | AccessDenied
  | InvalidAppId
  | InvalidArgs
  | LimitsExceeded
  | RequestOutcomeError;

/** Failures of {@link Client.chooseApp}. */
export type ChooseAppError =
  | BrokerFailure
  | AccessDenied
  | InvalidArgs
  | LimitsExceeded
  | RequestOutcomeError;

/** Failures of {@link Client.invoke}. */
export type InvokeError =
  | BrokerFailure
  | AccessDenied
  | InvalidAppId
  | InvalidArgs
  | LimitsExceeded
  | RequestOutcomeError;

/** A connection to the Verbs broker. */
export interface Client extends AsyncDisposable {
  /** Unique name of the broker, or `undefined` while it is not running. */
  readonly brokerOwner: string | undefined;
  /**
   * Lists installed providers.
   *
   * @returns The providers, or why the broker could not list them.
   */
  listApps(): Promise<Result<AppInfo[], ListAppsError>>;
  /**
   * Asks the user to connect this client to a provider.
   *
   * @param appId - The provider's app ID.
   * @param options - Reason, activation token and abort signal.
   * @returns The connected provider once connected.
   */
  requestConnection(
    appId: string,
    options?: RequestConnectionOptions,
  ): Promise<Result<Connection, RequestConnectionError>>;
  /**
   * Asks the user to pick a provider and connect this client to it.
   *
   * @param reason - Why the client wants to connect, shown as the client's claim. At most 256 characters.
   * @param options - Activation token and abort signal.
   * @returns The provider the user picked, once connected.
   */
  chooseApp(
    reason: string,
    options?: ChooseAppOptions,
  ): Promise<Result<Connection, ChooseAppError>>;
  /**
   * Removes this client's connection to a provider, if any.
   *
   * @param appId - The provider's app ID.
   */
  disconnect(appId: string): Promise<Result<void, DisconnectError>>;
  /**
   * Asks the broker to show its settings window, where the user sees and
   * removes connections, or to bring it forward if it is open. Clients
   * without an app ID may call it too.
   */
  openSettings(): Promise<Result<void, OpenSettingsError>>;
  /**
   * Lists the approved action definitions of a connected provider; empty
   * while it is not running.
   *
   * @param appId - The provider's app ID.
   */
  listActions(
    appId: string,
  ): Promise<Result<ActionDefinition[], ListActionsError>>;
  /**
   * Calls an action. A result with `isError: true`, from an action that ran
   * but failed, is a success.
   *
   * @param appId - The provider's app ID.
   * @param action - The action's name.
   * @param args - An object, or a JSON string sent unchanged to keep big numbers exact.
   * @param options - Reason, activation token and abort signal.
   * @returns The action's result.
   */
  invoke(
    appId: string,
    action: string,
    args?: JsonObject | string,
    options?: InvokeOptions,
  ): Promise<Result<CallToolResult, InvokeError>>;
  /** Adds a listener for one of the {@link ClientEvents}. */
  on<E extends keyof ClientEvents>(
    event: E,
    listener: (...args: ClientEvents[E]) => void,
  ): this;
  /** Removes a listener added with {@link Client.on}. */
  off<E extends keyof ClientEvents>(
    event: E,
    listener: (...args: ClientEvents[E]) => void,
  ): this;
  /** Ends open requests with {@link ClientClosed} and disconnects. */
  close(): Promise<void>;
}

const SIGNAL_RULE = `type='signal',sender='${BROKER_BUS_NAME}',path='${BROKER_OBJECT_PATH}',interface='${BROKER_INTERFACE}'`;

type CallError =
  | AccessDenied
  | InvalidArgs
  | LimitsExceeded
  | BrokerGone
  | BrokerError
  | InvalidReply
  | BusFailed;

type NameError =
  NameRejected | BrokerGone | BrokerError | InvalidReply | BusFailed;

type PendingError =
  RequestOutcomeError | InvalidReply | BusFailed | ClientClosed;

interface PendingRequest {
  readonly method: RequestMethod;
  readonly settle: (outcome: Result<Vardict, PendingError>) => void;
}

const BROKER_GONE_ERRORS: ReadonlyMap<string, BrokerGone["reason"]> = new Map([
  ["org.freedesktop.DBus.Error.ServiceUnknown", "not-running"],
  ["org.freedesktop.DBus.Error.NameHasNoOwner", "not-running"],
  ["org.freedesktop.DBus.Error.NoReply", "exited"],
]);

function brokerErrorFor(
  method: BrokerMethod,
  name: string,
  detail: string,
): CallError {
  const gone =
    BROKER_GONE_ERRORS.get(name) ??
    (name.startsWith("org.freedesktop.DBus.Error.Spawn.")
      ? "not-running"
      : undefined);
  if (gone !== undefined)
    return new BrokerGone(gone, new BrokerError(method, name, detail));
  if (method === "RequestConnection" || method === "Invoke") {
    if (name === DBusErrorName.InvalidArgs)
      return new InvalidArgs(method, detail);
    if (name === DBusErrorName.LimitsExceeded)
      return new LimitsExceeded(method, detail);
  }
  if (name === DBusErrorName.AccessDenied)
    return new AccessDenied(method, detail);
  return new BrokerError(method, name, detail);
}

function withoutRequestErrors(
  error: CallError,
): Exclude<CallError, InvalidArgs | LimitsExceeded> {
  return error._tag === "InvalidArgs" || error._tag === "LimitsExceeded"
    ? new BrokerError(error.method, DBusErrorName[error._tag], error.detail)
    : error;
}

function finishedOutcome(
  method: RequestMethod,
  status: number,
  results: Vardict,
): Result<Vardict, RequestOutcomeError | InvalidReply> {
  if (status === FinishedStatus.Success) return ok(results);
  if (status === FinishedStatus.Denied) return err(new Denied(method));
  if (status !== FinishedStatus.Other)
    return err(new InvalidReply(method, `unknown Finished status ${status}`));
  const reason = vardictString(results, "reason") ?? "failed";
  const detail = vardictString(results, "error_message");
  switch (reason) {
    case "not_running":
      return err(new NotRunning(method, detail));
    case "prompt_unavailable":
      return err(new PromptUnavailable(method, detail));
    case "cancelled":
      return err(new Cancelled(method, detail));
    default:
      return err(new RequestFailed(method, reason, detail));
  }
}

const invalidResult = (detail: string) =>
  err(new InvalidReply("Invoke", detail));

function parseCallToolResult(
  text: string | undefined,
): Result<CallToolResult, InvalidReply> {
  if (text === undefined) return invalidResult("Finished has no result");
  const value = parseJson(text);
  if (!isJsonObject(value))
    return invalidResult("the result is not a JSON object");
  const { content, structuredContent, isError } = value;
  if (!Array.isArray(content))
    return invalidResult("the result's content is not an array");
  const blocks: ContentBlock[] = [];
  for (const block of content) {
    if (!isJsonObject(block))
      return invalidResult("a content block is not an object");
    const { type } = block;
    if (typeof type !== "string")
      return invalidResult("a content block has no string type");
    blocks.push({ ...block, type });
  }
  if (structuredContent !== undefined && !isJsonObject(structuredContent))
    return invalidResult("the result's structuredContent is not an object");
  if (isError !== undefined && typeof isError !== "boolean")
    return invalidResult("the result's isError is not a boolean");
  return ok({
    ...value,
    content: blocks,
    ...(structuredContent !== undefined && { structuredContent }),
    ...(isError !== undefined && { isError }),
  });
}

class ClientImpl implements Client {
  readonly #bus: Bus;
  readonly #name: string | undefined;
  readonly #broker: NameOwnerWatcher;
  readonly #events = new EventEmitter();
  readonly #pending = new Map<string, PendingRequest>();
  #nameAcceptedBy: string | undefined;
  #nameInFlight: Promise<Result<void, NameError>> | undefined;
  #started = false;
  #closed = false;
  #busFailure: BusFailed | undefined;

  constructor(bus: Bus, name: string | undefined) {
    this.#bus = bus;
    this.#name = name;
    this.#events.setMaxListeners(0);
    bus.on("error", (error: unknown) => {
      const failure = (this.#busFailure ??= new BusFailed(
        "the connection",
        error,
      ));
      this.#failAll(() => failure);
    });
    this.#broker = new NameOwnerWatcher(bus, BROKER_BUS_NAME, (owner, old) => {
      if (old !== undefined)
        this.#failAll(
          (method) =>
            new RequestFailed(method, "failed", "the broker left the bus"),
        );
      this.#emit("brokerChanged", owner);
      if (owner !== undefined && this.#started) void this.#greetBroker();
    });
  }

  get brokerOwner(): string | undefined {
    return this.#broker.owner;
  }

  on<E extends keyof ClientEvents>(
    event: E,
    listener: (...args: ClientEvents[E]) => void,
  ): this {
    this.#events.on(event, listener);
    return this;
  }

  off<E extends keyof ClientEvents>(
    event: E,
    listener: (...args: ClientEvents[E]) => void,
  ): this {
    this.#events.off(event, listener);
    return this;
  }

  #emit<E extends keyof ClientEvents>(event: E, ...args: ClientEvents[E]) {
    this.#events.emit(event, ...args);
  }

  readonly #onMessage = (msg: DBusMessage): void => {
    const owner = this.#broker.owner;
    if (
      msg.type !== MessageType.SIGNAL ||
      owner === undefined ||
      msg.sender !== owner ||
      msg.path !== BROKER_OBJECT_PATH ||
      msg.interface !== BROKER_INTERFACE
    )
      return;
    if (msg.member === "Finished") {
      const body = parseBody(msg, "sua{sv}");
      if (!body) return;
      const [requestId, status, results] = body;
      const pending = this.#pending.get(requestId);
      if (!pending) return;
      this.#pending.delete(requestId);
      pending.settle(finishedOutcome(pending.method, status, results));
    } else if (msg.member === "ActionsChanged") {
      const body = parseBody(msg, "s");
      if (body) this.#emit("actionsChanged", body[0]);
    } else if (msg.member === "ConnectionChanged") {
      const body = parseBody(msg, "sb");
      if (body) this.#emit("connectionChanged", body[0], body[1]);
    }
  };

  async start(): Promise<Result<void, ConnectClientError>> {
    this.#bus.on("message", this.#onMessage);
    const added = await callBusDaemonFor(
      this.#bus,
      "AddMatch",
      "s",
      [SIGNAL_RULE],
      "",
    );
    if (!added.success) return added;
    const watching = await this.#broker.start();
    if (!watching.success) return watching;
    this.#started = true;
    const named = await this.#ensureName();
    if (!named.success) return named;
    await this.#greetBroker();
    return ok();
  }

  async #greetBroker(): Promise<void> {
    await this.#call("ListApps", "a{sv}", [{}], "a(sa{sv})");
  }

  #failAll(errorFor: (method: RequestMethod) => PendingError): void {
    const pending = [...this.#pending.values()];
    this.#pending.clear();
    for (const { method, settle } of pending) settle(err(errorFor(method)));
  }

  #ensureName(): Promise<Result<void, NameError>> {
    const name = this.#name;
    if (
      name === undefined ||
      (this.#nameAcceptedBy !== undefined &&
        this.#nameAcceptedBy === this.#broker.owner)
    )
      return Promise.resolve(ok());
    this.#nameInFlight ??= this.#callBroker("SetName", "s", [name], "")
      .then((reply): Result<void, NameError> => {
        if (reply.success) {
          this.#nameAcceptedBy = reply.data.sender;
          return ok();
        }
        const error = withoutRequestErrors(reply.error);
        if (error._tag === "AccessDenied")
          return err(
            new NameRejected(name, DBusErrorName.AccessDenied, error.detail),
          );
        if (
          error._tag === "BrokerError" &&
          error.dbusName === DBusErrorName.InvalidArgs
        )
          return err(new NameRejected(name, error.dbusName, error.detail));
        return err(error);
      })
      .finally(() => {
        this.#nameInFlight = undefined;
      });
    return this.#nameInFlight;
  }

  async #callBroker<S extends BodySignature>(
    method: BrokerMethod,
    signature: string,
    body: readonly unknown[],
    replySignature: S,
  ): Promise<
    Result<{ readonly sender: string; readonly body: Body<S> }, CallError>
  > {
    if (this.#busFailure) return err(this.#busFailure);
    const outcome = await callMethod(this.#bus, {
      destination: BROKER_BUS_NAME,
      path: BROKER_OBJECT_PATH,
      interface: BROKER_INTERFACE,
      member: method,
      signature,
      body,
    });
    switch (outcome._tag) {
      case "bus-failed":
        return err(new BusFailed(method, outcome.cause));
      case "error":
        return err(brokerErrorFor(method, outcome.name, outcome.text));
      case "reply": {
        const parsed = parseBody(outcome.message, replySignature);
        return parsed
          ? ok({ sender: outcome.message.sender, body: parsed })
          : err(
              new InvalidReply(
                method,
                `expected signature "${replySignature}", got "${outcome.message.signature ?? ""}"`,
              ),
            );
      }
    }
  }

  async #call<S extends BodySignature>(
    method: BrokerMethod,
    signature: string,
    body: readonly unknown[],
    replySignature: S,
  ): Promise<Result<Body<S>, BrokerFailure | AccessDenied>> {
    if (this.#closed) return err(new ClientClosed());
    const named = await this.#ensureName();
    if (!named.success) return named;
    const reply = await this.#callBroker(
      method,
      signature,
      body,
      replySignature,
    );
    return reply.success
      ? ok(reply.data.body)
      : err(withoutRequestErrors(reply.error));
  }

  async listApps(): Promise<Result<AppInfo[], ListAppsError>> {
    const reply = await this.#call("ListApps", "a{sv}", [{}], "a(sa{sv})");
    if (!reply.success) return reply;
    const [apps] = reply.data;
    return ok(
      apps.map(([appId, details]) => ({
        appId,
        name: vardictString(details, "name") ?? appId,
        icon: vardictString(details, "icon"),
        connected: vardictBoolean(details, "connected") ?? false,
        running: vardictBoolean(details, "running"),
        pending: vardictBoolean(details, "pending"),
      })),
    );
  }

  async #request(
    method: RequestMethod,
    signature: string,
    makeBody: (requestId: string) => readonly unknown[],
    options: InvokeOptions,
  ): Promise<
    Result<Vardict, CallError | NameError | PendingError | ClientClosed>
  > {
    const { signal } = options;
    if (this.#closed) return err(new ClientClosed());
    const named = await this.#ensureName();
    if (!named.success) return named;
    if (signal?.aborted) return err(new Cancelled(method, undefined));
    const requestId = randomBytes(16).toString("hex");
    const requestOptions: Record<string, VariantValue> = {};
    if (options.reason !== undefined)
      requestOptions["reason"] = new Variant("s", options.reason);
    if (options.activationToken !== undefined)
      requestOptions["activation_token"] = new Variant(
        "s",
        options.activationToken,
      );
    const finished = new Promise<Result<Vardict, PendingError>>((settle) =>
      this.#pending.set(requestId, { method, settle }),
    );
    const onAbort = (): void => {
      const pending = this.#pending.get(requestId);
      if (!pending) return;
      this.#pending.delete(requestId);
      pending.settle(err(new Cancelled(method, undefined)));
      void this.#callBroker("Cancel", "s", [requestId], "");
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const sent = await this.#callBroker(
        method,
        signature,
        [...makeBody(requestId), requestOptions],
        "",
      );
      if (!sent.success) {
        this.#pending.delete(requestId);
        return sent;
      }
      return await finished;
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  }

  async #connect(
    appId: AppId | "",
    options: RequestConnectionOptions,
  ): Promise<Result<Connection, ChooseAppError>> {
    const results = await this.#request(
      "RequestConnection",
      "ssa{sv}",
      (id) => [id, appId],
      options,
    );
    if (!results.success) return results;
    const connected = vardictString(results.data, "app_id");
    return connected === undefined
      ? err(new InvalidReply("RequestConnection", "Finished has no app_id"))
      : ok({ appId: connected });
  }

  async requestConnection(
    appId: string,
    options: RequestConnectionOptions = {},
  ): Promise<Result<Connection, RequestConnectionError>> {
    const parsed = parseAppId(appId);
    if (!parsed.success) return parsed;
    return this.#connect(parsed.data, options);
  }

  chooseApp(
    reason: string,
    options: ChooseAppOptions = {},
  ): Promise<Result<Connection, ChooseAppError>> {
    return this.#connect("", { ...options, reason });
  }

  async disconnect(appId: string): Promise<Result<void, DisconnectError>> {
    const parsed = parseAppId(appId);
    if (!parsed.success) return parsed;
    const reply = await this.#call("Disconnect", "s", [parsed.data], "");
    return reply.success ? ok() : reply;
  }

  async openSettings(): Promise<Result<void, OpenSettingsError>> {
    const reply = await this.#call("OpenSettings", "", [], "");
    return reply.success ? ok() : reply;
  }

  async listActions(
    appId: string,
  ): Promise<Result<ActionDefinition[], ListActionsError>> {
    const parsed = parseAppId(appId);
    if (!parsed.success) return parsed;
    const reply = await this.#call(
      "ListActions",
      "sa{sv}",
      [parsed.data, {}],
      "s",
    );
    if (!reply.success) return reply;
    return parseActionList(reply.data[0]);
  }

  async invoke(
    appId: string,
    action: string,
    args: JsonObject | string = {},
    options: InvokeOptions = {},
  ): Promise<Result<CallToolResult, InvokeError>> {
    const parsed = parseAppId(appId);
    if (!parsed.success) return parsed;
    const argumentsJson =
      typeof args === "string" ? args : JSON.stringify(args);
    const results = await this.#request(
      "Invoke",
      "ssssa{sv}",
      (id) => [id, parsed.data, action, argumentsJson],
      options,
    );
    if (!results.success) return results;
    return parseCallToolResult(vardictString(results.data, "result"));
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#failAll(() => new ClientClosed());
    this.#bus.disconnect();
  }

  [Symbol.asyncDispose](): Promise<void> {
    return this.close();
  }
}

/**
 * Connects to the broker, subscribing to its signals before anything else,
 * then calls `SetName` if a name is given, then `ListApps`, whose result it
 * ignores, so that the broker sends this connection `ActionsChanged` and
 * `ConnectionChanged`. It does both again whenever a new broker appears. The
 * broker need not be running; method calls start it by D-Bus activation
 * where it is installed.
 *
 * Close it with {@link Client.close}, or declare it with `await using` to
 * close it at the end of the scope.
 *
 * @param options - The bus address and the name to claim.
 * @returns The connected client.
 * @throws {InvalidAppId} When the name is not a valid app ID.
 * @throws {BusFailed} When the session bus cannot be reached.
 * @throws {BrokerGone} When `SetName` finds no broker.
 * @throws {BrokerError} When the broker fails `SetName` with another error.
 * @throws {InvalidReply} When the broker's reply to `SetName` is malformed.
 * @throws {NameRejected} When the broker refuses the name.
 */
export async function connectClient(
  options: ClientOptions = {},
): Promise<Client> {
  const { name } = options;
  if (name !== undefined) {
    const parsed = parseAppId(name);
    if (!parsed.success) throw parsed.error;
  }
  const bus = await openBus(options);
  if (!bus.success) throw bus.error;
  const client = new ClientImpl(bus.data, name);
  const started = await client.start();
  if (!started.success) {
    await client.close();
    throw started.error;
  }
  return client;
}
