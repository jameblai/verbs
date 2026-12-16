import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { Client } from "@verbs/verbs";
import { errorResult } from "./call-result.ts";

const LIST_APPS = "verbs_list_apps";
const REQUEST_CONNECTION = "verbs_request_connection";

/** Tools that let the assistant find apps and connect to them itself. */
export const MANAGEMENT_TOOLS: readonly Tool[] = [
  {
    name: LIST_APPS,
    title: "List apps",
    description:
      "Lists the desktop apps that offer actions, and whether you are connected to each. The actions of connected apps are your other tools.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: REQUEST_CONNECTION,
    title: "Connect to an app",
    description:
      "Asks the user to connect you to a desktop app, so that its actions become tools. The system shows the user a prompt with your reason; the user may deny it.",
    inputSchema: {
      type: "object",
      properties: {
        app_id: {
          type: "string",
          description:
            "The app ID from verbs_list_apps. Leave out to let the user pick a running app.",
        },
        reason: {
          type: "string",
          maxLength: 256,
          description: "Why you want to connect, shown to the user.",
        },
      },
      required: ["reason"],
    },
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
];

const text = (value: string): CallToolResult => ({
  content: [{ type: "text", text: value }],
});

async function listApps(client: Client): Promise<CallToolResult> {
  const apps = await client.listApps();
  if (!apps.success)
    return errorResult(`Could not list apps: ${apps.error.message}`);
  if (apps.data.length === 0) return text("No apps offer actions.");
  return text(
    apps.data
      .map(({ appId, name, connected, running }) =>
        [
          `${name} (${appId})`,
          connected ? "connected" : "not connected",
          running === undefined ? [] : running ? "running" : "not running",
        ]
          .flat()
          .join(", "),
      )
      .join("\n"),
  );
}

const stringArgument = (
  args: Readonly<Record<string, unknown>>,
  key: string,
): string | undefined => {
  const value = args[key];
  return typeof value === "string" ? value : undefined;
};

async function requestConnection(
  client: Client,
  args: Readonly<Record<string, unknown>>,
  signal: AbortSignal,
): Promise<CallToolResult> {
  const reason = stringArgument(args, "reason");
  if (reason === undefined)
    return errorResult("Give a reason: the user sees it in the prompt.");
  const connected = await client.requestConnection(
    stringArgument(args, "app_id") ?? "",
    { reason, signal },
  );
  if (connected.success)
    return text(
      `Connected to ${connected.data.appId}. Its approved actions are now tools.`,
    );
  switch (connected.error._tag) {
    case "Denied":
      return errorResult(
        "The user denied the connection. Do not ask again unless the user wants you to.",
      );
    case "NotRunning":
      return errorResult(
        "The app is not running. Ask the user to open it, then try again.",
      );
    default:
      return errorResult(`Could not connect: ${connected.error.message}`);
  }
}

/**
 * Runs a management tool.
 *
 * @param client - The Verbs client.
 * @param name - The tool name.
 * @param args - The tool's arguments.
 * @param signal - Aborted when the MCP client cancels the call.
 * @returns The tool result, or undefined when `name` is not a management tool.
 */
export function callManagementTool(
  client: Client,
  name: string,
  args: Readonly<Record<string, unknown>>,
  signal: AbortSignal,
): Promise<CallToolResult> | undefined {
  if (name === LIST_APPS) return listApps(client);
  if (name === REQUEST_CONNECTION)
    return requestConnection(client, args, signal);
  return undefined;
}
