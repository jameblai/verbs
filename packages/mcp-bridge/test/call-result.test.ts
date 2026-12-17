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
} from "@useverbs/sdk";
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
});

test("failures tell the assistant whether the action may have run", () => {
  const mayHaveRun: InvokeError[] = [
    new Cancelled("Invoke", undefined),
    new RequestFailed("Invoke", "failed", undefined),
    new BrokerGone("exited"),
    new BusFailed("Invoke", new Error("cut")),
  ];
  const didNotRun: InvokeError[] = [
    new Denied("Invoke"),
    new NotRunning("Invoke", undefined),
    new AccessDenied("Invoke", "no"),
    new PromptUnavailable("Invoke", undefined),
    new BrokerGone("not-running"),
  ];
  const warns = (error: InvokeError) => {
    const result = failed(error);
    expect(result.isError).toBe(true);
    return textOf(result).includes("may have run");
  };
  expect(mayHaveRun.filter((error) => !warns(error))).toEqual([]);
  expect(didNotRun.filter(warns)).toEqual([]);
});

test("a provider that is not running makes the assistant ask the user to open it", () => {
  expect(textOf(failed(new NotRunning("Invoke", undefined)))).toContain(
    "Ask the user to open it",
  );
});

test("a failed call passes on the broker's detail", () => {
  expect(
    textOf(failed(new RequestFailed("Invoke", "failed", "disk full"))),
  ).toContain("disk full");
});
