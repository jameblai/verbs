import type { CliError } from "./errors.ts";

export const ExitCode = {
  success: 0,
  failure: 1,
  usage: 2,
  denied: 3,
  notRunning: 4,
  accessDenied: 5,
  actionFailed: 6,
  interrupted: 130,
} as const;

type ExitCodeValue = (typeof ExitCode)[keyof typeof ExitCode];

const EXIT_CODES: { readonly [Tag in CliError["_tag"]]: ExitCodeValue } = {
  UsageError: ExitCode.usage,
  InvalidAppId: ExitCode.usage,
  Denied: ExitCode.denied,
  NotRunning: ExitCode.notRunning,
  AccessDenied: ExitCode.accessDenied,
  Cancelled: ExitCode.interrupted,
  Interrupted: ExitCode.interrupted,
  BusFailed: ExitCode.failure,
  BrokerGone: ExitCode.failure,
  BrokerError: ExitCode.failure,
  InvalidReply: ExitCode.failure,
  NameRejected: ExitCode.failure,
  ClientClosed: ExitCode.failure,
  InvalidArgs: ExitCode.failure,
  LimitsExceeded: ExitCode.failure,
  PromptUnavailable: ExitCode.failure,
  RequestFailed: ExitCode.failure,
};

export function exitCodeFor(error: CliError): ExitCodeValue {
  return EXIT_CODES[error._tag];
}
