/** A method of the broker interface `nz.blair.Verbs1`. */
export type BrokerMethod =
  | "SetName"
  | "ListApps"
  | "RequestConnection"
  | "Disconnect"
  | "ListActions"
  | "Invoke"
  | "Cancel"
  | "OpenSettings";

/** A broker method that starts a request ended by a `Finished` signal (Section 9.1). */
export type RequestMethod = "RequestConnection" | "Invoke";

const detail = (text: string | undefined): string =>
  text === undefined || text === "" ? "" : `: ${text}`;

/** An app ID that is not a valid D-Bus well-known bus name (Section 4.1). */
export class InvalidAppId extends Error {
  /** Discriminates this error in a union. */
  readonly _tag = "InvalidAppId" as const;

  /**
   * @param appId - The app ID as given.
   */
  constructor(readonly appId: string) {
    super(`not a valid app ID: ${JSON.stringify(appId)}`);
  }
}

/**
 * The broker refused the call with `org.freedesktop.DBus.Error.AccessDenied`:
 * the client has no app ID, is not connected to the provider, or has not
 * approved the action, which includes actions that do not exist (Section 9.2).
 */
export class AccessDenied extends Error {
  /** Discriminates this error in a union. */
  readonly _tag = "AccessDenied" as const;

  /**
   * @param method - The broker method that was refused.
   * @param text - The broker's explanation.
   */
  constructor(
    readonly method: BrokerMethod,
    readonly text: string,
  ) {
    super(`the broker denied ${method}${detail(text)}`);
  }
}

/**
 * The broker refused the call with `org.freedesktop.DBus.Error.InvalidArgs`,
 * for example for arguments that are not a JSON object within the limits or
 * a `reason` over 256 characters (Section 10).
 */
export class InvalidArgs extends Error {
  /** Discriminates this error in a union. */
  readonly _tag = "InvalidArgs" as const;

  /**
   * @param method - The broker method that was refused.
   * @param text - The broker's explanation.
   */
  constructor(
    readonly method: RequestMethod,
    readonly text: string,
  ) {
    super(`the broker refused the arguments of ${method}${detail(text)}`);
  }
}

/**
 * The broker refused the call with `org.freedesktop.DBus.Error.LimitsExceeded`
 * because the client has too many open requests or prompts (Section 10).
 */
export class LimitsExceeded extends Error {
  /** Discriminates this error in a union. */
  readonly _tag = "LimitsExceeded" as const;

  /**
   * @param method - The broker method that was refused.
   * @param text - The broker's explanation.
   */
  constructor(
    readonly method: RequestMethod,
    readonly text: string,
  ) {
    super(`too many open requests for ${method}${detail(text)}`);
  }
}

/**
 * The broker refused `SetName`: the client is sandboxed, the name is the app
 * ID of an installed Flatpak, or the broker otherwise rejected it (Section 3).
 */
export class NameRejected extends Error {
  /** Discriminates this error in a union. */
  readonly _tag = "NameRejected" as const;

  /**
   * @param appId - The app ID the client asked for.
   * @param dbusName - The D-Bus error name the broker replied with.
   * @param text - The broker's explanation.
   */
  constructor(
    readonly appId: string,
    readonly dbusName: string,
    readonly text: string,
  ) {
    super(`the broker refused the name ${appId}${detail(text)}`);
  }
}

/**
 * The broker is not running and cannot be started, or it exited while a
 * call or request was open. Open requests end this way when the owner of
 * `nz.blair.Verbs` changes (Section 3).
 */
export class BrokerGone extends Error {
  /** Discriminates this error in a union. */
  readonly _tag = "BrokerGone" as const;

  /**
   * @param reason - `not-running` when the broker could not be reached, `exited` when it left during the call.
   * @param cause - The underlying D-Bus error, if any.
   */
  constructor(
    readonly reason: "not-running" | "exited",
    cause?: unknown,
  ) {
    super(
      reason === "not-running"
        ? "the Verbs broker is not running"
        : "the Verbs broker exited",
      { cause },
    );
  }
}

/** The broker replied with a D-Bus error the specification does not list for this method. */
export class BrokerError extends Error {
  /** Discriminates this error in a union. */
  readonly _tag = "BrokerError" as const;

  /**
   * @param method - The broker method that failed.
   * @param dbusName - The D-Bus error name.
   * @param text - The broker's explanation.
   */
  constructor(
    readonly method: BrokerMethod,
    readonly dbusName: string,
    readonly text: string,
  ) {
    super(`${method} failed with ${dbusName}${detail(text)}`);
  }
}

/** The broker sent a reply or result that does not have the shape the specification defines. */
export class InvalidReply extends Error {
  /** Discriminates this error in a union. */
  readonly _tag = "InvalidReply" as const;

  /**
   * @param method - The broker method whose reply or result was malformed.
   * @param problem - What was wrong with it.
   */
  constructor(
    readonly method: BrokerMethod,
    readonly problem: string,
  ) {
    super(`invalid reply to ${method}: ${problem}`);
  }
}

/** The D-Bus session bus could not be reached, or the connection to it failed. */
export class BusFailed extends Error {
  /** Discriminates this error in a union. */
  readonly _tag = "BusFailed" as const;

