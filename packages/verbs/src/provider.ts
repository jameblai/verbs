import {
  appIdToObjectPath,
  isPlainObject,
  isValidActionName,
} from "./actions.ts";
import {
  BROKER_BUS_NAME,
  BROKER_INTERFACE,
  BROKER_OBJECT_PATH,
  DBusErrorName,
  INTERFACE_VERSION,
  Limits,
  PROVIDER_INTERFACE,
} from "./constants.ts";
import {
  callBusDaemon,
  callMethod,
  MessageType,
  NameOwnerWatcher,
  openBus,
  replyError,
  replyReturn,
  Variant,
  type BusOptions,
  type DBusMessage,
  type VariantValue,
} from "./dbus.ts";
import type { Action } from "./define-action.ts";
import { INTROSPECTION_XML } from "./introspection.ts";
import { utf8Length } from "./json.ts";

/** Actions keyed by action name. */
export type Actions = Record<string, Action>;

/** Options for {@link createProvider}. */
export interface ProviderOptions extends BusOptions {
  /**
   * The application's app ID, which the provider owns as a bus name and
   * which must match its desktop file (see {@link desktopEntry}). An
   * application whose toolkit already owns the app ID on another connection,
   * such as a GApplication, cannot use this library.
   */
  appId: string;
  actions: Actions;
  /**
   * Called with errors thrown by handlers and results that could not be sent,
   * with the action's name, and with errors on the bus connection, without one.
   */
  onError?: (error: unknown, action?: string) => void;
}

/** A running provider. */
export interface Provider extends AsyncDisposable {
  readonly appId: string;
  /** Where the provider interface is exported: the app ID's `org.freedesktop.Application` path. */
  readonly objectPath: string;
  /**
   * Replaces every action, for example when a feature is turned on, and
   * tells the broker. Throws, keeping the old actions, if a name is invalid
   * or the list is over 4 MiB of JSON.
   */
  setActions(actions: Actions): Promise<void>;
  /** Releases the app ID and disconnects. */
  close(): Promise<void>;
}

const NAME_FLAG_DO_NOT_QUEUE = 4;
const REQUEST_NAME_PRIMARY_OWNER = 1;

function load(newActions: Actions): {
  actions: Map<string, Action>;
  json: string;
} {
  const actions = new Map(Object.entries(newActions));
  const bad = [...actions.keys()].filter((name) => !isValidActionName(name));
  if (bad.length > 0)
    throw new TypeError(
      `invalid action names: ${bad.map((name) => JSON.stringify(name)).join(", ")}`,
    );
  const json = JSON.stringify(
    [...actions].map(([name, action]) => ({ name, ...action.definition })),
  );
  if (utf8Length(json) > Limits.actionListBytes)
    throw new TypeError(
      `the action list is over ${Limits.actionListBytes} bytes of JSON`,
    );
  return { actions, json };
}
/**
 * Starts a provider: connects to the session bus, exports
 * `nz.blair.VerbsProvider1` and then takes the app ID as a bus name, so the
 * broker sees the provider only once it can answer.
 */
