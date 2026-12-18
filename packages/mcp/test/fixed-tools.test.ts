import { expect, test } from "bun:test";
import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import {
  AccessDenied,
  err,
  ok,
  type ActionDefinition,
  type AppInfo,
} from "@useverbs/sdk";
import { createBridgeServer } from "../src/bridge.ts";

const notesId = "org.example.Notes";
const notesAction: ActionDefinition = {
  name: "list_notes",
  description: "List notes in the notebook",
  inputSchema: { type: "object", properties: {} },
  confirmation: "none",
};
const notesRef = { app_id: notesId, action: notesAction.name };
const promptAction = {
  ...notesAction,
  confirmation: "prompt",
  annotations: {
    title: "Notebook index",
    readOnlyHint: true,
    destructiveHint: false,
  },
} as const;

type TestBroker = Parameters<typeof createBridgeServer>[0];

const appInfo = (
  appId: string,
  name: string,
  connected = true,
  running = true,
): AppInfo => ({
  appId,
  name,
  running,
  connected,
  icon: undefined,
  pending: undefined,
});

function makeBroker(overrides: Partial<TestBroker> = {}): TestBroker {
  return {
    listApps: async () => ok([appInfo(notesId, "Notes")]),
    listActions: async () => ok([notesAction]),
    requestConnection: async () => ok({ appId: notesId }),
    chooseApp: async () => ok({ appId: notesId }),
    invoke: async () => ok({ content: [{ type: "text", text: "Test note" }] }),
    ...overrides,
  };
}

async function withBridge(
  broker: TestBroker,
  check: (mcp: McpClient) => Promise<void>,
  canElicit = false,
): Promise<void> {
  const server = createBridgeServer(broker);
  const mcp = new McpClient(
    { name: "test", version: "0" },
    canElicit ? { capabilities: { elicitation: { form: {} } } } : {},
  );
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await mcp.connect(clientTransport);
    await check(mcp);
  } finally {
    await mcp.close();
    await server.close();
  }
}

const callTool = (
  mcp: McpClient,
  name: string,
  args: Record<string, unknown>,
) => mcp.callTool({ name, arguments: args });
const search = (mcp: McpClient, args: Record<string, unknown>) =>
  callTool(mcp, "verbs_search_actions", args);
const describe = (mcp: McpClient, action: string) =>
  callTool(mcp, "verbs_describe_action", { app_id: notesId, action });

test("search without keywords lists every action", async () => {
  await withBridge(makeBroker(), async (mcp) => {
    for (const query of [undefined, "", " \t ", "_- _-"])
      expect((await search(mcp, { query })).structuredContent).toEqual({
        actions: [expect.objectContaining(notesRef)],
      });
    expect(
      (await search(mcp, { app_id: notesId })).structuredContent,
    ).toMatchObject({ actions: [notesRef] });
  });
});

test("search returns at most 25 actions and says how many more matched", async () => {
  const many = Array.from({ length: 27 }, (_, index) => ({
    ...notesAction,
    name: `action_${String(index).padStart(2, "0")}`,
  }));
  await withBridge(
    makeBroker({ listActions: async () => ok(many) }),
    async (mcp) => {
      expect((await search(mcp, {})).structuredContent).toEqual({
        actions: many
          .slice(0, 25)
          .map(({ name }) => expect.objectContaining({ action: name })),
        more: 2,
      });
    },
  );
});

test("search matches any keyword, puts more matches first, and orders ties by name", async () => {
  const broker = makeBroker({
    listActions: async () =>
      ok([
        {
          ...notesAction,
          name: "z_read",
          annotations: { title: "List Notes" },
        },
        { ...notesAction, name: "a_read", title: "List Notes" },
        { ...notesAction, name: "send_email", description: "Send an email" },
        { ...notesAction, name: "archive_note", description: "Archive it" },
      ]),
  });
  await withBridge(broker, async (mcp) => {
    expect(
      (await search(mcp, { query: "send message" })).structuredContent,
    ).toMatchObject({ actions: [{ action: "send_email" }] });
    expect(
      (await search(mcp, { query: "LIST_NOTES" })).structuredContent,
    ).toMatchObject({
      actions: [
        { action: "a_read" },
        { action: "z_read", title: "List Notes" },
        { action: "archive_note" },
        { action: "send_email" },
      ],
    });
    expect(
      (await search(mcp, { query: "nothing matches" })).structuredContent,
    ).toEqual({ actions: [] });
  });
});

