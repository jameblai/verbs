export interface Note {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly trashed: boolean;
  readonly sharedWith: readonly string[];
  readonly updatedAt: string;
}

export interface NoteChanges {
  readonly title?: string | undefined;
  readonly body?: string | undefined;
}

export interface NotesStore {
  list(): Note[];
  get(id: string): Note | undefined;
  search(query: string): Note[];
  create(title: string, body: string): Note;
  edit(id: string, changes: NoteChanges): Note | undefined;
  trash(id: string): Note | undefined;
  restore(id: string): Note | undefined;
  share(id: string, email: string): Note | undefined;
  emptyTrash(): number;
}

export interface NotesStoreDependencies {
  readonly now: () => Date;
  readonly newNoteId: () => string;
  readonly onChange: (notes: Note[]) => void;
}

export function createNotesStore(
  initial: readonly Note[],
  { now, newNoteId, onChange }: NotesStoreDependencies,
): NotesStore {
  const notes = new Map(initial.map((note) => [note.id, note]));
  const list = (): Note[] =>
    [...notes.values()].toSorted((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt),
    );
  const save = (note: Note): Note => {
    const saved = { ...note, updatedAt: now().toISOString() };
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
        id: newNoteId(),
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
