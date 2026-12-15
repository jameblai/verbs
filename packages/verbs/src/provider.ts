/**
 * Provider side: export nz.blair.VerbsProvider1 for an application (Section 4).
 */
import Ajv2020 from "ajv/dist/2020.js";
import type { ValidateFunction } from "ajv";
import { appIdToObjectPath, findActionListProblems } from "./actions.ts";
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
  isMethodCall,
  NameOwnerWatcher,
  openBus,
  replyError,
  replyReturn,
  Variant,
  type Bus,
  type BusOptions,
  type DBusMessage,
  type VariantValue,
} from "./dbus.ts";
import { utf8Length } from "./json.ts";
import type { ActionDefinition, CallToolResult, JsonObject } from "./types.ts";

/** What a handler learns about a call (Section 9.4). */
export interface InvokeContext {
  /** Identifier the broker gave this call. */
  callId: string;
  /** App ID of the calling client, for display and logging only. The broker has already checked access. */
  callerAppId: string;
  /** Activation token the client passed, for raising a window. */
  activationToken: string | undefined;
  /**
   * The arguments exactly as the client wrote them. `args` comes from
   * `JSON.parse`, which rounds numbers beyond double precision; parse this
   * string yourself if that matters.
   */
  rawArguments: string;
}

/**
 * Runs an action. Return a result with `isError: true` when the action ran
 * but failed (see `errorResult`); a thrown error ends the call with reason
 * `failed` and is passed to `onError`.
 */
export type ActionHandler = (args: JsonObject, context: InvokeContext) => CallToolResult | Promise<CallToolResult>;

/** Options for {@link createProvider}. */
export interface ProviderOptions extends BusOptions {
  /**
   * The application's app ID, which the provider owns as a bus name. It must
   * match the desktop file ID (see `desktopEntry`). The connection used here
   * must be the one that owns the app ID, so an application whose toolkit
   * already owns it on another connection (for example GApplication) must
   * implement the interface on that connection instead.
   */
  appId: string;
  /** The actions to list. Change them later with {@link Provider.setActions}. */
  actions: ActionDefinition[];
  /** A handler for every action, by name. */
  handlers: Record<string, ActionHandler>;
  /**
   * Validate arguments against each action's `inputSchema` before calling the
   * handler, as providers must (Section 9.3). Invalid arguments produce an
   * `isError` result. Default `true`; turn off only if handlers validate.
   */
  validateArguments?: boolean;
  /** Called with errors thrown by handlers and with invalid results. */
  onError?: (error: unknown, action: string) => void;
}

/** A running provider. */
export interface Provider {
  /** The app ID owned as a bus name. */
  readonly appId: string;
  /** The object path the provider interface is exported on. */
  readonly objectPath: string;
  /** The bus connection in use. */
  readonly bus: Bus;
  /**
   * Replaces the action list (and optionally adds or replaces handlers), then
   * calls `NotifyActionsChanged` on the broker if it is running. Throws if
   * the list is invalid or an action has no handler; the old list is kept.
   */
  setActions(actions: ActionDefinition[], handlers?: Record<string, ActionHandler>): Promise<void>;
  /** Releases the app ID and stops serving calls. Closes the bus if this provider opened it. */
  close(): Promise<void>;
}

const NAME_FLAG_DO_NOT_QUEUE = 4;
const REQUEST_NAME_PRIMARY_OWNER = 1;
const REQUEST_NAME_ALREADY_OWNER = 4;

/** Introspection XML of the provider interface, as in spec/dbus/nz.blair.VerbsProvider1.xml. */
export const PROVIDER_INTERFACE_XML = `  <interface name="${PROVIDER_INTERFACE}">
    <method name="ListActions">
      <arg type="a{sv}" name="options" direction="in"/>
      <arg type="s" name="actions" direction="out"/>
    </method>
    <method name="Invoke">
      <arg type="s" name="call_id" direction="in"/>
      <arg type="s" name="action" direction="in"/>
      <arg type="s" name="arguments" direction="in"/>
      <arg type="a{sv}" name="context" direction="in"/>
      <arg type="s" name="result" direction="out"/>
    </method>
    <property name="version" type="u" access="read"/>
  </interface>
`;

