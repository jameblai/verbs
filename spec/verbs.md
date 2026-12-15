# Verbs

**Version:** 0.1 (draft), 2026-12-16
**Status:** Draft. Everything in this document may change.

Verbs lets Linux desktop applications expose actions, with descriptions and
JSON Schemas for their input and output, to programs that act on the user's
behalf, such as AI assistants, launchers, voice control and scripts. Clients
discover and call actions through the Verbs broker, a user-session D-Bus
service that controls which clients may reach which applications and asks the
user before high-risk actions. The action format is derived from the Model
Context Protocol (MCP) tool definition.

Verbs is independent of freedesktop.org and xdg-desktop-portal. The reasons
behind the design are in [rationale.md](rationale.md).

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
they appear in all capitals. These rules apply to this document and to the
documentation in the interface files (Section 11).

Each requirement names the component it applies to. A SHOULD on data that one
component produces is a recommendation to that component only: components that
receive the data MUST NOT reject it because it does not follow the
recommendation.

Lengths are counted in Unicode code points unless given in bytes.

| Term | Meaning |
| --- | --- |
| Action | Something an application can do for a client, described by an action definition. |
| Provider | An application that exposes actions. |
| Client | A program that calls actions, such as an AI assistant. |
| Broker | The user-session service that implements `nz.blair.Verbs1`. |
| App ID | An application's identifier, for example `org.example.Mail` (Section 3). |
| Verified | An app ID that comes from a sandbox that confines the application (Section 3). |
| Connection | The user's permission for one client to use one provider's actions. |

[RFC 2119]: https://www.rfc-editor.org/rfc/rfc2119
[RFC 8174]: https://www.rfc-editor.org/rfc/rfc8174

## 2. Components

```mermaid
flowchart TD
    start["Client calls Invoke"] --> grant{"Connected, and action approved?"}
    grant -- No --> notAllowed["Error: AccessDenied"]
    grant -- Yes --> running{"App running?"}
    running -- No --> notRunning["Call ends: not_running"]
    running -- Yes --> level{"Confirmation level?"}
    level -- "none or prompt" --> run["App runs the action and returns the result"]
    level -- always --> prompt["Broker asks the user to allow or deny"]
    prompt -- Allow --> run
    prompt -- "Deny, or cannot be shown" --> denied["Call ends. The app never hears about it."]
```

- **Clients** call the broker interface `nz.blair.Verbs1` on the bus name
  `nz.blair.Verbs`, object path `/nz/blair/Verbs`.
- **The broker** identifies callers, finds providers, stores connections,
  shows prompts and forwards calls to providers. It runs in the user's
  session, outside any sandbox.
- **Providers** export `nz.blair.VerbsProvider1`.

Clients and providers never talk to each other. A Flatpak application, client
or provider, needs `--talk-name=nz.blair.Verbs` in its permissions to take
part.

Action definitions, call arguments and call results are carried as JSON
([RFC 8259]) in D-Bus strings. Everything else uses D-Bus types.

[RFC 8259]: https://www.rfc-editor.org/rfc/rfc8259

## 3. Identity

The broker determines the app ID of every caller from its process, as
xdg-desktop-portal does, and classifies it as verified or unverified:

- **Flatpak.** The app ID is read from the sandbox metadata, which the
  application cannot change. It is **verified** unless the metadata grants
  any of these permissions, which let an application act outside the sandbox:
  - access to the whole session or system bus;
  - X11 access (`x11` or `fallback-x11` sockets);
  - access to all devices;
  - the `host`, `host-os`, `host-etc`, `host-root` or `home` filesystems, or
    any other filesystem location except the XDG user directories, such as
    `xdg-documents` or `xdg-download`;
  - talking to `org.freedesktop.Flatpak`, `org.freedesktop.systemd1`,
    `org.gnome.Mutter.RemoteDesktop`, `org.kde.KWin`, `org.kde.plasmashell` or
    `ca.desrt.dconf`, or to any name through a wildcard.

  The broker MAY treat further permissions as escapes.
- **Snap, Linyaps and other sandboxes.** The app ID is taken from the
  sandbox and is **unverified**, because the broker cannot currently learn how
  the application is confined.
