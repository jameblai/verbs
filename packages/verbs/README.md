# @verbs/verbs

TypeScript library for [Verbs](../../spec/verbs.md) providers and clients.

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
  with JSON Schema support (Zod 4, ArkType, Valibot) or `fromJsonSchema(...)`.
- `confirmation` is `"none"`, `"prompt"` or `"always"` (default `"always"`).
- Return a string, an object matching `output`, or `fail(message)` for
  user-facing errors. Call `provider.setActions(...)` to update actions at
  runtime.

Providers need a desktop file with `Implements=nz.blair.VerbsProvider1;`:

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

Use `listApps`, `requestConnection` (or `chooseApp`) and `listActions` before
`invoke`. Pass `name` to `connectClient` when running without a process app ID.

## Notes

- **Errors**: setup functions throw; client methods return
  `{ success: true, data } | { success: false, error }` with tagged errors
  (`_tag`). Both `Provider` and `Client` support `await using`.
- **Bus**: uses `DBUS_SESSION_BUS_ADDRESS`, falling back to
  `$XDG_RUNTIME_DIR/bus` or `/run/user/<uid>/bus`, or `busAddress`.
- **Bundling**: ships TypeScript sources. Mark `x11` as external when bundling
  for Node or Electron (e.g. `bun build --external x11`).
