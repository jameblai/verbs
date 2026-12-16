import { createNotesStore, type Note, type NotesStore } from "../src/notes.ts";

export function deterministicNotesStore(
  onChange: (notes: Note[]) => void = () => undefined,
): NotesStore {
  let tick = 0;
  let id = 0;
  return createNotesStore([], {
    now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)),
    newNoteId: () => `note-${++id}`,
    onChange,
  });
}
