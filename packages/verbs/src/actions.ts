/**
 * Action definition checks (Section 5) and app ID helpers (Sections 3, 4.1),
 * without D-Bus.
 */
import {
  CONFIRMATION_LEVELS,
  DEFAULT_CONFIRMATION,
  JSON_SCHEMA_DIALECT,
  Limits,
  type Confirmation,
} from "./constants.ts";
import { utf8Length } from "./json.ts";
import type { ActionDefinition } from "./types.ts";

/** An action kept by {@link filterActions}, with its effective confirmation level. */
export interface KeptAction {
  /** The entry exactly as the provider sent it. */
  definition: ActionDefinition;
  confirmation: Confirmation;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether a name follows the MUST rules of Section 5.2: a non-empty string of
 * at most 1024 bytes in UTF-8 without U+0000. Use {@link isRecommendedActionName}
 * for the SHOULD rules, which receivers must not enforce.
 */
export function isValidActionName(name: unknown): name is string {
  return (
    typeof name === "string" &&
    name.length > 0 &&
    !name.includes("\u0000") &&
    utf8Length(name) <= Limits.actionNameBytes
  );
}

/** Whether a name follows the MCP recommendation: 1 to 128 of `A-Za-z0-9_-.` (Section 5.2). */
export function isRecommendedActionName(name: string): boolean {
  return /^[A-Za-z0-9_.-]{1,128}$/.test(name);
}

/** The effective confirmation level: unknown or absent values mean `"always"` (Sections 5.2, 7). */
export function effectiveConfirmation(value: unknown): Confirmation {
  return (CONFIRMATION_LEVELS as readonly unknown[]).includes(value) ? (value as Confirmation) : DEFAULT_CONFIRMATION;
}

function hasObjectInputSchema(entry: Record<string, unknown>): boolean {
  const schema = entry["inputSchema"];
  return isPlainObject(schema) && schema["type"] === "object";
}

/**
 * Applies the receiver rules of Section 5.2 to a parsed action list, as the
 * broker does: drops entries that are not objects, have an invalid name or
 * lack an `inputSchema` object with type `"object"`, drops every entry whose
 * name is used more than once, and maps unknown confirmation values to
 * `"always"`. Nothing else causes an entry to be dropped. Order is kept.
 */
export function filterActions(entries: readonly unknown[]): KeptAction[] {
  const named: Record<string, unknown>[] = [];
  const counts = new Map<string, number>();
  for (const entry of entries) {
    if (!isPlainObject(entry) || !isValidActionName(entry["name"])) continue;
    named.push(entry);
    const name = entry["name"] as string;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  // SPEC-QUESTION: Section 5.2 says "when two entries have the same name, both
  // are dropped" but not whether an entry already dropped for a bad
  // inputSchema still counts. The conservative reading used here: every
  // object entry with a valid name counts, so a duplicate name drops all its
  // entries even if only one of them has a valid inputSchema.
  return named
    .filter((entry) => counts.get(entry["name"] as string) === 1 && hasObjectInputSchema(entry))
    .map((entry) => ({
      definition: entry as ActionDefinition,
      confirmation: effectiveConfirmation(entry["confirmation"]),
    }));
}

/**
 * Checks an action list a provider is about to publish against every MUST in
 * Section 5 and the size limit in Section 10, and returns the problems found
 * (empty when the list is valid). Stricter than {@link filterActions}, which
 * is what receivers apply.
 */
export function findActionListProblems(actions: readonly ActionDefinition[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  actions.forEach((action, index) => {
    const where = `action ${index} (${JSON.stringify(isPlainObject(action) ? action.name : action)})`;
    if (!isPlainObject(action)) {
      problems.push(`${where}: not an object`);
      return;
    }
    if (!isValidActionName(action.name)) {
      problems.push(`${where}: name must be a non-empty string of at most 1024 UTF-8 bytes without U+0000`);
    } else if (seen.has(action.name)) {
      problems.push(`${where}: duplicate name`);
    } else {
      seen.add(action.name);
    }
    for (const key of ["inputSchema", "outputSchema"] as const) {
      const schema: unknown = action[key];
      if (schema === undefined && key === "outputSchema") continue;
      if (!isPlainObject(schema) || schema["type"] !== "object") {
        problems.push(`${where}: ${key} must be an object schema with type "object"`);
        continue;
      }
      if (schema["$schema"] !== undefined && schema["$schema"] !== JSON_SCHEMA_DIALECT) {
        problems.push(`${where}: ${key}.$schema must be ${JSON_SCHEMA_DIALECT}`);
      }
      const ref = findExternalRef(schema);
      if (ref !== undefined) problems.push(`${where}: ${key} has a $ref outside the schema: ${ref}`);
    }
    if (action.confirmation !== undefined && !(CONFIRMATION_LEVELS as readonly unknown[]).includes(action.confirmation)) {
      problems.push(`${where}: confirmation must be one of ${CONFIRMATION_LEVELS.join(", ")}`);
    }
  });
  const size = utf8Length(JSON.stringify(actions));
  if (size > Limits.actionListBytes) {
    problems.push(`action list is ${size} bytes of JSON, over the ${Limits.actionListBytes} byte limit`);
  }
  return problems;
}

/**
 * Returns the first `$ref` that does not point inside the schema. Only
 * fragment references (`#...`) are treated as internal, which also rules out
 * references to embedded `$id`s; providers can use `#/$defs/...` instead.
 */
function findExternalRef(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findExternalRef(item);
      if (found !== undefined) return found;
    }
  } else if (isPlainObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      if ((key === "$ref" || key === "$dynamicRef") && typeof item === "string" && !item.startsWith("#")) return item;
      const found = findExternalRef(item);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/**
 * Whether a string is a valid D-Bus well-known bus name, as app IDs must be
 * (Sections 3, 4.1).
 */
export function isValidBusName(name: string): boolean {
  if (name.length === 0 || name.length > 255 || name.startsWith(".") || name.startsWith(":")) return false;
  const elements = name.split(".");
  if (elements.length < 2) return false;
  return elements.every((element) => /^[A-Za-z_-][A-Za-z0-9_-]*$/.test(element));
}

/**
 * The object path of an application's `org.freedesktop.Application` interface,
 * where providers export the provider interface (Section 4.1): the app ID with
 * `.` replaced by `/` and `-` by `_`, prefixed with `/`.
 */
export function appIdToObjectPath(appId: string): string {
  if (!isValidBusName(appId)) throw new TypeError(`not a valid app ID: ${JSON.stringify(appId)}`);
  return "/" + appId.replaceAll(".", "/").replaceAll("-", "_");
}
