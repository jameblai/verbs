import type { NotesApi, View } from "./api.ts";
import type { Note } from "./notes.ts";

declare global {
  interface Window {
    readonly notes: NotesApi;
  }
}

const element = <T extends HTMLElement>(id: string, type: new () => T): T => {
  const found = document.getElementById(id);
  if (!(found instanceof type)) throw new Error(`#${id} is missing`);
  return found;
};

const sharing = element("sharing", HTMLInputElement);
const status = element("status", HTMLParagraphElement);
const create = element("create", HTMLFormElement);
const notes = element("notes", HTMLElement);
const trash = element("trash", HTMLElement);
const { send, onView } = window.notes;

const tag = (name: string, text: string): HTMLElement =>
  Object.assign(document.createElement(name), { textContent: text });

const article = (note: Note): HTMLElement => {
  const button = tag("button", note.trashed ? "Restore" : "Trash");
  button.addEventListener("click", () =>
    send({ type: note.trashed ? "restore" : "trash", id: note.id }),
  );
  const shared =
    note.sharedWith.length > 0
      ? `Shared with ${note.sharedWith.join(", ")}`
      : "";
  const text = document.createElement("div");
  text.append(tag("h2", note.title), tag("p", note.body), tag("small", shared));
  const item = document.createElement("article");
  item.append(text, button);
  return item;
};

const render = (view: View): void => {
  sharing.checked = view.sharing;
  status.textContent = view.status;
  notes.replaceChildren(...view.notes.filter((n) => !n.trashed).map(article));
  trash.replaceChildren(...view.notes.filter((n) => n.trashed).map(article));
};

sharing.addEventListener("change", () =>
  send({ type: "setSharing", enabled: sharing.checked }).then(render),
);
element("empty-trash", HTMLButtonElement).addEventListener("click", () =>
  send({ type: "emptyTrash" }),
);
create.addEventListener("submit", (event) => {
  event.preventDefault();
  const form = new FormData(create);
  void send({
    type: "create",
    title: String(form.get("title")),
    body: String(form.get("body") ?? ""),
  });
  create.reset();
});
onView(render);
render(await send({ type: "load" }));
