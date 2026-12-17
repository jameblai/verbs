import { err, ok, type Result } from "@useverbs/sdk";
import { UsageError } from "./errors.ts";

export function callArguments(
  json: string | undefined,
  pairs: readonly string[],
): Result<string, UsageError> {
  if (json !== undefined && pairs.length > 0)
    return err(
      new UsageError("give arguments as JSON or with --arg, not both"),
    );
  if (json !== undefined)
    return isJsonObject(json)
      ? ok(json)
      : err(new UsageError(`arguments are not a JSON object: ${json}`));
  const members = new Map<string, string>();
  for (const pair of pairs) {
    const member = parsePair(pair);
    if (!member.success) return member;
    const [key, value] = member.data;
    if (members.has(key))
      return err(new UsageError(`--arg ${key} given twice`));
    members.set(key, value);
  }
  return ok(
    `{${[...members].map(([key, value]) => `${JSON.stringify(key)}:${value}`).join(",")}}`,
  );
}

function parsePair(
  pair: string,
): Result<readonly [string, string], UsageError> {
  const equals = pair.indexOf("=");
  if (equals <= 0)
    return err(new UsageError(`--arg needs key=value or key:=JSON: ${pair}`));
  const value = pair.slice(equals + 1);
  if (pair[equals - 1] !== ":")
    return ok([pair.slice(0, equals), JSON.stringify(value)]);
  const key = pair.slice(0, equals - 1);
  if (key === "") return err(new UsageError(`--arg needs a key: ${pair}`));
  return parseJson(value).success
    ? ok([key, value])
    : err(new UsageError(`--arg ${key}:= is not JSON: ${value}`));
}

function isJsonObject(text: string): boolean {
  const parsed = parseJson(text);
  return (
    parsed.success &&
    typeof parsed.data === "object" &&
    parsed.data !== null &&
    !Array.isArray(parsed.data)
  );
}

function parseJson(text: string): Result<unknown, SyntaxError> {
  try {
    return ok(JSON.parse(text));
  } catch (error) {
    return err(
      error instanceof SyntaxError ? error : new SyntaxError(String(error)),
    );
  }
}