export async function createProvider(
  options: ProviderOptions,
): Promise<Provider> {
  const { appId, onError } = options;
  const objectPath = appIdToObjectPath(appId);

  let current = load(options.actions);
  let lifetime = new AbortController();
  let closed = false;
  const bus = await openBus(options);
  const broker = new NameOwnerWatcher(bus, BROKER_BUS_NAME, (_owner, old) => {
    if (old === "") return;
    lifetime.abort();
    lifetime = new AbortController();
  });

  const reportError = (error: unknown, action?: string): void => {
    try {
      onError?.(error, action);
    } catch {}
  };

  async function invoke(msg: DBusMessage): Promise<void> {
    const [, name, rawArguments, context] = msg.body as [
      string,
      string,
      string,
      Record<string, VariantValue>,
    ];
    const action = current.actions.get(name);
    if (!action)
      return replyError(
        bus,
        msg,
        DBusErrorName.InvalidArgs,
        `unknown action ${JSON.stringify(name)}`,
      );
    let args: unknown;
    try {
      args = JSON.parse(rawArguments);
    } catch {}
    if (!isPlainObject(args))
      return replyError(
        bus,
        msg,
        DBusErrorName.InvalidArgs,
        "arguments must be a JSON object",
      );
    const callerAppId = context["caller_app_id"]?.value;
    const activationToken = context["activation_token"]?.value;
    try {
      const result = JSON.stringify(
        await action.run(args, {
          callerAppId: typeof callerAppId === "string" ? callerAppId : "",
          activationToken:
            typeof activationToken === "string" ? activationToken : undefined,
          rawArguments,
          signal: lifetime.signal,
        }),
      );
      if (utf8Length(result) > Limits.resultBytes)
        throw new RangeError(
          `the result is over ${Limits.resultBytes} bytes of JSON`,
        );
      replyReturn(bus, msg, "s", [result]);
    } catch (error) {
      reportError(error, name);
      replyError(bus, msg, DBusErrorName.Failed, "the action failed");
    }
  }

  const handler = (msg: DBusMessage): boolean => {
    if (
      closed ||
      msg.type !== MessageType.METHOD_CALL ||
      msg.path !== objectPath
    )
      return false;
    const { interface: iface, member, body } = msg;
    const signature = msg.signature ?? "";

    if (
      iface === PROVIDER_INTERFACE ||
      (!iface && (member === "ListActions" || member === "Invoke"))
    ) {
      if (broker.owner === "" || msg.sender !== broker.owner) {
        replyError(
          bus,
          msg,
          DBusErrorName.AccessDenied,
          `only the owner of ${BROKER_BUS_NAME} may call ${PROVIDER_INTERFACE}`,
        );
      } else if (member === "ListActions" && signature === "a{sv}") {
        replyReturn(bus, msg, "s", [current.json]);
      } else if (member === "Invoke" && signature === "sssa{sv}") {
        invoke(msg).catch((error: unknown) =>
          reportError(error, String(msg.body[1])),
        );
      } else {
        replyError(
          bus,
          msg,
          DBusErrorName.UnknownMethod,
          `no method ${member} with signature "${signature}"`,
        );
      }
    } else if (
      iface === "org.freedesktop.DBus.Introspectable" &&
      member === "Introspect" &&
      signature === ""
    ) {
      replyReturn(bus, msg, "s", [INTROSPECTION_XML]);
    } else if (
      iface === "org.freedesktop.DBus.Properties" &&
      body[0] === PROVIDER_INTERFACE
    ) {
      const call = `${member}(${signature})`;
      if (call === "GetAll(s)")
        replyReturn(bus, msg, "a{sv}", [
          { version: new Variant("u", INTERFACE_VERSION) },
        ]);
      else if (call !== "Get(ss)" && call !== "Set(ssv)") return false;
      else if (body[1] !== "version")
        replyError(
          bus,
          msg,
          DBusErrorName.UnknownProperty,
          `no property ${String(body[1])}`,
        );
      else if (member === "Get")
        replyReturn(bus, msg, "v", [new Variant("u", INTERFACE_VERSION)]);
      else
        replyError(
          bus,
          msg,
          DBusErrorName.PropertyReadOnly,
          "version is read-only",
        );
    } else {
      return false;
    }
    return true;
  };

  async function close(): Promise<void> {
    if (closed) return;
    closed = true;
    lifetime.abort();
    bus.removeMethodHandler(handler);
    await callBusDaemon(bus, "ReleaseName", "s", [appId]).catch(
      () => undefined,
    );
    bus.disconnect();
  }

  bus.on("error", (error: unknown) => reportError(error));
  bus.addMethodHandler(handler);
  try {
    await broker.start();
    const [code] = (
      await callBusDaemon(bus, "RequestName", "su", [
        appId,
        NAME_FLAG_DO_NOT_QUEUE,
      ])
    ).body;
    if (code !== REQUEST_NAME_PRIMARY_OWNER)
      throw new Error(
        `cannot own ${appId}: the name is owned by another connection`,
      );
  } catch (error) {
    await close();
    throw error;
  }

  return {
    appId,
    objectPath,
    async setActions(actions) {
      current = load(actions);
      if (closed || broker.owner === "") return;
      await callMethod(bus, {
        destination: broker.owner,
        path: BROKER_OBJECT_PATH,
        interface: BROKER_INTERFACE,
        member: "NotifyActionsChanged",
      }).catch(() => undefined);
    },
    close,
    [Symbol.asyncDispose]: close,
  };
}
