import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  ElicitRequestSchema,
  ToolListChangedNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js";
import {
  connectClient,
  createProvider,
  defineAction,
  desktopEntry,
  fail,
  fromJsonSchema,
  type Client,
  type Provider,
} from "@verbs/verbs";

const describeDBus =
  process.env["VERBS_DBUS_TESTS"] === "1" ? describe : describe.skip;

const BROKER =
  process.env["VERBS_BROKER"] ??
  join(import.meta.dir, "../../../target/debug/verbs-broker");
const NOTES = "org.example.Notes";
const tool = (action: string) => `org_example_Notes__${action}`;
let archived = 0;

const actions = {
  search: defineAction({
    title: "Search notes",
    description: "Finds notes.",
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
      args: [
        join(import.meta.dir, "../src/main.ts"),
        "--app-id",
        "org.example.Assistant",
      ],
      env: Object.fromEntries(
        Object.entries(process.env).flatMap(([key, value]) =>
          value === undefined ? [] : [[key, value]],
        ),
      ),
      stderr: "inherit",
    });
  let listChanges = 0;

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
  const changeAfter = async (step: () => Promise<unknown>): Promise<void> => {
    const before = listChanges;
    await step();
    await until(async () => listChanges > before);
  };
  const call = (name: string, args: Record<string, unknown> = {}) =>
    mcp.callTool({ name, arguments: args });

  beforeAll(async () => {
    mkdirSync(join(dir, "data/applications"), { recursive: true });
    writeFileSync(
      join(dir, "data/applications", `${NOTES}.desktop`),
      desktopEntry({ appId: NOTES, name: "Notes", exec: ["true"] }),
    );
    await startVerbs("fixed:allow");
    mcp.setNotificationHandler(ToolListChangedNotificationSchema, () => {
      listChanges++;
    });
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

  test("lists only the management tools before connecting", async () => {
    const { tools } = await mcp.listTools();
    expect(tools.map((t) => t.name)).toEqual([
      "verbs_list_apps",
      "verbs_request_connection",
    ]);
    expect(textOf(await call("verbs_list_apps"))).toContain(
      "Notes (org.example.Notes), not connected, running",
    );
  });

  test("refuses connection requests with malformed arguments", async () => {
    const wrongType = await call("verbs_request_connection", {
      app_id: 5,
      reason: "To find notes",
    });
    expect(wrongType.isError).toBe(true);
    expect(textOf(wrongType)).toContain("app_id must be a string");
    const noReason = await call("verbs_request_connection", { app_id: NOTES });
    expect(noReason.isError).toBe(true);
    expect(textOf(noReason)).toContain("Give a reason");
  });

  test("connects on request and announces the new tools", async () => {
    await changeAfter(async () => {
      const result = await call("verbs_request_connection", {
        app_id: NOTES,
        reason: "To find notes",
      });
      expect(result.isError).toBeUndefined();
    });
    const { tools } = await mcp.listTools();
    const search = tools.find((t) => t.name === tool("search"));
    expect(search?.title).toBe("Search notes (Notes)");
    expect(search?.description).toBe(
      "From the app Notes (org.example.Notes).\n\nFinds notes.",
    );
    expect(search?.outputSchema?.required).toEqual(["ids"]);
    expect(
      tools.find((t) => t.name === tool("archive"))?.description,
    ).toStartWith("Ask the user for permission");
    expect(
      tools.find((t) => t.name === tool("share"))?.description,
    ).toStartWith("The system asks the user to approve every call");
  }, 15_000);

  test("passes results through, including the provider's errors", async () => {
    expect(await call(tool("search"), { query: "milk" })).toEqual({
      content: [{ type: "text", text: '{"ids":["note:milk"]}' }],
      structuredContent: { ids: ["note:milk"] },
    });
    expect(await call(tool("share"), { to: "ada" })).toEqual({
      content: [{ type: "text", text: "shared with ada" }],
    });
    expect(await call(tool("broken"))).toEqual({
      content: [{ type: "text", text: "disk full" }],
      isError: true,
    });
  });

  test("without elicitation the assistant is told to ask, and a prompt-level call runs at once", async () => {
    const before = archived;
    expect(await call(tool("archive"))).toEqual({
      content: [{ type: "text", text: "archived" }],
    });
    expect(archived).toBe(before + 1);
  });

  test("with elicitation the bridge asks the user before a prompt-level call", async () => {
    const { tools } = await asker.listTools();
    expect(
      tools.find((t) => t.name === tool("archive"))?.description,
    ).toStartWith("Calling this tool asks the user for permission first.");
    const before = archived;
    const asked = elicitations.length;
    const declined = await asker.callTool({
      name: tool("archive"),
      arguments: { note: "n1" },
    });
    expect(declined.isError).toBe(true);
    expect(textOf(declined)).toContain("The user declined this call");
    expect(archived).toBe(before);
    expect(elicitations).toHaveLength(asked + 1);
    const message = elicitations.at(-1) ?? "";
    for (const part of ["archive", "Notes", NOTES, '"note": "n1"'])
      expect(message).toContain(part);
    elicitationAnswer = "accept";
    expect(
      await asker.callTool({ name: tool("archive"), arguments: {} }),
    ).toEqual({ content: [{ type: "text", text: "archived" }] });
    expect(archived).toBe(before + 1);
    await asker.callTool({ name: tool("search"), arguments: { query: "x" } });
    expect(elicitations).toHaveLength(asked + 2);
  });

  test("a cancelled call ends at once and leaves the bridge usable", async () => {
    const abort = new AbortController();
    const slow = mcp.callTool(
      { name: tool("slow"), arguments: {} },
      undefined,
      {
        signal: abort.signal,
      },
    );
    await Bun.sleep(100);
    abort.abort();
    await expect(slow).rejects.toThrow();
    expect(
      (await call(tool("search"), { query: "x" })).isError,
    ).toBeUndefined();
  });

  test("unknown tools are protocol errors", async () => {
    await expect(call(tool("nope"))).rejects.toThrow(/Unknown tool/);
  });

  test("announces changed actions", async () => {
    const { archive: _archive, ...rest } = actions;
    await changeAfter(async () => provider?.setActions(rest));
    const { tools } = await mcp.listTools();
    expect(tools.map((t) => t.name)).not.toContain(tool("archive"));
  }, 15_000);

  test("a denied call is an error result, and the bridge survives a broker restart", async () => {
    await changeAfter(async () => {
      await stopVerbs();
      await startVerbs("fixed:deny");
    });
    const result = await call(tool("share"), { to: "ada" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("The user denied this call");
  }, 20_000);

  test("a call to a provider that stopped is an error result", async () => {
    await changeAfter(async () => provider?.close());
    const result = await call(tool("search"), { query: "x" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Notes is not running");
  }, 15_000);
});
