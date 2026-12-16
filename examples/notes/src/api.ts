import { z } from "zod";
import type { Note } from "./notes.ts";

/** A change the window asks the main process to make. */
export const Command = z.discriminatedUnion("type", [
  z.object({ type: z.literal("load") }),
  z.object({ type: z.literal("create"), title: z.string(), body: z.string() }),
  z.object({ type: z.literal("trash"), id: z.string() }),
  z.object({ type: z.literal("restore"), id: z.string() }),
  z.object({ type: z.literal("emptyTrash") }),
  z.object({ type: z.literal("setSharing"), enabled: z.boolean() }),
]);

/** A change the window asks the main process to make. */
export type Command = z.infer<typeof Command>;

/** What the window shows. */
export interface View {
  readonly notes: readonly Note[];
  readonly sharing: boolean;
  readonly status: string;
}

/** What the preload script gives the window as `window.notes`. */
export interface NotesApi {
  send(command: Command): Promise<View>;
  onView(listener: (view: View) => void): void;
}
