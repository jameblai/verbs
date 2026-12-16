import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  connectClient,
  createProvider,
  desktopEntry,
  type Client,
  type JsonObject,
  type Provider,
} from "@verbs/verbs";
import { APP_ID, notesActions } from "../src/actions.ts";
import { deterministicNotesStore } from "./deterministic-store.ts";

const describeDBus =
  process.env["VERBS_DBUS_TESTS"] === "1" ? describe : describe.skip;

const BROKER =
  process.env["VERBS_BROKER"] ??
  join(import.meta.dir, "../../../target/debug/verbs-broker");

const until = async (condition: () => Promise<boolean>): Promise<void> => {
  const end = Date.now() + 10_000;
  while (!(await condition())) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(50);
  }
};

describeDBus("the notes provider behind the real broker", () => {
  const dir = mkdtempSync(join(tmpdir(), "verbs-notes-"));
  const store = deterministicNotesStore();
  let broker: Bun.Subprocess | undefined;
  let provider: Provider | undefined;
  let client: Client | undefined;

  const connected = (): Client => {
    if (!client) throw new Error("no client");
    return client;
  };
  const invoke = async (action: string, args: JsonObject = {}) => {
    const result = await connected().invoke(APP_ID, action, args);
    if (!result.success) throw result.error;
    return result.data;
  };
  const actionNames = async () => {
    const actions = await connected().listActions(APP_ID);
    return actions.success ? actions.data.map(({ name }) => name) : [];
  };

  beforeAll(async () => {
    mkdirSync(join(dir, "data/applications"), { recursive: true });
    writeFileSync(
      join(dir, `data/applications/${APP_ID}.desktop`),
      desktopEntry({ appId: APP_ID, name: "Verbs Notes", exec: ["true"] }),
    );
    provider = await createProvider({
      appId: APP_ID,
      actions: notesActions(store, { sharing: false }),
    });
    broker = Bun.spawn(
      [BROKER, "--prompter", "fixed:allow", "--state-dir", join(dir, "state")],
      {
        env: {
          ...process.env,
          XDG_DATA_HOME: join(dir, "data"),
          XDG_DATA_DIRS: join(dir, "none"),
          FLATPAK_SYSTEM_DIR: join(dir, "flatpak"),
          FLATPAK_USER_DIR: join(dir, "flatpak"),
          FLATPAK_CONFIG_DIR: join(dir, "flatpak"),
        },
        stderr: "inherit",
      },
    );
    await until(async () => {
      client ??= await connectClient({ name: "org.example.Assistant" }).catch(
        () => undefined,
      );
      const apps = await client?.listApps();
      return (
        apps?.success === true &&
        apps.data.some((app) => app.appId === APP_ID && app.running === true)
      );
    });
    const connection = await connected().requestConnection(APP_ID);
    expect(connection.success).toBe(true);
  });

  afterAll(async () => {
    await client?.close();
    await provider?.close();
    broker?.kill("SIGTERM");
    await broker?.exited;
    rmSync(dir, { recursive: true, force: true });
  });

  test("lists the actions with their confirmation levels", async () => {
    const actions = await connected().listActions(APP_ID);
    if (!actions.success) throw actions.error;
    expect(
      Object.fromEntries(actions.data.map((a) => [a.name, a.confirmation])),
    ).toEqual({
      list_notes: "none",
      read_note: "none",
      search_notes: "none",
      create_note: "prompt",
      edit_note: "always",
      move_to_trash: "prompt",
      restore_note: "prompt",
      empty_trash: "always",
    });
  });

  test("calls actions of every level", async () => {
    const created = await invoke("create_note", {
      title: "Plan",
      body: "Demo",
    });
    const id = created.structuredContent?.["id"];
    if (typeof id !== "string") throw new Error("create_note returned no ID");
    expect(
      (await invoke("search_notes", { query: "demo" })).structuredContent,
    ).toEqual({
      notes: [{ id, title: "Plan", trashed: false }],
    });
    expect((await invoke("read_note", { id: "nope" })).isError).toBe(true);
    await invoke("move_to_trash", { id });
    expect((await invoke("empty_trash")).structuredContent).toEqual({
      deleted: 1,
    });
    expect(store.list()).toEqual([]);
  });

  test("offers share_note once sharing is on and the user approves it", async () => {
    await provider?.setActions(notesActions(store, { sharing: true }));
    await until(async () => {
      const apps = await connected().listApps();
      return apps.success && apps.data.some((app) => app.pending === true);
    });
    expect(await actionNames()).not.toContain("share_note");
    expect((await connected().requestConnection(APP_ID)).success).toBe(true);
    expect(await actionNames()).toContain("share_note");
    const { id } = store.create("Shared", "");
    expect(
      (await invoke("share_note", { id, email: "ada@example.com" })).isError,
    ).toBeUndefined();
    expect(store.get(id)?.sharedWith).toEqual(["ada@example.com"]);
    await provider?.setActions(notesActions(store, { sharing: false }));
    await until(async () => !(await actionNames()).includes("share_note"));
  });
});
