export const BROKER_BUS_NAME = "nz.blair.Verbs";
export const BROKER_OBJECT_PATH = "/nz/blair/Verbs";
export const BROKER_INTERFACE = "nz.blair.Verbs1";
export const PROVIDER_INTERFACE = "nz.blair.VerbsProvider1";
export const INTERFACE_VERSION = 1;
export const JSON_SCHEMA_DIALECT =
  "https://json-schema.org/draft/2020-12/schema";

export const DBusErrorName = {
  AccessDenied: "org.freedesktop.DBus.Error.AccessDenied",
  InvalidArgs: "org.freedesktop.DBus.Error.InvalidArgs",
  LimitsExceeded: "org.freedesktop.DBus.Error.LimitsExceeded",
  Failed: "org.freedesktop.DBus.Error.Failed",
  UnknownMethod: "org.freedesktop.DBus.Error.UnknownMethod",
  UnknownProperty: "org.freedesktop.DBus.Error.UnknownProperty",
  PropertyReadOnly: "org.freedesktop.DBus.Error.PropertyReadOnly",
} as const;

export const FinishedStatus = {
  Success: 0,
  Denied: 1,
  Other: 2,
} as const;

export const CONFIRMATION_LEVELS = ["none", "prompt", "always"] as const;
/** How much an action needs the user's approval. */
export type Confirmation = (typeof CONFIRMATION_LEVELS)[number];

const MiB = 1024 * 1024;

export const Limits = {
  resultBytes: MiB,
  actionListBytes: 4 * MiB,
  actionNameBytes: 1024,
} as const;
