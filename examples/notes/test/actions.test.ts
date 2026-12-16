import { expect, test } from "bun:test";
import type { Actions } from "@verbs/verbs";
import { notesActions } from "../src/actions.ts";
import { deterministicNotesStore } from "./deterministic-store.ts";

const context = {
  callerAppId: "org.example.Assistant",
  activationToken: undefined,
  rawArguments: "{}",
  signal: new AbortController().signal,
};

const call = async (actions: Actions, name: string, args: object = {}) => {
  const action = actions[name];
  if (!action) throw new Error(`no action ${name}`);
  return action.run(args, context);
};

const levels = (actions: Actions) =>
  Object.fromEntries(
    Object.entries(actions).map(([name, { definition }]) => [
      name,
      definition.confirmation,
    ]),
  );

test("classifies every action by its confirmation level", () => {
  const store = deterministicNotesStore();
  expect(levels(notesActions(store, { sharing: false }))).toEqual({
    list_notes: "none",
    read_note: "none",
    search_notes: "none",
    create_note: "prompt",
    edit_note: "always",
    move_to_trash: "prompt",
    restore_note: "prompt",
    empty_trash: "always",
  });
  expect(levels(notesActions(store, { sharing: true }))["share_note"]).toBe(
    "always",
  );
});

test("creates, finds, edits and trashes a note with structured results", async () => {
  const store = deterministicNotesStore();
  const actions = notesActions(store, { sharing: true });
  const created = await call(actions, "create_note", {
    title: "Plan",
    body: "Write the demo",
  });
  const id = created.structuredContent?.["id"];
  if (typeof id !== "string") throw new Error("create_note returned no ID");
  expect(
    (await call(actions, "search_notes", { query: "demo" })).structuredContent,
  ).toEqual({
    notes: [{ id, title: "Plan", trashed: false }],
  });
  await call(actions, "edit_note", { id, body: "Ship the demo" });
  expect(store.get(id)?.body).toBe("Ship the demo");
  await call(actions, "share_note", { id, email: "ada@example.com" });
  expect(store.get(id)?.sharedWith).toEqual(["ada@example.com"]);
  await call(actions, "move_to_trash", { id });
  expect((await call(actions, "empty_trash")).structuredContent).toEqual({
    deleted: 1,
  });
  expect((await call(actions, "list_notes")).structuredContent).toEqual({
    notes: [],
  });
});

test("describes every argument of every action", () => {
  const actions = notesActions(deterministicNotesStore(), { sharing: true });
  for (const [name, { definition }] of Object.entries(actions)) {
    const properties = definition.inputSchema["properties"];
    if (typeof properties !== "object" || properties === null) continue;
    for (const [argument, schema] of Object.entries(properties))
      expect({ name, argument, schema }).toMatchObject({
        schema: { description: expect.any(String) },
      });
  }
});

test("fails with a message for unknown IDs and invalid arguments", async () => {
  const actions = notesActions(deterministicNotesStore(), { sharing: true });
  expect(await call(actions, "read_note", { id: "nope" })).toEqual({
    content: [{ type: "text", text: 'No note has the ID "nope"' }],
    isError: true,
  });
  expect(
    (await call(actions, "share_note", { id: "x", email: "no" })).isError,
  ).toBe(true);
  expect((await call(actions, "search_notes", { query: "" })).isError).toBe(
    true,
  );
});
