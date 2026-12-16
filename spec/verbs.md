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
behind the design are in [the rationale](rationale.md).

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

| Term              | Meaning                                                                                                                                  |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Action            | Something an application can do for a client, described by an action definition.                                                         |
| Provider          | An application that exposes actions.                                                                                                     |
| Client            | A program that calls actions, such as an AI assistant, identified by its app ID (Section 9.1).                                           |
| Broker            | The user-session service that implements `nz.blair.Verbs1`.                                                                              |
| App ID            | An application's identifier, for example `org.example.Mail` (Section 3).                                                                 |
| Sandboxed         | Running in a Flatpak sandbox (Section 3).                                                                                                |
| Installed Flatpak | An application installed in the system or per-user Flatpak installation, or in an installation listed in `/etc/flatpak/installations.d`. |
| Connection        | The user's permission for one client to use one provider's actions.                                                                      |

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
  session, outside any sandbox, and SHOULD be D-Bus activatable so that
  clients can start it.
- **Providers** export `nz.blair.VerbsProvider1`.

Clients and providers never talk to each other. A Flatpak application, client
or provider, needs `--talk-name=nz.blair.Verbs` in its permissions to take
part.

Action definitions, call arguments and call results are carried as JSON
([RFC 8259]) in D-Bus strings. Everything else uses D-Bus types.

[RFC 8259]: https://www.rfc-editor.org/rfc/rfc8259

## 3. Identity

The broker determines the app ID of every caller from its process, following
xdg-desktop-portal. It gets the caller's process with
`GetConnectionCredentials`, using `ProcessFD` where the bus provides it and
`ProcessID` otherwise, and then:

- **Flatpak.** The caller is sandboxed. Its app ID is the `name` key in the
  `[Application]` group of `/.flatpak-info`, read relative to the process's
  root directory. Flatpak writes this file and the application cannot change
  it. The Flatpak D-Bus proxy runs with a copy of the same file, so this also
  works for callers behind the proxy.
- **Other sandboxes.** The broker MUST detect every sandbox that
  xdg-desktop-portal detects, including Snap and Linyaps, and give callers in
  any sandbox other than Flatpak an empty app ID. Version 0.1 supports only
  Flatpak.
- **Unsandboxed applications.** The app ID comes from the systemd unit the
  process runs in, using the unit-name rules of xdg-desktop-portal
  (`shared/xdp-app-info-host.c`): a scope or slice named like
  `app-gnome-org.example.Mail-1234.scope`, or a service named like
  `app-org.example.Mail@a1b2.service`, after systemd unescaping. The app ID
  is empty unless an installed desktop file has that ID.

The broker MUST NOT give an unsandboxed caller the app ID of an installed
Flatpak, however it was derived; such a caller's app ID is empty. Any program
can create a systemd unit with any name, including the names Flatpak uses for
its own applications.

An unsandboxed caller can call `SetName` once per D-Bus connection, before any
other method, to choose its app ID. A rejected `SetName` does not count, so the
caller can try again. The broker MUST reject `SetName` from
sandboxed callers, for names that are not valid D-Bus well-known names, and
for the app ID of an installed Flatpak. No desktop file is needed. A second
`SetName`, or one after any other method call except `OpenSettings`, fails with
`org.freedesktop.DBus.Error.AccessDenied`.

The broker MUST reject every method from a caller with an empty app ID with
`org.freedesktop.DBus.Error.AccessDenied`, except `SetName`,
`OpenSettings`, and `NotifyActionsChanged`, which is authorised by bus-name
ownership (Section 4.3). Property reads
and the standard `org.freedesktop.DBus.Properties`, `Introspectable` and
`Peer` interfaces are exempt from this rule and from the rule that `SetName`
comes first.

Child processes inherit an app ID only through a sandbox or a systemd unit,
never through `SetName`. Many terminals run each command in a scope of its
own, which gives commands an empty app ID; others pass on the terminal's app
ID, so that a connection approved for the terminal applies to every program
run in it. Command-line clients SHOULD therefore call `SetName`.

The broker MAY be restarted. Clients SHOULD watch the owner of
`nz.blair.Verbs`, treat their open requests as ended with reason `failed`
when the previous broker leaves the bus, and call `SetName` again if they used it.

