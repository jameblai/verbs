/**
 * Types for action definitions (Section 5.1) and results (Section 5.4).
 */
import type { Confirmation } from "./constants.ts";

/** A JSON value. */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
/** A JSON object. */
export type JsonObject = { [key: string]: JsonValue };

/** A JSON Schema 2020-12 object schema, as used for `inputSchema` and `outputSchema`. */
export interface ObjectSchema {
  type: "object";
  $schema?: string;
  properties?: { [name: string]: JsonValue };
  required?: string[];
  [keyword: string]: unknown;
}

/** Behaviour hints (Section 5.1). Not guarantees. */
export interface ActionAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
  [key: string]: unknown;
}

/** An action definition, derived from the MCP `Tool` definition (Section 5.1). */
export interface ActionDefinition {
  /** Identifier, unique within the provider. */
  name: string;
  /** Human-readable name, such as "Send email". */
  title?: string;
  /** What the action does and when to use it. */
  description?: string;
  /** JSON Schema for the arguments; `type` is `"object"`. */
  inputSchema: ObjectSchema;
  /** JSON Schema for `structuredContent`; `type` is `"object"`. */
  outputSchema?: ObjectSchema;
  annotations?: ActionAnnotations;
  /** Defaults to `"always"` (Section 7). */
  confirmation?: Confirmation;
  /** MCP icons, passed to clients unchanged. */
  icons?: JsonValue[];
  /** MCP metadata, passed to clients unchanged. */
  _meta?: JsonObject;
  [key: string]: unknown;
}

/** An MCP content block. Only `type` is interpreted by this library. */
export interface ContentBlock {
  type: string;
  [key: string]: unknown;
}

/** A call result in the shape of an MCP `CallToolResult` (Section 5.4). */
export interface CallToolResult {
  content: ContentBlock[];
  /** MUST match the action's `outputSchema` when one is declared. */
  structuredContent?: JsonObject;
  /** Set when the action ran but failed. */
  isError?: boolean;
  [key: string]: unknown;
}

/** A result with one text block. */
export function textResult(text: string, structuredContent?: JsonObject): CallToolResult {
  const result: CallToolResult = { content: [{ type: "text", text }] };
  if (structuredContent !== undefined) result.structuredContent = structuredContent;
  return result;
}

/** A result for an action that ran but failed (`isError: true`). */
export function errorResult(text: string): CallToolResult {
  return { content: [{ type: "text", text }], isError: true };
}
