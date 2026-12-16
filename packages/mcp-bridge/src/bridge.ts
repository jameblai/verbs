import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import type { Client } from "@verbs/verbs";
import { callResult } from "./call-result.ts";
import { loadCatalog, type Catalog } from "./catalog.ts";
import { callManagementTool, MANAGEMENT_TOOLS } from "./management-tools.ts";

/**
 * Creates an MCP server whose tools are the approved actions of every
 * connected provider, plus the management tools. It announces
 * `tools/list_changed` whenever the broker reports changed actions or
 * connections, or restarts.
 *
 * @param client - The Verbs client; the caller closes it.
 * @param warn - Receives problems the MCP client is not told about.
 * @returns The server, ready to connect to a transport.
 */
export function createBridgeServer(
  client: Client,
  warn: (message: string) => void,
): Server {
  const server = new Server(
    { name: "verbs-mcp", version: "0.1.0" },
    { capabilities: { tools: { listChanged: true } } },
  );
  let latest: Catalog = { tools: [], targets: new Map() };
  const refresh = async (): Promise<Catalog> => {
    const catalog = await loadCatalog(client, warn);
    if (catalog.success) latest = catalog.data;
    else warn(`could not list apps: ${catalog.error.message}`);
    return catalog.success ? catalog.data : { tools: [], targets: new Map() };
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
      const outcome = await client.invoke(
        target.appId,
        target.action,
        JSON.stringify(args),
        { signal },
      );
      return callResult(outcome, target.appName);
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
