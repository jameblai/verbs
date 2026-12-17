#!/usr/bin/env node
import { helpText, parseInvocation } from "./args.ts";
import type { CliError } from "./errors.ts";
import { exitCodeFor } from "./exit-codes.ts";
import { formatError, formatOutcome, type OutputFormat } from "./output.ts";
import { run } from "./run.ts";

const argv = process.argv.slice(2);
const invocation = parseInvocation(argv);
if (!invocation.success)
  fail(invocation.error, argv.includes("--json") ? "json" : "text");
else if (invocation.data.command.kind === "help")
  process.stdout.write(helpText(invocation.data.command.topic));
else {
  const { command, output, appId } = invocation.data;
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  const outcome = await run(command, appId, controller.signal);
  if (!outcome.success) fail(outcome.error, output);
  else {
    const { text, stream, exitCode } = formatOutcome(outcome.data, output);
    if (text !== "") process[stream].write(`${text}\n`);
    process.exitCode = exitCode;
  }
}

function fail(error: CliError, output: OutputFormat): void {
  process.stderr.write(`${formatError(error, output)}\n`);
  if (error._tag === "UsageError" && output === "text")
    process.stderr.write("Run verbs --help for usage.\n");
  process.exitCode = exitCodeFor(error);
}
