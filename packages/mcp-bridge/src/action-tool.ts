import { ToolSchema, type Tool } from "@modelcontextprotocol/sdk/types.js";
import type { ActionDefinition, AppInfo, Result } from "@verbs/verbs";

/** An action whose definition is not a valid MCP tool, so the bridge leaves it out. */
export class InvalidTool extends Error {
  /** Discriminates this error in a union. */
  readonly _tag = "InvalidTool" as const;

  /**
   * @param appId - The provider's app ID.
   * @param action - The action's name.
   * @param problem - What the MCP schema rejected.
   */
  constructor(
    readonly appId: string,
    readonly action: string,
    readonly problem: string,
  ) {
    super(`${appId} action ${action} is not a valid MCP tool: ${problem}`);
  }
}

const LEVEL_NOTES = {
  none: "",
  prompt:
    "Ask the user for permission before calling this tool, and call it only if they agree. ",
  always:
    "The system asks the user to approve every call of this tool in a prompt of its own. ",
} as const;

const level = (action: ActionDefinition): keyof typeof LEVEL_NOTES =>
  action.confirmation === "none" || action.confirmation === "prompt"
    ? action.confirmation
    : "always";

/**
 * Turns an approved action into an MCP tool. The title and description name
 * the provider, and the description starts with what the confirmation level
 * asks of the assistant (Section 7). Other fields pass through as MCP knows
 * them, except `execution`: Verbs has no MCP tasks (Section 5.3), and a
 * `taskSupport` of `required` would make the tool impossible to call.
 *
 * @param name - The tool name, from `nameTools`.
 * @param app - The provider.
 * @param action - The action's definition from `listActions`.
 * @returns The tool, or `InvalidTool` when MCP's `Tool` schema rejects it.
 */
export function actionTool(
  name: string,
  app: Pick<AppInfo, "appId" | "name">,
  action: ActionDefinition,
): Result<Tool, InvalidTool> {
  const shownName = action.title ?? action.annotations?.title ?? action.name;
  const about = `${LEVEL_NOTES[level(action)]}From the app ${app.name} (${app.appId}).`;
  const parsed = ToolSchema.safeParse({
    ...action,
    name,
    title: `${shownName} (${app.name})`,
    description: action.description
      ? `${about}\n\n${action.description}`
      : about,
    execution: undefined,
  });
  return parsed.success
    ? { success: true, data: parsed.data }
    : {
        success: false,
        error: new InvalidTool(app.appId, action.name, parsed.error.message),
      };
}
