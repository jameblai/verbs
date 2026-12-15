/**
 * Names, codes and limits from the Verbs 0.1 specification (spec/verbs.md).
 */

/** Well-known bus name of the broker (Section 2). */
export const BROKER_BUS_NAME = "nz.blair.Verbs";
/** Object path of the broker (Section 2). */
export const BROKER_OBJECT_PATH = "/nz/blair/Verbs";
/** Broker interface, implemented by the broker (Section 11). */
export const BROKER_INTERFACE = "nz.blair.Verbs1";
/** Provider interface, implemented by applications (Section 11). */
export const PROVIDER_INTERFACE = "nz.blair.VerbsProvider1";
/** Value of the `version` property this library implements (Section 13). */
export const INTERFACE_VERSION = 1;

/** The only JSON Schema dialect allowed in action schemas (Section 5.1). */
export const JSON_SCHEMA_DIALECT = "https://json-schema.org/draft/2020-12/schema";

/** Standard D-Bus error names used by Verbs (Section 11). */
export const DBusErrorName = {
  AccessDenied: "org.freedesktop.DBus.Error.AccessDenied",
  InvalidArgs: "org.freedesktop.DBus.Error.InvalidArgs",
  LimitsExceeded: "org.freedesktop.DBus.Error.LimitsExceeded",
  Failed: "org.freedesktop.DBus.Error.Failed",
  UnknownMethod: "org.freedesktop.DBus.Error.UnknownMethod",
  UnknownInterface: "org.freedesktop.DBus.Error.UnknownInterface",
  UnknownProperty: "org.freedesktop.DBus.Error.UnknownProperty",
  PropertyReadOnly: "org.freedesktop.DBus.Error.PropertyReadOnly",
  NameHasNoOwner: "org.freedesktop.DBus.Error.NameHasNoOwner",
} as const;

/** `status` of the `Finished` signal (Section 9.2). */
export const FinishedStatus = {
  Success: 0,
  Denied: 1,
  Other: 2,
} as const;
export type FinishedStatus = (typeof FinishedStatus)[keyof typeof FinishedStatus];

/** `reason` values in `Finished` results with status 2 (Section 9.2). */
export const FINISHED_REASONS = ["failed", "not_running", "prompt_unavailable", "cancelled"] as const;
export type FinishedReason = (typeof FINISHED_REASONS)[number];

/** Confirmation levels (Section 7). */
export const CONFIRMATION_LEVELS = ["none", "prompt", "always"] as const;
export type Confirmation = (typeof CONFIRMATION_LEVELS)[number];
/** Level used when `confirmation` is absent or unknown (Sections 5.2, 7). */
export const DEFAULT_CONFIRMATION: Confirmation = "always";

const MiB = 1024 * 1024;

/** Limits from Section 10 and Section 5.2. */
export const Limits = {
  /** Call arguments as sent by the client, in bytes of UTF-8 JSON. */
  argumentsBytes: MiB,
  /** `reason` option, in code points. */
  reasonChars: 256,
  /** Calls waiting for a prompt, per client. */
  waitingPromptCalls: 8,
  /** Open requests, per client. */
  openRequests: 64,
  /** Open `RequestConnection` requests, per client. */
  openConnectionRequests: 1,
  /** Call result, in bytes of UTF-8 JSON. */
  resultBytes: MiB,
  /** A provider's action list, in bytes of UTF-8 JSON. */
  actionListBytes: 4 * MiB,
  /** Maximum nesting depth of call arguments (Section 9.3). */
  argumentsDepth: 64,
  /** Maximum length of an action name, in bytes of UTF-8 (Section 5.2). */
  actionNameBytes: 1024,
  /** Seconds after which the broker may give up on a provider's ListActions (Section 4.3). */
  listActionsTimeoutSeconds: 25,
} as const;

/** Desktop file line that declares a provider (Section 4.1). */
export const DESKTOP_IMPLEMENTS_LINE = `Implements=${PROVIDER_INTERFACE};`;
