# @useverbs/sdk

`@useverbs/sdk` is the TypeScript library for building Verbs providers and clients. See [the documentation](https://verbs.blair.nz/build/providers.html) for full guides and schema examples.

```sh
npm install @useverbs/sdk
```

## Provider

```ts
import { createProvider, defineAction, fail } from "@useverbs/sdk";
import { z } from "zod";

const greet = defineAction({
  title: "Greet",
  description: "Says hello to someone.",
  input: z.object({ name: z.string() }),
  confirmation: "none",
  handler: ({ name }) =>
    name === "" ? fail("Who should I greet?") : `Hello, ${name}!`,
});

const provider = await createProvider({
  appId: "org.example.Hello",
  actions: { greet },
});
await provider.close();
```

`input` and `output` accept `fromJsonSchema(...)` or any Standard Schema library with JSON Schema 2020-12 support, including Zod 4.2+, ArkType and Valibot. Generate the required desktop file with `desktopEntry(...)`.

## Client

```ts
import { connectClient } from "@useverbs/sdk";

const client = await connectClient({ name: "org.example.MyClient" });
const result = await client.invoke("org.example.Hello", "greet", {
  name: "Ada",
});
if (result.success) console.log(result.data.content);
else console.error(result.error._tag, result.error.message);
await client.close();
```

## Bundling

Mark `x11` as external when bundling for Node or Electron, for example with `bun build --external x11`.
