import { appIdToObjectPath, isValidActionName, parseAppId } from "./actions.ts";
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
  callBusDaemonFor,
  callMethod,
  MessageType,
  NameOwnerWatcher,
  openBus,
  parseBody,
  replyError,
  replyReturn,
  Variant,
  vardictString,
  type Body,
  type BusOptions,
  type DBusMessage,
} from "./dbus.ts";
import type { Action } from "./define-action.ts";
import {
  ActionListTooLarge,
  InvalidActionNames,
  NameTaken,
  ResultTooLarge,
  type BusFailed,
  type InvalidAppId,
} from "./errors.ts";
import { INTROSPECTION_XML } from "./introspection.ts";
import { isJsonObject, parseJson, utf8Length } from "./json.ts";
import { err, ok, type Result } from "./result.ts";

/** Actions keyed by action name. */
export type Actions = Readonly<Record<string, Action>>;

/** Options for {@link createProvider}. */
export interface ProviderOptions extends BusOptions {
  /**
   * The application's app ID, which the provider owns as a bus name and
   * which must match its desktop file (see {@link desktopEntry}). An
   * application whose toolkit already owns the app ID on another connection,
   * such as a GApplication, cannot use this library.
   */
  readonly appId: string;
  /** The actions to offer. */
  readonly actions: Actions;
  /**
   * Called with errors thrown by handlers, which are defects, and with
   * results that could not be sent, such as a {@link ResultTooLarge}, with the
   * action's name; and with errors on the bus connection, without one.
   */
  readonly onError?: (error: unknown, action?: string) => void;
}

/** Failures of {@link Provider.setActions}. */
export type SetActionsError = InvalidActionNames | ActionListTooLarge;

/** Failures of {@link createProvider}. */
export type CreateProviderError =
  | InvalidAppId
  | InvalidActionNames
  | ActionListTooLarge
  | NameTaken
  | BusFailed;

/** A running provider. */
export interface Provider extends AsyncDisposable {
  /** The app ID the provider owns. */
  readonly appId: string;
  /** Where the provider interface is exported: the app ID's `org.freedesktop.Application` path. */
  readonly objectPath: string;
  /**
   * Replaces every action, for example when a feature is turned on, and
   * tells the broker. On failure the old actions stay.
   *
   * @param actions - The new actions.
   */
  setActions(actions: Actions): Promise<Result<void, SetActionsError>>;
  /** Releases the app ID and disconnects. */
  close(): Promise<void>;
}

const NAME_FLAG_DO_NOT_QUEUE = 4;
const REQUEST_NAME_PRIMARY_OWNER = 1;

interface LoadedActions {
  readonly actions: ReadonlyMap<string, Action>;
  readonly json: string;
}

function loadActions(
  newActions: Actions,
): Result<LoadedActions, SetActionsError> {
  const actions = new Map(Object.entries(newActions));
  const bad = [...actions.keys()].filter((name) => !isValidActionName(name));
  if (bad.length > 0) return err(new InvalidActionNames(bad));
  const json = JSON.stringify(
    [...actions].map(([name, action]) => ({ name, ...action.definition })),
  );
  const bytes = utf8Length(json);
  if (bytes > Limits.actionListBytes)
    return err(new ActionListTooLarge(bytes, Limits.actionListBytes));
  return ok({ actions, json });
}

/**
 * Starts a provider: connects to the session bus, exports
 * `nz.blair.VerbsProvider1` and then takes the app ID as a bus name, so the
 * broker sees the provider only once it can answer.
 *
 * @param options - The app ID, actions, bus address and error callback.
 * @returns The running provider.
 */
