# AppActions portal

**Version:** 0.1 (draft), 2026-12-15
**Status:** Draft. Everything in this document may change.

AppActions lets Linux desktop applications expose actions, with descriptions
and JSON Schemas for their input and output, to programs that act on the
user's behalf, such as AI assistants, launchers, voice control and scripts.
Clients discover and call actions through an experimental xdg-desktop-portal
interface, which controls which clients may reach which applications and asks
the user before high-risk actions. The action format is derived from the Model
Context Protocol (MCP) tool definition.

The reasons behind the design are in [rationale.md](rationale.md).

## Contents

1. [Conventions](#1-conventions)
2. [Components](#2-components)
3. [Identity](#3-identity)
4. [Providers](#4-providers)
5. [Action definitions](#5-action-definitions)
6. [Connections](#6-connections)
7. [Confirmation](#7-confirmation)
8. [Prompts](#8-prompts)
9. [Calls](#9-calls)
10. [Limits](#10-limits)
11. [Interfaces](#11-interfaces)
12. [Security and privacy](#12-security-and-privacy)
13. [Versioning](#13-versioning)
14. [Future work](#14-future-work)

## 1. Conventions

The key words "MUST", "MUST NOT", "SHOULD", "SHOULD NOT" and "MAY" are to be
interpreted as described in [RFC 2119] and [RFC 8174] when, and only when,
they appear in all capitals.

Each requirement names the component it applies to. A SHOULD on data that one
component produces is a recommendation to that component only: components that
receive the data MUST NOT reject it because it does not follow the
recommendation.

Lengths are counted in Unicode code points.

| Term | Meaning |
| --- | --- |
| Action | Something an application can do for a client, described by an action definition. |
| Provider | An application that exposes actions. |
| Client | A program that calls actions, such as an AI assistant. |
| App ID | An application's identifier as xdg-desktop-portal determines it, for example `org.example.Mail`. |
| Verified | An app ID that comes from a sandbox, so the application cannot choose it (Section 3). |
| Connection | The user's permission for one client to use one provider's actions. |

[RFC 2119]: https://www.rfc-editor.org/rfc/rfc2119
[RFC 8174]: https://www.rfc-editor.org/rfc/rfc8174

## 2. Components

```mermaid
flowchart TD
    start["Client calls Invoke"] --> grant{"Connected to this app?"}
    grant -- No --> notConnected["Error: NotAllowed"]
    grant -- Yes --> level{"Confirmation level?"}
    level -- "none or prompt" --> running{"App running?"}
    level -- always --> prompt["Prompt asks the user to allow or deny"]
    prompt -- Allow --> running
    prompt -- "Deny, or cannot be shown" --> denied["Call ends. The app never hears about it."]
    running -- Yes --> run["App runs the action, reports progress and the result"]
    running -- No --> notRunning["Call ends: not_running"]
```

- **Clients** call the portal interface
  `org.freedesktop.portal.experimental.AppActions1`.
- **The portal**, in xdg-desktop-portal, identifies callers, keeps
  connections in the permission store, asks the prompt backend for prompts,
  and forwards everything else to the handler.
- **The handler** is a separate service that keeps track of registered
  providers and their action lists and forwards calls to providers. It exports
  `org.freedesktop.handler.portal.experimental.AppActions` at
  `/org/freedesktop/portal/desktop`, on a bus name chosen by the
  implementation, in the same way as the experimental Credential portal's
  handler. It keeps JSON handling and calls into applications out of the
  portal process.
- **The prompt backend**, part of the desktop environment, draws the provider
  chooser, connection prompts and call prompts. It implements
  `org.freedesktop.impl.portal.experimental.AppActions`. As for every
  experimental portal, the portal does not start unless such a backend is
  configured.
- **Providers** register with the portal and export
  `org.freedesktop.portal.experimental.AppActionsProvider1`.

Providers call the portal, which Flatpak allows by default. The handler calls
providers directly, which the Flatpak D-Bus proxy lets through as incoming
calls. Clients and providers never talk to each other.

Action definitions, call arguments and call results are carried as JSON
([RFC 8259]) in D-Bus strings. Everything else uses D-Bus types.

[RFC 8259]: https://www.rfc-editor.org/rfc/rfc8259

## 3. Identity

The portal identifies clients and providers as every xdg-desktop-portal
interface does.

- **Verified:** the app ID of a Flatpak or Snap application, read from its
  sandbox metadata. The portal MUST treat Flatpak applications with access to
  the X11 socket as unverified, because they can inject input.
- **Unverified:** the app ID of an unsandboxed application, taken from its
  systemd scope or from `org.freedesktop.host.portal.Registry`. Any
  unsandboxed program can choose either.

The portal MUST reject every method from a caller with an empty app ID with
`org.freedesktop.portal.Error.NotAllowed`. A program started from a terminal,
such as a command-line assistant, therefore calls `Registry.Register` with
its own app ID before it uses the portal. The Registry requires a desktop file
for that app ID; a command-line program can install one with `NoDisplay=true`
so that it does not appear in application menus.

Child processes inherit an app ID only through a sandbox or a systemd scope,
not through the Registry. Programs run in a terminal that does not give each
one its own scope share the terminal's app ID, and its connections, unless
they register their own.

Prompts MUST name the client and the provider, and MUST show a short note
when either app ID is unverified.

### 3.1 Entitlements

- Clients need the entitlement
  `org.freedesktop.portal.experimental.AppActions1`.
- Providers need the entitlement
  `org.freedesktop.portal.experimental.AppActions1.Provider`.

Unsandboxed applications have every entitlement, as for every portal.

## 4. Providers

### 4.1 Declaring

A provider MUST declare the provider interface in its desktop file:

```ini
Implements=org.freedesktop.portal.experimental.AppActionsProvider1;
```

It MUST export the provider interface on the same object path as its
`org.freedesktop.Application` interface: the app ID with `.` replaced by `/`
and `-` by `_`, prefixed with `/`. For example, `org.example.Mail` uses
`/org/example/Mail`.

### 4.2 Registering

When it starts, a provider calls `RegisterProvider` on the portal. The portal
forwards the registration to the handler together with the provider's unique
bus name, app ID and whether it is verified. The handler MUST reject the
registration if the provider's desktop file lacks the `Implements` entry, or
if another connection that is still on the bus is registered for the same app
ID. A new registration from the same connection replaces the old one.
`RegisterProvider` returns the handler's unique bus name.

From then on:

- the handler MUST call the provider only on its registered connection;
- the provider MUST reject every call to the provider interface that does not
  come from the unique name `RegisterProvider` returned, with
  `org.freedesktop.portal.Error.NotAllowed`. This works inside Flatpak, where
  the D-Bus proxy hides well-known names;
- the portal MUST accept provider methods only from registered providers, and
  MUST pass the provider's app ID to the handler with them.

A registration ends when the provider's connection closes. Providers MUST
register again when the owner of `org.freedesktop.portal.Desktop` changes, or
when the portal emits `ReregisterProviders`, which it does when the handler
restarts.

### 4.3 Action lists

The handler fetches a provider's actions with `ListActions` when it registers,
and again whenever the provider calls `NotifyActionsChanged`. Providers decide
at runtime which actions to list, for example depending on the user's account
or enabled features.

The handler only knows the actions of providers that are running. A client
that calls an action of a provider that is not running gets the reason
`not_running`, and SHOULD ask the user to open the application.

## 5. Action definitions

### 5.1 Format

An action definition is a JSON object derived from the MCP `Tool` definition
in [MCP revision 2025-11-25][mcp-tools]. This document defines the format, so
later MCP revisions do not change it. The schema is
[`schema/action.schema.json`](schema/action.schema.json).

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `name` | string | Yes | Identifier, unique within the provider. |
| `title` | string | No | Human-readable name, such as "Send email". |
| `description` | string | No | What the action does and when to use it. |
| `inputSchema` | object | Yes | JSON Schema for the arguments. Its `type` MUST be `"object"`. |
| `outputSchema` | object | No | JSON Schema for `structuredContent`. Its `type` MUST be `"object"`. |
| `annotations` | object | No | Hints: `title`, `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`. Not guarantees. |
| `confirmation` | string | No | `"none"`, `"prompt"` or `"always"`. Defaults to `"always"` (Section 7). |

Providers SHOULD give every action a `title` and a `description`, and every
argument a `description`, written to make sense to both clients and users.
Providers SHOULD return `title` and `description` in the language given by the
`locale` option, falling back to English.

Schemas use JSON Schema 2020-12 unless they name another dialect with
`$schema`. Providers MUST NOT use `$ref` to anything outside the schema.

Example:

```json
{
  "name": "send_email",
  "title": "Send email",
  "description": "Send an email from the user's account. It is delivered immediately and cannot be recalled.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "to": { "type": "array", "items": { "type": "string" }, "description": "Recipient addresses." },
      "subject": { "type": "string", "description": "Subject line." },
      "body": { "type": "string", "description": "Plain-text body." }
    },
    "required": ["to", "subject", "body"]
  },
  "confirmation": "always"
}
```

[mcp-tools]: https://modelcontextprotocol.io/specification/2025-11-25/server/tools

### 5.2 Names

As in MCP, a provider SHOULD use names of 1 to 128 characters containing only
ASCII letters, digits, `_`, `-` and `.`. A provider MUST NOT use an empty name
or give two actions the same name. The handler MUST drop actions that break
these two rules, and MUST NOT drop actions for any other naming reason.

### 5.3 Differences from MCP

- `confirmation` is added.
- `title` and `description` may be localized.
- MCP's `icons`, `execution` and `_meta` fields MAY appear and are passed to
  clients unchanged.
- Only MCP tools have an equivalent. Resources, prompts, sampling and
  elicitation do not.

### 5.4 Results

A result has the shape of an MCP `CallToolResult`: `content` (an array of MCP
content blocks), optional `structuredContent`, which MUST match `outputSchema`
when one is declared, and optional `isError`, which providers set when the
action ran but failed. Providers SHOULD return files as a `resource_link` with
a `file://` URI rather than inline.

Actions that act on an object refer to it with an opaque string ID returned by
another action, such as `"msg:4812"`. Clients SHOULD NOT interpret these IDs.

## 6. Connections

A client MUST be connected to a provider before it can list or call the
provider's actions. A connection covers one client and one provider.

### 6.1 Connecting

The client calls `RequestConnection`:

- **Without an app ID**, the prompt backend shows a **chooser** of running
  providers. The user picks one, and the same dialog asks whether to connect.
  The client learns only which provider the user picked.
- **With an app ID**, the prompt backend asks whether to connect to that
  provider.

```mermaid
flowchart TD
    start["Client calls RequestConnection"] --> id{"App ID given?"}
    id -- No --> chooser["Chooser: the user picks a running app"]
    id -- Yes --> exists{"Already connected, and nothing new to approve?"}
    chooser --> exists
    exists -- Yes --> connected["Connected, no prompt shown"]
    exists -- No --> prompt["Prompt lists the actions the client will get"]
    prompt -- Allow --> store["Portal stores the connection"]
    store --> connected
    prompt -- "Deny, or cannot be shown" --> denied["Not connected"]
```

The provider MUST be running, so that the prompt can list its actions.
Otherwise the request ends with reason `not_running`.

The portal MUST NOT allow a client more than one `RequestConnection` waiting
at a time, and MAY limit how often a client asks. Denials are not stored.
Desktop environments MAY ask the user to authenticate before connecting.

### 6.2 What is stored

The portal stores connections in the permission store table `app-actions`.
The entry ID is the provider's app ID, the app is the client's app ID, and the
permissions are one string per approved action, `LEVEL:NAME`, for example
`always:send_email`. Each client is set with its own `SetPermission` call, so
concurrent connections do not overwrite each other.

When the provider's actions change, the portal compares them with what the
client approved:

- new actions, and actions whose level became less strict, are hidden from
  the client until the user approves them by connecting again;
- removed actions and stricter levels take effect immediately.

The user approves actions and levels, not their implementation. A provider can
change what an approved action does without asking again.

### 6.3 Disconnecting

A client can drop a connection with `Disconnect`. The user can revoke one by
removing the client's permission, for example in a settings page that the
desktop environment provides. The portal MUST watch the permission store's
`Changed` signal and apply revocations immediately, emitting
`ConnectionChanged` to the client.

### 6.4 Listing

`ListApps` lists providers. For sandboxed clients it MUST include only
providers the client is connected to; sandboxed clients use the chooser to
connect to others. Unsandboxed clients, which can read desktop files anyway,
get every running provider. Whether a provider is running is only reported to
connected clients.

## 7. Confirmation

Every action has a confirmation level.

| Level | Meaning |
| --- | --- |
| `none` | The client may call the action without asking the user. |
| `prompt` | The provider recommends that the client ask the user first. Clients SHOULD do so. The portal does not check. |
| `always` | The portal MUST get the user's approval through a call prompt before every call. The choice is never remembered. |

When `confirmation` is absent, the level is `always`.

### 7.1 Classification rules

A provider MUST give each action the strictest level that any of these rules
gives it.

An action MUST be `always` if it:

- **reaches other people**: it sends, posts, publishes, shares, invites,
  comments or replies, or otherwise makes something visible to others;
- **spends money**: it buys, pays, subscribes, donates or transfers funds;
- **changes security or account settings**, or reveals secrets such as
  stored passwords;
- **destroys data permanently**, in a way the user cannot undo in the
  application.

An action MUST be at least `prompt` if it changes saved data or settings in a
way the user can undo, such as creating, editing, moving, archiving or moving
to the trash.

An action MAY be `none` if it is read-only, or if it only changes transient
state that the user can undo at once and that is not saved, such as playback,
volume or which view is shown.

### 7.2 Examples

| Application | Action | Level | Reason |
| --- | --- | --- | --- |
| Mail | `search_messages`, `read_message` | `none` | Read-only |
| Mail | `archive_message`, `move_to_trash`, `create_draft` | `prompt` | Undoable change |
| Mail | `send_email`, `reply`, `forward` | `always` | Reaches other people |
| Mail | `empty_trash` | `always` | Permanent deletion |
| Files | `list_folder`, `read_file` | `none` | Read-only |
| Files | `move`, `rename`, `trash` | `prompt` | Undoable change |
| Files | `delete_permanently` | `always` | Permanent deletion |
| Files | `create_share_link` | `always` | Reaches other people |
| Music | `now_playing`, `play`, `pause`, `set_volume` | `none` | Read-only or transient |
| Music | `add_to_playlist` | `prompt` | Undoable change |
| Music | `buy_album` | `always` | Spends money |
| Password manager | `list_items` | `none` | Read-only, names only |
| Password manager | `reveal_password` | `always` | Reveals a secret |
| Chat | `set_status` | `always` | Visible to others |

## 8. Prompts

The prompt backend MUST:

- render all text from providers and clients as plain text, never markup;
- keep the provider's text, the client's text and the arguments visibly
  separate;
- let the user scroll through long content rather than cutting it off;
- draw call prompts as system-modal dialogs owned by the desktop shell, not
  attached to the client's window;
- show call prompts even when the client is not focused. It MAY first show a
  notification that opens the prompt;
- not block assistive technologies the user relies on, such as screen readers
  and switch access.

### 8.1 Connection prompt

The connection prompt names the client and the provider, lists the actions
grouped by level, and shows the client's reason. For example:

```text
Allow Claude to use Mail?

Claude can do these without asking you:
  Search messages, Read a message
Mail recommends that Claude asks you before:
  Archive a message, Move to trash, Create a draft
You will be asked each time before Claude can:
  Send email, Empty trash

Reason given by Claude: "To help you sort and answer your email."
```

The first group SHOULD say plainly that those actions run without asking,
because what they return may leave the device.

### 8.2 Call prompt

For an `always` action, the call prompt shows, as separate parts:

1. the client, the provider and the action's title, such as "Allow Claude to
   send an email with Mail?";
2. the action's description;
3. the arguments, as names and values;
4. the client's reason, if any, labelled as the client's claim.

It offers allow and deny only. The provider is not contacted until the user
allows the call.

### 8.3 When a prompt cannot be shown

If a prompt cannot be shown, or the user denies it, nothing is granted and the
provider never sees the call. The portal MUST NOT show connection or call
prompts to a client with an active RemoteDesktop or InputCapture session,
because the client could answer them itself; such requests end with reason
`prompt_unavailable`.

The portal MUST show at most one call prompt per client at a time, and MUST
queue that client's further `always` calls until the prompt is answered.

## 9. Calls

### 9.1 Invoking

Calls use the portal `Request` pattern. `Invoke` returns a request handle at
once. The portal MAY emit `Progress` for it, then emits one `Response` and
removes the handle. The handle path is
`/org/freedesktop/portal/desktop/request/SENDER/TOKEN`, so the client can
subscribe before calling. The portal MUST send `Progress` and `Response` only
to the calling client.

The portal chooses a `call_id` for each call that is forwarded to the
provider. It MUST be unpredictable and MUST NOT be reused while the call runs.

The provider receives a context with `caller_app_id`, `caller_verified`,
`confirmed` (whether the user allowed an `always` prompt), `locale` and,
if the client passed one, `activation_token`. These are for display and
logging, not for security decisions.

### 9.2 Outcomes

| Code | Meaning | `reason` |
| --- | --- | --- |
| 0 | The action ran. `result` holds the JSON result, which may have `isError: true`. | |
| 1 | The user denied the request. | |
| 2 | Anything else. | `failed`, `not_running` or `prompt_unavailable` |

| `reason` | `RequestConnection` | `Invoke` |
| --- | --- | --- |
| `failed` | Yes | Yes |
| `not_running` | Yes | Yes |
| `prompt_unavailable` | Yes | Yes, for `always` actions |

A `Response` MAY include `error_message` (s), a human-readable explanation.

### 9.3 Lifecycle

- **Cancelling.** The client calls `Close` on the request handle. No
  `Response` follows. A waiting prompt is closed. A running call is cancelled
  through the provider's `Cancel` method; the provider MAY finish it anyway.
- **The client goes away.** Waiting prompts are closed. Running calls finish
  and their results are discarded.
- **The provider goes away.** Its running calls end with reason `failed`.
- **Ownership.** The handler MUST accept `ReportProgress` and `CompleteCall`
  only from the provider a call was forwarded to.
- **Silence.** Providers SHOULD report progress at least once a minute during
  long calls. The handler MAY end a call with reason `failed` after 10 minutes
  without progress.

### 9.4 Validation

The portal and handler MUST check that arguments are a JSON object within the
limits in Section 10, and MUST NOT validate them against `inputSchema`.
Providers MUST validate arguments themselves.

## 10. Limits

The portal and handler MUST reject anything larger with
`org.freedesktop.portal.Error.InvalidArgument`.

| Item | Limit |
| --- | --- |
| Call arguments | 1 MiB of JSON |
| Call result | 1 MiB of JSON |
| A provider's action list | 4 MiB of JSON |
| `reason` | 256 characters |
| Queued `always` calls per client | 8 |

## 11. Interfaces

The interfaces are defined, with their options and errors, in:

| Interface | Implemented by | File |
| --- | --- | --- |
| `org.freedesktop.portal.experimental.AppActions1` | xdg-desktop-portal | [dbus/org.freedesktop.portal.experimental.AppActions1.xml](dbus/org.freedesktop.portal.experimental.AppActions1.xml) |
| `org.freedesktop.handler.portal.experimental.AppActions` | The handler | [dbus/org.freedesktop.handler.portal.experimental.AppActions.xml](dbus/org.freedesktop.handler.portal.experimental.AppActions.xml) |
| `org.freedesktop.impl.portal.experimental.AppActions` | Desktop environments | [dbus/org.freedesktop.impl.portal.experimental.AppActions.xml](dbus/org.freedesktop.impl.portal.experimental.AppActions.xml) |
| `org.freedesktop.portal.experimental.AppActionsProvider1` | Providers | [dbus/org.freedesktop.portal.experimental.AppActionsProvider1.xml](dbus/org.freedesktop.portal.experimental.AppActionsProvider1.xml) |

The portal uses only the standard `org.freedesktop.portal.Error` errors.
The handler MUST reject calls from anyone but the owner of
`org.freedesktop.portal.Desktop`.

## 12. Security and privacy

- **Sandboxed clients.** For verified clients, connections and `always`
  prompts are enforced: such a client cannot reach a provider without the
  user's permission, and cannot answer a prompt itself.
- **Unsandboxed clients.** Unsandboxed programs can choose their app ID,
  inject input and edit the permission store. For them, connections and
  prompts guard against mistakes and manipulated clients, but are not a
  security boundary.
- **X11.** No guarantee in this document holds on X11 sessions.
- **Prompt injection.** A client that reads untrusted content may be
  manipulated into calling actions. Connections limit which providers it can
  reach, and call prompts show the real arguments and label the client's
  reason as its own claim.
- **Providers are trusted** to classify their actions correctly and to do
  what their descriptions say.
- **Data leaving the device.** After one connection, a client can call `none`
  actions, such as reading mail, without further prompts, and may send what it
  reads to remote services. The connection prompt says so (Section 8.1).
- **Logging.** The portal and handler MUST NOT log arguments or results by
  default. The portal MAY keep a record the user can view of which client
  called which action and when.

## 13. Versioning

Interface names follow the xdg-desktop-portal experimental conventions:
breaking changes increase the number in the frontend interface names, and
additive changes increase the `version` property. Components MUST ignore
options and dictionary keys they do not recognise. The feature flag is
`XDG_DESKTOP_PORTAL_ENABLE_EXPERIMENTAL=AppActions1`. When promoted to stable,
`experimental` and the number are dropped and the document becomes 1.0.

## 14. Future work

- **Starting providers** that are not running, with D-Bus activation, and
  keeping action lists across sessions.
- **Current context**, such as the open document, so a client can resolve
  "this".
- **Typed objects** with display names, so prompts can show "Invoice March"
  instead of `msg:4812`.
- **Standard actions** shared across applications, such as `mail.send`.
- **Remembered denials**, with a way to undo them.
- **Desktop-wide policy** for `none` and `prompt` actions.
- **Passing files** with file descriptors or the document portal.
- **Toolkit integration** in GTK, Qt and Electron.
