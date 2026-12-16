import { expect, test } from "bun:test";
import {
  AccessDenied,
  BrokerGone,
  BusFailed,
  Cancelled,
  Denied,
  NotRunning,
  PromptUnavailable,
  RequestFailed,
  err,
  ok,
  type CallToolResult,
  type InvokeError,
} from "@verbs/verbs";
import { callResult } from "../src/call-result.ts";

const failed = (error: InvokeError) => callResult(err(error), "Mail");
const textOf = (result: ReturnType<typeof callResult>) =>
  result.content
    .map((block) => (block.type === "text" ? block.text : ""))
    .join();

test("passes the provider's result through unchanged", () => {
  const data: CallToolResult = {
    content: [{ type: "text", text: "sent" }],
    structuredContent: { id: "msg:1" },
    isError: true,
    extra: [1],
  };
  const result: unknown = callResult(ok(data), "Mail");
  expect(result).toEqual(data);
});

test("a result MCP cannot read becomes an error result", () => {
  const result = callResult(ok({ content: [{ type: "unknown" }] }), "Mail");
  expect(result.isError).toBe(true);
  expect(textOf(result)).toContain("not a valid MCP tool result");
});

test("Verbs failures become error results", () => {
  const cases: [InvokeError, string][] = [
    [new Denied("Invoke"), "The user denied this call"],
    [new NotRunning("Invoke", undefined), "Mail is not running"],
    [new AccessDenied("Invoke", "no"), "is not available"],
    [
      new PromptUnavailable("Invoke", undefined),
      "could not show the user a prompt",
    ],
    [new Cancelled("Invoke", undefined), "may have run"],
    [
      new RequestFailed("Invoke", "failed", "boom"),
      "The call failed: boom. The action may have run, so do not call it again",
    ],
    [
      new BrokerGone("exited"),
      "exited during the call. The action may have run",
    ],
    [new BrokerGone("not-running"), "The Verbs broker could not make the call"],
    [
      new BusFailed("Invoke", new Error("cut")),
      "The action may have run, so do not call it again",
    ],
  ];
  for (const [error, text] of cases) {
    const result = failed(error);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain(text);
  }
});
