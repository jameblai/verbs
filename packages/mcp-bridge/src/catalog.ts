import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import {
  ok,
  type Client,
  type Confirmation,
  type ListAppsError,
  type Result,
} from "@useverbs/sdk";
import { actionTool, confirmationOf, type PromptAsker } from "./action-tool.ts";
import { nameTools, type ActionRef } from "./tool-name.ts";

export interface ToolTarget extends ActionRef {
  readonly appName: string;
  readonly title: string;
  readonly confirmation: Confirmation;
}

export interface Catalog {
  readonly tools: readonly Tool[];
  readonly targets: ReadonlyMap<string, ToolTarget>;
}

export const EMPTY_CATALOG: Catalog = { tools: [], targets: new Map() };

export async function loadCatalog(
  client: Pick<Client, "listApps" | "listActions">,
  promptAsker: PromptAsker,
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
        title: definition.title ?? definition.name,
        confirmation: confirmationOf(definition),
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
      promptAsker,
    );
    if (!tool.success) {
      warn(`left out ${tool.error.message}`);
      continue;
    }
    tools.push(tool.data);
    targets.set(name, target);
  }
  return ok({ tools, targets });
}