## 4. Providers

### 4.1 Declaring

A provider MUST declare the provider interface in its desktop file:

```ini
Implements=nz.blair.VerbsProvider1;
```

It MUST own its app ID as a bus name while it is running, and export the
provider interface on the same object path as its `org.freedesktop.Application`
interface: the app ID with `.` replaced by `/` and `-` by `_`, prefixed with
`/`. For example, `org.example.Mail` uses `/org/example/Mail`. Applications
whose desktop file ID is not a valid bus name, such as `firefox.desktop`,
cannot be providers.

### 4.2 Finding providers

The broker finds installed providers from desktop files with the
`Implements` entry, at startup and whenever desktop files change, and watches
their app IDs as bus names. When a name has an owner, the broker identifies
the owner (Section 3) and ignores it:

- if it is sandboxed and its app ID differs from the name;
- if it is unsandboxed and the name is the app ID of an installed Flatpak.

Otherwise the owner is the running provider. The broker MUST send every call
for that provider to the owner's unique bus name, and MUST identify the new
owner again whenever the name changes owner. The broker MUST NOT start
applications: calls go to unique names, which D-Bus never activates.

A bus name has one owner at a time, so an application installed both natively
and as a Flatpak acts as a provider only while the Flatpak copy owns the name.
Developers testing a local build of such an application SHOULD give it its own
app ID, such as `org.example.Mail.Devel`, with its own desktop file.

A provider MUST reject every method call to the provider interface with
`org.freedesktop.DBus.Error.AccessDenied` unless it comes from the current
owner of `nz.blair.Verbs`. Reading its `version` property is allowed to
anyone. Providers learn the owner with `GetNameOwner` and
follow changes with `NameOwnerChanged`.

### 4.3 Action lists

The broker fetches a provider's actions with `ListActions` when the provider
appears, and again whenever the provider calls `NotifyActionsChanged` on the
broker. The broker MUST accept `NotifyActionsChanged` only from the unique name
that owns a provider's app ID, whether or not the provider counts as running
yet. A provider counts as running only once its first `ListActions` has
replied. If `ListActions` has not replied after 25 seconds, the broker MAY
treat the provider as running with no actions until it calls
`NotifyActionsChanged`. The broker SHOULD have at most one `ListActions` call
to a provider outstanding at a time, and fetch once more when it replies if
`NotifyActionsChanged` arrived meanwhile, so that a provider cannot exhaust
the broker's pending calls. Providers decide at runtime which actions to list, for
example depending on the user's account or enabled features.

The broker only knows the actions of providers that are running. For a
connected provider that is not running, `ListActions` returns an empty array,
and a call to one of its actions ends with reason `not_running`; the client
SHOULD ask the user to open the application.

## 5. Action definitions

### 5.1 Format

An action definition is a JSON object derived from the MCP `Tool` definition
in [MCP revision 2025-11-25][mcp-tools]. This document defines the format, so
later MCP revisions do not change it. The schema is
[`schema/action.schema.json`](schema/action.schema.json).

| Field          | Type   | Required | Description                                                                                           |
| -------------- | ------ | -------- | ----------------------------------------------------------------------------------------------------- |
| `name`         | string | Yes      | Identifier, unique within the provider.                                                               |
| `title`        | string | No       | Human-readable name, such as "Send email".                                                            |
| `description`  | string | No       | What the action does and when to use it.                                                              |
| `inputSchema`  | object | Yes      | JSON Schema for the arguments. Its `type` MUST be `"object"`.                                         |
| `outputSchema` | object | No       | JSON Schema for `structuredContent`. Its `type` MUST be `"object"`.                                   |
| `annotations`  | object | No       | Hints: `title`, `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`. Not guarantees. |
| `confirmation` | string | No       | `"none"`, `"prompt"` or `"always"`. Defaults to `"always"` (Section 7).                               |

Providers SHOULD give every action a `title` and a `description`, and every
argument a `description`, written to make sense to both clients and users.
Where a name is shown to the user, the `title` is used, then
`annotations.title`, then `name`. Providers SHOULD write `title` and
`description` in the language of the user's session, falling back to
English.

