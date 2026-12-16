import { z } from "zod";

/** A note as the app stores it. */
export const Note = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
  trashed: z.boolean(),
  sharedWith: z.array(z.string()),
  updatedAt: z.iso.datetime(),
});

/** A note as the app stores it. */
export type Note = z.infer<typeof Note>;

/** Changes to a note's text; a missing field stays as it was. */
export interface NoteChanges {
  readonly title?: string | undefined;
  readonly body?: string | undefined;
}

/** The notes, in memory. Methods given an unknown ID change nothing and return `undefined`. */
export interface NotesStore {
  /** Every note, trashed ones included, most recently changed first. */
  list(): Note[];
  get(id: string): Note | undefined;
  /** Notes outside the trash whose title or body contains `query`, ignoring case. */
  search(query: string): Note[];
  create(title: string, body: string): Note;
  edit(id: string, changes: NoteChanges): Note | undefined;
  trash(id: string): Note | undefined;
  restore(id: string): Note | undefined;
  share(id: string, email: string): Note | undefined;
  /** Deletes the notes in the trash for good and returns how many there were. */
  emptyTrash(): number;
}

/**
 * Creates a store holding `initial`.
 *
 * @param initial - The notes to start with.
 * @param onChange - Called with every note after each change, to save and show them.
 * @returns The store.
 */
export function createNotesStore(
  initial: readonly Note[],
  onChange: (notes: Note[]) => void = () => {},
): NotesStore {
  const notes = new Map(initial.map((note) => [note.id, note]));
  const list = (): Note[] =>
    [...notes.values()].toSorted((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    );
  const save = (note: Note): Note => {
    const saved = { ...note, updatedAt: new Date().toISOString() };
    notes.set(saved.id, saved);
    onChange(list());
    return saved;
  };
  const update = (id: string, change: (note: Note) => Note) => {
    const note = notes.get(id);
    return note && save(change(note));
  };
  return {
    list,
    get: (id) => notes.get(id),
    search: (query) =>
      list().filter(
        ({ title, body, trashed }) =>
          !trashed &&
          `${title}\n${body}`.toLowerCase().includes(query.toLowerCase()),
      ),
    create: (title, body) =>
      save({
        id: crypto.randomUUID(),
        title,
        body,
        trashed: false,
        sharedWith: [],
        updatedAt: "",
      }),
    edit: (id, { title, body }) =>
      update(id, (note) => ({
        ...note,
        title: title ?? note.title,
        body: body ?? note.body,
      })),
    trash: (id) => update(id, (note) => ({ ...note, trashed: true })),
    restore: (id) => update(id, (note) => ({ ...note, trashed: false })),
    share: (id, email) =>
      update(id, (note) => ({
        ...note,
        sharedWith: [...new Set([...note.sharedWith, email])],
      })),
    emptyTrash() {
      const trashed = [...notes.values()].filter((note) => note.trashed);
      for (const { id } of trashed) notes.delete(id);
      if (trashed.length > 0) onChange(list());
      return trashed.length;
    },
  };
}
