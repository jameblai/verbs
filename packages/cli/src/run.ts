import {
  BrokerError,
  BrokerGone,
  BusFailed,
  connectClient,
  InvalidAppId,
  InvalidReply,
  NameRejected,
  type ActionDefinition,
  type AppInfo,
  type CallToolResult,
  type Client,
  type ConnectClientError,
  type Connection,
} from "@verbs/verbs";
import type { Command } from "./args.ts";
import { Interrupted, type CliError } from "./errors.ts";
import { err, ok, type Result } from "./result.ts";

/** What a command produced. */
export type Outcome =
  | { readonly kind: "apps"; readonly apps: readonly AppInfo[] }
  | { readonly kind: "connect"; readonly connection: Connection }
  | { readonly kind: "disconnect"; readonly appId: string }
  | { readonly kind: "actions"; readonly actions: readonly ActionDefinition[] }
  | { readonly kind: "call"; readonly result: CallToolResult };

type BrokerCommand = Exclude<Command, { readonly kind: "help" }>;

/** Connects to the broker, runs a command and closes the connection. Aborting `signal` cancels it. */
export async function run(
  command: BrokerCommand,
  name: string | undefined,
  signal: AbortSignal,
): Promise<Result<Outcome, CliError>> {
  const connecting = connect(name);
  const client = await interruptible(signal, connecting);
  if (!client.success) {
    void connecting.then((late) =>
      late.success ? late.data.close() : undefined,
    );
    return client;
  }
  try {
    return await runWith(client.data, command, signal);
  } finally {
    await client.data.close();
  }
}

async function runWith(
  client: Client,
  command: BrokerCommand,
  signal: AbortSignal,
): Promise<Result<Outcome, CliError>> {
  const options = (reason: string | undefined) =>
    reason === undefined ? { signal } : { signal, reason };
  switch (command.kind) {
    case "apps":
      return map(await interruptible(signal, client.listApps()), (apps) => ({
        kind: "apps",
        apps,
      }));
    case "connect":
      return map(
        await client.requestConnection(command.appId, options(command.reason)),
        (connection) => ({
          kind: "connect",
          connection,
        }),
      );
    case "disconnect":
      return map(
        await interruptible(signal, client.disconnect(command.appId)),
        () => ({
          kind: "disconnect",
          appId: command.appId,
        }),
      );
    case "actions":
      return map(
        await interruptible(signal, client.listActions(command.appId)),
        (actions) => ({ kind: "actions", actions }),
      );
    case "call":
      return map(
        await client.invoke(
          command.appId,
          command.action,
          command.arguments,
          options(command.reason),
        ),
        (result) => ({
          kind: "call",
          result,
        }),
      );
  }
}

function map<T, E>(
  result: Result<T, E>,
  f: (data: T) => Outcome,
): Result<Outcome, E> {
  return result.success ? ok(f(result.data)) : result;
}

async function connect(
  name: string | undefined,
): Promise<Result<Client, ConnectClientError>> {
  try {
    return ok(await connectClient(name === undefined ? {} : { name }));
  } catch (error) {
    if (isConnectClientError(error)) return err(error);
    throw error;
  }
}

function isConnectClientError(error: unknown): error is ConnectClientError {
  return [
    InvalidAppId,
    BusFailed,
    BrokerGone,
    BrokerError,
    InvalidReply,
    NameRejected,
  ].some((type) => error instanceof type);
}

function interruptible<T, E>(
  signal: AbortSignal,
  promise: Promise<Result<T, E>>,
): Promise<Result<T, E | Interrupted>> {
  if (signal.aborted) return Promise.resolve(err(new Interrupted()));
  return new Promise((resolve, reject) => {
    const onAbort = () => resolve(err(new Interrupted()));
    signal.addEventListener("abort", onAbort, { once: true });
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", onAbort));
  });
}
