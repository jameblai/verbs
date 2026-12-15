import { findNonFragmentRef, isConfirmation } from "./actions.ts";
import { JSON_SCHEMA_DIALECT, type Confirmation } from "./constants.ts";
import { ActionError } from "./errors.ts";
import type {
  StandardJSONSchemaV1,
  StandardSchemaV1,
} from "./standard-schema.ts";
import type {
  ActionAnnotations,
  ActionDefinition,
  CallToolResult,
  JsonObject,
  ObjectSchema,
} from "./types.ts";

/**
 * A schema for an action's arguments or structured result: any Standard
 * Schema that can also produce JSON Schema, such as Zod 4.2+, ArkType
 * 2.1.28+, Valibot through `toStandardJsonSchema` from
 * `@valibot/to-json-schema`, or {@link fromJsonSchema}. Its root must be an
 * object.
 */
export type ActionSchema<Input = unknown, Output = Input> = StandardSchemaV1<
  Input,
  Output
> &
  StandardJSONSchemaV1<Input, Output>;

type DefinitionWithoutName = {
  [
    K in keyof ActionDefinition as K extends "name" ? never : K
  ]: ActionDefinition[K];
};

/** What a handler learns about a call (Section 9.4). */
export interface ActionContext {
  /** App ID of the calling client, for display and logging only. The broker has already checked access. */
  callerAppId: string;
  /** Activation token the client passed, for raising a window. */
  activationToken: string | undefined;
  /** The arguments exactly as the client wrote them, for numbers beyond double precision. */
  rawArguments: string;
  /** Aborted when the provider closes or the broker exits, since the result can no longer be delivered. */
  signal: AbortSignal;
}

type HandlerResult<Output extends ActionSchema | undefined> =
  | string
  | (Output extends ActionSchema ? StandardSchemaV1.InferInput<Output> : never);

/** Options for {@link defineAction}. */
export interface ActionOptions<
  Input extends ActionSchema,
  Output extends ActionSchema | undefined,
> {
  /** Human-readable name in the session's language, such as "Send email". */
  title?: string;
  /** What the action does and when to use it, for clients and users alike. */
  description?: string;
  /** Schema for the arguments. Calls whose arguments do not match get an `isError` result without reaching the handler. */
  input: Input;
  /** Schema for the structured result. Required for handlers that return objects. */
  output?: Output;
  annotations?: ActionAnnotations;
  /** Defaults to `"always"` (Section 7). */
  confirmation?: Confirmation;
  /**
   * Runs the action. A string becomes the text of the result. An object is
   * checked against `output` and sent as `structuredContent` with a JSON text
   * copy. Throw {@link ActionError} for an `isError` result; anything else
   * thrown ends the call with reason `failed` and goes to `onError`.
   */
  handler(
    args: StandardSchemaV1.InferOutput<Input>,
    context: ActionContext,
  ): HandlerResult<Output> | Promise<HandlerResult<Output>>;
}

/** An action made by {@link defineAction}, ready to pass to `createProvider`. */
export interface Action {
  /** The action definition without its name, which is its key in the provider's actions. */
  readonly definition: DefinitionWithoutName;
  /**
   * Validates the arguments, runs the handler and builds the result, as an
   * `Invoke` does. Rejects when the handler throws anything but
   * {@link ActionError} or returns something `output` does not accept.
   */
  run(args: unknown, context: ActionContext): Promise<CallToolResult>;
}

/** Describes an action. Throws if a schema does not describe an object. */
export function defineAction<
  Input extends ActionSchema,
  Output extends ActionSchema | undefined = undefined,
>(options: ActionOptions<Input, Output>): Action {
  const {
    title,
    description,
    input,
    output,
    annotations,
    confirmation,
    handler,
  } = options;
  if (confirmation !== undefined && !isConfirmation(confirmation)) {
    throw new TypeError(
      `confirmation must be "none", "prompt" or "always", not ${JSON.stringify(confirmation)}`,
    );
  }
  const definition: DefinitionWithoutName = {
    ...(title !== undefined && { title }),
    ...(description !== undefined && { description }),
    inputSchema: toObjectSchema(input, "input"),
    ...(output !== undefined && {
      outputSchema: toObjectSchema(output, "output"),
    }),
    ...(annotations !== undefined && { annotations }),
    ...(confirmation !== undefined && { confirmation }),
  };
  return {
    definition,
    async run(args, context) {
      const parsed = await input["~standard"].validate(args);
      if (parsed.issues)
        return errorResult(`Invalid arguments: ${formatIssues(parsed.issues)}`);
      let value: unknown;
      try {
        value = await handler(parsed.value, context);
      } catch (error) {
        if (error instanceof ActionError) return errorResult(error.message);
        throw error;
      }
      if (typeof value === "string")
        return { content: [{ type: "text", text: value }] };
      if (output === undefined)
        throw new TypeError(
          "the handler returned a non-string, but the action has no output schema",
        );
      const checked = await output["~standard"].validate(value);
      if (checked.issues)
        throw new TypeError(
          `the handler's result does not match the output schema: ${formatIssues(checked.issues)}`,
        );
      const structuredContent = checked.value as JsonObject;
      return {
        content: [{ type: "text", text: JSON.stringify(structuredContent) }],
        structuredContent,
      };
    },
  };
}

function toObjectSchema(
  schema: ActionSchema,
  io: "input" | "output",
): ObjectSchema {
  const json: Record<string, unknown> = {
    $schema: JSON_SCHEMA_DIALECT,
    ...schema["~standard"].jsonSchema[io]({ target: "draft-2020-12" }),
  };
  if (json["type"] !== "object")
    throw new TypeError(`the ${io} schema must have type "object" at its root`);
  if (json["$schema"] !== JSON_SCHEMA_DIALECT)
    throw new TypeError(`the ${io} schema must use ${JSON_SCHEMA_DIALECT}`);
  const ref = findNonFragmentRef(json);
  if (ref !== undefined)
    throw new TypeError(`the ${io} schema has a $ref outside itself: ${ref}`);
  return json as ObjectSchema;
}

function errorResult(text: string): CallToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

function formatIssues(issues: readonly StandardSchemaV1.Issue[]): string {
  return issues
    .map(({ message, path }) => {
      const where = path
        ?.map((segment) =>
          String(typeof segment === "object" ? segment.key : segment),
        )
        .join(".");
      return where ? `${where}: ${message}` : message;
    })
    .join("; ");
}
