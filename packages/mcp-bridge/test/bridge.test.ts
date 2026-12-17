import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import {
  connectClient,
  createProvider,
  defineAction,
  desktopEntry,
  fail,
  fromJsonSchema,
  type Client,
  type Provider,
} from "@useverbs/sdk";

const describeDBus =
  process.env["VERBS_DBUS_TESTS"] === "1" ? describe : describe.skip;

const BROKER =
  process.env["VERBS_BROKER"] ??
  join(import.meta.dir, "../../../target/debug/verbs-broker");
const NOTES = "org.example.Notes";
const ASSISTANT = "org.example.Assistant";
const actionRef = (action: string) => ({ app_id: NOTES, action });
const actionCall = (action: string, args: Record<string, unknown> = {}) => ({
  name: "verbs_call_action",
  arguments: { ...actionRef(action), arguments: args },
});
let archived = 0;

const actions = {
  search: defineAction({
    input: fromJsonSchema<{ query: string }>({
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
    }),
    output: fromJsonSchema<{ ids: string[] }>({
      type: "object",
      properties: { ids: { type: "array", items: { type: "string" } } },
      required: ["ids"],
    }),
    confirmation: "none",
    handler: ({ query }) => ({ ids: [`note:${query}`] }),
  }),
  archive: defineAction({
    input: fromJsonSchema({ type: "object" }),
    confirmation: "prompt",
    handler: () => {
      archived++;
      return "archived";
    },
  }),
  share: defineAction({
    input: fromJsonSchema<{ to: string }>({
      type: "object",
      properties: { to: { type: "string" } },
      required: ["to"],
    }),
    handler: ({ to }) => `shared with ${to}`,
  }),
  broken: defineAction({
    input: fromJsonSchema({ type: "object" }),
    confirmation: "none",
    handler: () => fail("disk full"),
  }),
  slow: defineAction({
    input: fromJsonSchema({ type: "object" }),
    confirmation: "none",
    handler: () => Bun.sleep(1000).then(() => "late"),
  }),
};

const until = async (cond: () => Promise<boolean>): Promise<void> => {
  const end = Date.now() + 10_000;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(50);
  }
};

const textOf = (result: object): string =>
  JSON.stringify("content" in result ? result.content : undefined);

