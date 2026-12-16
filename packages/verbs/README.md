# @verbs/verbs

TypeScript library for [Verbs](../../spec/verbs.md) providers and clients. A
provider is an application that exposes actions; a client, such as an AI
assistant, calls them through the Verbs broker, which asks the user when an
action needs it.

## Provider

```ts
import { createProvider, defineAction, fail } from "@verbs/verbs";
import { z } from "zod";

const greet = defineAction({
  description: "Say hello to someone",
  input: z.object({ name: z.string() }),
  confirmation: "none",
  handler: ({ name }) =>
    name === "" ? fail("Who should I greet?") : `Hello, ${name}!`,
});

const provider = await createProvider({
  appId: "org.example.Hello",
  actions: { greet },
});
// ...
await provider.close();
```

- `input` and `output` accept any [Standard Schema](https://standardschema.dev)
  that also implements Standard JSON Schema, such as Zod 4, ArkType or
  Valibot with `@valibot/to-json-schema`. `fromJsonSchema` wraps a plain JSON
  Schema instead. Arguments are validated before the handler runs.
- `confirmation` is `"none"`, `"prompt"` or `"always"`, and defaults to
  `"always"`. Choose it by the rules in Section 7.1 of the spec.
- A handler returns a string, which becomes the result's text, or an object,
  which is checked against `output` and sent as `structuredContent`. It
  returns `fail(message)` for an error the client should see; anything it
  throws is treated as a bug and the client gets no details.
- `provider.setActions(...)` replaces the action list at runtime, for example
  when a feature flag changes.
- The provider owns its app ID as a bus name, so it also works for apps that
  do not, such as Electron apps.

The broker only finds providers that have a desktop file with
`Implements=nz.blair.VerbsProvider1;`. `desktopEntry` writes one:

```ts
desktopEntry({ appId: "org.example.Hello", name: "Hello", exec: ["hello"] });
```

## Client

```ts
import { connectClient } from "@verbs/verbs";

const client = await connectClient();
const result = await client.invoke("org.example.Hello", "greet", {
  name: "Ada",
});
if (result.success) console.log(result.data.content);
else console.error(result.error.message);
await client.close();
```

Clients call `listApps`, `requestConnection` (or `chooseApp`, to let the user
pick the provider) and `listActions` before `invoke`. A client that has no app
ID of its own, such as a script started from a terminal, passes `name` to
`connectClient`.

## Errors

- Setup throws: `createProvider`, `connectClient`, `setActions` and
  `desktopEntry` throw the error classes listed in their documentation.
  `isCreateProviderError` and `isConnectClientError` tell them apart from
  unexpected errors.
- Client calls return `{ success: true, data }` or
  `{ success: false, error }`. Every error has a `_tag`, so a `switch` on it
  is checked for exhaustiveness. `ok` and `err` make such results, for code
  that passes them on.

`Provider` and `Client` also support `await using`, which closes them at the
end of the scope.

## Bus

The library connects to `DBUS_SESSION_BUS_ADDRESS`, or to the user bus
socket in `XDG_RUNTIME_DIR` or `/run/user/<uid>` when that variable is not
set. Pass `busAddress` to use another bus.

## Bundling

The package ships TypeScript sources. Bundlers handle them directly. When
bundling for Node or Electron, mark `x11` as external: the D-Bus library
loads it optionally, for example `bun build --external x11`.
