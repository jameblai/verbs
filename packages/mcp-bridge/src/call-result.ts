import {
  CallToolResultSchema,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import type {
  CallToolResult as ActionResult,
  InvokeError,
  Result,
} from "@verbs/verbs";

/**
 * Makes a tool result that tells the assistant a call failed.
 *
 * @param text - The explanation for the assistant.
 * @returns A result with `isError: true` and `text` as its only content.
 */
export const errorResult = (text: string): CallToolResult => ({
  content: [{ type: "text", text }],
  isError: true,
});

const MAY_HAVE_RUN =
  "The action may have run anyway, so check before calling it again.";

function failureText(error: InvokeError, appName: string): string {
  switch (error._tag) {
    case "Denied":
      return "The user denied this call. Do not call it again unless the user asks.";
    case "NotRunning":
      return `${appName} is not running. Ask the user to open it, then try again.`;
    case "AccessDenied":
      return `This action of ${appName} is not available: the connection was revoked or the action is no longer approved.`;
    case "PromptUnavailable":
      return "The system could not show the user a prompt to approve this call.";
    case "Cancelled":
      return `The call was cancelled. ${MAY_HAVE_RUN}`;
    case "RequestFailed":
      return `The call failed${error.errorMessage ? `: ${error.errorMessage}` : ""}. ${MAY_HAVE_RUN}`;
    case "InvalidArgs":
      return `The system rejected the arguments: ${error.message}`;
    case "LimitsExceeded":
      return "Too many calls are waiting for the user. Wait for them to finish.";
    case "InvalidAppId":
    case "BusFailed":
    case "BrokerGone":
    case "BrokerError":
    case "InvalidReply":
    case "ClientClosed":
    case "NameRejected":
      return `The Verbs broker could not make the call: ${error.message}`;
  }
}

/**
 * Turns the outcome of `Client.invoke` into an MCP tool result. A provider's
 * result passes through as MCP reads it; Verbs failures become results with
 * `isError: true` and an explanation, never protocol errors.
 *
 * @param outcome - What `invoke` returned.
 * @param appName - The provider's display name, for explanations.
 * @returns The tool result.
 */
export function callResult(
  outcome: Result<ActionResult, InvokeError>,
  appName: string,
): CallToolResult {
  if (!outcome.success) return errorResult(failureText(outcome.error, appName));
  const parsed = CallToolResultSchema.safeParse(outcome.data);
  return parsed.success
    ? parsed.data
    : errorResult(
        `${appName} returned a result that is not a valid MCP tool result.`,
      );
}
