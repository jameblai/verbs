import { defineAction, fail, type Actions } from "@verbs/verbs";
import { z } from "zod";
import { Note, type NotesStore } from "./notes.ts";

/** The app ID the notes app owns on the bus and installs its desktop file as. */
export const APP_ID = "nz.blair.VerbsNotes";

const NoteId = z
  .string()
  .describe("The note's ID, from list_notes or search_notes");
const Summaries = z.object({
  notes: z.array(Note.pick({ id: true, title: true, trashed: true })),
});
const summarize = (notes: readonly Note[]) => ({
  notes: notes.map(({ id, title, trashed }) => ({ id, title, trashed })),
});
const found = (note: Note | undefined, id: string) =>
  note ?? fail(`No note has the ID ${JSON.stringify(id)}`);

/**
 * The notes app's actions, classified by spec Section 7.1.
 *
 * @param store - The notes the actions read and change.
 * @param options - `sharing` adds `share_note`, which the user turns on in the window.
 * @returns The actions, keyed by name.
 */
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
      output: Note,
      annotations: { readOnlyHint: true },
      confirmation: "none",
      handler: ({ id }) => found(store.get(id), id),
    }),
    search_notes: defineAction({
      title: "Search notes",
      description:
        "Finds notes outside the trash whose title or text contains the query, ignoring case.",
      input: z.object({ query: z.string().min(1) }),
      output: Summaries,
      annotations: { readOnlyHint: true },
      confirmation: "none",
      handler: ({ query }) => summarize(store.search(query)),
    }),
    create_note: defineAction({
      title: "Create note",
      description: "Creates a note.",
      input: z.object({ title: z.string(), body: z.string() }),
      output: Note,
      confirmation: "prompt",
      handler: ({ title, body }) => store.create(title, body),
    }),
    edit_note: defineAction({
      title: "Edit note",
      description: "Replaces a note's title, text or both.",
      input: z.object({
        id: NoteId,
        title: z.string().optional(),
        body: z.string().optional(),
      }),
      output: Note,
      confirmation: "prompt",
      handler: ({ id, ...changes }) => found(store.edit(id, changes), id),
    }),
    move_to_trash: defineAction({
      title: "Move to trash",
      description:
        "Moves a note to the trash, from where the user can restore it.",
      input: z.object({ id: NoteId }),
      output: Note,
      confirmation: "prompt",
      handler: ({ id }) => found(store.trash(id), id),
    }),
    restore_note: defineAction({
      title: "Restore note",
      description: "Moves a note out of the trash.",
      input: z.object({ id: NoteId }),
      output: Note,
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
        input: z.object({ id: NoteId, email: z.email() }),
        output: Note,
        annotations: { openWorldHint: true },
        confirmation: "always",
        handler: ({ id, email }) => found(store.share(id, email), id),
      }),
    }),
  };
}
