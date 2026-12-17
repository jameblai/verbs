import { isConfirmation, isObjectSchema } from "./actions.ts";
import { JSON_SCHEMA_DIALECT, type Confirmation } from "./constants.ts";
import { isJsonObject, isPlainObject, toJsonValue } from "./json.ts";
import type {
  StandardJSONSchemaV1,
  StandardSchemaV1,
} from "./standard-schema.ts";
import type {
  ActionAnnotations,
  ActionDefinition,
  CallToolResult,
  ObjectSchema,
} from "./types.ts";

/**
 * A handler's report that the action ran but failed, made by {@link fail}.
 * The call ends with an `isError: true` result whose text is the message.
 */
export class ActionFailure {
  /** Discriminates this value from a handler's other results. */
  readonly _tag = "ActionFailure" as const;

  /**
   * @param message - The text of the `isError` result, which the client sees.
   */
  constructor(readonly message: string) {}
}

/**
 * Returned by a handler to end the call with an `isError: true` result whose
 * text is `message`, as in `return fail("Mailbox is full")`. The client sees
 * the message, so keep secrets out of it.
 *
 * @param message - The text of the result.
 * @returns A failure for the handler to return.
 */
export function fail(message: string): ActionFailure {
  return new ActionFailure(message);
}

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

/** An action definition without its name, which is the action's key in the provider's actions. */
export type DefinitionWithoutName = {
  readonly [
    K in keyof ActionDefinition as K extends "name" ? never : K
  ]: ActionDefinition[K];
};

/** What a handler learns about a call. */
export interface ActionContext {
  /** App ID of the calling client, for display and logging only. The broker has already checked access. */
  readonly callerAppId: string;
  /** Activation token the client passed, for raising a window. */
  readonly activationToken: string | undefined;
  /** The arguments exactly as the client wrote them, for numbers beyond double precision. */
  readonly rawArguments: string;
  /** Aborted when the provider closes or the broker exits, since the result can no longer be delivered. */
  readonly signal: AbortSignal;
}

/** What a handler may return: text, a failure from {@link fail}, or, with an `output` schema, a structured result. */
export type HandlerResult<Output extends ActionSchema | undefined> =
  | string
  | ActionFailure
  | (Output extends ActionSchema ? StandardSchemaV1.InferInput<Output> : never);

/** Options for {@link defineAction}. */
export interface ActionOptions<
  Input extends ActionSchema,
  Output extends ActionSchema | undefined,
> {
  /** Human-readable name in the session's language, such as "Send email". */
  readonly title?: string;
  /** What the action does and when to use it, for clients and users alike. */
  readonly description?: string;
  /** Schema for the arguments. Calls whose arguments do not match get an `isError` result without reaching the handler. */
  readonly input: Input;
  /** Schema for the structured result. Required for handlers that return objects. */
  readonly output?: Output;
  /** Behaviour hints. */
  readonly annotations?: ActionAnnotations;
  /** Defaults to `"always"`. */
  readonly confirmation?: Confirmation;
  /**
   * Runs the action. A string becomes the text of the result. An object is
   * checked against `output` and sent as `structuredContent` with a JSON text
   * copy. Return {@link fail} for an `isError` result. Anything thrown is a
   * defect: the call fails without the error's message and the error goes to
   * `onError`.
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
   * `Invoke` does.
   *
   * @throws When the handler throws or returns something `output` does not
   * accept, both defects.
   */
  run(args: unknown, context: ActionContext): Promise<CallToolResult>;
}

/**
 * Describes an action.
 *
 * @param options - The action's definition and handler.
 * @returns The action, ready to pass to `createProvider`.
 * @throws When a schema does not describe an object or `confirmation` is not
 * a known level, since a definition like that is a defect in the program.
 */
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
      const value: unknown = await handler(parsed.value, context);
      if (value instanceof ActionFailure) return errorResult(value.message);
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
      const structuredContent = toJsonValue(checked.value);
      if (!isJsonObject(structuredContent))
        throw new TypeError(
          "the output schema produced a result that is not a JSON object",
        );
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
  const json = toJsonValue({
    $schema: JSON_SCHEMA_DIALECT,
    ...schema["~standard"].jsonSchema[io]({ target: "draft-2020-12" }),
  });
  if (!isObjectSchema(json))
    throw new TypeError(`the ${io} schema must have type "object" at its root`);
  if (json["$schema"] !== JSON_SCHEMA_DIALECT)
    throw new TypeError(`the ${io} schema must use ${JSON_SCHEMA_DIALECT}`);
  const ref = findNonFragmentRef(json);
  if (ref !== undefined)
    throw new TypeError(`the ${io} schema has a $ref outside itself: ${ref}`);
  return json;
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

function findNonFragmentRef(value: unknown): string | undefined {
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