const STANDARD_INTERFACES_XML = `  <interface name="org.freedesktop.DBus.Introspectable">
    <method name="Introspect">
      <arg type="s" name="xml_data" direction="out"/>
    </method>
  </interface>
  <interface name="org.freedesktop.DBus.Peer">
    <method name="Ping"/>
    <method name="GetMachineId">
      <arg type="s" name="machine_uuid" direction="out"/>
    </method>
  </interface>
  <interface name="org.freedesktop.DBus.Properties">
    <method name="Get">
      <arg type="s" name="interface_name" direction="in"/>
      <arg type="s" name="property_name" direction="in"/>
      <arg type="v" name="value" direction="out"/>
    </method>
    <method name="GetAll">
      <arg type="s" name="interface_name" direction="in"/>
      <arg type="a{sv}" name="properties" direction="out"/>
    </method>
    <method name="Set">
      <arg type="s" name="interface_name" direction="in"/>
      <arg type="s" name="property_name" direction="in"/>
      <arg type="v" name="value" direction="in"/>
    </method>
    <signal name="PropertiesChanged">
      <arg type="s" name="interface_name"/>
      <arg type="a{sv}" name="changed_properties"/>
      <arg type="as" name="invalidated_properties"/>
    </signal>
  </interface>
`;

const DOCTYPE =
  '<!DOCTYPE node PUBLIC "-//freedesktop//DTD D-BUS Object Introspection 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/introspect.dtd">\n';

