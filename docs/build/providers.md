---
title: TypeScript providers
---

# Build a provider in TypeScript

A provider is a desktop application that exposes actions to clients through the Verbs broker. `@useverbs/sdk` handles D-Bus registration, broker sender checks, argument validation and result formatting.

```mermaid
flowchart TD
    broker["Verbs broker, nz.blair.Verbs"]
    subgraph App["Your application process"]
        sdk["@useverbs/sdk provider"]
        val["Schema validation"]
        handler["Action handler"]
        sdk -- "1. Verify sender is broker" --> val
        val -- "2. Validated arguments" --> handler
        handler -- "3. String, object or fail()" --> sdk
    end
    broker -- "ListActions / Invoke" --> sdk
    sdk -- "NotifyActionsChanged" --> broker
```

The broker handles access control and user prompts for your provider. `@useverbs/sdk` rejects every `ListActions` and `Invoke` call unless it comes from the current unique owner of `nz.blair.Verbs`.

## Define actions with Zod 4.2+

Install the SDK and Zod in your provider project:

```sh
npm install @useverbs/sdk 'zod@^4.2'
```

Use `defineAction` to pair a schema with a handler. Every action has an `input` schema with an object root and a `confirmation` level of `"none"`, `"prompt"` or `"always"`. If you omit `confirmation`, it defaults to `"always"`.

```ts
import { createProvider, defineAction, fail } from "@useverbs/sdk";
import { z } from "zod";

const NoteResult = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
});

const readNote = defineAction({
  title: "Read note",
  description: "Reads a note's title and text.",
  input: z.object({
    id: z.string().describe("The note ID from list_notes or search_notes."),
  }),
  output: NoteResult,
  annotations: { readOnlyHint: true },
  confirmation: "none",
  handler: ({ id }) => {
    const note = notes.get(id);
    if (!note) return fail(`No note has the ID ${id}`);
    return note;
  },
});

const sendNote = defineAction({
  title: "Share note",
  description: "Shares a note with another person by email.",
  input: z.object({
    id: z.string().describe("The note ID."),
    email: z.email().describe("Recipient email address."),
  }),
  output: NoteResult,
  annotations: { openWorldHint: true },
  confirmation: "always",
  handler: ({ id, email }, context) => {
    console.log(`${context.callerAppId} shared ${id} with ${email}`);
    const note = notes.share(id, email);
    return note ?? fail(`No note has the ID ${id}`);
  },
});
```

### Return values and errors

- Return a `string` for a plain text result with `{ content: [{ type: "text", text }] }`.
- Return an object matching `output` for a structured result. `@useverbs/sdk` validates the return value against `output` and sends both `structuredContent` and a JSON text copy in `content`.
- Return `fail(message)` when the action ran and failed for a user-facing reason, such as a missing note ID. The client receives `isError: true` with `message`. Keep secrets out of `message`.
- Throw only for bugs. When a handler throws or returns an object that does not match `output`, `@useverbs/sdk` passes the error to `onError` and sends a generic `Failed` D-Bus error without leaking the exception message.
- Invalid arguments never reach your handler. `@useverbs/sdk` returns an `isError: true` result describing the schema issues.

### Handler context

Each handler receives a second argument, `context`:

| Field             | Type                  | Meaning                                                                                    |
| ----------------- | --------------------- | ------------------------------------------------------------------------------------------ |
| `callerAppId`     | `string`              | App ID of the client, for display or logging.                                              |
| `activationToken` | `string \| undefined` | Activation token passed by the client for raising a window.                                |
| `rawArguments`    | `string`              | Raw JSON string sent by the client, useful for numbers beyond JavaScript double precision. |
| `signal`          | `AbortSignal`         | Aborts when the provider closes or the broker leaves the bus.                              |

## Start the provider and update actions at runtime

`createProvider` connects to the session bus, exports `nz.blair.VerbsProvider1` on the app ID's object path and claims the app ID as a bus name. For `nz.blair.VerbsNotes`, the object path is `/nz/blair/VerbsNotes`.

```ts
const provider = await createProvider({
  appId: "nz.blair.VerbsNotes",
  actions: {
    read_note: readNote,
    share_note: sendNote,
  },
  onError: (error, action) => {
    console.error(action ?? "bus", error);
  },
});

// Later, when the user changes a setting or signs in:
await provider.setActions({
  read_note: readNote,
});

// On shutdown (or use `await using provider = await createProvider(...)`):
await provider.close();
```

`setActions` replaces the full action map and calls `NotifyActionsChanged` on the broker. If validation fails due to an invalid action name or an action list over 4 MiB, `setActions` throws and keeps the previous actions.

