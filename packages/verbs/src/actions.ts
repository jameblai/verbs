import { CONFIRMATION_LEVELS, Limits, type Confirmation } from "./constants.ts";
import { InvalidAppId, InvalidReply } from "./errors.ts";
import { isJsonObject, isPlainObject, parseJson, utf8Length } from "./json.ts";
import { err, ok, type Result } from "./result.ts";
import type {
  ActionAnnotations,
  ActionDefinition,
  JsonValue,
  ObjectSchema,
} from "./types.ts";

declare const appIdBrand: unique symbol;

export type AppId = string & { readonly [appIdBrand]: true };

function isValidBusName(name: string): name is AppId {
  const elements = name.split(".");
  return (
    name.length <= 255 &&
    elements.length >= 2 &&
    elements.every((element) => /^[A-Za-z_-][A-Za-z0-9_-]*$/.test(element))
  );
}

export function parseAppId(appId: string): Result<AppId, InvalidAppId> {
  return isValidBusName(appId) ? ok(appId) : err(new InvalidAppId(appId));
}

export function appIdToObjectPath(appId: AppId): string {
  return "/" + appId.replaceAll(".", "/").replaceAll("-", "_");
}

export function isValidActionName(name: string): boolean {
  return (
    name.length > 0 &&
    !name.includes("\u0000") &&
    utf8Length(name) <= Limits.actionNameBytes
  );
}

export function isConfirmation(value: unknown): value is Confirmation {
  return CONFIRMATION_LEVELS.some((level) => level === value);
}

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

export function parseActionList(
  text: string,
): Result<ActionDefinition[], InvalidReply> {
  const list = parseJson(text);
  if (!Array.isArray(list))
    return err(
      new InvalidReply("ListActions", "the action list is not a JSON array"),
    );
  const entries = list.filter(isJsonObject);
  const counts = new Map<string, number>();
  for (const { name } of entries)
    if (typeof name === "string" && isValidActionName(name))
      counts.set(name, (counts.get(name) ?? 0) + 1);
  const definitions = entries.flatMap((entry) => {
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
  return ok(definitions);
}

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
