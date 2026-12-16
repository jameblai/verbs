# @verbs/verbs

`@verbs/verbs` is a TypeScript library for [Verbs](../../spec/verbs.md)
providers and clients.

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

- `input` and `output` accept `fromJsonSchema(...)` or any
  [Standard Schema](https://standardschema.dev) with JSON Schema support, such
  as Zod 4, ArkType or Valibot.
- `confirmation` is `"none"`, `"prompt"` or `"always"`, and defaults to
  `"always"`.
- Return a string, an object matching `output` or `fail(message)` for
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

Call `listApps`, then `requestConnection` or `chooseApp`, then `listActions`
before `invoke`. Pass `name` to `connectClient` when running without a process
app ID.

## Notes

- **Errors.** Setup functions throw. Client methods return
  `{ success: true, data } | { success: false, error }`, where each error
  carries a `_tag` field. Both `Provider` and `Client` support `await using`.
- **Bus.** The library connects to `busAddress` if passed, or to
  `DBUS_SESSION_BUS_ADDRESS`, falling back to `$XDG_RUNTIME_DIR/bus` or
  `/run/user/<uid>/bus`.
- **Bundling.** The package ships TypeScript sources. Mark `x11` as external
  when bundling for Node or Electron, for example with
  `bun build --external x11`.
