import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readNotes, writeNotes } from "../src/notes-file.ts";
import { createNotesStore, type Note } from "../src/notes.ts";

test("creates, edits, trashes, restores and shares notes, reporting each change", () => {
  const changes: Note[][] = [];
  const store = createNotesStore([], (notes) => changes.push(notes));
  const { id } = store.create("Groceries", "Milk");
  expect(store.edit(id, { body: "Milk, eggs" })).toMatchObject({
    title: "Groceries",
    body: "Milk, eggs",
  });
  expect(store.trash(id)?.trashed).toBe(true);
  expect(store.restore(id)?.trashed).toBe(false);
  store.share(id, "ada@example.com");
  expect(store.share(id, "ada@example.com")?.sharedWith).toEqual([
    "ada@example.com",
  ]);
  expect(changes).toHaveLength(6);
  expect(changes.at(-1)).toEqual(store.list());
});

test("leaves everything alone for an unknown ID", () => {
  const changes: Note[][] = [];
  const store = createNotesStore([], (notes) => changes.push(notes));
  expect(store.edit("nope", { title: "x" })).toBeUndefined();
  expect(store.trash("nope")).toBeUndefined();
  expect(store.share("nope", "ada@example.com")).toBeUndefined();
  expect(changes).toEqual([]);
});

test("searches titles and bodies outside the trash, ignoring case", () => {
  const store = createNotesStore([]);
  const a = store.create("Shopping", "milk");
  store.create("Ideas", "Buy MILK powder");
  store.create("Other", "nothing");
  store.trash(a.id);
  expect(store.search("milk").map((n) => n.title)).toEqual(["Ideas"]);
});

test("emptying the trash deletes only trashed notes", () => {
  const store = createNotesStore([]);
  const keep = store.create("Keep", "");
  store.trash(store.create("Drop", "").id);
  expect(store.emptyTrash()).toBe(1);
  expect(store.emptyTrash()).toBe(0);
  expect(store.list()).toEqual([keep]);
});

test("saves notes to a file and reads them back", () => {
  const dir = mkdtempSync(join(tmpdir(), "verbs-notes-"));
  try {
    const path = join(dir, "sub/notes.json");
    expect(readNotes(path)).toEqual({ success: true, data: [] });
    const notes = createNotesStore([]);
    notes.create("A", "b");
    writeNotes(path, notes.list());
    expect(readNotes(path)).toEqual({ success: true, data: notes.list() });
    writeFileSync(path, '[{"id":1}]');
    expect(readNotes(path).success).toBe(false);
    writeFileSync(path, "{");
    expect(readNotes(path).success).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