Schemas MUST use JSON Schema 2020-12; `$schema`, if present, MUST name that
dialect. Providers MUST NOT use `$ref` to anything outside the schema.

Example:

```json
{
  "name": "send_email",
  "title": "Send email",
  "description": "Send an email from the user's account. It is delivered immediately and cannot be recalled.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "to": {
        "type": "array",
        "items": { "type": "string" },
        "description": "Recipient addresses."
      },
      "subject": { "type": "string", "description": "Subject line." },
      "body": { "type": "string", "description": "Plain-text body." }
    },
    "required": ["to", "subject", "body"]
  },
  "confirmation": "always"
}
```

[mcp-tools]: https://modelcontextprotocol.io/specification/2025-11-25/server/tools

### 5.2 Names and invalid definitions

As in MCP, a provider SHOULD use names of 1 to 128 characters containing only
ASCII letters, digits, `_`, `-` and `.`. A provider MUST NOT use an empty name,
a name longer than 1024 bytes in UTF-8, a name containing U+0000, or the same
name for two actions.

The broker handles invalid definitions as follows, and MUST NOT drop actions
for any other reason than these and the size limit in Section 10:

- entries that are not JSON objects, or whose `name` breaks the rules above,
  are dropped;
- entries without an `inputSchema` object whose `type` is `"object"` are
  dropped;
- when two entries have the same name, both are dropped;
- an unknown `confirmation` value is treated as `"always"`.

### 5.3 Differences from MCP

- `confirmation` is added.
- Only JSON Schema 2020-12 is allowed.
- MCP's `icons` and `_meta` fields MAY appear and are passed to clients
  unchanged. The broker MUST NOT fetch icon URLs. Clients MUST NOT
  rely on `execution`, because Verbs has no equivalent of MCP tasks; libraries
  pass it on unchanged.
- Only MCP tools have an equivalent. Resources, prompts, sampling and
  elicitation do not.

### 5.4 Results

A result is a JSON object with the shape of an MCP `CallToolResult`:
`content` (an array of MCP content blocks), optional `structuredContent`,
which MUST match `outputSchema` when one is declared, and optional `isError`,
which providers set when the action ran but failed.

Actions that act on an object refer to it with an opaque string ID returned by
another action, such as `"msg:4812"`. Clients SHOULD NOT interpret these IDs.
Providers SHOULD take arguments that decide who is reached, such as
recipients or people to share with, as explicit values rather than implying
them through an ID, because the call prompt can only show the arguments. An
omitted argument SHOULD NOT make an `always` action affect more than it would
with the argument given.

## 6. Connections

A client MUST be connected to a provider before it can list or call the
provider's actions. A connection covers one client and one provider.

### 6.1 Connecting

Clients usually show the providers from `ListApps` in their own interface and
call `RequestConnection` with the app ID the user picked. The broker then
shows a connection prompt. When the app ID is empty, the broker first shows a
**chooser** of running providers, and the client learns only which provider
the user picked.

If the app ID given is not an installed provider, the request ends at once
with reason `failed`. If the client is already connected and nothing new is
waiting for approval, the request succeeds without a prompt, whether or not
the provider is running.

```mermaid
flowchart TD
    start["Client calls RequestConnection"] --> exists{"Already connected, and nothing new to approve?"}
    exists -- Yes --> connected["Connected, no prompt shown"]
    exists -- No --> id{"App ID given?"}
    id -- No --> chooser["Chooser: the user picks a running app"]
    chooser --> prompt["Prompt lists the actions the client will get"]
    id -- Yes --> running{"App running?"}
    running -- Yes --> prompt
    running -- No --> notRunning["Ends with not_running"]
    prompt -- Allow --> store["Broker stores the connection"]
    store --> connected
    prompt -- "Deny, or cannot be shown" --> denied["Not connected"]
```

When a sandboxed client names a provider that is not running, the broker MUST
still show a window, asking the user to open the application first, and end
the request with reason `not_running` only once the user closes it. A
sandboxed client therefore cannot use `RequestConnection` to learn whether an
application is running before the user answers. If the user opens the application while this window is
shown, the broker MAY continue to the connection prompt. For unsandboxed
clients the request MAY end at once.

