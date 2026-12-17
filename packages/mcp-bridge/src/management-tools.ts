import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import {
  err,
  ok,
  type ChooseAppError,
  type Client,
  type RequestConnectionError,
  type Result,
} from "@useverbs/sdk";
import { errorResult } from "./call-result.ts";
import { casesHandled } from "./cases-handled.ts";

const LIST_APPS = "verbs_list_apps";
const REQUEST_CONNECTION = "verbs_request_connection";
const MAX_REASON_LENGTH = 256;

export const MANAGEMENT_TOOLS: readonly Tool[] = [
  {
    name: LIST_APPS,
    title: "List apps",
    description:
      "Lists the desktop apps that offer actions, and whether you are connected to each. Use verbs_search_actions to discover approved actions for connected apps.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: REQUEST_CONNECTION,
    title: "Connect to an app",
    description:
      "Asks the user to connect you to a desktop app, so that you can discover and call its actions. The system shows the user a prompt with your reason; the user may deny it.",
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
          maxLength: MAX_REASON_LENGTH,
          description: "Why you want to connect, shown to the user.",
        },
      },
      required: ["reason"],
    },
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
];

type ManagementClient = Pick<
  Client,
  "listApps" | "requestConnection" | "chooseApp"
>;

const text = (value: string): CallToolResult => ({
  content: [{ type: "text", text: value }],
});

async function listApps(client: ManagementClient): Promise<CallToolResult> {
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

class InvalidToolArguments extends Error {
  readonly _tag = "InvalidToolArguments" as const;
}

type ConnectionTarget =
  | { readonly _tag: "App"; readonly appId: string }
  | { readonly _tag: "UserChooses" };

interface RequestConnectionArguments {
  readonly target: ConnectionTarget;
  readonly reason: string;
}

function parseRequestConnectionArguments(
  args: Readonly<Record<string, unknown>>,
): Result<RequestConnectionArguments, InvalidToolArguments> {
  const { app_id: appId, reason } = args;
  if (typeof reason !== "string" || reason === "")
    return err(
      new InvalidToolArguments(
        "Give a reason: the user sees it in the prompt.",
      ),
    );
  if (reason.length > MAX_REASON_LENGTH)
    return err(
      new InvalidToolArguments(
        `The reason is longer than ${MAX_REASON_LENGTH} characters.`,
      ),
    );
  if (appId === undefined || appId === "")
    return ok({ target: { _tag: "UserChooses" }, reason });
  if (typeof appId !== "string")
    return err(
      new InvalidToolArguments(
        "app_id must be a string from verbs_list_apps, or left out.",
      ),
    );
  return ok({ target: { _tag: "App", appId }, reason });
}

function connectionFailureText(
  error: RequestConnectionError | ChooseAppError,
): string {
  switch (error._tag) {
    case "Denied":
      return "The user denied the connection. Do not ask again unless the user wants you to.";
    case "NotRunning":
      return "The app is not running. Ask the user to open it, then try again.";
    case "InvalidAppId":
      return `${error.message}. Use an app ID from verbs_list_apps.`;
    case "AccessDenied":
    case "InvalidArgs":
    case "LimitsExceeded":
    case "PromptUnavailable":
    case "Cancelled":
    case "RequestFailed":
    case "BusFailed":
    case "BrokerGone":
    case "BrokerError":
    case "InvalidReply":
    case "ClientClosed":
    case "NameRejected":
      return `Could not connect: ${error.message}`;
    default:
      return casesHandled(error);
  }
}

async function requestConnection(
  client: ManagementClient,
  args: Readonly<Record<string, unknown>>,
  signal: AbortSignal,
): Promise<CallToolResult> {
  const parsed = parseRequestConnectionArguments(args);
  if (!parsed.success) return errorResult(parsed.error.message);
  const { target, reason } = parsed.data;
  const connected =
    target._tag === "App"
      ? await client.requestConnection(target.appId, { reason, signal })
      : await client.chooseApp(reason, { signal });
  return connected.success
    ? {
        ...text(
          `Connected to ${connected.data.appId}. Use verbs_search_actions with app_id ${connected.data.appId} to find its approved actions.`,
        ),
        structuredContent: { app_id: connected.data.appId },
      }
    : errorResult(connectionFailureText(connected.error));
}

/** Route a fixed tool for app discovery or connection consent. */
export function callManagementTool(
  client: ManagementClient,
  name: string,
  args: Readonly<Record<string, unknown>>,
  signal: AbortSignal,
): Promise<CallToolResult> | undefined {
  if (name === LIST_APPS) return listApps(client);
  if (name === REQUEST_CONNECTION)
    return requestConnection(client, args, signal);
  return undefined;
}
