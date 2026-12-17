#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { connectClient } from "@useverbs/sdk";
import { createBridgeServer } from "./bridge.ts";
import { parseCommand, USAGE } from "./options.ts";

const warn = (message: string): void => console.error(`verbs-mcp: ${message}`);

const command = parseCommand(process.argv.slice(2), process.env);
if (!command.success) {
  warn(command.error.message);
  process.stderr.write(USAGE);
  process.exit(2);
}
if (command.data._tag === "Help") {
  process.stdout.write(USAGE);
  process.exit(0);
}

const client = await connectClient(
  command.data.appId === undefined ? {} : { name: command.data.appId },
).catch((error: unknown) => {
  warn(`cannot connect to Verbs: ${String(error)}`);
  return process.exit(1);
});
const server = createBridgeServer(client, warn);
process.stdin.on("end", () => {
  void server.close().then(() => client.close());
});
await server.connect(new StdioServerTransport());