A client can have one `RequestConnection` open at a time (Section 10). Denials
are not stored.

### 6.2 What is stored

For each connection the broker stores the client's and the provider's app IDs,
whether the client was sandboxed, and the approved actions, each with its name
and confirmation level. A connection applies only to callers that are
sandboxed or unsandboxed in the same way, so a connection approved for a
command-line program never passes to a Flatpak that later uses the same app
ID. The broker MUST store connections where sandboxed applications cannot
write them.

The broker compares the provider's current actions with what was approved:

- new actions, and actions whose level became less strict, are hidden from
  the client until the user approves them by connecting again;
- stricter levels take effect immediately;
- an approval stays stored while its action is absent, so an action that
  disappears and returns at the same or a stricter level needs no new
  approval.

The user approves actions and levels, not their implementation. A provider can
change what an approved action does without asking again.

### 6.3 Disconnecting and settings

A client can drop a connection with `Disconnect`. The broker MUST let the user
see every connection and revoke it, for example in a settings window, and MUST
apply revocations immediately, sending `ConnectionChanged` to the client.
`OpenSettings` asks the broker to show its settings window. It only shows the
window, so any caller may use it; while the window is open, further calls
bring it forward rather than opening another. `OpenSettings` does not count
as the first method call for `SetName`, so a caller can still call `SetName`
after it.

### 6.4 Listing

`ListApps` lists every installed provider, with its name, icon and whether
the client is connected to it. It includes whether a provider is running, and
whether new actions are waiting for the user's approval, for every provider
when the client is unsandboxed, and only for providers the client is
connected to when the client is sandboxed. A provider that is not running has
nothing waiting.

## 7. Confirmation

Every action has a confirmation level.

| Level    | Meaning                                                                                                          |
| -------- | ---------------------------------------------------------------------------------------------------------------- |
| `none`   | The client may call the action without asking the user.                                                          |
| `prompt` | The provider recommends that the client ask the user first. Clients SHOULD do so. The broker does not check.     |
| `always` | The broker MUST get the user's approval through a call prompt before every call. The choice is never remembered. |

When `confirmation` is absent, the level is `always`.

### 7.1 Classification rules

A provider MUST give each action the strictest level that any of these rules
gives it, judged by the most harmful call the action accepts, not the typical
one. Providers SHOULD split an action whose arguments can reach very
different effects, such as a `write_file` that can also write startup files,
into actions with different levels.

An action MUST be `always` if it:

- **reaches other people**: it sends, posts, publishes, shares, invites,
  comments or replies, or otherwise makes something visible to others;
- **spends money**: it buys, pays, subscribes, donates or transfers funds;
- **sends data the client chose to a server** other than the user's own
  account with the application, including by opening a URL;
- **changes security or account settings**, or reveals secrets: credentials
  the application stores as such, like passwords, keys and tokens;
- **destroys data permanently**, in a way the user cannot undo in the
  application;
- **runs code or commands**, such as a shell command, a script or a macro.

An action MUST be at least `prompt` if it changes saved data or settings in a
way the user can undo, such as creating, editing, moving, archiving or moving
to the trash.

An action MAY be `none` if it is read-only, or if it only changes transient
state that the user can undo at once and that is not saved, such as playback
or which view is shown.

### 7.2 Examples

| Application      | Action                                             | Level    | Reason                 |
| ---------------- | -------------------------------------------------- | -------- | ---------------------- |
| Mail             | `search_messages`, `read_message`                  | `none`   | Read-only              |
| Mail             | `archive_message`, `move_to_trash`, `create_draft` | `prompt` | Undoable change        |
| Mail             | `send_email`, `reply`, `forward`                   | `always` | Reaches other people   |
| Mail             | `empty_trash`                                      | `always` | Permanent deletion     |
| Files            | `list_folder`, `read_file`                         | `none`   | Read-only              |
| Files            | `move`, `rename`, `trash`                          | `prompt` | Undoable change        |
| Files            | `delete_permanently`                               | `always` | Permanent deletion     |
| Files            | `create_share_link`                                | `always` | Reaches other people   |
| Music            | `now_playing`, `play`, `pause`, `next_track`       | `none`   | Read-only or transient |
| Music            | `add_to_playlist`                                  | `prompt` | Undoable change        |
| Music            | `buy_album`                                        | `always` | Spends money           |
| Password manager | `list_items`                                       | `none`   | Read-only, names only  |
| Password manager | `reveal_password`                                  | `always` | Reveals a secret       |
| Chat             | `set_status`                                       | `always` | Visible to others      |
| Terminal         | `run_command`                                      | `always` | Runs commands          |
| Browser          | `open_url`                                         | `always` | Sends data to a server |

