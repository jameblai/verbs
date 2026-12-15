import type { Confirmation } from "./constants.ts";

export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

/** A JSON Schema 2020-12 schema whose root has `type: "object"`, as used for `inputSchema` and `outputSchema`. */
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

/** An action definition (Section 5.1), as a provider lists it. Mirrors the MCP `Tool`. */
export interface ActionDefinition {
  name: string;
  title?: string;
  description?: string;
  inputSchema: ObjectSchema;
  outputSchema?: ObjectSchema;
  annotations?: ActionAnnotations;
  /** Absent or unknown values mean `"always"` (Section 7). */
  confirmation?: Confirmation;
  icons?: JsonValue[];
  _meta?: JsonObject;
  [key: string]: unknown;
}

/** An MCP content block. */
export interface ContentBlock {
  type: string;
  [key: string]: unknown;
}

/** A call result in the shape of an MCP `CallToolResult` (Section 5.4). */
export interface CallToolResult {
  content: ContentBlock[];
  structuredContent?: JsonObject;
  /** Set when the action ran but failed. */
  isError?: boolean;
  [key: string]: unknown;
}
