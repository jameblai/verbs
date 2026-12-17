import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import {
  err,
  ok,
  type Client,
  type Confirmation,
  type Result,
} from "@useverbs/sdk";
import { errorResult } from "./call-result.ts";
import { casesHandled } from "./cases-handled.ts";
import {
  actionTitle,
  lookupCatalogueAction,
  normaliseQuery,
  searchCatalogueActions,
  type ActionReference,
  type ActionSearch,
  type CatalogueAction,
  type CatalogueError,
} from "./catalogue.ts";

const SEARCH_ACTIONS = "verbs_search_actions";
const DESCRIBE_ACTION = "verbs_describe_action";
const CALL_ACTION = "verbs_call_action";
const SEARCH_DEFAULT_LIMIT = 10;
const SEARCH_MAX_LIMIT = 25;
const DESCRIPTION_PREVIEW_LENGTH = 200;

const actionReferenceProperties = {
  app_id: {
    type: "string",
    description: "Exact app ID from verbs_search_actions.",
  },
  action: {
    type: "string",
    description: "Exact action name from verbs_search_actions.",
  },
};

export const ACTION_TOOLS: readonly Tool[] = [
  {
    name: SEARCH_ACTIONS,
    title: "Search actions",
    description:
      "Search the approved actions of connected desktop apps. Actions matching more keywords come first; omit query to list them all, and give app_id to stay within one app. Use next_offset as offset with the same query to see more. Use verbs_describe_action for the full schema.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Keywords to match against actions and provider names.",
        },
        app_id: {
          type: "string",
          description:
            "App ID from verbs_list_apps. Omit to search all connected apps.",
        },
        offset: {
          type: "integer",
          minimum: 0,
          default: 0,
          description: "The next_offset from the previous page of this search.",
        },
        limit: {
          type: "integer",
          description: "Maximum number of actions to return on this page.",
          minimum: 1,
          maximum: SEARCH_MAX_LIMIT,
          default: SEARCH_DEFAULT_LIMIT,
        },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: DESCRIBE_ACTION,
    title: "Describe an action",
    description:
      "Get one approved action's full input schema, any output schema and annotations, and approval instructions.",
    inputSchema: {
      type: "object",
      properties: actionReferenceProperties,
      required: ["app_id", "action"],
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: CALL_ACTION,
    title: "Call an action",
    description:
      "Call one approved action with arguments matching its schema. If the action has confirmation 'prompt' and the bridge cannot ask via MCP form elicitation, ask the user in chat and call only if they agree. For confirmation 'always', the system asks on every call.",
    inputSchema: {
      type: "object",
      properties: {
        ...actionReferenceProperties,
        arguments: {
          type: "object",
          description:
            "Arguments matching the action's input_schema from verbs_describe_action. Omit for an empty object.",
        },
      },
      required: ["app_id", "action"],
    },
    annotations: { destructiveHint: true },
  },
];

class InvalidActionArguments extends Error {
  readonly _tag = "InvalidActionArguments" as const;
}

type ToolArguments = Readonly<Record<string, unknown>>;

function parseActionSearch(
  args: ToolArguments,
): Result<ActionSearch, InvalidActionArguments> {
  const {
    query = "",
    app_id: appId,
    offset = 0,
    limit = SEARCH_DEFAULT_LIMIT,
  } = args;
  if (typeof query !== "string")
    return err(new InvalidActionArguments("query must be a string."));
  if (appId !== undefined && (typeof appId !== "string" || appId.trim() === ""))
    return err(
      new InvalidActionArguments("app_id must be a non-empty string."),
    );
  const normalisedQuery = normaliseQuery(query);
  if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0)
    return err(
      new InvalidActionArguments("offset must be a non-negative safe integer."),
    );
  if (
    typeof limit !== "number" ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > SEARCH_MAX_LIMIT
  )
    return err(
      new InvalidActionArguments(
        `limit must be an integer from 1 to ${SEARCH_MAX_LIMIT}.`,
      ),
    );
  return ok({ normalisedQuery, appId, offset, limit });
}

function parseActionReference(
  args: ToolArguments,
): Result<ActionReference, InvalidActionArguments> {
  const { app_id: appId, action } = args;
  if (
    typeof appId !== "string" ||
    appId.trim() === "" ||
    typeof action !== "string" ||
    action.trim() === ""
  )
    return err(
      new InvalidActionArguments(
        "app_id and action must be non-empty strings from verbs_search_actions.",
      ),
    );
  return ok({ appId, action });
}