## 8. Prompts

The broker draws the chooser, connection prompts and call prompts in its own
windows, in the language of the user's session. It MUST:

- render all text from providers and clients as plain text, never markup;
- keep the provider's text, the client's text and the arguments visibly
  separate;
- let the user scroll through long content rather than cutting it off,
  except for long argument values (Section 8.2);
- show prompts in windows of their own, never attached to or drawn by the
  client;
- not make allow the default button, and ignore input to a prompt for at
  least 500 ms after it is shown or gains focus, so that a click or key press
  meant for something else cannot answer it;
- limit how often one client can cause prompts, counting prompts the client
  withdrew, for example after the user denies one;
- not refuse a call prompt because the client is not focused. It MAY instead
  show a notification and open the prompt when the user activates it. Call
  prompts get no activation token from the client, so that a client cannot
  push a prompt in front of the user. Connection prompts may use one, because
  the user usually starts connecting from the client's own window;
- not block assistive technologies the user relies on, such as screen readers
  and switch access.

Prompts MUST name the client and the provider, using the name from the
application's desktop file where there is one and the app ID otherwise.

### 8.1 Connection prompt

The connection prompt names the client and the provider, shows the
provider's app ID under its name, lists the actions
grouped by level, and shows the client's reason. When the client is already
connected, it lists only the actions waiting for approval (Section 6.2). For example:

```text
Allow Claude to use Mail?
  (org.example.Mail)

Without asking you:
  Search messages, Read a message
Mail asks Claude to check with you before:
  Archive a message, Move to trash, Create a draft
Asks you every time:
  Send email, Empty trash

Claude says: "To help you sort and answer your email."
```

### 8.2 Call prompt

For an `always` action, the call prompt shows, as separate parts:

1. the client, the provider and the action's name (Section 5.1), such as
   "Allow Claude to send an email with Mail?";
2. the action's description;
3. the arguments, as quoted names and values. Unicode control, format and
   line and paragraph separator characters (general categories Cc, Cf, Zl and
   Zp) are shown as visible escapes in every text the prompt shows, except
   that line feeds MAY be shown as line breaks inside the description and the
   client's reason when those are visibly set apart as quoted text, and
   arguments not declared in `inputSchema.properties` are marked as such. The
   broker MAY shorten an argument value longer than 4 KiB, provided it shows
   how many bytes it left out;
4. the client's reason, if any, labelled as the client's claim.

It offers allow and deny only. The provider is not contacted until the user
allows the call.

### 8.3 Queueing and failure

The broker MUST show at most one call prompt per client at a time, and MUST
queue that client's further `always` calls until the prompt is answered. The
prompt on screen counts toward the limit on waiting calls (Section 10).

If a prompt cannot be shown, or the user denies it, nothing is granted and the
provider never sees the call. When the user denies a call prompt, the client's
queued `always` calls also end with status 1. If the provider leaves the bus while a call
prompt for it is shown or queued, the prompt is closed and the call ends with
reason `failed`.

The broker MUST forward an approved call only if the action's definition is
still the one the prompt showed; otherwise the call ends with reason `failed`.
The broker MAY close the prompt as soon as the definition changes or the
connection is removed.

## 9. Calls

### 9.1 Requests

`RequestConnection` and `Invoke` can wait for the user or for a long action,
longer than the 25-second default timeout of many D-Bus libraries. The client
therefore passes a request ID of its own choosing, the method replies at once,
and the broker later sends exactly one `Finished` signal for that request ID:

