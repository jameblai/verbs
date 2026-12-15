export const BROKER_BUS_NAME = "nz.blair.Verbs";
export const BROKER_OBJECT_PATH = "/nz/blair/Verbs";
export const BROKER_INTERFACE = "nz.blair.Verbs1";
export const PROVIDER_INTERFACE = "nz.blair.VerbsProvider1";
export const INTERFACE_VERSION = 1;
export const JSON_SCHEMA_DIALECT =
  "https://json-schema.org/draft/2020-12/schema";

/** Standard D-Bus error names that Verbs uses (Section 11), as found in {@link VerbsDBusError.dbusName}. */
export const DBusErrorName = {
  AccessDenied: "org.freedesktop.DBus.Error.AccessDenied",
  InvalidArgs: "org.freedesktop.DBus.Error.InvalidArgs",
  LimitsExceeded: "org.freedesktop.DBus.Error.LimitsExceeded",
  Failed: "org.freedesktop.DBus.Error.Failed",
  UnknownMethod: "org.freedesktop.DBus.Error.UnknownMethod",
  UnknownProperty: "org.freedesktop.DBus.Error.UnknownProperty",
  PropertyReadOnly: "org.freedesktop.DBus.Error.PropertyReadOnly",
} as const;

/** `status` of the `Finished` signal (Section 9.2), as found in {@link VerbsRequestError.status}. */
export const FinishedStatus = {
  Success: 0,
  Denied: 1,
  Other: 2,
} as const;

/** `reason` of a `Finished` signal with status 2 (Section 9.2). */
export type FinishedReason =
  "failed" | "not_running" | "prompt_unavailable" | "cancelled";

export const CONFIRMATION_LEVELS = ["none", "prompt", "always"] as const;
/** How much an action needs the user's approval (Section 7). */
export type Confirmation = (typeof CONFIRMATION_LEVELS)[number];

const MiB = 1024 * 1024;

export const Limits = {
  argumentsBytes: MiB,
  argumentsDepth: 64,
  resultBytes: MiB,
  actionListBytes: 4 * MiB,
  actionNameBytes: 1024,
} as const;
