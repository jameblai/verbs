import type { Confirmation } from "./constants.ts";

/** Any JSON value. */
export type JsonValue =
  string | number | boolean | null | readonly JsonValue[] | JsonObject;

/** A JSON object. */
export type JsonObject = { readonly [key: string]: JsonValue };

/** A JSON Schema 2020-12 schema whose root has `type: "object"`, as used for `inputSchema` and `outputSchema`. */
export type ObjectSchema = JsonObject & { readonly type: "object" };

/** Behaviour hints (Section 5.1). Not guarantees. */
export type ActionAnnotations = JsonObject & {
  readonly title?: string;
  readonly readOnlyHint?: boolean;
  readonly destructiveHint?: boolean;
  readonly idempotentHint?: boolean;
  readonly openWorldHint?: boolean;
};

/**
 * An action definition (Section 5.1). Mirrors the MCP `Tool`. Fields this
 * library does not know, such as `icons` and `_meta`, are passed on
 * unchanged.
 */
export type ActionDefinition = JsonObject & {
  /** Identifier, unique within the provider. */
  readonly name: string;
  /** Human-readable name, such as "Send email". */
  readonly title?: string;
  /** What the action does and when to use it. */
  readonly description?: string;
  /** JSON Schema for the arguments. */
  readonly inputSchema: ObjectSchema;
  /** JSON Schema for `structuredContent`. */
  readonly outputSchema?: ObjectSchema;
  /** Behaviour hints. */
  readonly annotations?: ActionAnnotations;
  /** Absent means `"always"` (Section 7). */
  readonly confirmation?: Confirmation;
};

/** An MCP content block. */
export type ContentBlock = JsonObject & { readonly type: string };

/** A call result in the shape of an MCP `CallToolResult` (Section 5.4). */
export type CallToolResult = JsonObject & {
  /** The result as MCP content blocks. */
  readonly content: readonly ContentBlock[];
  /** The result as an object matching the action's `outputSchema`. */
  readonly structuredContent?: JsonObject;
  /** Set when the action ran but failed. */
  readonly isError?: boolean;
};