- request IDs and `Finished` belong to the D-Bus connection that made the
  request. The broker MUST reject a request ID the connection already uses
  for an open request with `org.freedesktop.DBus.Error.InvalidArgs`;
- clients MUST subscribe to `Finished` before their first request, because
  most D-Bus libraries drop signals nobody has subscribed to;
- the broker MUST send `Finished` only to the connection that made the
  request, and `ActionsChanged` and `ConnectionChanged` to every connection
  of the client concerned that has called a broker method, never as
  broadcasts; clients that only listen on a connection SHOULD call a broker
  method on it first, so that it receives these signals;
- clients MUST ignore these signals unless they come from the current unique
  owner of `nz.blair.Verbs`, because other programs can send signals too.

Everything else in this document that is per client, including connections,
limits and rate limits, is per app ID together with whether the client is
sandboxed (Section 6.2): a client with several D-Bus
connections, such as an application and the MCP bridge it started, shares
them.

`Cancel` ends one of the connection's own open requests at once with reason
`cancelled`, and does nothing for a request ID with no open request. A request
ID stays in use until its `Finished` has been sent, and clients SHOULD NOT
reuse one before they have received it. A waiting
or queued prompt is closed. A call already forwarded to the provider keeps
running, and its result is discarded.

### 9.2 Outcomes

`Finished` carries a status and a dictionary of results:

| Status | Meaning                      | Results                                                                                                       |
| ------ | ---------------------------- | ------------------------------------------------------------------------------------------------------------- |
| 0      | Success.                     | `app_id` for `RequestConnection`; `result`, the JSON result, for `Invoke`. A result MAY have `isError: true`. |
| 1      | The user denied the request. |                                                                                                               |
| 2      | Anything else.               | `reason`: `failed`, `not_running`, `prompt_unavailable` or `cancelled`. MAY include `error_message`.          |

Once a call has been forwarded to the provider, `failed` and `cancelled` do
not mean that the action did not run. Clients SHOULD NOT retry such a call
automatically unless the action has `idempotentHint`.

`Invoke` fails with `org.freedesktop.DBus.Error.AccessDenied` both for actions
the client has not approved and for actions that do not exist, so that clients
cannot probe for actions.

### 9.3 Arguments

The broker MUST parse the arguments and reject them with
`org.freedesktop.DBus.Error.InvalidArgs` unless they are a JSON object within
the limits in Section 10, with no duplicate keys at any level, no unpaired
surrogate escapes and no nesting deeper than 64 levels. It MUST then forward
the client's string unchanged, and call prompts MUST show numbers exactly as
written in it, so that the provider receives exactly what the prompt showed.

The broker MUST NOT validate arguments against `inputSchema`. Providers MUST
validate arguments themselves.

### 9.4 Forwarding

For each call it forwards, the broker calls the provider's `Invoke` with a
new call ID, waits without a timeout for its reply, and sends the result to
the client. The broker passes the provider's result on unchanged, after
checking that it is a JSON object within the limits in Section 10; anything
else ends the call with reason `failed`. The provider receives a context with `caller_app_id` and, if the
client passed one to `Invoke`, `activation_token`. The caller's app ID is for
display and logging; providers rely on the broker for access control.

### 9.5 Lifecycle

- **The client leaves the bus.** Its waiting and queued prompts are
  discarded. Running calls finish and their results are discarded.
- **The provider leaves the bus**, or replies with an error. Its calls end
  with reason `failed`.

## 10. Limits

| Item                                                                 | Limit          | When exceeded                                                                               |
| -------------------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------------------- |
| Call arguments, as sent by the client                                | 1 MiB of JSON  | The broker rejects the call with `org.freedesktop.DBus.Error.InvalidArgs`.                  |
| `reason`                                                             | 256 characters | The broker rejects the call with `org.freedesktop.DBus.Error.InvalidArgs`.                  |
| Calls waiting for a prompt, per client                               | 8              | The broker rejects further `always` calls with `org.freedesktop.DBus.Error.LimitsExceeded`. |
| Open requests, per client, `Invoke` and `RequestConnection` together | 64             | The broker rejects further requests with `org.freedesktop.DBus.Error.LimitsExceeded`.       |
| Open `RequestConnection` requests, per client                        | 1              | The broker rejects further ones with `org.freedesktop.DBus.Error.LimitsExceeded`.           |
| Call result                                                          | 1 MiB of JSON  | The call ends with reason `failed`.                                                         |
| A provider's action list                                             | 4 MiB of JSON  | The broker treats the provider as having no actions.                                        |

