import { err, ok, type Result } from "@useverbs/sdk";
import { z } from "zod";
import type { Note } from "./notes.ts";

export type Command =
  | { readonly type: "load" }
  | { readonly type: "create"; readonly title: string; readonly body: string }
  | { readonly type: "trash"; readonly id: string }
  | { readonly type: "restore"; readonly id: string }
  | { readonly type: "emptyTrash" }
  | { readonly type: "setSharing"; readonly enabled: boolean };

const CommandMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("load") }),
  z.object({ type: z.literal("create"), title: z.string(), body: z.string() }),
  z.object({ type: z.literal("trash"), id: z.string() }),
  z.object({ type: z.literal("restore"), id: z.string() }),
  z.object({ type: z.literal("emptyTrash") }),
  z.object({ type: z.literal("setSharing"), enabled: z.boolean() }),
]);

export class InvalidCommand extends Error {
  readonly _tag = "InvalidCommand" as const;
}

export function parseCommand(input: unknown): Result<Command, InvalidCommand> {
  const parsed = CommandMessage.safeParse(input);
  return parsed.success
    ? ok(parsed.data)
    : err(new InvalidCommand(z.prettifyError(parsed.error)));
}

export interface View {
  readonly notes: readonly Note[];
  readonly sharing: boolean;
  readonly status: string;
}

export interface NotesApi {
  send(command: Command): Promise<View>;
  onView(listener: (view: View) => void): void;
}
