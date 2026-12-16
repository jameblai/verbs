import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ok } from "@verbs/verbs";
import { readNotes, writeNotes } from "../src/notes-file.ts";
import type { Note } from "../src/notes.ts";
import { deterministicNotesStore } from "./deterministic-store.ts";

test("creates, edits, trashes, restores and shares notes, reporting each change", () => {
  const changes: Note[][] = [];
  const store = deterministicNotesStore((notes) => changes.push(notes));
  const { id } = store.create("Groceries", "Milk");
  expect(id).toBe("note-1");
  expect(store.edit(id, { body: "Milk, eggs" })).toEqual({
    id,
    trashed: false,
    sharedWith: [],
    updatedAt: "2026-01-01T00:00:01.000Z",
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
  const store = deterministicNotesStore((notes) => changes.push(notes));
  expect(store.edit("nope", { title: "x" })).toBeUndefined();
  expect(store.trash("nope")).toBeUndefined();
  expect(store.share("nope", "ada@example.com")).toBeUndefined();
  expect(changes).toEqual([]);
});

test("searches titles and bodies outside the trash, ignoring case", () => {
  const store = deterministicNotesStore();
  const a = store.create("Shopping", "milk");
  store.create("Ideas", "Buy MILK powder");
  store.create("Other", "nothing");
  store.trash(a.id);
  expect(store.search("milk").map((n) => n.title)).toEqual(["Ideas"]);
});

test("emptying the trash deletes only trashed notes", () => {
  const store = deterministicNotesStore();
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
    expect(readNotes(path)).toEqual(ok([]));
    const notes = deterministicNotesStore();
    notes.create("A", "b");
    expect(writeNotes(path, notes.list())).toEqual(ok());
    expect(readNotes(path)).toEqual(ok(notes.list()));
    writeFileSync(path, '[{"id":1}]');
    const invalid = readNotes(path);
    expect(invalid.success || invalid.error._tag).toBe("NotesFileInvalid");
    writeFileSync(path, "{");
    const unreadable = readNotes(path);
    expect(unreadable.success || unreadable.error._tag).toBe(
      "NotesFileUnreadable",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a file that cannot be written is an error value", () => {
  const dir = mkdtempSync(join(tmpdir(), "verbs-notes-"));
  try {
    writeFileSync(join(dir, "file"), "");
    const written = writeNotes(join(dir, "file/notes.json"), []);
    expect(written.success || written.error._tag).toBe("NotesFileUnwritable");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