interface ActionEntry {
  definition: ActionDefinition;
  handler: ActionHandler;
  validateInput: ValidateFunction | undefined;
  validateOutput: ValidateFunction | undefined;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Starts a provider: connects to the session bus (unless a bus is given),
 * exports `nz.blair.VerbsProvider1` on the app ID's object path, starts
 * following the owner of `nz.blair.Verbs`, and then takes the app ID as a
 * bus name, so the broker sees the provider only once it can answer.
 *
 * Only the current owner of `nz.blair.Verbs` may call methods; everyone else
 * gets `org.freedesktop.DBus.Error.AccessDenied`. Anyone may read `version`.
 */
export async function createProvider(options: ProviderOptions): Promise<Provider> {
  const objectPath = appIdToObjectPath(options.appId);
  const validate = options.validateArguments ?? true;
  const ajv = new Ajv2020({ strict: false, validateFormats: false, allErrors: false, logger: false });
  const compile = (schema: unknown): ValidateFunction => ajv.compile(schema as object);

  function buildEntries(actions: ActionDefinition[], handlers: Record<string, ActionHandler>): Map<string, ActionEntry> {
    const problems = findActionListProblems(actions);
    for (const action of actions) {
      if (isPlainObject(action) && typeof handlers[action.name] !== "function") {
        problems.push(`action ${JSON.stringify(action.name)}: no handler`);
      }
    }
    if (problems.length > 0) throw new TypeError(`invalid action list:\n- ${problems.join("\n- ")}`);
    const map = new Map<string, ActionEntry>();
    for (const definition of actions) {
      map.set(definition.name, {
        definition,
        handler: handlers[definition.name] as ActionHandler,
        validateInput: validate ? compile(definition.inputSchema) : undefined,
        validateOutput: definition.outputSchema ? compile(definition.outputSchema) : undefined,
      });
    }
    return map;
  }

  let handlers = { ...options.handlers };
  let actions = [...options.actions];
  let entries = buildEntries(actions, handlers);
  let actionsJson = JSON.stringify(actions);

  const { bus, owned } = await openBus(options);
  const broker = new NameOwnerWatcher(bus, BROKER_BUS_NAME, () => undefined);
  let closed = false;

  const reportError = (error: unknown, action: string): void => {
    try {
      options.onError?.(error, action);
    } catch {
      // A failing error callback must not break the bus connection.
    }
  };

  async function runInvoke(msg: DBusMessage): Promise<void> {
    const [callId, actionName, argumentsJson, context] = msg.body as [string, string, string, Record<string, VariantValue>];
    const entry = entries.get(actionName);
    if (!entry) {
      replyError(bus, msg, DBusErrorName.InvalidArgs, `unknown action ${JSON.stringify(actionName)}`);
      return;
    }
    let args: unknown;
    try {
      args = JSON.parse(argumentsJson);
    } catch {
      args = undefined;
    }
    if (!isPlainObject(args)) {
      replyError(bus, msg, DBusErrorName.InvalidArgs, "arguments must be a JSON object");
      return;
    }
    let result: CallToolResult;
    if (entry.validateInput && !entry.validateInput(args)) {
      result = {
        content: [{ type: "text", text: `Invalid arguments: ${ajv.errorsText(entry.validateInput.errors)}` }],
        isError: true,
      };
    } else {
      const callerAppId = context["caller_app_id"]?.value;
      const token = context["activation_token"]?.value;
      try {
        result = await entry.handler(args as JsonObject, {
          callId,
          callerAppId: typeof callerAppId === "string" ? callerAppId : "",
          activationToken: typeof token === "string" ? token : undefined,
          rawArguments: argumentsJson,
        });
      } catch (error) {
        reportError(error, actionName);
        replyError(bus, msg, DBusErrorName.Failed, "the action failed");
        return;
      }
    }
    const problem = checkResult(result, entry);
    if (problem) {
      reportError(new TypeError(`invalid result from ${actionName}: ${problem}`), actionName);
      replyError(bus, msg, DBusErrorName.Failed, "the action returned an invalid result");
      return;
    }
    replyReturn(bus, msg, "s", [JSON.stringify(result)]);
  }

  function checkResult(result: unknown, entry: ActionEntry): string | undefined {
    if (!isPlainObject(result)) return "not an object";
    if (!Array.isArray(result["content"])) return "content must be an array";
    if (result["isError"] !== undefined && typeof result["isError"] !== "boolean") return "isError must be a boolean";
    const structured = result["structuredContent"];
    if (structured !== undefined && !isPlainObject(structured)) return "structuredContent must be an object";
    if (entry.validateOutput && result["isError"] !== true) {
      if (structured === undefined) return "structuredContent is required by outputSchema";
      if (!entry.validateOutput(structured)) return `structuredContent does not match outputSchema: ${ajv.errorsText(entry.validateOutput.errors)}`;
    }
    let size: number;
    try {
      size = utf8Length(JSON.stringify(result));
    } catch {
      return "not serialisable as JSON";
    }
    if (size > Limits.resultBytes) return `larger than ${Limits.resultBytes} bytes`;
    return undefined;
  }

  function introspect(): string {
    // If the application exports other dbus-next interfaces on the same
    // path and connection, list them too.
    const internal = bus as unknown as { _serviceObjects?: Record<string, unknown>; _introspect?: (p: string) => string };
    if (internal._serviceObjects?.[objectPath] && internal._introspect) {
      const xml = internal._introspect(objectPath);
      const end = xml.lastIndexOf("</node>");
      if (end >= 0) return xml.slice(0, end) + PROVIDER_INTERFACE_XML + xml.slice(end);
    }
    return `${DOCTYPE}<node>\n${STANDARD_INTERFACES_XML}${PROVIDER_INTERFACE_XML}</node>\n`;
  }

  const versionVariant = (): VariantValue => new Variant("u", INTERFACE_VERSION);

  const handler = (msg: DBusMessage): boolean => {
    if (closed || !isMethodCall(msg) || msg.path !== objectPath) return false;
    const iface = msg.interface;
    const signature = msg.signature ?? "";

    if (iface === PROVIDER_INTERFACE || (!iface && (msg.member === "ListActions" || msg.member === "Invoke"))) {
      if (broker.owner === "" || msg.sender !== broker.owner) {
        replyError(bus, msg, DBusErrorName.AccessDenied, `only the owner of ${BROKER_BUS_NAME} may call ${PROVIDER_INTERFACE}`);
      } else if (msg.member === "ListActions" && signature === "a{sv}") {
        replyReturn(bus, msg, "s", [actionsJson]);
      } else if (msg.member === "Invoke" && signature === "sssa{sv}") {
        runInvoke(msg).catch((error: unknown) => {
          reportError(error, String(msg.body[1]));
          replyError(bus, msg, DBusErrorName.Failed, "the action failed");
        });
      } else {
        replyError(bus, msg, DBusErrorName.UnknownMethod, `no method ${msg.member} with signature "${signature}"`);
      }
      return true;
    }

    if (iface === "org.freedesktop.DBus.Introspectable" && msg.member === "Introspect" && signature === "") {
      replyReturn(bus, msg, "s", [introspect()]);
      return true;
    }

    if (iface === "org.freedesktop.DBus.Properties" && msg.body[0] === PROVIDER_INTERFACE) {
      if (msg.member === "Get" && signature === "ss") {
        if (msg.body[1] === "version") replyReturn(bus, msg, "v", [versionVariant()]);
        else replyError(bus, msg, DBusErrorName.UnknownProperty, `no property ${String(msg.body[1])}`);
      } else if (msg.member === "GetAll" && signature === "s") {
        replyReturn(bus, msg, "a{sv}", [{ version: versionVariant() }]);
      } else if (msg.member === "Set" && signature === "ssv") {
        if (msg.body[1] === "version") replyError(bus, msg, DBusErrorName.PropertyReadOnly, "version is read-only");
        else replyError(bus, msg, DBusErrorName.UnknownProperty, `no property ${String(msg.body[1])}`);
      } else {
        return false;
      }
      return true;
    }
    return false;
  };

  bus.addMethodHandler(handler);
  try {
    await broker.start();
    const reply = await callBusDaemon(bus, "RequestName", "su", [options.appId, NAME_FLAG_DO_NOT_QUEUE]);
    const code = reply.body[0];
    if (code !== REQUEST_NAME_PRIMARY_OWNER && code !== REQUEST_NAME_ALREADY_OWNER) {
      throw new Error(`cannot own ${options.appId}: the name is owned by another connection`);
    }
  } catch (error) {
    closed = true;
    bus.removeMethodHandler(handler);
    await broker.stop().catch(() => undefined);
    if (owned) bus.disconnect();
    throw error;
  }

  return {
    appId: options.appId,
    objectPath,
    bus,
    async setActions(newActions, newHandlers) {
      const mergedHandlers = { ...handlers, ...(newHandlers ?? {}) };
      const copy = [...newActions];
      entries = buildEntries(copy, mergedHandlers);
      handlers = mergedHandlers;
      actions = copy;
      actionsJson = JSON.stringify(actions);
      if (closed || broker.owner === "") return;
      // The broker refetches with ListActions. Failures are ignored: the
      // broker fetches the list anyway whenever the provider appears.
      await callMethod(bus, {
        destination: broker.owner,
        path: BROKER_OBJECT_PATH,
        interface: BROKER_INTERFACE,
        member: "NotifyActionsChanged",
      }).catch(() => undefined);
    },
    async close() {
      if (closed) return;
      closed = true;
      bus.removeMethodHandler(handler);
      await callBusDaemon(bus, "ReleaseName", "s", [options.appId]).catch(() => undefined);
      await broker.stop().catch(() => undefined);
      if (owned) bus.disconnect();
    },
  };
}
