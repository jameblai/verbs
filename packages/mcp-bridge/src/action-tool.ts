import { ToolSchema, type Tool } from "@modelcontextprotocol/sdk/types.js";
import {
  err,
  ok,
  type ActionDefinition,
  type AppInfo,
  type Confirmation,
  type Result,
} from "@useverbs/sdk";

export class InvalidTool extends Error {
  readonly _tag = "InvalidTool" as const;

  constructor(
    readonly appId: string,
    readonly action: string,
    readonly detail: string,
  ) {
    super(`${appId} action ${action} is not a valid MCP tool: ${detail}`);
  }
}

export type PromptAsker = "bridge" | "assistant";

const LEVEL_NOTES: {
  readonly [Level in Confirmation]: { readonly [Asker in PromptAsker]: string };
} = {
  none: { bridge: "", assistant: "" },
  prompt: {
    bridge: "Calling this tool asks the user for permission first. ",
    assistant:
      "Ask the user for permission before calling this tool, and call it only if they agree. ",
  },
  always: {
    bridge:
      "The system asks the user to approve every call of this tool in a prompt of its own. ",
    assistant:
      "The system asks the user to approve every call of this tool in a prompt of its own. ",
  },
};

export const confirmationOf = (action: ActionDefinition): Confirmation =>
  action.confirmation ?? "always";

export function actionTool(
  name: string,
  app: Pick<AppInfo, "appId" | "name">,
  action: ActionDefinition,
  promptAsker: PromptAsker,
): Result<Tool, InvalidTool> {
  const shownName = action.title ?? action.annotations?.title ?? action.name;
  const about = `${LEVEL_NOTES[confirmationOf(action)][promptAsker]}From the app ${app.name} (${app.appId}).`;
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
    ? ok(parsed.data)
    : err(new InvalidTool(app.appId, action.name, parsed.error.message));
}