- **Unsandboxed applications.** The app ID comes from the systemd scope or
  service the process runs in, when its name has the form `app-…` and names an
  installed desktop file, and is **unverified**.

The broker MUST reject every method from a caller with an empty app ID with
`org.freedesktop.DBus.Error.AccessDenied`, except `SetName`. An unsandboxed
caller can call `SetName` once per D-Bus connection, before any other method,
to choose its app ID. The broker MUST reject `SetName` from sandboxed callers
and for app IDs without an installed desktop file. A command-line program can
install a desktop file with `NoDisplay=true` so that it does not appear in
application menus.

Child processes inherit an app ID only through a sandbox or a systemd scope or
service, never through `SetName`. Many terminals run each command in a scope
of its own, which gives commands an empty app ID; others pass on the
terminal's app ID. Command-line clients SHOULD therefore call `SetName`.

Prompts MUST name the client and the provider, and MUST show a short note when
either app ID is unverified.

## 4. Providers

### 4.1 Declaring

A provider MUST declare the provider interface in its desktop file:

```ini
Implements=nz.blair.VerbsProvider1;
```

It MUST own its app ID as a bus name while it is running, and export the
provider interface on the same object path as its `org.freedesktop.Application`
interface: the app ID with `.` replaced by `/` and `-` by `_`, prefixed with
`/`. For example, `org.example.Mail` uses `/org/example/Mail`.

### 4.2 Finding providers

The broker finds providers from installed desktop files with the
`Implements` entry, and watches their app IDs as bus names. When a name gets
an owner, the broker:

1. determines the owner's app ID and whether it is verified (Section 3);
2. ignores the owner if it is sandboxed and its app ID differs from the name;
3. otherwise treats it as the running provider and fetches its actions.

The broker MUST call providers with the D-Bus `NO_AUTO_START` flag, so that
calls never start an application.

A provider MUST reject every call to the provider interface with
`org.freedesktop.DBus.Error.AccessDenied` unless it comes from the current
owner of `nz.blair.Verbs`. Providers learn the owner with `GetNameOwner` and
follow changes with `NameOwnerChanged`.

### 4.3 Action lists

The broker fetches a provider's actions with `ListActions` when the provider
appears, and again whenever the provider calls `NotifyActionsChanged` on the
broker. The broker MUST accept `NotifyActionsChanged` only from the current
owner of a provider's name. Providers decide at runtime which actions to list,
for example depending on the user's account or enabled features.

The broker only knows the actions of providers that are running. A client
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
Where a name is shown to the user, the `title` is used, then
`annotations.title`, then `name`. Providers SHOULD return `title` and
`description` in the language given by the `locale` option, falling back to
English.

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
ASCII letters, digits, `_`, `-` and `.`. A provider MUST NOT use an empty name,
a name longer than 1024 bytes in UTF-8, a name containing U+0000, or the same
name for two actions. The broker MUST drop actions that break these rules,
and MUST NOT drop actions for any other naming reason.

### 5.3 Differences from MCP

- `confirmation` is added.
- `title` and `description` may be localized.
- MCP's `icons` and `_meta` fields MAY appear and are passed to clients
  unchanged. Clients MUST ignore `execution`, because Verbs has no equivalent
  of MCP tasks.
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

- **Without an app ID**, the broker shows a **chooser** of running providers.
  The user picks one, and the same window asks whether to connect. The client
  learns only which provider the user picked.
- **With an app ID**, the broker asks whether to connect to that provider.

```mermaid
flowchart TD
    start["Client calls RequestConnection"] --> id{"App ID given?"}
    id -- No --> chooser["Chooser: the user picks a running app"]
    id -- Yes --> exists{"Already connected, and nothing new to approve?"}
    chooser --> exists
    exists -- Yes --> connected["Connected, no prompt shown"]
    exists -- No --> prompt["Prompt lists the actions the client will get"]
    prompt -- Allow --> store["Broker stores the connection"]
    store --> connected
    prompt -- "Deny, or cannot be shown" --> denied["Not connected"]
```

The provider MUST be running, so that the prompt can list its actions.
Otherwise the request ends with reason `not_running`.

The broker MUST NOT allow a client more than one `RequestConnection` waiting
at a time, and MAY limit how often a client asks. Denials are not stored.

