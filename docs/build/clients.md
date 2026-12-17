---
title: TypeScript clients
---

# Build a client in TypeScript

A client is an assistant, launcher, script or bridge that discovers providers and calls their actions through the Verbs broker.

```mermaid
sequenceDiagram
    participant Client as Client via @useverbs/sdk
    participant Broker as Broker, nz.blair.Verbs
    participant User as User, GTK 4 prompt
    participant Provider as Provider app

    Client->>Broker: ListApps()
    Broker-->>Client: Installed providers and status
    Client->>Broker: RequestConnection(request_id, app_id, options)
    Broker->>User: Show connection prompt
    User-->>Broker: Allow
    Broker-->>Client: Finished with status 0 and app_id
    Client->>Broker: ListActions(app_id)
    Broker-->>Client: Approved action definitions as JSON
    Client->>Broker: Invoke(request_id, app_id, action, arguments, options)
    opt confirmation is "always"
        Broker->>User: Show call prompt with exact arguments
        User-->>Broker: Allow
    end
    Broker->>Provider: Invoke(call_id, action, arguments, context)
    Provider-->>Broker: CallToolResult as JSON
    Broker-->>Client: Finished with status 0 and result
```

## Connect to the broker

Install the SDK in your client project:

```sh
npm install @useverbs/sdk
```

`connectClient` opens the session bus and subscribes to `Finished`, `ActionsChanged` and `ConnectionChanged`. If you pass `name`, it also calls `SetName`.

```ts
import { connectClient } from "@useverbs/sdk";

await using client = await connectClient({
  // Pass `name` for unsandboxed CLI clients or scripts without a desktop-matched systemd user unit.
  // Leave `name` out for Flatpak apps or desktop apps in a desktop-matched systemd user unit.
  name: "org.example.MyClient",
});
```

Setup failures throw `InvalidAppId`, `BusFailed`, `BrokerGone`, `BrokerError`, `InvalidReply` or `NameRejected`. Use `isConnectClientError(error)` to narrow the thrown value.

## Discover apps, connect and call an action

Every method on `Client` returns a `Result<T, E>`, which is either `{ success: true, data }` or `{ success: false, error }`.

```ts
// 1. List installed providers
const apps = await client.listApps();
if (!apps.success) {
  console.error(apps.error._tag, apps.error.message);
  process.exit(1);
}

for (const app of apps.data) {
  console.log(app.appId, app.name, {
    connected: app.connected,
    running: app.running,
    pending: app.pending,
  });
}

// 2. Request a connection to a known provider
const connection = await client.requestConnection("nz.blair.VerbsNotes", {
  reason: "Read and organise your meeting notes.",
});
if (!connection.success) {
  console.error(connection.error._tag, connection.error.message);
  process.exit(1);
}

// Or let the user pick a running provider in a chooser:
// const connection = await client.chooseApp("Pick a notes app to connect.");

// 3. List approved actions
const actions = await client.listActions(connection.data.appId);
if (!actions.success) {
  console.error(actions.error._tag, actions.error.message);
  process.exit(1);
}

// 4. Call an action
const call = await client.invoke(
  connection.data.appId,
  "search_notes",
  { query: "roadmap" },
  { reason: "Find notes mentioning the roadmap." },
);
if (!call.success) {
  console.error(call.error._tag, call.error.message);
  process.exit(1);
}

if (call.data.isError) {
  console.error("Action reported an error:", call.data.content);
} else {
  console.log("Structured result:", call.data.structuredContent);
  console.log("Text blocks:", call.data.content);
}
```

Pass a raw JSON string as the third argument to `invoke` when you need to preserve exact numeric formatting, such as 64-bit integers beyond `Number.MAX_SAFE_INTEGER`:

```ts
const call = await client.invoke(
  "org.example.Ledger",
  "get_entry",
  '{"id": 9007199254740993}',
);
```

## Handle errors by `_tag`

Each error object has a `_tag` property so you can switch exhaustively over outcomes:

```ts
const result = await client.invoke(
  "nz.blair.VerbsNotes",
  "empty_trash",
  {},
  {
    reason: "Clear trashed notes as requested.",
  },
);

if (!result.success) {
  switch (result.error._tag) {
    case "Denied":
      console.log("The user denied the call.");
      break;
    case "NotRunning":
      console.log("Ask the user to open Verbs Notes first.");
      break;
    case "AccessDenied":
      console.log("Not connected, or the action is not approved.");
      break;
    case "Cancelled":
      console.log("The call was cancelled.");
      break;
    default:
      console.error(result.error._tag, result.error.message);
  }
}
```

See [Limits and errors](/reference/limits-and-errors) for the full list of error tags.

## Cancel open requests

Pass an `AbortSignal` to `requestConnection`, `chooseApp` or `invoke`. Aborting sends `Cancel` to the broker, closes any waiting prompt and resolves the call with a `Cancelled` error.

```ts
const controller = new AbortController();
setTimeout(() => controller.abort(), 30_000);

const result = await client.invoke(
  "nz.blair.VerbsNotes",
  "empty_trash",
  {},
  {
    signal: controller.signal,
  },
);
```

## Watch live changes

Listen for changes to approved actions, connections and broker availability:

```ts
client.on("actionsChanged", async (appId) => {
  const updated = await client.listActions(appId);
  if (updated.success) {
    console.log(`${appId} now exposes ${updated.data.length} approved actions`);
  }
});

client.on("connectionChanged", (appId, connected) => {
  console.log(`${appId} is now ${connected ? "connected" : "disconnected"}`);
});

client.on("brokerChanged", (owner) => {
  console.log(owner ? `Broker online: ${owner}` : "Broker left the bus");
});
```

When the broker restarts, `@useverbs/sdk` calls `SetName` again if you configured `name`, then calls `ListApps` so the broker resumes sending signals to this connection.

## Disconnect and settings

- `await client.disconnect(appId)` removes this client's connection to `appId`.
- `await client.openSettings()` opens the broker's GTK 4 settings window, or brings it forward if it is already open. Any client may call `openSettings`, even without an app ID.
