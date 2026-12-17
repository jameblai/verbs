import { defineAction, fail, type Actions } from "@useverbs/sdk";
import { z } from "zod";
import type { Note, NotesStore } from "./notes.ts";

export const APP_ID = "nz.blair.VerbsNotes";

const NoteId = z
  .string()
  .describe("The note's ID, from list_notes or search_notes");
const NoteResult = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
  trashed: z.boolean(),
  sharedWith: z.array(z.string()).readonly(),
  updatedAt: z.iso.datetime(),
}) satisfies z.ZodType<Note>;
const Summaries = z.object({
  notes: z.array(NoteResult.pick({ id: true, title: true, trashed: true })),
});
const summarize = (notes: readonly Note[]) => ({
  notes: notes.map(({ id, title, trashed }) => ({ id, title, trashed })),
});
const found = (note: Note | undefined, id: string) =>
  note ?? fail(`No note has the ID ${JSON.stringify(id)}`);

export function notesActions(
  store: NotesStore,
  { sharing }: { readonly sharing: boolean },
): Actions {
  return {
    list_notes: defineAction({
      title: "List notes",
      description:
        "Lists every note's ID and title, including notes in the trash.",
      input: z.object({}),
      output: Summaries,
      annotations: { readOnlyHint: true },
      confirmation: "none",
      handler: () => summarize(store.list()),
    }),
    read_note: defineAction({
      title: "Read note",
      description: "Reads a note's title and text.",
      input: z.object({ id: NoteId }),
      output: NoteResult,
      annotations: { readOnlyHint: true },
      confirmation: "none",
      handler: ({ id }) => found(store.get(id), id),
    }),
    search_notes: defineAction({
      title: "Search notes",
      description:
        "Finds notes outside the trash whose title or text contains the query, ignoring case.",
      input: z.object({
        query: z
          .string()
          .min(1)
          .describe("Text to look for in titles and note text"),
      }),
      output: Summaries,
      annotations: { readOnlyHint: true },
      confirmation: "none",
      handler: ({ query }) => summarize(store.search(query)),
    }),
    create_note: defineAction({
      title: "Create note",
      description: "Creates a note.",
      input: z.object({
        title: z.string().describe("The new note's title"),
        body: z.string().describe("The new note's text"),
      }),
      output: NoteResult,
      confirmation: "prompt",
      handler: ({ title, body }) => store.create(title, body),
    }),
    edit_note: defineAction({
      title: "Edit note",
      description:
        "Replaces a note's title, text or both. The old title and text are not kept.",
      input: z.object({
        id: NoteId,
        title: z
          .string()
          .optional()
          .describe("The new title; leave out to keep the title"),
        body: z
          .string()
          .optional()
          .describe("The new text; leave out to keep the text"),
      }),
      output: NoteResult,
      annotations: { destructiveHint: true },
      confirmation: "always",
      handler: ({ id, ...changes }) => found(store.edit(id, changes), id),
    }),
    move_to_trash: defineAction({
      title: "Move to trash",
      description:
        "Moves a note to the trash, from where the user can restore it.",
      input: z.object({ id: NoteId }),
      output: NoteResult,
      confirmation: "prompt",
      handler: ({ id }) => found(store.trash(id), id),
    }),
    restore_note: defineAction({
      title: "Restore note",
      description: "Moves a note out of the trash.",
      input: z.object({ id: NoteId }),
      output: NoteResult,
      confirmation: "prompt",
      handler: ({ id }) => found(store.restore(id), id),
    }),
    empty_trash: defineAction({
      title: "Empty trash",
      description: "Deletes every note in the trash permanently.",
      input: z.object({}),
      output: z.object({ deleted: z.int().nonnegative() }),
      annotations: { destructiveHint: true },
      confirmation: "always",
      handler: () => ({ deleted: store.emptyTrash() }),
    }),
    ...(sharing && {
      share_note: defineAction({
        title: "Share note",
        description: "Shares a note with someone by email.",
        input: z.object({
          id: NoteId,
          email: z.email().describe("The email address to share the note with"),
        }),
        output: NoteResult,
        annotations: { openWorldHint: true },
        confirmation: "always",
        handler: ({ id, email }) => found(store.share(id, email), id),
      }),
    }),
  };
}