### 6.2 What is stored

For each connection the broker stores:

- the client's and the provider's app IDs;
- whether each was verified when the user approved the connection;
- the approved actions, each with its name and confirmation level.

The broker MUST store connections where sandboxed applications cannot write
them. When the client or provider calling now is unverified but was verified
when the connection was approved, the connection does not apply until the user
approves it again. This stops an unsandboxed program from using a connection
approved for a sandboxed application with the same app ID.

The broker compares the provider's current actions with what was approved:

- new actions, and actions whose level became less strict, are hidden from
  the client until the user approves them by connecting again;
- removed actions and stricter levels take effect immediately.

The user approves actions and levels, not their implementation. A provider can
change what an approved action does without asking again.

### 6.3 Disconnecting and settings

A client can drop a connection with `Disconnect`. The broker MUST let the user
see every connection and revoke it, for example in a settings window, and MUST
apply revocations immediately, emitting `ConnectionChanged` to the client.

### 6.4 Listing

`ListApps` lists running providers. For sandboxed clients it MUST include
only providers the client is connected to; sandboxed clients use the chooser
to connect to others. Unsandboxed clients, which can read desktop files
anyway, get every running provider.

## 7. Confirmation

Every action has a confirmation level.

| Level | Meaning |
| --- | --- |
| `none` | The client may call the action without asking the user. |
| `prompt` | The provider recommends that the client ask the user first. Clients SHOULD do so. The broker does not check. |
| `always` | The broker MUST get the user's approval through a call prompt before every call. The choice is never remembered. |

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

The broker draws the chooser, connection prompts and call prompts in its own
windows. It MUST:

- render all text from providers and clients as plain text, never markup;
- keep the provider's text, the client's text and the arguments visibly
  separate;
- let the user scroll through long content rather than cutting it off;
- show prompts in windows of their own, never attached to or drawn by the
  client;
- not refuse a call prompt because the client is not focused. It MAY instead
  show a notification and open the prompt when the user activates it;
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

1. the client, the provider and the action's name (Section 5.1), such as
   "Allow Claude to send an email with Mail?";
2. the action's description;
3. the arguments, as names and values;
4. the client's reason, if any, labelled as the client's claim.

It offers allow and deny only. The provider is not contacted until the user
allows the call.

### 8.3 Queueing and failure

The broker MUST show at most one call prompt per client at a time, and MUST
queue that client's further `always` calls until the prompt is answered.

If a prompt cannot be shown, or the user denies it, nothing is granted and the
provider never sees the call.

## 9. Calls

### 9.1 Requests

`RequestConnection` and `Invoke` can wait for the user or for a long action,
longer than the 25-second default timeout of many D-Bus libraries. They
therefore return a request ID at once, and the broker later sends exactly one
`Finished` signal for it:

- the broker MUST send `Finished` only to the calling client, never as a
  broadcast;
- the broker MUST reply to the method before sending `Finished`. D-Bus
  delivers one connection's messages in order, so the client always knows the
  request ID before its result arrives;
- request IDs MUST be unpredictable, and MUST NOT be reused while the request
  is open.

`Cancel` asks the broker to stop a request. A waiting or queued prompt is
discarded, and a running call is cancelled through the provider's `Cancel`
method, which the provider MAY ignore. `Finished` still follows, with the
provider's result if it finished anyway.

### 9.2 Outcomes

`Finished` carries a status and a dictionary of results:

| Status | Meaning | Results |
| --- | --- | --- |
| 0 | Success. | `app_id` for `RequestConnection`; `result`, the JSON result, for `Invoke`. A result MAY have `isError: true`. |
| 1 | The user denied the request. | |
| 2 | Anything else. | `reason`: `failed`, `not_running`, `prompt_unavailable` or `cancelled`. MAY include `error_message`. |

`Invoke` fails with `org.freedesktop.DBus.Error.AccessDenied` both for actions
the client has not approved and for actions that do not exist, so that clients
cannot probe for actions.

### 9.3 Forwarding

