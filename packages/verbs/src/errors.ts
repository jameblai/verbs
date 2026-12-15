import { FinishedStatus, type FinishedReason } from "./constants.ts";

/**
 * Thrown by a handler to end the call with an `isError: true` result whose
 * text is `message`. The client sees the message, so keep secrets out of it.
 */
export class ActionError extends Error {
  override readonly name = "ActionError";
}

/**
 * The broker rejected a method call with a D-Bus error, for example
 * `org.freedesktop.DBus.Error.AccessDenied` when the client is not connected
 * or the action is unknown or not approved (Section 9.2).
 */
export class VerbsDBusError extends Error {
  override readonly name = "VerbsDBusError";

  constructor(
    /** The D-Bus error name, one of {@link DBusErrorName}. */
    readonly dbusName: string,
    message: string,
  ) {
    super(`${dbusName}: ${message}`);
  }
}

/** A request ended with a `Finished` status other than success (Section 9.2). */
export class VerbsRequestError extends Error {
  override readonly name = "VerbsRequestError";

  constructor(
    /** {@link FinishedStatus.Denied} or {@link FinishedStatus.Other}. */
    readonly status: number,
    /** With status 2; a newer broker may send values not listed in {@link FinishedReason}. */
    readonly reason?: FinishedReason | (string & {}),
    /** Human-readable explanation from the broker. */
    readonly errorMessage?: string,
  ) {
    const what =
      status === FinishedStatus.Denied
        ? "denied by the user"
        : `ended: ${reason ?? "unknown reason"}`;
    super(`Verbs request ${what}${errorMessage ? ` (${errorMessage})` : ""}`);
  }

  get denied(): boolean {
    return this.status === FinishedStatus.Denied;
  }
}