describeDBus("verbs-mcp over stdio", () => {
  const dir = mkdtempSync(join(tmpdir(), "verbs-mcp-"));
  const brokerEnv = {
    ...process.env,
    XDG_DATA_HOME: join(dir, "data"),
    XDG_DATA_DIRS: join(dir, "none"),
    FLATPAK_SYSTEM_DIR: join(dir, "flatpak"),
    FLATPAK_USER_DIR: join(dir, "flatpak"),
    FLATPAK_CONFIG_DIR: join(dir, "flatpak"),
  };
  let broker: ReturnType<typeof Bun.spawn> | undefined;
  let provider: Provider | undefined;
  let probe: Client | undefined;
  const mcp = new McpClient({ name: "test", version: "0" });
  const asker = new McpClient(
    { name: "asker", version: "0" },
    { capabilities: { elicitation: {} } },
  );
  const elicitations: string[] = [];
  let elicitationAnswer: "accept" | "decline" = "decline";
  asker.setRequestHandler(ElicitRequestSchema, ({ params }) => {
    elicitations.push(params.message);
    return { action: elicitationAnswer };
  });
  const bridgeTransport = () =>
    new StdioClientTransport({
      command: process.execPath,
      args: [join(import.meta.dir, "../src/main.ts"), "--app-id", ASSISTANT],
      env: Object.fromEntries(
        Object.entries(process.env).flatMap(([key, value]) =>
          value === undefined ? [] : [[key, value]],
        ),
      ),
      stderr: "inherit",
    });
  const startVerbs = async (prompter: string): Promise<void> => {
    provider = await createProvider({ appId: NOTES, actions });
    broker = Bun.spawn(
      [BROKER, "--prompter", prompter, "--state-dir", join(dir, "state")],
      { env: brokerEnv, stdout: "inherit", stderr: "inherit" },
    );
    const listApps = async () => {
      probe ??= await connectClient({ name: "org.example.Probe" }).catch(
        () => undefined,
      );
      return probe?.listApps();
    };
    await until(async () => (await listApps())?.success === true);
    await until(async () => {
      const apps = await listApps();
      return (
        apps?.success === true &&
        apps.data.some((app) => app.appId === NOTES && app.running === true)
      );
    });
  };
  const stopVerbs = async (): Promise<void> => {
    await provider?.close();
    broker?.kill("SIGTERM");
    await broker?.exited;
  };
  const call = (name: string, args: Record<string, unknown> = {}) =>
    mcp.callTool({ name, arguments: args });
  const callAction = (action: string, args?: Record<string, unknown>) =>
    mcp.callTool(actionCall(action, args));
  const describeAction = (action: string) =>
    call("verbs_describe_action", actionRef(action));

  beforeAll(async () => {
    mkdirSync(join(dir, "data/applications"), { recursive: true });
    writeFileSync(
      join(dir, "data/applications", `${NOTES}.desktop`),
      desktopEntry({ appId: NOTES, name: "Notes", exec: ["true"] }),
    );
    await startVerbs("fixed:allow");
    await mcp.connect(bridgeTransport());
    await asker.connect(bridgeTransport());
  });

  afterAll(async () => {
    await mcp.close();
    await asker.close();
    await probe?.close();
    await stopVerbs();
    rmSync(dir, { recursive: true, force: true });
  });

  test("lists the fixed tools before connecting without exposing unapproved actions", async () => {
    const { tools } = await mcp.listTools();
    expect(tools.map((t) => t.name)).toEqual([
      "verbs_list_apps",
      "verbs_request_connection",
      "verbs_search_actions",
      "verbs_describe_action",
      "verbs_call_action",
    ]);
    expect(mcp.getServerCapabilities()?.tools?.listChanged).toBeUndefined();
    expect(textOf(await call("verbs_list_apps"))).toContain(
      "Notes (org.example.Notes), not connected, running",
    );
    expect(
      (await call("verbs_search_actions", { query: "search" }))
        .structuredContent,
    ).toEqual({ actions: [], next_offset: null });
  });

  test("refuses connection requests with malformed arguments", async () => {
    const wrongType = await call("verbs_request_connection", {
      app_id: 5,
      reason: "To find notes",
    });
    expect(wrongType.isError).toBe(true);
    const noReason = await call("verbs_request_connection", { app_id: NOTES });
    expect(noReason.isError).toBe(true);
  });

  test("connects, discovers, describes and calls an action in one MCP session", async () => {
    const before = await mcp.listTools();
    const result = await call("verbs_request_connection", {
      app_id: NOTES,
      reason: "To find notes",
    });
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual({ app_id: NOTES });
    const found = await call("verbs_search_actions", {
      app_id: NOTES,
      query: "search",
    });
    expect(found.structuredContent).toMatchObject({
      actions: [actionRef("search")],
      next_offset: null,
    });
    expect((await describeAction("search")).structuredContent).toMatchObject({
      ...actionRef("search"),
      input_schema: { type: "object", required: ["query"] },
    });
    expect(
      (await callAction("search", { query: "test" })).structuredContent,
    ).toEqual({ ids: ["note:test"] });
    expect(await mcp.listTools()).toEqual(before);
  }, 15_000);

  test("saved action references cannot be described or called after revocation", async () => {
    const saved = actionRef("search");
    await using connectionOwner = await connectClient({ name: ASSISTANT });
    try {
      expect((await connectionOwner.disconnect(NOTES)).success).toBe(true);
      expect((await call("verbs_describe_action", saved)).isError).toBe(true);
      expect(
        (
          await call("verbs_call_action", {
            ...saved,
            arguments: { query: "test" },
          })
        ).isError,
      ).toBe(true);
    } finally {
      expect(
        (
          await call("verbs_request_connection", {
            app_id: NOTES,
            reason: "Reconnect for subsequent tests",
          })
        ).isError,
      ).toBeUndefined();
    }
  }, 15_000);

  test("passes results through, including the provider's errors", async () => {
    expect(await callAction("search", { query: "milk" })).toEqual({
      content: [{ type: "text", text: '{"ids":["note:milk"]}' }],
      structuredContent: { ids: ["note:milk"] },
    });
    expect(await callAction("share", { to: "ada" })).toEqual({
      content: [{ type: "text", text: "shared with ada" }],
    });
    expect(await callAction("broken")).toEqual({
      content: [{ type: "text", text: "disk full" }],
      isError: true,
    });
  });

  test("without elicitation the assistant is told to ask, and a prompt-level call runs at once", async () => {
    expect((await describeAction("archive")).structuredContent).toMatchObject({
      confirmation: "prompt",
      approval: expect.stringContaining("Ask the user in chat"),
    });
    const before = archived;
    expect(await callAction("archive")).toEqual({
      content: [{ type: "text", text: "archived" }],
    });
    expect(archived).toBe(before + 1);
  });

  test("with elicitation the bridge asks the user before a prompt-level call", async () => {
    const described = await asker.callTool({
      name: "verbs_describe_action",
      arguments: actionRef("archive"),
    });
    expect(described.structuredContent).toMatchObject({
      confirmation: "prompt",
      approval: expect.stringContaining("via MCP form elicitation"),
    });
    const before = archived;
    const asked = elicitations.length;
    const declined = await asker.callTool(
      actionCall("archive", { note: "n1" }),
    );
    expect(declined.isError).toBe(true);
    expect(archived).toBe(before);
    expect(elicitations).toHaveLength(asked + 1);
    const message = elicitations.at(-1) ?? "";
    for (const part of ["archive", "Notes", NOTES, '"note": "n1"'])
      expect(message).toContain(part);
    elicitationAnswer = "accept";
    expect(await asker.callTool(actionCall("archive"))).toEqual({
      content: [{ type: "text", text: "archived" }],
    });
    expect(archived).toBe(before + 1);
    await asker.callTool(actionCall("search", { query: "x" }));
    expect(elicitations).toHaveLength(asked + 2);
  });

  test("a cancelled call ends at once and leaves the bridge usable", async () => {
    const abort = new AbortController();
    const slow = mcp.callTool(actionCall("slow"), undefined, {
      signal: abort.signal,
    });
    await Bun.sleep(100);
    abort.abort();
    await expect(slow).rejects.toThrow();
    expect(
      (await callAction("search", { query: "x" })).isError,
    ).toBeUndefined();
  });

  test("unknown tools are protocol errors", async () => {
    await expect(call("org_example_Notes__search")).rejects.toThrow(
      /Unknown tool/,
    );
  });

  test("looks up changed actions without changing the MCP tool list", async () => {
    const before = await mcp.listTools();
    const { archive: _archive, ...rest } = actions;
    await provider?.setActions(rest);
    await until(async () => (await describeAction("archive")).isError === true);
    expect(await mcp.listTools()).toEqual(before);
  }, 15_000);

  test("a denied call is an error result, and the bridge survives a broker restart", async () => {
    await stopVerbs();
    await startVerbs("fixed:deny");
    await until(async () => !(await describeAction("share")).isError);
    const result = await callAction("share", { to: "ada" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("The user denied this call");
  }, 20_000);

  test("a call to a provider that stopped is an error result", async () => {
    await provider?.close();
    await until(async () =>
      textOf(await call("verbs_list_apps")).includes("not running"),
    );
    const result = await callAction("search", { query: "x" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Notes is not running");
  }, 15_000);
});
