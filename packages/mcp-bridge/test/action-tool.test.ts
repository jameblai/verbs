import { expect, test } from "bun:test";
import type { ActionDefinition } from "@useverbs/sdk";
import { actionTool, type PromptAsker } from "../src/action-tool.ts";

const app = { appId: "org.example.Mail", name: "Mail" };
const send: ActionDefinition = {
  name: "send",
  title: "Send email",
  description: "Sends it.",
  inputSchema: { type: "object", properties: { to: { type: "string" } } },
  outputSchema: { type: "object" },
  annotations: { destructiveHint: true },
  icons: [{ src: "https://example.org/i.png" }],
  _meta: { "org.example/x": 1 },
  execution: { taskSupport: "required" },
};

const tool = (
  action: ActionDefinition,
  promptAsker: PromptAsker = "assistant",
) => {
  const result = actionTool("org_example_Mail__send", app, action, promptAsker);
  if (!result.success) throw result.error;
  return result.data;
};

test("passes the definition through with the provider in title and description", () => {
  expect(tool({ ...send, confirmation: "none" })).toEqual({
    name: "org_example_Mail__send",
    title: "Send email (Mail)",
    description: "From the app Mail (org.example.Mail).\n\nSends it.",
    inputSchema: send.inputSchema,
    outputSchema: { type: "object" },
    annotations: { destructiveHint: true },
    icons: [{ src: "https://example.org/i.png" }],
    _meta: { "org.example/x": 1 },
  });
});

test("prompt asks the assistant to ask the user first", () => {
  expect(tool({ ...send, confirmation: "prompt" }).description).toStartWith(
    "Ask the user for permission before calling this tool",
  );
});

test("prompt says the call asks the user when the bridge asks", () => {
  expect(
    tool({ ...send, confirmation: "prompt" }, "bridge").description,
  ).toStartWith("Calling this tool asks the user for permission first.");
});

test("always, or no level, says the system asks the user", () => {
  const always: ActionDefinition = { ...send, confirmation: "always" };
  for (const action of [send, always])
    expect(tool(action).description).toStartWith(
      "The system asks the user to approve every call",
    );
});

test("falls back to the annotation title, then the name", () => {
  const { title: _title, ...untitled } = send;
  expect(tool({ ...untitled, annotations: { title: "Send it" } }).title).toBe(
    "Send it (Mail)",
  );
  expect(tool(untitled).title).toBe("send (Mail)");
});

test("rejects definitions MCP cannot read", () => {
  const result = actionTool(
    "t",
    app,
    { ...send, icons: "icon.png" },
    "assistant",
  );
  expect(result.success || result.error._tag).toBe("InvalidTool");
});
