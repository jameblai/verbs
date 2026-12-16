import type {
  ConnectClientError,
  DisconnectError,
  OpenSettingsError,
  InvokeError,
  ListActionsError,
  ListAppsError,
  RequestConnectionError,
} from "@verbs/verbs";

/** The command line could not be parsed. */
export class UsageError extends Error {
  /** Discriminates this error in a union. */
  readonly _tag = "UsageError" as const;
}

/** Ctrl-C ended a command that is not a request. */
export class Interrupted extends Error {
  /** Discriminates this error in a union. */
  readonly _tag = "Interrupted" as const;

  constructor() {
    super("interrupted");
  }
}

/** Every failure a command can end with. */
export type CliError =
  | UsageError
  | Interrupted
  | ConnectClientError
  | ListAppsError
  | DisconnectError
  | OpenSettingsError
  | ListActionsError
  | RequestConnectionError
  | InvokeError;