function isArgumentObject(value: unknown): value is ToolArguments {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function jsonResult(value: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(value) }],
    structuredContent: value,
  };
}

function actionSummary({ app, definition }: CatalogueAction) {
  return {
    app_id: app.appId,
    app_name: app.name,
    action: definition.name,
    title: actionTitle(definition),
    confirmation: definition.confirmation ?? "always",
  };
}

function catalogueErrorText(error: CatalogueError): string {
  switch (error._tag) {
    case "AppsUnavailable":
      return `Could not list apps: ${error.detail}`;
    case "NotConnected":
      return `Not connected to ${error.appId}. Use verbs_list_apps to check its connection.`;
    case "NotRunning":
      return `${error.app.name} is not running. Ask the user to open it.`;
    case "ActionsUnavailable":
      return `Could not list actions for ${error.app.appId}: ${error.detail}`;
    case "ActionUnavailable":
      return `Action ${error.reference.action} is not available on ${error.reference.appId}. Use verbs_search_actions to check available actions.`;
    default:
      return casesHandled(error);
  }
}

async function searchActions(
  client: ActionToolClient,
  args: ToolArguments,
): Promise<CallToolResult> {
  const parsed = parseActionSearch(args);
  if (!parsed.success) return errorResult(parsed.error.message);
  const result = await searchCatalogueActions(client, parsed.data);
  if (!result.success) return errorResult(catalogueErrorText(result.error));
  return jsonResult({
    actions: result.data.actions.map((action) => {
      const description = [...(action.definition.description ?? "")];
      return {
        ...actionSummary(action),
        description:
          description.length <= DESCRIPTION_PREVIEW_LENGTH
            ? description.join("")
            : `${description.slice(0, DESCRIPTION_PREVIEW_LENGTH - 1).join("")}…`,
      };
    }),
    next_offset: result.data.nextOffset,
    ...(result.data.skipped.length > 0
      ? { warnings: result.data.skipped.map(catalogueErrorText) }
      : {}),
  });
}

type ActionToolClient = Pick<Client, "listApps" | "listActions">;
type ActionInvoker = (
  target: CatalogueAction,
  args: ToolArguments,
) => Promise<CallToolResult>;

async function resolveAction(
  client: ActionToolClient,
  args: ToolArguments,
): Promise<Result<CatalogueAction, string>> {
  const reference = parseActionReference(args);
  if (!reference.success) return err(reference.error.message);
  const action = await lookupCatalogueAction(client, reference.data);
  return action.success ? action : err(catalogueErrorText(action.error));
}

function approvalInstructions(
  confirmation: Confirmation,
  canElicit: boolean,
): string {
  switch (confirmation) {
    case "none":
      return "No action approval is needed.";
    case "prompt":
      return canElicit
        ? "The bridge asks the user via MCP form elicitation before calling."
        : "Ask the user in chat before calling, and call only if they agree. The bridge cannot ask via MCP form elicitation.";
    case "always":
      return "The system asks the user for permission on every call.";
    default:
      return casesHandled(confirmation);
  }
}

async function describeAction(
  client: ActionToolClient,
  args: ToolArguments,
  canElicit: boolean,
): Promise<CallToolResult> {
  const target = await resolveAction(client, args);
  if (!target.success) return errorResult(target.error);
  const { definition } = target.data;
  const summary = actionSummary(target.data);
  return jsonResult({
    ...summary,
    description: definition.description ?? "",
    input_schema: definition.inputSchema,
    ...(definition.outputSchema === undefined
      ? {}
      : { output_schema: definition.outputSchema }),
    ...(definition.annotations === undefined
      ? {}
      : { annotations: definition.annotations }),
    approval: approvalInstructions(summary.confirmation, canElicit),
  });
}

async function invokeAction(
  client: ActionToolClient,
  args: ToolArguments,
  invoke: ActionInvoker,
): Promise<CallToolResult> {
  const { arguments: input = {} } = args;
  if (!isArgumentObject(input))
    return errorResult("Action arguments must be a JSON object.");
  const target = await resolveAction(client, args);
  return target.success
    ? invoke(target.data, input)
    : errorResult(target.error);
}

export function callActionTool(
  client: ActionToolClient,
  name: string,
  args: ToolArguments,
  canElicit: boolean,
  invoke: ActionInvoker,
): Promise<CallToolResult> | undefined {
  switch (name) {
    case SEARCH_ACTIONS:
      return searchActions(client, args);
    case DESCRIBE_ACTION:
      return describeAction(client, args, canElicit);
    case CALL_ACTION:
      return invokeAction(client, args, invoke);
    default:
      return undefined;
  }
}
