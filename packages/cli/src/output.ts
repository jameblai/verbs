import type {
  ActionDefinition,
  AppInfo,
  CallToolResult,
  ContentBlock,
} from "@verbs/verbs";
import type { CliError } from "./errors.ts";
import { ExitCode } from "./exit-codes.ts";
import type { Outcome } from "./run.ts";

/** What to print for a command's outcome, where, and the exit code. */
export interface Printed {
  readonly text: string;
  readonly stream: "stdout" | "stderr";
  readonly exitCode: number;
}

/** Formats what a command produced, as text or as JSON. A call result with `isError` exits non-zero and, as text, goes to stderr. */
export function formatOutcome(outcome: Outcome, json: boolean): Printed {
  const isError = outcome.kind === "call" && outcome.result.isError === true;
  return {
    text: json ? JSON.stringify(jsonOf(outcome)) : textOf(outcome),
    stream: isError && !json ? "stderr" : "stdout",
    exitCode: isError ? ExitCode.actionFailed : ExitCode.success,
  };
}

/** Formats a failure as one line, or as a JSON object with its `_tag`. */
export function formatError(error: CliError, json: boolean): string {
  return json
    ? JSON.stringify({ ...error, message: error.message })
    : `verbs: ${error.message}`;
}

function jsonOf(outcome: Outcome) {
  switch (outcome.kind) {
    case "apps":
      return outcome.apps;
    case "connect":
      return outcome.connection;
    case "disconnect":
      return { appId: outcome.appId };
    case "settings":
      return {};
    case "actions":
      return outcome.actions;
    case "call":
      return outcome.result;
  }
}

function textOf(outcome: Outcome): string {
  switch (outcome.kind) {
    case "apps":
      return table(outcome.apps.map(appRow));
    case "connect":
      return outcome.connection.appId;
    case "disconnect":
    case "settings":
      return "";
    case "actions":
      return outcome.actions.map(actionText).join("\n");
    case "call":
      return resultText(outcome.result);
  }
}

function appRow(app: AppInfo): readonly string[] {
  const states = [
    app.running && "running",
    app.connected && "connected",
    app.pending && "pending",
  ];
  return [
    app.appId,
    app.name,
    states.filter((state) => typeof state === "string").join(","),
  ];
}

function actionText(action: ActionDefinition): string {
  const heading = [action.name, action.confirmation ?? "always", action.title]
    .filter((part) => part !== undefined)
    .join("  ");
  return action.description === undefined
    ? heading
    : `${heading}\n  ${action.description.replaceAll("\n", "\n  ")}`;
}

function resultText(result: CallToolResult): string {
  if (result.content.length === 0 && result.structuredContent !== undefined)
    return JSON.stringify(result.structuredContent);
  return result.content.map(blockText).join("\n");
}

function blockText(block: ContentBlock): string {
  const text = block["text"];
  return block.type === "text" && typeof text === "string"
    ? text
    : JSON.stringify(block);
}

function table(rows: readonly (readonly string[])[]): string {
  const widths = rows.reduce<number[]>(
    (max, row) => row.map((cell, i) => Math.max(max[i] ?? 0, cell.length)),
    [],
  );
  return rows
    .map((row) =>
      row
        .map((cell, i) => cell.padEnd(widths[i] ?? 0))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
}
