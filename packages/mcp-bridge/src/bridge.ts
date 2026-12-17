import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import type { Client } from "@useverbs/sdk";
import type { PromptAsker } from "./action-tool.ts";
import { callResult, errorResult } from "./call-result.ts";
import {
  EMPTY_CATALOG,
  loadCatalog,
  type Catalog,
  type ToolTarget,
} from "./catalog.ts";
import { callManagementTool, MANAGEMENT_TOOLS } from "./management-tools.ts";

type UserAnswer =
  | { readonly _tag: "Approved" }
  | { readonly _tag: "Declined" }
  | { readonly _tag: "AskFailed"; readonly cause: unknown };

export function createBridgeServer(
  client: Client,
  warn: (message: string) => void,
): Server {
  const server = new Server(
    { name: "verbs-mcp", version: "0.1.0" },
    { capabilities: { tools: { listChanged: true } } },
  );
  const promptAsker = (): PromptAsker =>
    server.getClientCapabilities()?.elicitation?.form === undefined
      ? "assistant"
      : "bridge";
  let latest: Catalog = EMPTY_CATALOG;
  const refresh = async (): Promise<Catalog> => {
    const catalog = await loadCatalog(client, promptAsker(), warn);
    if (!catalog.success) {
      warn(`could not list apps: ${catalog.error.message}`);
      return EMPTY_CATALOG;
    }
    latest = catalog.data;
    return catalog.data;
  };
  const askUser = async (
    target: ToolTarget,
    args: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
  ): Promise<UserAnswer> => {
    try {
      const answer = await server.elicitInput(
        {
          mode: "form",
          message: `Allow the assistant to call "${target.title}" (${target.action}) of ${target.appName} (${target.appId}) with these arguments?\n\n${JSON.stringify(args, null, 2)}`,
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
    target: ToolTarget,
    args: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
  ): Promise<CallToolResult> => {
    if (target.confirmation === "prompt" && promptAsker() === "bridge") {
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
    const outcome = await client.invoke(
      target.appId,
      target.action,
      JSON.stringify(args),
      { signal },
    );
    return callResult(outcome, target.appName);
  };
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [...MANAGEMENT_TOOLS, ...(await refresh()).tools],
  }));
  server.setRequestHandler(
    CallToolRequestSchema,
    async ({ params }, { signal }) => {
      const args = params.arguments ?? {};
      const management = callManagementTool(client, params.name, args, signal);
      if (management) return management;
      const target =
        latest.targets.get(params.name) ??
        (await refresh()).targets.get(params.name);
      if (!target)
        throw new McpError(
          ErrorCode.InvalidParams,
          `Unknown tool: ${params.name}`,
        );
      return callAction(target, args, signal);
    },
  );
  const announce = (): void => {
    server
      .sendToolListChanged()
      .catch((error: unknown) =>
        warn(`could not announce changed tools: ${String(error)}`),
      );
  };
  client
    .on("actionsChanged", announce)
    .on("connectionChanged", announce)
    .on("brokerChanged", announce);
  return server;
}
