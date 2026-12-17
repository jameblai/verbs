import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import type { Client } from "@useverbs/sdk";
import { ACTION_TOOLS, callActionTool } from "./action-tools.ts";
import { callResult, errorResult } from "./call-result.ts";
import { actionTitle, type CatalogueAction } from "./catalogue.ts";
import { callManagementTool, MANAGEMENT_TOOLS } from "./management-tools.ts";

type UserAnswer =
  | { readonly _tag: "Approved" }
  | { readonly _tag: "Declined" }
  | { readonly _tag: "AskFailed"; readonly cause: unknown };

type BridgeClient = Pick<
  Client,
  "listApps" | "requestConnection" | "chooseApp" | "listActions" | "invoke"
>;

/** Serve the fixed MCP tools without caching the action catalogue in the session. */
export function createBridgeServer(client: BridgeClient): Server {
  const server = new Server(
    { name: "verbs-mcp", version: "0.1.0" },
    { capabilities: { tools: {} } },
  );
  const canElicit = (): boolean =>
    server.getClientCapabilities()?.elicitation?.form !== undefined;
  const askUser = async (
    { app, definition }: CatalogueAction,
    args: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
  ): Promise<UserAnswer> => {
    try {
      const answer = await server.elicitInput(
        {
          mode: "form",
          message: `Allow the assistant to call "${actionTitle(definition)}" (${definition.name}) of ${app.name} (${app.appId}) with these arguments?\n\n${JSON.stringify(args, null, 2)}`,
          requestedSchema: { type: "object", properties: {} },
        },
        { signal },
      );
      return answer.action === "accept"
        ? { _tag: "Approved" }
        : { _tag: "Declined" };
    } catch (cause) {
      return { _tag: "AskFailed", cause };
    }
  };
  const callAction = async (
    target: CatalogueAction,
    args: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
  ): Promise<CallToolResult> => {
    if (signal.aborted)
      return errorResult("Action call cancelled before invocation.");
    if (target.definition.confirmation === "prompt" && canElicit()) {
      const answer = await askUser(target, args, signal);
      switch (answer._tag) {
        case "Approved":
          break;
        case "Declined":
          return errorResult(
            "The user declined this call, so it was not made. Do not call it again unless the user asks.",
          );
        case "AskFailed":
          return errorResult(
            `Could not ask the user to approve this call, so it was not made: ${String(answer.cause)}`,
          );
      }
    }
    if (signal.aborted)
      return errorResult("Action call cancelled before invocation.");
    const outcome = await client.invoke(
      target.app.appId,
      target.definition.name,
      JSON.stringify(args),
      { signal },
    );
    return callResult(outcome, target.app.name);
  };
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: [...MANAGEMENT_TOOLS, ...ACTION_TOOLS],
  }));
  server.setRequestHandler(
    CallToolRequestSchema,
    async ({ params }, { signal }) => {
      const args = params.arguments ?? {};
      const management = callManagementTool(client, params.name, args, signal);
      if (management) return management;
      const action = callActionTool(
        client,
        params.name,
        args,
        canElicit(),
        (target, input) => callAction(target, input, signal),
      );
      if (action) return action;
      throw new McpError(
        ErrorCode.InvalidParams,
        `Unknown tool: ${params.name}`,
      );
    },
  );
  return server;
}
