import { CONFIRMATION_LEVELS, Limits, type Confirmation } from "./constants.ts";
import { InvalidAppId } from "./errors.ts";
import { isJsonObject, isPlainObject, parseJson, utf8Length } from "./json.ts";
import { err, ok, type Result } from "./result.ts";
import type {
  ActionAnnotations,
  ActionDefinition,
  JsonValue,
  ObjectSchema,
} from "./types.ts";

declare const appIdBrand: unique symbol;

/** An app ID that is a valid D-Bus well-known bus name, as providers need (Section 4.1). */
export type AppId = string & { readonly [appIdBrand]: true };

function isValidBusName(name: string): name is AppId {
  const elements = name.split(".");
  return (
    name.length <= 255 &&
    elements.length >= 2 &&
    elements.every((element) => /^[A-Za-z_-][A-Za-z0-9_-]*$/.test(element))
  );
}

/** Parses an app ID, which must be a valid D-Bus well-known bus name (Section 4.1). */
export function parseAppId(appId: string): Result<AppId, InvalidAppId> {
  return isValidBusName(appId) ? ok(appId) : err(new InvalidAppId(appId));
}

/** The app ID's `org.freedesktop.Application` object path: `.` becomes `/` and `-` becomes `_` (Section 4.1). */
export function appIdToObjectPath(appId: AppId): string {
  return "/" + appId.replaceAll(".", "/").replaceAll("-", "_");
}

/** Whether an action name is allowed: not empty, at most 1024 bytes of UTF-8 and without U+0000 (Section 5.2). */
export function isValidActionName(name: string): boolean {
  return (
    name.length > 0 &&
    !name.includes("\u0000") &&
    utf8Length(name) <= Limits.actionNameBytes
  );
}

/** Whether a value is a known confirmation level (Section 7). */
export function isConfirmation(value: unknown): value is Confirmation {
  return CONFIRMATION_LEVELS.some((level) => level === value);
}

/** Whether a JSON value is a schema whose root has `type: "object"`. */
export function isObjectSchema(
  value: JsonValue | undefined,
): value is ObjectSchema {
  return isJsonObject(value) && value["type"] === "object";
}

const HINTS = [
  "readOnlyHint",
  "destructiveHint",
  "idempotentHint",
  "openWorldHint",
] as const;

function isAnnotations(
  value: JsonValue | undefined,
): value is ActionAnnotations {
  return (
    isJsonObject(value) &&
    ["string", "undefined"].includes(typeof value["title"]) &&
    HINTS.every((hint) => ["boolean", "undefined"].includes(typeof value[hint]))
  );
}

/**
 * Parses an action list as the broker sends it, applying the rules of
 * Section 5.2: entries that are not objects, have an invalid or duplicated
 * name or have no object `inputSchema` are dropped. Known optional fields of
 * the wrong type, and unknown `confirmation` values, are left out; other
 * fields are kept. Returns undefined unless the text is a JSON array.
 */
export function parseActionList(text: string): ActionDefinition[] | undefined {
  const list = parseJson(text);
  if (!Array.isArray(list)) return undefined;
  const entries = list.filter(isJsonObject);
  const counts = new Map<string, number>();
  for (const { name } of entries)
    if (typeof name === "string" && isValidActionName(name))
      counts.set(name, (counts.get(name) ?? 0) + 1);
  return entries.flatMap((entry) => {
    const {
      name,
      inputSchema,
      title,
      description,
      outputSchema,
      annotations,
      confirmation,
      ...rest
    } = entry;
    if (
      typeof name !== "string" ||
      counts.get(name) !== 1 ||
      !isObjectSchema(inputSchema)
    )
      return [];
    const definition: ActionDefinition = {
      ...rest,
      name,
      inputSchema,
      ...(typeof title === "string" && { title }),
      ...(typeof description === "string" && { description }),
      ...(isObjectSchema(outputSchema) && { outputSchema }),
      ...(isAnnotations(annotations) && { annotations }),
      ...(isConfirmation(confirmation) && { confirmation }),
    };
    return [definition];
  });
}

/** Finds a `$ref` or `$dynamicRef` that points outside the schema (Section 5.1). */
export function findNonFragmentRef(value: unknown): string | undefined {
  if (!isPlainObject(value) && !Array.isArray(value)) return undefined;
  for (const [key, item] of Object.entries(value)) {
    if (
      (key === "$ref" || key === "$dynamicRef") &&
      typeof item === "string" &&
      !item.startsWith("#")
    )
      return item;
    const found = findNonFragmentRef(item);
    if (found !== undefined) return found;
  }
  return undefined;
}
