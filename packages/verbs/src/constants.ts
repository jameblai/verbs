/** The broker's well-known bus name. */
export const BROKER_BUS_NAME = "nz.blair.Verbs";
/** The broker's object path. */
export const BROKER_OBJECT_PATH = "/nz/blair/Verbs";
/** The broker interface. */
export const BROKER_INTERFACE = "nz.blair.Verbs1";
/** The interface providers export. */
export const PROVIDER_INTERFACE = "nz.blair.VerbsProvider1";
/** The version of both interfaces. */
export const INTERFACE_VERSION = 1;
/** The only JSON Schema dialect allowed (Section 5.1). */
export const JSON_SCHEMA_DIALECT =
  "https://json-schema.org/draft/2020-12/schema";

/** Standard D-Bus error names that Verbs uses (Section 11). */
export const DBusErrorName = {
  AccessDenied: "org.freedesktop.DBus.Error.AccessDenied",
  InvalidArgs: "org.freedesktop.DBus.Error.InvalidArgs",
  LimitsExceeded: "org.freedesktop.DBus.Error.LimitsExceeded",
  Failed: "org.freedesktop.DBus.Error.Failed",
  UnknownMethod: "org.freedesktop.DBus.Error.UnknownMethod",
  UnknownProperty: "org.freedesktop.DBus.Error.UnknownProperty",
  PropertyReadOnly: "org.freedesktop.DBus.Error.PropertyReadOnly",
} as const;

/** `status` of the `Finished` signal (Section 9.2). */
export const FinishedStatus = {
  Success: 0,
  Denied: 1,
  Other: 2,
} as const;

/** The confirmation levels, from least to most strict. */
export const CONFIRMATION_LEVELS = ["none", "prompt", "always"] as const;
/** How much an action needs the user's approval (Section 7). */
export type Confirmation = (typeof CONFIRMATION_LEVELS)[number];

const MiB = 1024 * 1024;

/** The limits of Section 10, in bytes or levels. */
export const Limits = {
  argumentsBytes: MiB,
  argumentsDepth: 64,
  resultBytes: MiB,
  actionListBytes: 4 * MiB,
  actionNameBytes: 1024,
} as const;