export async function createProvider(
  options: ProviderOptions,
): Promise<Result<Provider, CreateProviderError>> {
  const { onError } = options;
  const parsedAppId = parseAppId(options.appId);
  if (parsedAppId._tag === "err") return parsedAppId;
  const appId = parsedAppId.value;
  const objectPath = appIdToObjectPath(appId);
  const loaded = loadActions(options.actions);
  if (loaded._tag === "err") return loaded;
  let current = loaded.value;

  const opened = await openBus(options);
  if (opened._tag === "err") return opened;
  const bus = opened.value;
  let lifetime = new AbortController();
  let closed = false;
  let busLost = false;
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

  async function invoke(
    msg: DBusMessage,
    [, name, rawArguments, context]: Body<"sssa{sv}">,
  ): Promise<void> {
    const action = current.actions.get(name);
    if (!action)
      return replyError(
        bus,
        msg,
        DBusErrorName.InvalidArgs,
        `unknown action ${JSON.stringify(name)}`,
      );
    const args = parseJson(rawArguments);
    if (!isJsonObject(args))
      return replyError(
        bus,
        msg,
        DBusErrorName.InvalidArgs,
        "arguments must be a JSON object",
      );
    let result: string;
    try {
      result = JSON.stringify(
        await action.run(args, {
          callerAppId: vardictString(context, "caller_app_id") ?? "",
          activationToken: vardictString(context, "activation_token"),
          rawArguments,
          signal: lifetime.signal,
        }),
      );
    } catch (error) {
      reportError(error, name);
      return replyError(bus, msg, DBusErrorName.Failed, "the action failed");
    }
    const bytes = utf8Length(result);
    if (bytes > Limits.resultBytes) {
      reportError(new ResultTooLarge(name, bytes, Limits.resultBytes), name);
      return replyError(bus, msg, DBusErrorName.Failed, "the action failed");
    }
    replyReturn(bus, msg, "s", [result]);
  }

  const handleProviderCall = (msg: DBusMessage): void => {
    const { member } = msg;
    const signature = msg.signature ?? "";
    if (broker.owner === "" || msg.sender !== broker.owner)
      return replyError(
        bus,
        msg,
        DBusErrorName.AccessDenied,
        `only the owner of ${BROKER_BUS_NAME} may call ${PROVIDER_INTERFACE}`,
      );
    const listOptions = member === "ListActions" && parseBody(msg, "a{sv}");
    if (listOptions) return replyReturn(bus, msg, "s", [current.json]);
    const invokeBody = member === "Invoke" && parseBody(msg, "sssa{sv}");
    if (invokeBody) {
      invoke(msg, invokeBody).catch((error: unknown) =>
        reportError(error, invokeBody[1]),
      );
      return;
    }
    replyError(
      bus,
      msg,
      DBusErrorName.UnknownMethod,
      `no method ${member} with signature "${signature}"`,
    );
  };

  const handlePropertiesCall = (msg: DBusMessage): boolean => {
    if (msg.member === "GetAll") {
      const body = parseBody(msg, "s");
      if (!body || body[0] !== PROVIDER_INTERFACE) return false;
      replyReturn(bus, msg, "a{sv}", [
        { version: new Variant("u", INTERFACE_VERSION) },
      ]);
      return true;
    }
    const body =
      msg.member === "Get"
        ? parseBody(msg, "ss")
        : msg.member === "Set"
          ? parseBody(msg, "ssv")
          : undefined;
    if (!body || body[0] !== PROVIDER_INTERFACE) return false;
    if (body[1] !== "version")
      replyError(
        bus,
        msg,
        DBusErrorName.UnknownProperty,
        `no property ${body[1]}`,
      );
    else if (msg.member === "Get")
      replyReturn(bus, msg, "v", [new Variant("u", INTERFACE_VERSION)]);
    else
      replyError(
        bus,
        msg,
        DBusErrorName.PropertyReadOnly,
        "version is read-only",
      );
    return true;
  };

  const handler = (msg: DBusMessage): boolean => {
    if (
      closed ||
      msg.type !== MessageType.METHOD_CALL ||
      msg.path !== objectPath
    )
      return false;
    const { interface: iface, member } = msg;
    if (
      iface === PROVIDER_INTERFACE ||
      (!iface && (member === "ListActions" || member === "Invoke"))
    ) {
      handleProviderCall(msg);
      return true;
    }
    if (
      iface === "org.freedesktop.DBus.Introspectable" &&
      member === "Introspect" &&
      parseBody(msg, "")
    ) {
      replyReturn(bus, msg, "s", [INTROSPECTION_XML]);
      return true;
    }
    return (
      iface === "org.freedesktop.DBus.Properties" && handlePropertiesCall(msg)
    );
  };

  async function close(): Promise<void> {
    if (closed) return;
    closed = true;
    lifetime.abort();
    bus.removeMethodHandler(handler);
    if (!busLost) await callBusDaemon(bus, "ReleaseName", "s", [appId]);
    bus.disconnect();
  }

  bus.on("error", (error: unknown) => {
    busLost = true;
    reportError(error);
  });
  bus.addMethodHandler(handler);
  const watching = await broker.start();
  if (watching._tag === "err") {
    await close();
    return watching;
  }
  const requested = await callBusDaemonFor(
    bus,
    "RequestName",
    "su",
    [appId, NAME_FLAG_DO_NOT_QUEUE],
    "u",
  );
  if (
    requested._tag === "err" ||
    requested.value[0] !== REQUEST_NAME_PRIMARY_OWNER
  ) {
    await close();
    return requested._tag === "err" ? requested : err(new NameTaken(appId));
  }

  return ok({
    appId,
    objectPath,
    async setActions(actions) {
      const next = loadActions(actions);
      if (next._tag === "err") return next;
      current = next.value;
      if (!closed && !busLost && broker.owner !== "")
        await callMethod(bus, {
          destination: broker.owner,
          path: BROKER_OBJECT_PATH,
          interface: BROKER_INTERFACE,
          member: "NotifyActionsChanged",
        });
      return ok();
    },
    close,
    [Symbol.asyncDispose]: close,
  });
}