test("search warns about stopped apps and partial broker failures", async () => {
  const otherId = "org.example.Other";
  const stoppedId = "org.example.Stopped";
  const denied = new AccessDenied("ListActions", "connection changed");
  const broker = makeBroker({
    listApps: async () =>
      ok([
        appInfo(notesId, "Notes"),
        appInfo(otherId, "Other"),
        appInfo(stoppedId, "Stopped", true, false),
      ]),
    listActions: async (appId) =>
      appId === otherId ? err(denied) : ok([notesAction]),
  });
  await withBridge(broker, async (mcp) => {
    expect(
      (await search(mcp, { query: "notes" })).structuredContent,
    ).toMatchObject({
      actions: [notesRef],
      warnings: [
        expect.stringContaining("Stopped is not running"),
        expect.stringContaining(otherId),
      ],
    });
    expect((await search(mcp, { app_id: otherId })).isError).toBe(true);
    const stopped = await search(mcp, { app_id: stoppedId });
    expect(stopped.isError).toBe(true);
    expect(stopped.content).toEqual([
      { type: "text", text: expect.stringContaining("Stopped is not running") },
    ]);
  });
});

test("describe adds optional fields only when present, and prompt approval depends on elicitation", async () => {
  const outputSchema = {
    type: "object",
    properties: { count: { type: "number" } },
  } as const;
  const broker = makeBroker({
    listActions: async () =>
      ok([
        { ...notesAction, name: "with_output", outputSchema },
        promptAction,
        { name: "default", inputSchema: notesAction.inputSchema },
      ]),
  });
  let withoutElicitation: unknown;
  await withBridge(broker, async (mcp) => {
    expect(
      (await describe(mcp, "with_output")).structuredContent,
    ).toMatchObject({ output_schema: outputSchema });
    const prompt = (await describe(mcp, promptAction.name)).structuredContent;
    expect(prompt).toMatchObject({
      title: "Notebook index",
      annotations: promptAction.annotations,
    });
    expect(prompt).not.toHaveProperty("output_schema");
    withoutElicitation = prompt;
    const fallback = (await describe(mcp, "default")).structuredContent;
    expect(fallback).toMatchObject({ confirmation: "always" });
    expect(fallback).not.toHaveProperty("annotations");
  });
  await withBridge(
    broker,
    async (mcp) => {
      const prompt = (await describe(mcp, promptAction.name)).structuredContent;
      expect(prompt).not.toEqual(withoutElicitation);
    },
    true,
  );
});

test("call rejects arguments that are not a JSON object", async () => {
  await withBridge(makeBroker(), async (mcp) => {
    const result = await callTool(mcp, "verbs_call_action", {
      ...notesRef,
      arguments: [],
    });
    expect(result.isError).toBe(true);
  });
});

test("an elicitation failure prevents invocation and uses the provider title in the prompt", async () => {
  let invocations = 0;
  let message: string | undefined;
  const broker = makeBroker({
    listActions: async () => ok([promptAction]),
    invoke: async () => {
      invocations++;
      return ok({ content: [] });
    },
  });
  await withBridge(
    broker,
    async (mcp) => {
      mcp.setRequestHandler(ElicitRequestSchema, ({ params }) => {
        message = params.message;
        throw new Error("Could not open approval form");
      });
      const result = await callTool(mcp, "verbs_call_action", notesRef);
      expect(result.isError).toBe(true);
      expect(result.content).toEqual([
        { type: "text", text: expect.stringContaining("so it was not made") },
      ]);
      expect(message).toContain('"Notebook index"');
      expect(invocations).toBe(0);
    },
    true,
  );
});

test("cancelling while resolving an action prevents invocation", async () => {
  const started = Promise.withResolvers<void>();
  const lookup = Promise.withResolvers<void>();
  let invocations = 0;
  const broker = makeBroker({
    listActions: async () => {
      started.resolve();
      await lookup.promise;
      return ok([notesAction]);
    },
    invoke: async () => {
      invocations++;
      return ok({ content: [] });
    },
  });
  await withBridge(broker, async (mcp) => {
    const abort = new AbortController();
    const cancelled = mcp.callTool(
      { name: "verbs_call_action", arguments: notesRef },
      undefined,
      { signal: abort.signal },
    );
    try {
      await started.promise;
      abort.abort();
      await expect(cancelled).rejects.toThrow();
      await mcp.ping();
    } finally {
      lookup.resolve();
    }
    expect(
      (await callTool(mcp, "verbs_call_action", notesRef)).isError,
    ).toBeUndefined();
    expect(invocations).toBe(1);
  });
});
