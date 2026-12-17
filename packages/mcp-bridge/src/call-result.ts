import {
  CallToolResultSchema,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import type {
  CallToolResult as ActionResult,
  InvokeError,
  Result,
} from "@useverbs/sdk";
import { casesHandled } from "./cases-handled.ts";

export const errorResult = (text: string): CallToolResult => ({
  content: [{ type: "text", text }],
  isError: true,
});

const MAY_HAVE_RUN =
  "The action may have run, so do not call it again without checking whether it did.";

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
      return `The call failed${error.detail ? `: ${error.detail}` : ""}. ${MAY_HAVE_RUN}`;
    case "InvalidArgs":
      return `The system rejected the arguments: ${error.message}`;
    case "LimitsExceeded":
      return "Too many calls are waiting for the user. Wait for them to finish.";
    case "BrokerGone":
      return error.reason === "exited"
        ? `The Verbs broker exited during the call. ${MAY_HAVE_RUN}`
        : `The Verbs broker could not make the call: ${error.message}`;
    case "BusFailed":
    case "ClientClosed":
    case "InvalidReply":
      return `The connection to the Verbs broker failed during the call: ${error.message}. ${MAY_HAVE_RUN}`;
    case "InvalidAppId":
    case "BrokerError":
    case "NameRejected":
      return `The Verbs broker could not make the call: ${error.message}`;
    default:
      return casesHandled(error);
  }
}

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
