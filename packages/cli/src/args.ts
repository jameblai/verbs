import { parseArgs } from "node:util";
import { err, ok, type Result } from "@verbs/verbs";
import { callArguments } from "./call-arguments.ts";
import { UsageError } from "./errors.ts";
import type { OutputFormat } from "./output.ts";

export const DEFAULT_APP_ID = "nz.blair.VerbsCli";

export type Command =
  | { readonly kind: "help" }
  | { readonly kind: "apps" }
  | { readonly kind: "settings" }
  | {
      readonly kind: "connect";
      readonly appId: string;
      readonly reason: string | undefined;
    }
  | { readonly kind: "disconnect"; readonly appId: string }
  | { readonly kind: "actions"; readonly appId: string }
  | {
      readonly kind: "call";
      readonly appId: string;
      readonly action: string;
      readonly arguments: string;
      readonly reason: string | undefined;
    };

export interface Invocation {
  readonly command: Command;
  readonly output: OutputFormat;
  readonly appId: string;
}

export const USAGE = `Usage: verbs [--app-id ID] [--json] <command>

Commands:
  apps                                    List providers
  connect <app-id> [--reason TEXT]        Ask the user to connect to a provider
  disconnect <app-id>                     Remove the connection to a provider
  actions <app-id>                        List the approved actions of a provider
  call <app-id> <action> [JSON | --arg key=value | --arg key:=JSON ...] [--reason TEXT]
                                          Call an action and print its result
  settings                                Show the broker's settings window

Options:
  --app-id ID   The app ID to call the broker as (default ${DEFAULT_APP_ID})
  --json        Print results and errors as JSON
  -h, --help    Show this help
`;

const options = {
  "app-id": { type: "string" },
  json: { type: "boolean" },
  reason: { type: "string" },
  arg: { type: "string", multiple: true },
  help: { type: "boolean", short: "h" },
} as const;

type Values = ReturnType<
  typeof parseArgs<{ options: typeof options; allowPositionals: true }>
>["values"];

export function parseInvocation(
  argv: readonly string[],
): Result<Invocation, UsageError> {
  let parsed: { values: Values; positionals: string[] };
  try {
    parsed = parseArgs({ args: [...argv], options, allowPositionals: true });
  } catch (error) {
    return err(
      new UsageError(error instanceof Error ? error.message : String(error)),
    );
  }
  const { values, positionals } = parsed;
  const command = values.help
    ? ok<Command>({ kind: "help" })
    : parseCommand(positionals, values);
  if (!command.success) return command;
  return ok({
    command: command.data,
    output: values.json ? "json" : "text",
    appId: values["app-id"] ?? DEFAULT_APP_ID,
  });
}

function parseCommand(
  positionals: readonly string[],
  values: Values,
): Result<Command, UsageError> {
  const [kind, ...rest] = positionals;
  if (kind === undefined) return usage("missing command");
  if (values.arg !== undefined && kind !== "call")
    return usage("--arg is only for call");
  if (values.reason !== undefined && kind !== "connect" && kind !== "call")
    return usage("--reason is only for connect and call");
  switch (kind) {
    case "apps":
    case "settings":
      return rest.length === 0 ? ok({ kind }) : unexpected(rest);
    case "connect":
    case "disconnect":
    case "actions": {
      const [appId, ...extra] = rest;
      if (appId === undefined) return usage(`${kind} needs <app-id>`);
      if (extra.length > 0) return unexpected(extra);
      return ok(
        kind === "connect"
          ? { kind, appId, reason: values.reason }
          : { kind, appId },
      );
    }
    case "call": {
      const [appId, action, json, ...extra] = rest;
      if (appId === undefined || action === undefined)
        return usage("call needs <app-id> <action>");
      if (extra.length > 0) return unexpected(extra);
      const args = callArguments(json, values.arg ?? []);
      if (!args.success) return args;
      return ok({
        kind,
        appId,
        action,
        arguments: args.data,
        reason: values.reason,
      });
    }
    default:
      return usage(`unknown command: ${kind}`);
  }
}

function unexpected(extra: readonly string[]): Result<never, UsageError> {
  return usage(`unexpected argument: ${extra.join(" ")}`);
}

function usage(message: string): Result<never, UsageError> {
  return err(new UsageError(message));
}
