import { contextBridge, ipcRenderer } from "electron";
import type { NotesApi } from "./api.ts";

// SAFETY: Electron types IPC values as any; the main process sends a View on "view" and answers every "command" with one.
const api: NotesApi = {
  send: (command) => ipcRenderer.invoke("command", command),
  onView: (listener) =>
    ipcRenderer.on("view", (_event, view) => listener(view)),
};

contextBridge.exposeInMainWorld("notes", api);
