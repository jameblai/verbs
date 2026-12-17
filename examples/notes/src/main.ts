import { join } from "node:path";
import {
  createProvider,
  type Action,
  type Actions,
  type Provider,
} from "@useverbs/sdk";
import { app, BrowserWindow, ipcMain } from "electron";
import { APP_ID, notesActions } from "./actions.ts";
import { parseCommand, type Command, type View } from "./api.ts";
import { readNotes, writeNotes } from "./notes-file.ts";
import { createNotesStore } from "./notes.ts";

if (!app.requestSingleInstanceLock()) app.exit();

const file = join(app.getPath("userData"), "notes.json");
const loaded = readNotes(file);
let status = loaded.success
  ? ""
  : `Changes are not saved. ${loaded.error.message}`;
let sharing = false;
let window: BrowserWindow | undefined;
let provider: Provider | undefined;

const view = (): View => ({ notes: store.list(), sharing, status });
const show = () => window?.webContents.send("view", view());
const store = createNotesStore(loaded.success ? loaded.data : [], {
  now: () => new Date(),
  newNoteId: () => crypto.randomUUID(),
  onChange: (notes) => {
    if (loaded.success) {
      const written = writeNotes(file, notes);
      if (!written.success)
        status = `Changes are not saved. ${written.error.message}`;
    }
    show();
  },
});

const actions = (): Actions =>
  Object.fromEntries(
    Object.entries(notesActions(store, { sharing })).map(
      ([name, action]): [string, Action] => [
        name,
        {
          ...action,
          run(args, context) {
            status = `${context.callerAppId} called ${name}`;
            show();
            return action.run(args, context);
          },
        },
      ],
    ),
  );

async function run(command: Command): Promise<void> {
  switch (command.type) {
    case "load":
      return;
    case "create":
      store.create(command.title, command.body);
      return;
    case "trash":
      store.trash(command.id);
      return;
    case "restore":
      store.restore(command.id);
      return;
    case "emptyTrash":
      store.emptyTrash();
      return;
    case "setSharing":
      await setSharing(command.enabled);
  }
}

async function setSharing(enabled: boolean): Promise<void> {
  const previous = sharing;
  sharing = enabled;
  try {
    await provider?.setActions(actions());
  } catch (error) {
    sharing = previous;
    status = `Sharing could not be changed. ${error instanceof Error ? error.message : String(error)}`;
  }
}

ipcMain.handle("command", async (_event, input: unknown) => {
  const command = parseCommand(input);
  if (command.success) await run(command.data);
  else status = `The window sent an invalid command. ${command.error.message}`;
  return view();
});

app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => void provider?.close());

async function start(): Promise<void> {
  window = new BrowserWindow({
    width: 760,
    height: 680,
    title: "Verbs Notes",
    webPreferences: {
      preload: join(import.meta.dirname, "preload.cjs"),
      sandbox: true,
      contextIsolation: true,
    },
  });
  await window.loadFile(join(import.meta.dirname, "index.html"));
  try {
    provider = await createProvider({
      appId: APP_ID,
      actions: actions(),
      onError: (error, action) => console.error(action ?? "bus", error),
    });
  } catch (error) {
    status = `Assistants cannot reach this app. ${error instanceof Error ? error.message : String(error)}`;
    show();
  }
}

void app.whenReady().then(start);
