#!/usr/bin/env bun
import { parseInvocation, USAGE } from "./args.ts";
import type { CliError } from "./errors.ts";
import { exitCodeFor } from "./exit-codes.ts";
import { formatError, formatOutcome } from "./output.ts";
import { run } from "./run.ts";

const argv = process.argv.slice(2);
const invocation = parseInvocation(argv);
if (!invocation.success) fail(invocation.error, argv.includes("--json"));
else if (invocation.data.command.kind === "help") process.stdout.write(USAGE);
else {
  const { command, json, name } = invocation.data;
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  const outcome = await run(command, name, controller.signal);
  if (!outcome.success) fail(outcome.error, json);
  else {
    const { text, stream, exitCode } = formatOutcome(outcome.data, json);
    if (text !== "") process[stream].write(`${text}\n`);
    process.exitCode = exitCode;
  }
}

function fail(error: CliError, json: boolean): void {
  process.stderr.write(`${formatError(error, json)}\n`);
  if (error._tag === "UsageError" && !json)
    process.stderr.write("Run verbs --help for usage.\n");
  process.exitCode = exitCodeFor(error);
}
