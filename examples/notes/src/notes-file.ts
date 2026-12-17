import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { err, ok, type Result } from "@useverbs/sdk";
import { z } from "zod";
import type { Note } from "./notes.ts";

const NoteRecord = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
  trashed: z.boolean(),
  sharedWith: z.array(z.string()),
  updatedAt: z.iso.datetime(),
});

export class NotesFileUnreadable extends Error {
  readonly _tag = "NotesFileUnreadable" as const;

  constructor(
    readonly path: string,
    cause: unknown,
  ) {
    super(`Cannot read ${path}: ${String(cause)}`, { cause });
  }
}

export class NotesFileInvalid extends Error {
  readonly _tag = "NotesFileInvalid" as const;

  constructor(
    readonly path: string,
    readonly detail: string,
  ) {
    super(`${path} does not hold notes: ${detail}`);
  }
}

export class NotesFileUnwritable extends Error {
  readonly _tag = "NotesFileUnwritable" as const;

  constructor(
    readonly path: string,
    cause: unknown,
  ) {
    super(`Cannot save ${path}: ${String(cause)}`, { cause });
  }
}

export function readNotes(
  path: string,
): Result<Note[], NotesFileUnreadable | NotesFileInvalid> {
  if (!existsSync(path)) return ok([]);
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    return err(new NotesFileUnreadable(path, error));
  }
  const parsed = z.array(NoteRecord).safeParse(json);
  return parsed.success
    ? ok(parsed.data)
    : err(new NotesFileInvalid(path, z.prettifyError(parsed.error)));
}

export function writeNotes(
  path: string,
  notes: readonly Note[],
): Result<void, NotesFileUnwritable> {
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(`${path}.new`, JSON.stringify(notes, null, 2));
    renameSync(`${path}.new`, path);
    return ok();
  } catch (error) {
    return err(new NotesFileUnwritable(path, error));
  }
}