  /**
   * @param operation - What the library was doing on the bus.
   * @param cause - The underlying error.
   * @param dbusName - The D-Bus error name, when the bus daemon replied with an error.
   */
  constructor(
    readonly operation: string,
    cause: unknown,
    readonly dbusName?: string,
  ) {
    super(`the D-Bus connection failed during ${operation}`, { cause });
  }
}

/** The client was closed before or while the call ran. */
export class ClientClosed extends Error {
  /** Discriminates this error in a union. */
  readonly _tag = "ClientClosed" as const;

  constructor() {
    super("the client is closed");
  }
}

/** The user denied the request: `Finished` status 1 (Section 9.2). */
export class Denied extends Error {
  /** Discriminates this error in a union. */
  readonly _tag = "Denied" as const;

  /**
   * @param method - The request the user denied.
   */
  constructor(readonly method: RequestMethod) {
    super(`the user denied ${method}`);
  }
}

/**
 * The provider is not running: `Finished` reason `not_running`. The client
 * should ask the user to open the application (Section 4.3).
 */
export class NotRunning extends Error {
  /** Discriminates this error in a union. */
  readonly _tag = "NotRunning" as const;

  /**
   * @param method - The request that ended.
   * @param errorMessage - The broker's explanation, if any.
   */
  constructor(
    readonly method: RequestMethod,
    readonly errorMessage: string | undefined,
  ) {
    super(
      `${method} ended: the provider is not running${detail(errorMessage)}`,
    );
  }
}

/** The broker could not show a prompt: `Finished` reason `prompt_unavailable`. */
export class PromptUnavailable extends Error {
  /** Discriminates this error in a union. */
  readonly _tag = "PromptUnavailable" as const;

  /**
   * @param method - The request that ended.
   * @param errorMessage - The broker's explanation, if any.
   */
  constructor(
    readonly method: RequestMethod,
    readonly errorMessage: string | undefined,
  ) {
    super(`${method} ended: no prompt can be shown${detail(errorMessage)}`);
  }
}

/**
 * The request was cancelled: the client's `AbortSignal` fired, or the broker
 * ended it with reason `cancelled`.
 */
export class Cancelled extends Error {
  /** Discriminates this error in a union. */
  readonly _tag = "Cancelled" as const;

  /**
   * @param method - The request that was cancelled.
   * @param errorMessage - The broker's explanation, if any.
   */
  constructor(
    readonly method: RequestMethod,
    readonly errorMessage: string | undefined,
  ) {
    super(`${method} was cancelled${detail(errorMessage)}`);
  }
}

/**
 * The request ended with reason `failed`, for example because the app ID is
 * not an installed provider or the provider failed or left the bus
 * (Section 9.5). A newer broker may send reasons this library does not know;
 * they end up here too, with the reason as sent.
 */
export class RequestFailed extends Error {
  /** Discriminates this error in a union. */
  readonly _tag = "RequestFailed" as const;

  /**
   * @param method - The request that failed.
   * @param reason - The `reason` from `Finished`, usually `failed`.
   * @param errorMessage - The broker's explanation, if any.
   */
  constructor(
    readonly method: RequestMethod,
    readonly reason: string,
    readonly errorMessage: string | undefined,
  ) {
    super(`${method} ended: ${reason}${detail(errorMessage)}`);
  }
}

/** Another connection owns the provider's app ID. */
export class NameTaken extends Error {
  /** Discriminates this error in a union. */
  readonly _tag = "NameTaken" as const;

  /**
   * @param appId - The app ID that could not be owned.
   */
  constructor(readonly appId: string) {
    super(`cannot own ${appId}: another connection owns it`);
  }
}

/** Action names the specification forbids: empty, over 1024 bytes of UTF-8, or containing U+0000 (Section 5.2). */
export class InvalidActionNames extends Error {
  /** Discriminates this error in a union. */
  readonly _tag = "InvalidActionNames" as const;

  /**
   * @param names - The invalid names.
   */
  constructor(readonly names: readonly string[]) {
    super(
      `invalid action names: ${names.map((name) => JSON.stringify(name)).join(", ")}`,
    );
  }
}

/** The action list is over its 4 MiB JSON limit (Section 10). */
export class ActionListTooLarge extends Error {
  /** Discriminates this error in a union. */
  readonly _tag = "ActionListTooLarge" as const;

  /**
   * @param bytes - The size of the action list in UTF-8 bytes of JSON.
   * @param limit - The limit in bytes.
   */
  constructor(
    readonly bytes: number,
    readonly limit: number,
  ) {
    super(`the action list is ${bytes} bytes of JSON, over ${limit}`);
  }
}

/**
 * A handler's result was over its 1 MiB JSON limit (Section 10), so the call
 * failed. Passed to `onError`.
 */
export class ResultTooLarge extends Error {
  /** Discriminates this error in a union. */
  readonly _tag = "ResultTooLarge" as const;

  /**
   * @param action - The action whose result was too large.
   * @param bytes - The size of the result in UTF-8 bytes of JSON.
   * @param limit - The limit in bytes.
   */
  constructor(
    readonly action: string,
    readonly bytes: number,
    readonly limit: number,
  ) {
    super(`the result of ${action} is ${bytes} bytes of JSON, over ${limit}`);
  }
}
