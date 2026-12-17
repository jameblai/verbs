import {
  err,
  ok,
  type ActionDefinition,
  type AppInfo,
  type Client,
  type Result,
} from "@useverbs/sdk";

/** An approved action paired with its provider details. */
export type CatalogueAction = {
  readonly app: AppInfo;
  readonly definition: ActionDefinition;
};

/** Identify one action within its provider. */
export type ActionReference = {
  readonly appId: string;
  readonly action: string;
};

/** Search the current approved catalogue; an offset is not a snapshot. */
export type ActionSearch = {
  readonly normalisedQuery: string;
  readonly appId: string | undefined;
  readonly offset: number;
  readonly limit: number;
};

type CatalogueClient = Pick<Client, "listApps" | "listActions">;

class ActionCatalogueError extends Error {
  readonly _tag = "ActionCatalogueError" as const;
}

async function listAppActions(
  client: CatalogueClient,
  app: AppInfo,
): Promise<Result<CatalogueAction[], ActionCatalogueError>> {
  const actions = await client.listActions(app.appId);
  return actions.success
    ? ok(actions.data.map((definition) => ({ app, definition })))
    : err(
        new ActionCatalogueError(
          `Could not list actions for ${app.appId}: ${actions.error.message}`,
        ),
      );
}

function connectedApp(
  apps: readonly AppInfo[],
  appId: string,
): Result<AppInfo, ActionCatalogueError> {
  const app = apps.find((candidate) => candidate.appId === appId);
  if (!app?.connected)
    return err(
      new ActionCatalogueError(
        `Not connected to ${appId}. Use verbs_list_apps to check its connection.`,
      ),
    );
  if (app.running === false)
    return err(
      new ActionCatalogueError(
        `${app.name} is not running. Ask the user to open it.`,
      ),
    );
  return ok(app);
}

/** Look up an exact action in current broker state, including its confirmation level. */
export async function lookupCatalogueAction(
  client: CatalogueClient,
  reference: ActionReference,
): Promise<Result<CatalogueAction, ActionCatalogueError>> {
  const apps = await client.listApps();
  if (!apps.success)
    return err(
      new ActionCatalogueError(`Could not list apps: ${apps.error.message}`),
    );
  const app = connectedApp(apps.data, reference.appId);
  if (!app.success) return app;
  const actions = await listAppActions(client, app.data);
  if (!actions.success) return actions;
  const action = actions.data.find(
    ({ definition }) => definition.name === reference.action,
  );
  return action === undefined
    ? err(
        new ActionCatalogueError(
          `Action ${reference.action} is not available on ${reference.appId}. Use verbs_search_actions to check available actions.`,
        ),
      )
    : ok(action);
}

/** Treat spaces, underscores, and hyphens as equivalent word separators. */
export const normaliseQuery = (value: string): string =>
  value.toLowerCase().replace(/[_-]/g, " ").trim().replace(/\s+/g, " ");

/** Choose the title shown in search, describe, and approval prompts. */
export const actionTitle = (definition: ActionDefinition): string =>
  definition.title ?? definition.annotations?.title ?? definition.name;

function matchScore(
  action: CatalogueAction,
  query: string,
  words: readonly string[],
): number {
  const name = normaliseQuery(action.definition.name);
  const title = normaliseQuery(actionTitle(action.definition));
  const app = normaliseQuery(`${action.app.appId} ${action.app.name}`);
  const description = normaliseQuery(action.definition.description ?? "");
  let score = query !== "" && name === query ? 8 * words.length : 0;
  for (const word of words) {
    if (name.includes(word)) score += 4;
    else if (title.includes(word)) score += 3;
    else if (app.includes(word)) score += 2;
    else if (description.includes(word)) score += 1;
    else return -1;
  }
  return score;
}

const compareNames = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

/** Fetch fresh approved actions and return a bounded, deterministically ranked page. */
export async function searchCatalogueActions(
  client: CatalogueClient,
  search: ActionSearch,
): Promise<
  Result<
    {
      readonly actions: readonly CatalogueAction[];
      readonly nextOffset: number | null;
      readonly warnings: readonly string[];
    },
    ActionCatalogueError
  >
> {
  const apps = await client.listApps();
  if (!apps.success)
    return err(
      new ActionCatalogueError(`Could not list apps: ${apps.error.message}`),
    );
  let selected: AppInfo[];
  if (search.appId !== undefined) {
    const app = connectedApp(apps.data, search.appId);
    if (!app.success) return app;
    selected = [app.data];
  } else {
    selected = apps.data.filter(
      (app) => app.connected && app.running !== false,
    );
  }
  const results = await Promise.all(
    selected.map((app) => listAppActions(client, app)),
  );
  const warnings = results.flatMap((result) =>
    result.success ? [] : [result.error.message],
  );
  if (warnings.length > 0 && warnings.length === results.length)
    return err(new ActionCatalogueError(warnings.join("\n")));
  const { normalisedQuery: query } = search;
  const words = query === "" ? [] : [...new Set(query.split(" "))];
  const matches = results
    .flatMap((result) => (result.success ? result.data : []))
    .map((action) => ({ action, score: matchScore(action, query, words) }))
    .filter(({ score }) => score >= 0)
    .toSorted(
      (left, right) =>
        right.score - left.score ||
        compareNames(left.action.app.appId, right.action.app.appId) ||
        compareNames(left.action.definition.name, right.action.definition.name),
    );
  const end = search.offset + search.limit;
  return ok({
    actions: matches.slice(search.offset, end).map(({ action }) => action),
    nextOffset: end < matches.length ? end : null,
    warnings,
  });
}
