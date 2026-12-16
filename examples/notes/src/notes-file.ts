import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import type { Result } from "@verbs/verbs";
import { z } from "zod";
import { Note } from "./notes.ts";

/**
 * Reads the notes saved at `path`. A missing file holds no notes.
 *
 * @param path - The JSON file.
 * @returns The notes, or why they could not be read.
 */
export function readNotes(path: string): Result<Note[], string> {
  if (!existsSync(path)) return { success: true, data: [] };
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    return { success: false, error: `Cannot read ${path}: ${String(error)}` };
  }
  const parsed = z.array(Note).safeParse(json);
  return parsed.success
    ? { success: true, data: parsed.data }
    : {
        success: false,
        error: `${path} does not hold notes: ${z.prettifyError(parsed.error)}`,
      };
}

/**
 * Saves `notes` to `path`, replacing the file in one step.
 *
 * @param path - The JSON file.
 * @param notes - Every note.
 */
export function writeNotes(path: string, notes: readonly Note[]): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.new`, JSON.stringify(notes, null, 2));
  renameSync(`${path}.new`, path);
}
