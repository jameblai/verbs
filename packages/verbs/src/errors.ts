/**
 * Errors thrown by the client side.
 */
import { FinishedStatus, type FinishedReason } from "./constants.ts";

/**
 * The broker rejected a method call with a D-Bus error, for example
 * `org.freedesktop.DBus.Error.AccessDenied` when the client is not connected
 * or the action is unknown or not approved (Section 9.2).
 */
export class VerbsDBusError extends Error {
  override readonly name = "VerbsDBusError";
  /** The D-Bus error name, such as `org.freedesktop.DBus.Error.InvalidArgs`. */
  readonly dbusName: string;

  constructor(dbusName: string, message: string) {
    super(`${dbusName}: ${message}`);
    this.dbusName = dbusName;
  }
}

/**
 * A request ended with a `Finished` status other than success (Section 9.2):
 * status 1 when the user denied it, status 2 with a `reason` otherwise.
 */
export class VerbsRequestError extends Error {
  override readonly name = "VerbsRequestError";
  /** 1 (denied) or 2 (other). */
  readonly status: number;
  /** With status 2: `failed`, `not_running`, `prompt_unavailable`, `cancelled`, or an unknown value from a newer broker. */
  readonly reason: FinishedReason | (string & {}) | undefined;
  /** Optional human-readable explanation from the broker. */
  readonly errorMessage: string | undefined;

  constructor(status: number, reason?: string, errorMessage?: string) {
    const what = status === FinishedStatus.Denied ? "denied by the user" : `ended: ${reason ?? "unknown reason"}`;
    super(`Verbs request ${what}${errorMessage ? ` (${errorMessage})` : ""}`);
    this.status = status;
    this.reason = reason;
    this.errorMessage = errorMessage;
  }

  /** Whether the user denied the request. */
  get denied(): boolean {
    return this.status === FinishedStatus.Denied;
  }
}
