import type { CliError } from "./errors.ts";

/** The exit codes of `verbs`, documented in the README. */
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

/** The exit code for a failure. */
export function exitCodeFor(error: CliError): number {
  switch (error._tag) {
    case "UsageError":
    case "InvalidAppId":
      return ExitCode.usage;
    case "Denied":
      return ExitCode.denied;
    case "NotRunning":
      return ExitCode.notRunning;
    case "AccessDenied":
      return ExitCode.accessDenied;
    case "Cancelled":
    case "Interrupted":
      return ExitCode.interrupted;
    default:
      return ExitCode.failure;
  }
}