`createProvider` throws `InvalidAppId`, `InvalidActionNames`, `ActionListTooLarge`, `NameTaken` or `BusFailed`. Use `isCreateProviderError(error)` to narrow the thrown value.

> [!NOTE]
> `createProvider` claims `appId` as a bus name on its own D-Bus connection. Applications whose toolkit already owns `appId` on another connection, such as `GApplication`, must export `nz.blair.VerbsProvider1` on that connection instead of calling `createProvider`.

## Declare the provider in a desktop file

The broker discovers installed providers from desktop files containing `Implements=nz.blair.VerbsProvider1;`. Use `desktopEntry` to generate one and install it as `$XDG_DATA_HOME/applications/<appId>.desktop`:

```ts
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { desktopEntry } from "@useverbs/sdk";

const appId = "nz.blair.VerbsNotes";
const dir = join(
  process.env["XDG_DATA_HOME"] || join(homedir(), ".local/share"),
  "applications",
);
mkdirSync(dir, { recursive: true });

writeFileSync(
  join(dir, `${appId}.desktop`),
  desktopEntry({
    appId,
    name: "Verbs Notes",
    comment: "Notes that assistants can read and change through Verbs",
    icon: "accessories-text-editor",
    exec: ["/usr/bin/verbs-notes"],
  }),
);
```

## Using Electron

In Electron, call `createProvider` from the main process after `app.whenReady()`, guard single-instance ownership with `app.requestSingleInstanceLock()` and close the provider on `before-quit`:

```ts
import { createProvider, type Provider } from "@useverbs/sdk";
import { app, BrowserWindow } from "electron";

if (!app.requestSingleInstanceLock()) app.exit();

let provider: Provider | undefined;

app.on("before-quit", () => {
  void provider?.close();
});

app.whenReady().then(async () => {
  const window = new BrowserWindow({ width: 760, height: 680 });
  await window.loadFile("index.html");

  provider = await createProvider({
    appId: "nz.blair.VerbsNotes",
    actions: { read_note: readNote },
    onError: (error, action) => console.error(action ?? "bus", error),
  });
});
```

When bundling `@useverbs/sdk` for Node or Electron, mark `x11` as external, for example with `esbuild --external:x11` or `bun build --external x11`. The package connects to `busAddress` if passed, then `DBUS_SESSION_BUS_ADDRESS`, `$XDG_RUNTIME_DIR/bus` or `/run/user/<uid>/bus`.

## Other schema libraries

`input` and `output` accept any [Standard Schema](https://standardschema.dev) library that supports JSON Schema 2020-12 output, plus `fromJsonSchema` for plain JSON Schema objects.

### Valibot

Wrap Valibot schemas with `toStandardJsonSchema` from `@valibot/to-json-schema`:

```ts
import { defineAction } from "@useverbs/sdk";
import { toStandardJsonSchema } from "@valibot/to-json-schema";
import * as v from "valibot";

const tagItems = defineAction({
  title: "Tag items",
  input: toStandardJsonSchema(
    v.object({
      ids: v.array(v.string()),
      tag: v.string(),
    }),
  ),
  confirmation: "prompt",
  handler: ({ ids, tag }) => `Tagged ${ids.length} items with ${tag}`,
});
```

### ArkType

Pass ArkType 2.1.28+ schemas directly:

```ts
import { defineAction } from "@useverbs/sdk";
import { type } from "arktype";

const greet = defineAction({
  title: "Greet",
  input: type({ name: "string", "count?": "number.integer > 0" }),
  output: type({ greeting: "string" }),
  confirmation: "none",
  handler: ({ name, count }) => ({
    greeting: `Hello, ${name}${"!".repeat(count ?? 1)}`,
  }),
});
```

### Raw JSON Schema with `fromJsonSchema`

If you already have JSON Schema 2020-12 definitions, wrap them with `fromJsonSchema`, which validates calls using Ajv:

```ts
import { defineAction, fromJsonSchema } from "@useverbs/sdk";

const searchInput = fromJsonSchema<{ query: string; limit?: number }>({
  type: "object",
  properties: {
    query: { type: "string", minLength: 1, description: "Search text." },
    limit: { type: "integer", minimum: 1, maximum: 50 },
  },
  required: ["query"],
});

const search = defineAction({
  title: "Search messages",
  input: searchInput,
  confirmation: "none",
  handler: ({ query, limit = 10 }) =>
    `Found matches for ${query} (max ${limit})`,
});
```