For each call it forwards, the broker calls the provider's `Invoke` with a
new call ID, waits without a timeout for its reply, and sends the result to
the client. The provider receives a context with `caller_app_id`,
`caller_verified`, `confirmed` (whether the user allowed an `always` prompt),
`locale` and, if the client passed one, `activation_token`. These are for
display and logging, not for security decisions.

### 9.4 Lifecycle

- **The client leaves the bus.** Its waiting and queued prompts are
  discarded. Running calls finish and their results are discarded.
- **The provider leaves the bus**, or replies with an error. Its calls end
  with reason `failed`.

### 9.5 Validation

The broker MUST check that arguments are a JSON object within the limits in
Section 10, and MUST NOT validate them against `inputSchema`. Providers MUST
validate arguments themselves.

## 10. Limits

The broker MUST reject anything larger with
`org.freedesktop.DBus.Error.InvalidArgs`:

| Item | Limit |
| --- | --- |
| Call arguments | 1 MiB of JSON |
| Call result | 1 MiB of JSON |
| A provider's action list | 4 MiB of JSON |
| `reason` | 256 characters |

The broker MUST reject an `always` call with
`org.freedesktop.DBus.Error.LimitsExceeded` when the client already has 8
calls waiting for a prompt.

## 11. Interfaces

The interfaces are defined, with their options and errors, in:

| Interface | Implemented by | File |
| --- | --- | --- |
| `nz.blair.Verbs1` | The broker | [dbus/nz.blair.Verbs1.xml](dbus/nz.blair.Verbs1.xml) |
| `nz.blair.VerbsProvider1` | Providers | [dbus/nz.blair.VerbsProvider1.xml](dbus/nz.blair.VerbsProvider1.xml) |

Both use only standard `org.freedesktop.DBus.Error` errors.

## 12. Security and privacy

- **Verified clients.** A client with a verified app ID cannot reach a
  provider without the user's permission. On Wayland, it cannot click or type
  into the broker's prompts, because Wayland does not let ordinary
  applications send input to other applications' windows.
- **Unverified clients.** Unsandboxed programs, and sandboxed ones with the
  permissions listed in Section 3, can choose or escape their app ID, send
  input to other windows and edit the broker's storage. For them, connections
  and prompts guard against mistakes and manipulated clients, but are not a
  security boundary.
- **Remote desktop and input sharing.** Input sent through a remote desktop or
  input-sharing session that the user granted is out of scope. A client that
  holds such a session can answer prompts.
- **X11.** On X11 any application can send input to any other window, so no
  guarantee in this document holds there.
- **Prompt injection.** A client that reads untrusted content may be
  manipulated into calling actions. Connections limit which providers it can
  reach, and call prompts show the real arguments and label the client's
  reason as its own claim.
- **Providers are trusted** to classify their actions correctly and to do
  what their descriptions say.
- **Data leaving the device.** After one connection, a client can call `none`
  actions, such as reading mail, without further prompts, and may send what it
  reads to remote services. The connection prompt says so (Section 8.1).
- **Logging.** The broker MUST NOT log arguments or results by default. It MAY
  keep a history the user can view of which client called which action and
  when.

## 13. Versioning

Breaking changes increase the number in the interface names, so `Verbs2` can
run alongside `Verbs1`. Additive changes increase the `version` property.
Components MUST ignore options and dictionary keys they do not recognise. When
the interfaces are declared stable, this document becomes 1.0.

## 14. Future work

- **Starting providers** that are not running, with D-Bus activation, and
  keeping action lists across sessions.
- **Progress reporting** for long calls.
- **Snap, Linyaps and other sandboxes**, once the broker can learn how they
  confine an application, and a distinction between a verified identity and
  confinement.
- **Compositor-level protection** for prompts, including against remote
  desktop sessions.
- **Calling providers directly**, once the D-Bus bus can tell an application
  which sandboxed application is calling (the dbus `Containers1` proposal).
- **Current context**, such as the open document, so a client can resolve
  "this".
- **Typed objects** with display names, so prompts can show "Invoice March"
  instead of `msg:4812`.
- **Standard actions** shared across applications, such as `mail.send`.
- **Remembered denials**, with a way to undo them.
- **Desktop-wide policy** for `none` and `prompt` actions.
- **Passing files** with file descriptors.
- **Toolkit integration** in GTK, Qt and Electron.
