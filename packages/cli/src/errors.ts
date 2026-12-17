import type {
  ConnectClientError,
  DisconnectError,
  OpenSettingsError,
  InvokeError,
  ListActionsError,
  ListAppsError,
  RequestConnectionError,
} from "@useverbs/sdk";

export class UsageError extends Error {
  readonly _tag = "UsageError" as const;
}

export class Interrupted extends Error {
  readonly _tag = "Interrupted" as const;

  constructor() {
    super("interrupted");
  }
}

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
