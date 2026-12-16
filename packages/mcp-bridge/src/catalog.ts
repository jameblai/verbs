import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { Client, ListAppsError, Result } from "@verbs/verbs";
import { actionTool } from "./action-tool.ts";
import { nameTools, type ActionRef } from "./tool-name.ts";

/** An action a tool calls. */
export interface ToolTarget extends ActionRef {
  /** The provider's display name. */
  readonly appName: string;
}

/** The tools for every approved action of every connected provider. */
export interface Catalog {
  /** The tools, in the order of `ListApps` and `ListActions`. */
  readonly tools: readonly Tool[];
  /** The action each tool name calls. */
  readonly targets: ReadonlyMap<string, ToolTarget>;
}

/**
 * Lists the approved actions of every connected provider as MCP tools.
 * Providers whose actions cannot be listed, and actions that are not valid
 * MCP tools, are reported to `warn` and left out.
 *
 * @param client - The Verbs client.
 * @param warn - Receives what was left out and why.
 * @returns The catalog, or why the providers could not be listed.
 */
export async function loadCatalog(
  client: Pick<Client, "listApps" | "listActions">,
  warn: (message: string) => void,
): Promise<Result<Catalog, ListAppsError>> {
  const apps = await client.listApps();
  if (!apps.success) return apps;
  const listed = await Promise.all(
    apps.data
      .filter((app) => app.connected)
      .map(async (app) => ({
        app,
        actions: await client.listActions(app.appId),
      })),
  );
  const refs = listed.flatMap(({ app, actions }) => {
    if (actions.success)
      return actions.data.map((definition) => ({
        appId: app.appId,
        action: definition.name,
        appName: app.name,
        definition,
      }));
    warn(`left out ${app.appId}: ${actions.error.message}`);
    return [];
  });
  const tools: Tool[] = [];
  const targets = new Map<string, ToolTarget>();
  for (const [name, { definition, ...target }] of nameTools(refs)) {
    const tool = actionTool(
      name,
      { appId: target.appId, name: target.appName },
      definition,
    );
    if (!tool.success) {
      warn(`left out ${tool.error.message}`);
      continue;
    }
    tools.push(tool.data);
    targets.set(name, target);
  }
  return { success: true, data: { tools, targets } };
}
