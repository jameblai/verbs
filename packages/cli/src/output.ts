import type {
  ActionDefinition,
  AppInfo,
  CallToolResult,
  ContentBlock,
} from "@useverbs/sdk";
import type { CliError } from "./errors.ts";
import { ExitCode } from "./exit-codes.ts";
import type { Outcome } from "./run.ts";

export type OutputFormat = "text" | "json";

export interface Printed {
  readonly text: string;
  readonly stream: "stdout" | "stderr";
  readonly exitCode: number;
}

export function formatOutcome(outcome: Outcome, format: OutputFormat): Printed {
  const isError = outcome.kind === "call" && outcome.result.isError === true;
  switch (format) {
    case "json":
      return {
        text: JSON.stringify(jsonOf(outcome)),
        stream: "stdout",
        exitCode: isError ? ExitCode.actionFailed : ExitCode.success,
      };
    case "text":
      return {
        text: textOf(outcome),
        stream: isError ? "stderr" : "stdout",
        exitCode: isError ? ExitCode.actionFailed : ExitCode.success,
      };
  }
}

export function formatError(error: CliError, format: OutputFormat): string {
  switch (format) {
    case "json":
      return JSON.stringify({ ...error, message: error.message });
    case "text":
      return `verbs: ${error.message}`;
  }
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
