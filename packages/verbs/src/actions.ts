import { CONFIRMATION_LEVELS, Limits, type Confirmation } from "./constants.ts";
import { utf8Length } from "./json.ts";
import type { ActionDefinition } from "./types.ts";

export interface KeptAction {
  definition: ActionDefinition;
  confirmation: Confirmation;
}

export function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isValidActionName(name: unknown): name is string {
  return (
    typeof name === "string" &&
    name.length > 0 &&
    !name.includes("\u0000") &&
    utf8Length(name) <= Limits.actionNameBytes
  );
}

export function isConfirmation(value: unknown): value is Confirmation {
  return (CONFIRMATION_LEVELS as readonly unknown[]).includes(value);
}

export function filterActions(entries: readonly unknown[]): KeptAction[] {
  const named = entries.filter(
    (entry) => isPlainObject(entry) && isValidActionName(entry["name"]),
  ) as ActionDefinition[];
  const counts = new Map<string, number>();
  for (const { name } of named) counts.set(name, (counts.get(name) ?? 0) + 1);
  return named
    .filter(
      (entry) =>
        counts.get(entry.name) === 1 &&
        isPlainObject(entry.inputSchema) &&
        entry.inputSchema.type === "object",
    )
    .map((definition) => ({
      definition,
      confirmation: isConfirmation(definition.confirmation)
        ? definition.confirmation
        : "always",
    }));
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

export function isValidBusName(name: string): boolean {
  const elements = name.split(".");
  return (
    name.length <= 255 &&
    elements.length >= 2 &&
    elements.every((element) => /^[A-Za-z_-][A-Za-z0-9_-]*$/.test(element))
  );
}

export function appIdToObjectPath(appId: string): string {
  if (!isValidBusName(appId))
    throw new TypeError(`not a valid app ID: ${JSON.stringify(appId)}`);
  return "/" + appId.replaceAll(".", "/").replaceAll("-", "_");
}
