---
title: D-Bus interfaces
description: Bus names, object paths, methods and signals for clients and providers without the SDK.
---

If you are building a provider or client in Rust, C, Python, GTK or Qt without `@useverbs/sdk`, talk directly to the D-Bus interfaces defined in `interfaces/dbus/`. The broker implementation in [`broker/src/`](https://git.blair.nz/jamesblair/verbs/src/branch/main/broker/src) is the source of truth for runtime behaviour.

- Broker interface: [nz.blair.Verbs1.xml](/dbus/nz.blair.Verbs1.xml)
- Provider interface: [nz.blair.VerbsProvider1.xml](/dbus/nz.blair.VerbsProvider1.xml)
- Action JSON Schema: [action.schema.json](/schema/action.schema.json)

## Bus names and object paths

```mermaid
flowchart TD
    client["Client, unique bus name :1.42"]
    broker["Broker, nz.blair.Verbs at /nz/blair/Verbs"]
    provider["Provider, owns app ID at /org/example/Mail"]

    client -- "nz.blair.Verbs1" --> broker
    broker -- "nz.blair.VerbsProvider1" --> provider
    provider -- "NotifyActionsChanged" --> broker
```

| Role     | Bus name         | Object path                                 | Interface                 |
| -------- | ---------------- | ------------------------------------------- | ------------------------- |
| Broker   | `nz.blair.Verbs` | `/nz/blair/Verbs`                           | `nz.blair.Verbs1`         |
| Provider | App ID           | `/` + app ID with `.` as `/` and `-` as `_` | `nz.blair.VerbsProvider1` |

D-Bus strings carry action definitions, call arguments and call results as JSON. Everything else uses standard D-Bus types and `org.freedesktop.DBus.Error` errors.

## Implementing a provider

1. Add `Implements=nz.blair.VerbsProvider1;` to the app's `.desktop` file. The desktop file ID must be a valid D-Bus well-known name, such as `org.example.Mail.desktop`.
2. Watch the current unique owner of `nz.blair.Verbs` with `GetNameOwner` and `NameOwnerChanged`.
3. Export `nz.blair.VerbsProvider1` on the app's `org.freedesktop.Application` object path before claiming its bus name.
4. Reject every call to `ListActions` or `Invoke` with `org.freedesktop.DBus.Error.AccessDenied` unless the sender matches the current unique owner of `nz.blair.Verbs`. Allow anyone to read the `version` property of type `u`, currently `1`.
5. Claim the app ID as a bus name. The broker fetches `ListActions` when the name appears, timing out after 25 seconds. The provider counts as running once that first fetch replies or times out.
6. Call `NotifyActionsChanged` on `nz.blair.Verbs` whenever the runtime action list changes.
7. Validate `arguments` against each action's `inputSchema` inside `Invoke`. Return a JSON `CallToolResult` and set `isError: true` for domain errors. The broker waits without a timeout for `Invoke` replies.

## Implementing a client

This is the sequence `@useverbs/sdk` follows for a client that connects to a provider and calls an `always` action:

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

1. Watch `NameOwnerChanged` for `nz.blair.Verbs` and subscribe to `Finished`, `ActionsChanged` and `ConnectionChanged` before sending any request. Ignore signals whose sender does not match the current unique owner of `nz.blair.Verbs`.
2. If your client is unsandboxed and has no desktop-matched systemd user unit, or wants to override one inherited from its unit, call `SetName(app_id)` once before any other method except `OpenSettings`.
3. Call a broker method, such as `ListApps`, on any connection that listens for `ActionsChanged` or `ConnectionChanged`, because the broker sends those signals directly to active client connections rather than broadcasting them.
4. For `RequestConnection` and `Invoke`, pass a unique client-chosen `request_id`. The method replies immediately, and the broker sends exactly one `Finished(request_id, status, results)` signal to your connection when the prompt or action completes.
5. Call `Cancel(request_id)` to abort an open request and close any pending prompt.
6. If the broker leaves the bus, treat open requests as failed. When a new broker appears, call `SetName` again if you used it and call a broker method such as `ListApps` so signals resume.

## Versioning and forward compatibility

Both `nz.blair.Verbs1` and `nz.blair.VerbsProvider1` expose a read-only `version` property of type `u`, currently `1`. Additive changes increase `version`, while breaking changes increase the interface number to `Verbs2`. Clients and providers ignore unrecognised options and dictionary keys.

## Broker methods and signals overview

| Member                 | Direction            | Summary                                                                                                  |
| ---------------------- | -------------------- | -------------------------------------------------------------------------------------------------------- |
| `SetName`              | Client to broker     | Claims an app ID for an unsandboxed connection.                                                          |
| `ListApps`             | Client to broker     | Lists installed providers with `name`, `icon`, `connected`, plus `running` and `pending` when permitted. |
| `RequestConnection`    | Client to broker     | Connects to an app ID, or opens a chooser when empty. Ends with `Finished`.                              |
| `Disconnect`           | Client to broker     | Removes this client's saved connection to an app ID.                                                     |
| `ListActions`          | Client to broker     | Returns a JSON array of approved action definitions, or an empty array if the provider is not running.   |
| `Invoke`               | Client to broker     | Calls an approved action with JSON arguments. Ends with `Finished`.                                      |
| `Cancel`               | Client to broker     | Cancels one of this connection's open requests by request ID.                                            |
| `NotifyActionsChanged` | Provider to broker   | Tells the broker to re-fetch the provider's `ListActions`.                                               |
| `OpenSettings`         | Any caller to broker | Opens or raises the broker's GTK 4 settings window.                                                      |
| `Finished`             | Broker to client     | Delivers the outcome of `RequestConnection` or `Invoke`.                                                 |
| `ActionsChanged`       | Broker to client     | Sent when the actions visible to this client change.                                                     |
| `ConnectionChanged`    | Broker to client     | Sent when a connection is added or revoked.                                                              |
