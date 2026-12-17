import { parseArgs } from "node:util";
import { err, ok, type Result } from "@useverbs/sdk";
import { callArguments } from "./call-arguments.ts";
import { UsageError } from "./errors.ts";
import type { OutputFormat } from "./output.ts";

export const DEFAULT_APP_ID = "nz.blair.VerbsCli";

export type CommandKind =
  "apps" | "connect" | "disconnect" | "actions" | "call" | "settings";

export type Command =
  | { readonly kind: "help"; readonly topic?: CommandKind }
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

interface CommandHelp {
  readonly usage: string;
  readonly summary: string;
}

const commands = {
  apps: { usage: "apps", summary: "List providers" },
  connect: {
    usage: "connect <app-id>",
    summary: "Ask the user to connect to a provider",
  },
  disconnect: {
    usage: "disconnect <app-id>",
    summary: "Remove the connection to a provider",
  },
  actions: {
    usage: "actions <app-id>",
    summary: "List the approved actions of a provider",
  },
  call: {
    usage: "call <app-id> <action> [JSON]",
    summary: "Call an action and print its result",
  },
  settings: { usage: "settings", summary: "Show the broker's settings window" },
} as const satisfies Record<CommandKind, CommandHelp>;

const options = {
  "app-id": { type: "string" },
  json: { type: "boolean" },
  reason: { type: "string" },
  arg: { type: "string", multiple: true },
  help: { type: "boolean", short: "h" },
} as const;

type OptionName = keyof typeof options;

type Values = ReturnType<
  typeof parseArgs<{ options: typeof options; allowPositionals: true }>
>["values"];

interface OptionHelp {
  readonly label: string;
  readonly summary: string;
  readonly only?: readonly CommandKind[];
}

const optionHelp = {
  reason: {
    label: "--reason TEXT",
    summary: "Why the connection or call is needed, shown to the user",
    only: ["connect", "call"],
  },
  arg: {
    label: "--arg key=value",
    summary: "A string argument, or key:=JSON for any value; repeatable",
    only: ["call"],
  },
  "app-id": {
    label: "--app-id ID",
    summary: `The app ID to call the broker as (default ${DEFAULT_APP_ID})`,
  },
  json: { label: "--json", summary: "Print results and errors as JSON" },
  help: {
    label: "-h, --help",
    summary: "Show help, for a command if one is given",
  },
} as const satisfies Record<OptionName, OptionHelp>;

// SAFETY: optionHelp is an object literal checked against Record<OptionName, OptionHelp>, so its keys are exactly the option names.
const optionNames = Object.keys(optionHelp) as OptionName[];

function onlyFor(name: OptionName): readonly CommandKind[] | undefined {
  const help: OptionHelp = optionHelp[name];
  return help.only;
}

function isCommandKind(value: string): value is CommandKind {
  return Object.hasOwn(commands, value);
}

export function helpText(topic?: CommandKind): string {
  const global = optionRows(
    optionNames.filter((name) => onlyFor(name) === undefined),
  );
  if (topic === undefined)
    return [
      "Usage: verbs [options] <command>",
      "",
      "Commands:",
      ...table(
        Object.values(commands).map(
          ({ usage: line, summary }) => [line, summary] as const,
        ),
      ),
      "",
      "Options:",
      ...table(global),
      "",
      "Run verbs <command> --help for a command's own options.",
      "",
    ].join("\n");
  const own = optionNames.filter(
    (name) => onlyFor(name)?.includes(topic) ?? false,
  );
  return [
    `Usage: verbs [options] ${commands[topic].usage}`,
    "",
    commands[topic].summary,
    "",
    "Options:",
    ...table([...optionRows(own), ...global]),
    "",
  ].join("\n");
}

function optionRows(
  names: readonly OptionName[],
): (readonly [string, string])[] {
  return names.map(
    (name) => [optionHelp[name].label, optionHelp[name].summary] as const,
  );
}

function table(rows: readonly (readonly [string, string])[]): string[] {
  const width = Math.max(...rows.map(([left]) => left.length)) + 2;
  return rows.map(([left, right]) => `  ${left.padEnd(width)}${right}`);
}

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
    ? ok(helpCommand(positionals[0]))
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
  for (const name of optionNames) {
    const only = onlyFor(name);
    if (
      only !== undefined &&
      values[name] !== undefined &&
      !only.some((allowed) => allowed === kind)
    )
      return usage(`--${name} is only for ${only.join(" and ")}`);
  }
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

function helpCommand(topic: string | undefined): Command {
  return topic !== undefined && isCommandKind(topic)
    ? { kind: "help", topic }
    : { kind: "help" };
}

function unexpected(extra: readonly string[]): Result<never, UsageError> {
  return usage(`unexpected argument: ${extra.join(" ")}`);
}

function usage(message: string): Result<never, UsageError> {
  return err(new UsageError(message));
}
