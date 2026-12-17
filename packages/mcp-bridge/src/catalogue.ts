import {
  err,
  ok,
  type ActionDefinition,
  type AppInfo,
  type Client,
  type Result,
} from "@useverbs/sdk";

export type CatalogueAction = {
  readonly app: AppInfo;
  readonly definition: ActionDefinition;
};

export type ActionReference = {
  readonly appId: string;
  readonly action: string;
};

export type ActionSearch = {
  readonly normalisedQuery: string;
  readonly appId: string | undefined;
  readonly offset: number;
  readonly limit: number;
};

type CatalogueClient = Pick<Client, "listApps" | "listActions">;

export type CatalogueError =
  | { readonly _tag: "AppsUnavailable"; readonly detail: string }
  | { readonly _tag: "NotConnected"; readonly appId: string }
  | { readonly _tag: "NotRunning"; readonly app: AppInfo }
  | {
      readonly _tag: "ActionsUnavailable";
      readonly app: AppInfo;
      readonly detail: string;
    }
  | { readonly _tag: "ActionUnavailable"; readonly reference: ActionReference };

export type ActionPage = {
  readonly actions: readonly CatalogueAction[];
  readonly nextOffset: number | null;
  readonly skipped: readonly CatalogueError[];
};

async function listAppActions(
  client: CatalogueClient,
  app: AppInfo,
): Promise<Result<CatalogueAction[], CatalogueError>> {
  const actions = await client.listActions(app.appId);
  return actions.success
    ? ok(actions.data.map((definition) => ({ app, definition })))
    : err({ _tag: "ActionsUnavailable", app, detail: actions.error.message });
}

async function listConnectedApps(
  client: CatalogueClient,
): Promise<Result<AppInfo[], CatalogueError>> {
  const apps = await client.listApps();
  return apps.success
    ? ok(apps.data.filter((app) => app.connected))
    : err({ _tag: "AppsUnavailable", detail: apps.error.message });
}

function runningApp(
  apps: readonly AppInfo[],
  appId: string,
): Result<AppInfo, CatalogueError> {
  const app = apps.find((candidate) => candidate.appId === appId);
  if (app === undefined) return err({ _tag: "NotConnected", appId });
  return app.running === false ? err({ _tag: "NotRunning", app }) : ok(app);
}

export async function lookupCatalogueAction(
  client: CatalogueClient,
  reference: ActionReference,
): Promise<Result<CatalogueAction, CatalogueError>> {
  const apps = await listConnectedApps(client);
  if (!apps.success) return apps;
  const app = runningApp(apps.data, reference.appId);
  if (!app.success) return app;
  const actions = await listAppActions(client, app.data);
  if (!actions.success) return actions;
  const action = actions.data.find(
    ({ definition }) => definition.name === reference.action,
  );
  return action === undefined
    ? err({ _tag: "ActionUnavailable", reference })
    : ok(action);
}

export const normaliseQuery = (value: string): string =>
  value.toLowerCase().replace(/[_-]/g, " ").trim().replace(/\s+/g, " ");

export const actionTitle = (definition: ActionDefinition): string =>
  definition.title ?? definition.annotations?.title ?? definition.name;

function matchedWords(action: CatalogueAction, words: readonly string[]) {
  const text = normaliseQuery(
    [
      action.definition.name,
      actionTitle(action.definition),
      action.app.appId,
      action.app.name,
      action.definition.description ?? "",
    ].join(" "),
  );
  return words.filter((word) => text.includes(word)).length;
}

const compareNames = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

export async function searchCatalogueActions(
  client: CatalogueClient,
  search: ActionSearch,
): Promise<Result<ActionPage, CatalogueError>> {
  const apps = await listConnectedApps(client);
  if (!apps.success) return apps;
  let selected: readonly AppInfo[];
  const skipped: CatalogueError[] = [];
  if (search.appId === undefined) {
    selected = apps.data.filter((app) => app.running !== false);
    for (const app of apps.data)
      if (app.running === false) skipped.push({ _tag: "NotRunning", app });
  } else {
    const app = runningApp(apps.data, search.appId);
    if (!app.success) return app;
    selected = [app.data];
  }
  const results = await Promise.all(
    selected.map((app) => listAppActions(client, app)),
  );
  const failures = results.flatMap((result) =>
    result.success ? [] : [result.error],
  );
  const [firstFailure] = failures;
  if (firstFailure !== undefined && failures.length === results.length)
    return err(firstFailure);
  skipped.push(...failures);
  const words = [...new Set(search.normalisedQuery.split(" "))].filter(
    (word) => word !== "",
  );
  const matches = results
    .flatMap((result) => (result.success ? result.data : []))
    .map((action) => ({ action, score: matchedWords(action, words) }))
    .filter(({ score }) => words.length === 0 || score > 0)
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
    skipped,
  });
}