## 11. Interfaces

The interfaces are defined, with their options and errors, in:

| Interface                 | Implemented by | File                                                                 |
| ------------------------- | -------------- | -------------------------------------------------------------------- |
| `nz.blair.Verbs1`         | The broker     | [dbus/nz.blair.Verbs1.xml](dbus/nz.blair.Verbs1.xml)                 |
| `nz.blair.VerbsProvider1` | Providers      | [dbus/nz.blair.VerbsProvider1.xml](dbus/nz.blair.VerbsProvider1.xml) |

Both use only standard `org.freedesktop.DBus.Error` errors.

## 12. Security and privacy

- **Sandboxed clients.** A sandboxed client cannot reach a provider without
  the user's permission. Whether it can answer prompts itself depends on the
  compositor: most Wayland compositors do not let ordinary applications send
  input to other applications' windows. Flatpak blocks sandboxed applications from using
  accessibility interfaces to act on other applications.
- **Sandbox escapes.** Some sandboxed applications hold permissions that let
  them act outside the sandbox, such as access to the whole session bus, the
  home directory, X11 or input devices. A Flatpak allowed to own the name
  `nz.blair.Verbs` can pose as the broker while it is not running and call
  providers directly. The broker does not evaluate these permissions. Such an
  application is as capable as an unsandboxed one.
- **Unsandboxed programs** can choose their app ID, send input to other
  windows and edit the broker's storage. As everywhere on the Linux desktop,
  they are trusted. For them, connections and prompts guard against mistakes,
  and against manipulated clients that cannot run arbitrary commands, but are
  not a security boundary.
- **Connections share the provider's access.** A client connected to a
  provider can do whatever that provider's actions allow. A Files provider
  whose `read_file` is `none` lets a connected client read any file the Files
  application can read, even if the client's own sandbox cannot.
- **Remote desktop and input sharing.** Input sent through a remote desktop or
  input-sharing session that the user granted is out of scope. A client that
  holds such a session can answer prompts.
- **X11.** On X11 any application can send input to any other window, so no
  guarantee in this document holds there.
- **Prompt injection.** A client that reads untrusted content may be
  manipulated into calling actions. Connections limit which providers it can
  reach, and call prompts show the real arguments and label the client's
  reason as its own claim. This defence is weak while arguments are opaque
  IDs: "forward `msg:4812`" does not tell the user which message.
- **Providers are trusted** to classify their actions correctly and to do
  what their descriptions say. Read-only actions can still show secrets that
  sit in the user's own content, such as a password-reset email.
- **Shared app IDs.** A terminal, editor, extension host or plugin system
  that passes its app ID to what it runs shares its connections with all of
  it.
- **Assistive technologies**, including voice control, can answer prompts.
- **Connections outlive reinstalls** and changes of the account signed in to
  the provider.
- **One broker per user.** Several sessions of the same user share one
  broker, and its prompts appear in one of them.
- **Look-alike characters** in names and values are not marked.
- **What clients can learn.** Every client can learn which installed
  applications are Verbs providers. Sandboxed clients cannot learn which of
  them are running, except for providers they are connected to.
- **Data leaving the device.** After one connection, a client can call `none`
  actions, such as reading mail, without further prompts, and may send what it
  reads to remote services. Where results go once they reach the client is
  up to the client.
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
- **Snap, Linyaps and other sandboxes.**
- **Progress reporting and cancellation** for long calls.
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
- **Passing files** with file descriptors, so sandboxed clients can receive
  them.
- **Toolkit integration** in GTK, Qt and Electron.
- **Other operating systems.** Action definitions carry nothing specific to
  Linux, so libraries could publish the same definitions to macOS App Intents,
  Windows App Actions and Android AppFunctions as well as to Verbs.
- **Translated prompts.** The reference broker's prompts are English only.
