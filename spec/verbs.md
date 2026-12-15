# Verbs Specification

**Version:** 0.1 (draft)
**Date:** 2026-12-15
**Status:** Draft. Every name, interface and behaviour in this document may change before 1.0.

## Abstract

Verbs lets desktop applications on Linux expose actions, called verbs, to AI
assistants and other automation. An application describes each verb with a
name, a natural-language description and JSON Schemas for its input and
output. Assistants discover and invoke verbs over the D-Bus session bus,
through a system broker that controls which assistants may reach which
applications and asks the user to confirm high-risk actions.

Verb definitions are compatible with the Model Context Protocol (MCP) tool
format, so any MCP client can use Verbs through a generic bridge.

## Table of contents

1. [Introduction](#1-introduction)
2. [Conventions and terminology](#2-conventions-and-terminology)
3. [Architecture](#3-architecture)
4. [Discovery](#4-discovery)
5. [Verb definitions](#5-verb-definitions)
6. [Connect grants](#6-connect-grants)
7. [Confirmation](#7-confirmation)
8. [Invocation](#8-invocation)
9. [Broker interface](#9-broker-interface)
10. [Provider interface](#10-provider-interface)
11. [MCP mapping](#11-mcp-mapping)
12. [Security considerations](#12-security-considerations)
13. [Versioning](#13-versioning)
14. [Future work](#14-future-work)

## 1. Introduction

### 1.1 Motivation

Other platforms let applications describe what they can do so that system
assistants can act on the user's behalf: App Intents on macOS and iOS,
AppFunctions on Android, and App Actions on Windows. The Linux desktop has no
equivalent.

AI assistants can reach applications today through MCP servers. Most of those
servers are cloud services that need a separate sign-in, so the user signs in
to the application and then again to connect the assistant. Verbs takes a
local-first approach instead. An application that is already installed and
signed in exposes its verbs directly, and the assistant acts through the
application's existing session. No data has to leave the machine unless the
application itself sends it.

### 1.2 Goals

- Let any desktop application expose verbs with natural-language descriptions
  that an AI assistant can use without extra configuration.
- Let assistants discover installed applications that offer verbs.
- Give the user control over which assistants can reach which applications.
- Guarantee that high-risk verbs, such as sending a message, cannot run without
  the user's explicit approval, whatever the assistant does.
- Stay compatible with MCP so that existing assistants can use Verbs through a
  bridge.
- Work on any desktop environment.

### 1.3 Non-goals

- Replacing cloud MCP servers. Applications whose data lives in the cloud may
  still prefer a remote MCP server.
- Forcing applications to expose anything. A vendor decides which verbs, if
  any, its application offers.
- Defining a user interface for assistants.

## 2. Conventions and terminology

The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD",
"SHOULD NOT", "RECOMMENDED", "MAY" and "OPTIONAL" in this document are to be
interpreted as described in [RFC 2119] and [RFC 8174] when, and only when, they
appear in all capitals.

| Term | Meaning |
| --- | --- |
| Verb | An action that an application exposes, described by a verb definition. |
| Provider | An application that exposes verbs. |
| Assistant | A program that discovers and invokes verbs, such as an AI assistant, a launcher or a script. Also called the caller. |
| Broker | The system service that sits between assistants and providers. It owns the bus name `org.freedesktop.Verbs`. |
| App ID | An application's identifier: its desktop file ID without the `.desktop` suffix, for example `org.example.Mail`. |
| Connect grant | A record that the user has allowed one assistant to use one provider's verbs. |
| Call | A single invocation of a verb, tracked by a call handle. |
| Call handle | A D-Bus object path that identifies a call while it runs. |
| System prompt | A confirmation dialog drawn by the desktop shell, not by any application. |

[RFC 2119]: https://www.rfc-editor.org/rfc/rfc2119
[RFC 8174]: https://www.rfc-editor.org/rfc/rfc8174

## 3. Architecture

Verbs has three roles: assistants, the broker and providers. All traffic uses
the D-Bus session bus.

```mermaid
flowchart TD
    start["Assistant calls Invoke on the broker"] --> grant{"Connected to this app?"}
    grant -- No --> notConnected["Call fails: NotConnected"]
    grant -- Yes --> valid{"Arguments valid?"}
    valid -- No --> invalid["Call fails: InvalidArguments"]
    valid -- Yes --> level{"Confirmation level?"}
    level -- "none or prompt" --> forward["Broker forwards the call to the app"]
    level -- always --> prompt["System prompt asks the user to approve or deny"]
    prompt -- Approve --> forward
    prompt -- Deny --> denied["Call ends as denied. The app never hears about it."]
    forward --> run["App runs the verb and reports progress"]
    run --> done["Call ends with the result"]
```

For `prompt` verbs, the assistant asks the user before it calls `Invoke`, so
the broker forwards them without a prompt of its own.

- **Assistants** talk only to the broker, through the `org.freedesktop.Verbs1`
  interface.
- **The broker** identifies each caller, enforces connect grants, shows system
  prompts for verbs that need one, caches verb lists and forwards calls.
- **Providers** export the `org.freedesktop.Verbs1.Provider` interface and
  accept calls only from the broker.

A call that the user denies never reaches the provider.

The broker is a system component, comparable to xdg-desktop-portal. A
desktop environment MAY implement the broker itself or MAY ship a standalone
implementation. System prompts are drawn by the desktop shell or compositor
(Section 7.4).

### 3.1 Payload encoding

Everything that Verbs itself defines uses native D-Bus types. The contents that
applications define, which are verb definitions, call arguments and call
results, are carried as strings containing JSON ([RFC 8259]), in the shapes
that MCP uses.

D-Bus types cannot express descriptions, enumerations, optional fields or
unions, all of which an assistant needs to call a verb correctly. JSON Schema
can express them, and MCP already uses it.

All JSON strings MUST be encoded as UTF-8 and MUST contain a single JSON value.

[RFC 8259]: https://www.rfc-editor.org/rfc/rfc8259

## 4. Discovery

### 4.1 Desktop file marker

A provider MUST declare that it implements Verbs in its desktop entry, using
the standard `Implements` key:

```ini
[Desktop Entry]
Name=Mail
Exec=example-mail
Implements=org.freedesktop.Verbs1.Provider;
DBusActivatable=true
```

The broker finds providers by scanning desktop entries in the standard
`applications` directories of `$XDG_DATA_DIRS` and `$XDG_DATA_HOME`. The marker
only says that the application speaks Verbs. Verb definitions are not stored in
the desktop entry.

### 4.2 Bus name

While it runs, a provider MUST own a well-known bus name equal to its app ID,
and MUST export the provider interface at the object path
`/org/freedesktop/Verbs1/Provider`. This is the same bus name that
`DBusActivatable` applications already own.

### 4.3 Verb registration and caching

When a provider's bus name appears on the bus, the broker calls the provider's
`ListVerbs` method and caches the result. The provider emits `VerbsChanged`
whenever its verb list changes, and the broker then fetches the list again.

The broker SHOULD persist its cache across sessions, so that assistants can see
the verbs of providers that are not running. Assistants MAY keep their own
cache, but the broker is the source of truth.

A provider that has never run since installation has no cached verbs. If it is
`DBusActivatable`, the broker MAY activate it to fetch its verbs, for example
when an assistant asks to connect to it.

### 4.4 Providers that are not running

When an assistant invokes a verb of a provider that is not running:

- If the provider's desktop entry sets `DBusActivatable=true`, the broker MUST
  start it through D-Bus activation and then forward the call. The provider
  SHOULD handle the call without opening a window, unless the verb needs one.
- Otherwise, the broker MUST fail the call with the
  `org.freedesktop.Verbs1.Error.NotRunning` error. The assistant SHOULD ask the
  user to open the application.

## 5. Verb definitions

### 5.1 Format

A verb definition is a JSON object compatible with the MCP `Tool` object, with
the differences listed in Section 5.3. The normative schema is
[`schema/verb.schema.json`](schema/verb.schema.json).

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `name` | string | Yes | Identifier, unique within the provider. See Section 5.2. |
| `title` | string | No | Human-readable name for user interfaces, such as "Send email". |
| `description` | string | No | What the verb does, written for an AI model to read. |
| `inputSchema` | object | Yes | JSON Schema for the arguments. MUST be a valid JSON Schema object. |
| `outputSchema` | object | No | JSON Schema for `structuredContent` in the result. |
| `annotations` | object | No | MCP tool annotations: `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`. |
| `confirmation` | string | No | `"none"`, `"prompt"` or `"always"`. Defaults to `"prompt"`. See Section 7. |

Providers SHOULD give every verb a `description`, and every property in
`inputSchema` a `description` too. Assistants rely on descriptions to decide
when and how to call a verb, so a verb without one is much harder to use.

As in MCP, `inputSchema` and `outputSchema` use JSON Schema 2020-12 when they
have no `$schema` field. A schema MAY name another dialect with `$schema`.

Example:

```json
{
  "name": "send_email",
  "title": "Send email",
  "description": "Send an email from the user's account. The email is delivered immediately and cannot be recalled.",
  "inputSchema": {
    "type": "object",
    "properties": {
      "to": {
        "type": "array",
        "items": { "type": "string", "format": "email" },
        "description": "Recipient email addresses."
      },
      "subject": { "type": "string", "description": "Subject line." },
      "body": { "type": "string", "description": "Plain-text body." }
    },
    "required": ["to", "subject", "body"]
  },
  "annotations": { "readOnlyHint": false, "destructiveHint": false, "openWorldHint": true },
  "confirmation": "always"
}
```

### 5.2 Names

Verb names follow MCP's tool name rules. A name SHOULD be between 1 and 128
characters long and SHOULD contain only ASCII letters, digits, underscore (`_`),
hyphen (`-`) and dot (`.`). Names are case-sensitive and MUST be unique within a provider. Different
providers MAY use the same verb name, because a verb is always addressed
together with its app ID.

### 5.3 Differences from MCP

Verbs follows MCP's `Tool` format, with these differences:

- `confirmation` is added (Section 7). MCP has no equivalent field.
- `name` uniqueness is scoped to a provider rather than to a server connection.
- MCP's `icons` and `_meta` fields MAY appear and are passed through unchanged.
  Verbs gives them no meaning.

### 5.4 Referring to objects

Verbs that act on an object, such as an email or a document, refer to it by an
opaque string ID that another verb returned, for example `"msg:4812"`. IDs are
defined by the provider. Assistants MUST treat them as opaque.

### 5.5 Results

A verb's result is a JSON object compatible with the MCP `CallToolResult`:

| Field | Type | Description |
| --- | --- | --- |
| `content` | array | MCP content blocks: `text`, `image`, `audio`, `resource_link` or `resource`. |
| `structuredContent` | object | Optional. Machine-readable result. MUST validate against `outputSchema` when one is declared. |
| `isError` | boolean | Optional. `true` when the verb ran but failed, for example because a recipient address was rejected. |

Errors in the verb's own work are reported with `isError`. Errors in the
protocol, such as an unknown verb or a denied call, are reported as D-Bus
errors or call statuses (Section 8).

## 6. Connect grants

An assistant MUST hold a connect grant for a provider before it can list or
invoke that provider's verbs. Grants stop arbitrary programs from using
applications the user never meant them to reach.

### 6.1 Requesting a grant

The assistant calls `RequestConnection` with the provider's app ID and a short
reason. The broker then shows a system prompt that:

- names the assistant and the provider, for example "Claude wants to connect
  to Mail";
- shows the reason the assistant gave, clearly marked as written by the
  assistant;
- requires the user to authenticate, for example with their password or a
  fingerprint, in the same way as an administrator prompt;
- warns when the assistant's identity could not be verified (Section 12.2).

One request covers exactly one provider. The broker MUST NOT offer a way to
connect an assistant to every provider at once.

```mermaid
flowchart TD
    start["Assistant calls RequestConnection for one app"] --> exists{"Already connected?"}
    exists -- Yes --> connected["Connected, no prompt shown"]
    exists -- No --> prompt["System prompt: Claude wants to connect to Mail. The user authenticates to approve."]
    prompt -- Approve --> store["Broker stores the grant"]
    store --> connected
    prompt -- Deny --> denied["Not connected"]
```

### 6.2 Storing and revoking grants

The broker stores each grant keyed by the pair (assistant app ID, provider app
ID). Grants persist until revoked.

- The user MUST be able to list and revoke grants. Desktop environments SHOULD
  provide this in their settings.
- An assistant MAY drop its own grant by calling `Disconnect`.
- When a grant is created or revoked, the broker emits `ConnectionChanged` to
  the affected assistant.

### 6.3 Visibility

An assistant can see the verbs of a provider only while it holds a grant for
it. `ListApps` shows all providers so that the assistant can offer to connect,
but `ListVerbs` and `Invoke` fail with
`org.freedesktop.Verbs1.Error.NotConnected` for providers without a grant.

## 7. Confirmation

Every verb has a confirmation level that says whether the user must approve
each call. Providers MUST classify their verbs by the rules in Section 7.2.

### 7.1 Levels

| Level | Who confirms | Meaning |
| --- | --- | --- |
| `none` | Nobody | The assistant may call the verb without asking. |
| `prompt` | The assistant | The assistant SHOULD ask the user before each call. The assistant MAY let the user remember the choice. |
| `always` | The system | The broker MUST show a system prompt before every call. Nobody can remember the choice. |

When `confirmation` is absent, the level is `prompt`.

The broker cannot check how an assistant handles `prompt` verbs. A connect
grant (Section 6) means the user trusts that assistant to follow this rule.
`always` exists for the cases where that trust is not enough: an assistant
running unattended, or one that has been manipulated by prompt injection
(Section 12.3).

### 7.2 Classification rules

A provider MUST assign the strictest level that any of these rules gives a
verb.

A verb MUST be `always` if it does any of the following:

- **Reaches other people.** It sends, posts, publishes, shares, invites,
  comments or replies, or otherwise makes something visible to anyone other
  than the user.
- **Spends money.** It buys, pays, subscribes, donates or transfers funds.
- **Changes security or account settings.** It changes passwords, sign-in
  methods, permissions, sharing settings, recovery options or connected
  accounts.
- **Destroys data permanently.** It deletes data in a way the user cannot undo
  in the application.

A verb MUST be at least `prompt` if it changes the user's data or the
application's state in a way the user can undo, such as creating, editing,
moving, renaming, archiving or moving to the trash.

A verb MAY be `none` only if it is read-only and reveals nothing beyond what
the application already shows the user. A verb that exposes secrets the
application normally hides, such as stored passwords or tokens, MUST NOT be
`none`.

The `annotations` hints do not change the level. A verb with
`readOnlyHint: true` MAY still be `prompt` or `always`.

### 7.3 Examples

| Application | Verb | Level | Reason |
| --- | --- | --- | --- |
| Mail | `search_messages`, `read_message` | `none` | Read-only |
| Mail | `archive_message`, `mark_read`, `create_draft` | `prompt` | Reversible change |
| Mail | `move_to_trash` | `prompt` | Reversible: the trash can be restored |
| Mail | `send_email`, `reply`, `forward` | `always` | Reaches other people |
| Mail | `empty_trash` | `always` | Permanent deletion |
| Files | `list_folder`, `read_file` | `none` | Read-only |
| Files | `move`, `rename`, `copy`, `trash` | `prompt` | Reversible change |
| Files | `delete_permanently` | `always` | Permanent deletion |
| Files | `create_share_link` | `always` | Reaches other people |
| Music | `now_playing`, `search_library` | `none` | Read-only |
| Music | `play`, `pause`, `add_to_queue` | `prompt` | Changes application state |
| Music | `buy_album` | `always` | Spends money |
| Notes | `search_notes`, `read_note` | `none` | Read-only |
| Notes | `create_note`, `edit_note` | `prompt` | Reversible change |
| Notes | `publish_note` | `always` | Reaches other people |
| Password manager | `list_items` (names only) | `none` | Read-only, nothing hidden |
| Password manager | `reveal_password` | `always` | Exposes a secret, treated as a security setting |
| Chat | `set_status` | `always` | Visible to other people |

### 7.4 System prompts

For an `always` verb, the broker MUST get the user's approval through a system
prompt before forwarding the call. The prompt:

- MUST be drawn by the desktop shell or compositor, not by the assistant or
  the provider;
- MUST name the assistant, the provider and the verb's `title` (or `name`);
- MUST show the call's arguments, and SHOULD render them in a readable form
  rather than as raw JSON;
- MUST offer exactly two outcomes, approve and deny, and MUST NOT offer to
  remember the choice;
- MUST ignore synthetic input, including input from the RemoteDesktop portal,
  virtual keyboards and pointers, and accessibility actions, so that an
  assistant that controls the desktop cannot approve its own call.

If the user denies the call, or the prompt cannot be shown, the call completes
with status `denied` and the provider is never contacted.

On X11, the shell cannot reliably block synthetic input, so the last
requirement cannot be guaranteed. Brokers running on X11 MUST still show the
prompt, and the specification makes no guarantee about it (Section 12.4).

## 8. Invocation

### 8.1 Call handles

Verbs may take a long time, such as exporting a video, and D-Bus method calls
time out after about 25 seconds by default. Every call therefore uses a call
handle, following the `Request` pattern of xdg-desktop-portal.

1. The assistant calls `Invoke`. The broker returns at once with a call handle:
   an object path implementing `org.freedesktop.Verbs1.Call`.
2. While the call runs, the broker MAY emit `Progress` signals on the handle.
3. When the call ends, the broker emits one `Completed` signal on the handle,
   and the handle object is removed.
4. Until then, the assistant MAY call `Cancel` on the handle.

The handle's object path is
`/org/freedesktop/Verbs1/call/SENDER/TOKEN`, where `SENDER` is the caller's
unique bus name with the initial `:` removed and every `.` replaced by `_`,
and `TOKEN` is the `handle_token` option the caller passed to `Invoke`. Because
the caller knows the path in advance, it can subscribe to the handle's signals
before calling `Invoke` and cannot miss them. If the caller gives no
`handle_token`, the broker chooses one.

All signals on a call handle MUST be sent only to the caller (unicast), never
broadcast, because they carry call results.

### 8.2 Call statuses

`Completed` carries a status code:

| Code | Name | Meaning |
| --- | --- | --- |
| 0 | `success` | The verb ran. The result is in `result`, and may still have `isError: true`. |
| 1 | `denied` | The user denied the system prompt, or the prompt could not be shown. |
| 2 | `cancelled` | The assistant cancelled the call, or the provider stopped it. |
| 3 | `failed` | The call could not be completed, for example because the provider crashed or failed to start. `result` is empty and the details carry an error message. |

### 8.3 Call context

When the broker forwards a call, it tells the provider:

- `caller_app_id` (s): the assistant's app ID;
- `caller_verified` (b): whether that ID was verified (Section 12.2);
- `confirmed` (b): `true` if the user approved a system prompt for this call.

A provider MAY use this context, for example to record which assistant sent an
email. A provider MUST NOT rely on it to grant extra access.

### 8.4 Validation

The broker SHOULD validate arguments against the verb's `inputSchema` before
showing any prompt or forwarding the call, and SHOULD fail invalid calls with
`org.freedesktop.Verbs1.Error.InvalidArguments`. Providers MUST validate
arguments themselves as well.

## 9. Broker interface

The broker owns the bus name `org.freedesktop.Verbs` and exports
`org.freedesktop.Verbs1` at `/org/freedesktop/Verbs1`. The full introspection
data is in [`dbus/org.freedesktop.Verbs1.xml`](dbus/org.freedesktop.Verbs1.xml).

### 9.1 Methods

#### `ListApps() → (a(ssbb) apps)`

Lists all installed providers. Each entry is
`(app_id, name, connected, running)`, where `name` is the localized name from
the desktop entry, `connected` says whether the caller holds a grant, and
`running` says whether the provider is running.

#### `RequestConnection(s app_id, s reason, a{sv} options) → (o handle)`

Asks the user to connect the caller to a provider (Section 6.1). Returns a
handle implementing `org.freedesktop.Verbs1.Call`. Its `Completed` signal
reports `success` if the user approved and `denied` otherwise. Supported
options:

- `handle_token` (s): see Section 8.1.

If the caller already holds a grant, the call completes with `success` without
a prompt.

#### `Disconnect(s app_id) → ()`

Removes the caller's grant for a provider. Does nothing if there is none.

#### `ListVerbs(s app_id) → (s verbs, s etag)`

Returns the provider's verbs as a JSON array of verb definitions, and an
opaque `etag` that changes whenever the list changes. Fails with `NotConnected`
without a grant. If the provider is not running, returns the cached list. If
there is no cached list, fails with `NotRunning`.

#### `Invoke(s app_id, s verb, s arguments, a{sv} options) → (o handle)`

Invokes a verb. `arguments` is a JSON object. Returns a call handle
(Section 8.1). Supported options:

- `handle_token` (s): see Section 8.1.

May fail immediately with `NotConnected`, `UnknownApp`, `UnknownVerb`,
`InvalidArguments` or `NotRunning`.

### 9.2 Signals

#### `VerbsChanged(s app_id, s etag)`

A provider's verb list changed. Sent only to assistants connected to that
provider.

#### `ConnectionChanged(s app_id, b connected)`

The caller's grant for a provider was created or revoked. Sent only to the
affected assistant.

### 9.3 Properties

#### `version` (u, read-only)

The version of the interface the broker implements. This document describes
version 1.

### 9.4 Call handle interface: `org.freedesktop.Verbs1.Call`

#### `Cancel() → ()`

Asks for the call to stop. The broker forwards the request to the provider if
the call has reached it. The call still ends with a `Completed` signal, which
reports `cancelled` unless the call finished first.

#### Signal `Progress(d progress, d total, s message)`

Reports progress. `total` is 0 when unknown. `message` MAY be empty.

#### Signal `Completed(u status, s result, a{sv} details)`

The call ended. `status` is a code from Section 8.2. `result` is a JSON
`CallToolResult` for `success`, and an empty string otherwise. `details` MAY
contain `error_message` (s) with a human-readable explanation.

### 9.5 Errors

| Error | Meaning |
| --- | --- |
| `org.freedesktop.Verbs1.Error.UnknownApp` | No provider with that app ID is installed. |
| `org.freedesktop.Verbs1.Error.NotConnected` | The caller has no grant for that provider. |
| `org.freedesktop.Verbs1.Error.NotRunning` | The provider is not running and cannot be activated, or has no cached verbs. |
| `org.freedesktop.Verbs1.Error.UnknownVerb` | The provider has no verb with that name. |
| `org.freedesktop.Verbs1.Error.InvalidArguments` | The arguments are not valid JSON or do not match `inputSchema`. |
| `org.freedesktop.Verbs1.Error.AccessDenied` | The call is not allowed, for example a provider method called by something other than the broker. |

## 10. Provider interface

A provider owns its app ID as a bus name and exports
`org.freedesktop.Verbs1.Provider` at `/org/freedesktop/Verbs1/Provider`. The
full introspection data is in
[`dbus/org.freedesktop.Verbs1.Provider.xml`](dbus/org.freedesktop.Verbs1.Provider.xml).

### 10.1 Caller check

A provider MUST reject every method call on this interface whose sender is not
the current owner of the bus name `org.freedesktop.Verbs`, replying with
`org.freedesktop.Verbs1.Error.AccessDenied`. The provider checks this by
comparing the call's sender with the result of the bus's `GetNameOwner` for
`org.freedesktop.Verbs`, and tracks owner changes with `NameOwnerChanged`.

Without this check, any program could call a provider directly and bypass
connect grants and system prompts.

### 10.2 Methods

#### `ListVerbs() → (s verbs, s etag)`

Returns the provider's verb definitions as a JSON array, and an opaque `etag`
that changes whenever the list changes.

#### `Invoke(s call_id, s verb, s arguments, a{sv} context) → ()`

Starts a call. `call_id` is chosen by the broker and is unique among the
provider's running calls. `context` carries the fields in Section 8.3. The
method returns once the call has started, not when it finishes. The provider
reports the outcome with `Completed`.

#### `Cancel(s call_id) → ()`

Asks the provider to stop a call. The provider SHOULD stop as soon as it
safely can and then emit `Completed` with status `cancelled`. It MAY finish the
call instead if stopping would leave data in an inconsistent state.

### 10.3 Signals

All signals except `VerbsChanged` MUST be sent only to the broker (unicast),
never broadcast.

#### `VerbsChanged(s etag)`

The verb list changed. May be broadcast, because it carries no data.

#### `Progress(s call_id, d progress, d total, s message)`

Reports progress for a call.

#### `Completed(s call_id, u status, s result, a{sv} details)`

A call ended. The provider MUST emit exactly one `Completed` for each call it
accepted. The provider uses only the statuses `success`, `cancelled` and
`failed`.

### 10.4 Properties

#### `version` (u, read-only)

The version of the provider interface implemented. This document describes
version 1.

## 11. MCP mapping

An MCP bridge is an MCP server that exposes Verbs to MCP clients. The bridge
acts as an assistant towards the broker. This section is informative, except
where it uses RFC 2119 keywords.

### 11.1 Identity

An MCP client usually starts the bridge as a child process. The broker sees
the bridge as the caller, but the bridge inherits the client's sandbox or
systemd scope, so the broker identifies it as the client application. Grants
therefore belong to the client, such as Claude Desktop, and not to the bridge.
See Section 12.5 for the consequences.

### 11.2 Tools

The bridge SHOULD expose two management tools:

- a tool that lists providers, backed by `ListApps`;
- a tool that requests a connection to one provider, backed by
  `RequestConnection`.

For every connected provider, the bridge exposes each verb as an MCP tool:

| MCP | Verbs |
| --- | --- |
| `name` | A short provider prefix, `_`, and the verb name, for example `mail_send_email`. MUST stay within MCP's name rules. |
| `title`, `description`, `inputSchema`, `outputSchema`, `annotations` | Copied unchanged. |
| `confirmation` | Moved to `_meta["org.freedesktop.verbs/confirmation"]`. |

The bridge SHOULD emit `notifications/tools/list_changed` when it receives
`VerbsChanged` or `ConnectionChanged`.

### 11.3 Calls

| MCP | Verbs |
| --- | --- |
| `tools/call` | `Invoke`, then wait for `Completed`. |
| Progress token in the request | Forward each `Progress` signal as `notifications/progress`. |
| `notifications/cancelled` | `Cancel` on the call handle. |
| Status `success` | Return the `result` as the `CallToolResult`. |
| Status `denied` | Return a `CallToolResult` with `isError: true` and a message saying the user denied the call. |
| Status `failed` | Return a JSON-RPC error with the `error_message`. |

### 11.4 Confirmation

For `prompt` verbs, the MCP client is responsible for asking the user. Clients
that understand `_meta["org.freedesktop.verbs/confirmation"]` SHOULD ask before
every `prompt` verb. Other clients fall back on their usual tool approval
settings. `always` verbs need no handling in the client, because the broker
shows the system prompt.

## 12. Security considerations

### 12.1 Threat model

Verbs protects against:

- programs the user has not connected, which must not reach providers at all;
- assistants that skip their own confirmation for `prompt` verbs, which cannot
  run `always` verbs without the user;
- assistants manipulated by content they read, such as an email containing
  instructions, which likewise cannot run `always` verbs without the user.

Verbs does not protect against a provider that misclassifies its own verbs, or
against malware running with the user's full privileges outside any sandbox.

### 12.2 Caller identity

The broker identifies callers in the same way as xdg-desktop-portal:

- For Flatpak and Snap applications, the sandbox provides a verified app ID.
- For unsandboxed applications, the broker derives the app ID from the
  process's systemd scope or similar process information. Any unsandboxed
  program can fake this.

The broker MUST mark unverified identities as such in every prompt, and MUST
report `caller_verified: false` to providers.

### 12.3 Prompt injection

An assistant that reads untrusted content may be manipulated into calling
verbs the user did not ask for. Connect grants limit which providers are
reachable, and `always` verbs still need the user's approval. Calls to `none`
and `prompt` verbs depend on the assistant's own safeguards. This is why the
classification rules in Section 7.2 put every action that reaches other people
in `always`.

### 12.4 X11

On X11, any client can read input and inject events into other windows. The
broker cannot guarantee that a system prompt was answered by the user, or that
call data was not observed. The guarantees in this specification apply to
Wayland sessions only.

### 12.5 Inherited identity

Every process an assistant starts inherits its identity, including MCP bridges
and commands that the assistant runs on the user's behalf. All of them share
the assistant's grants. Users should connect only assistants whose child
processes they trust.

### 12.6 Bus name ownership

An unsandboxed program can claim a provider's bus name while the real provider
is not running, and receive calls meant for it. Flatpak only lets an
application own names under its own app ID. The broker SHOULD verify that the
owner of a provider's bus name has the matching app ID, and MUST mark the call
as unverified if it cannot.

### 12.7 Data exposure

Call arguments and results can contain private data. Both the broker and
providers MUST send call signals only to their intended recipient. The broker
MUST NOT log arguments or results by default.

## 13. Versioning

- The interface names carry a major version: `org.freedesktop.Verbs1`,
  `org.freedesktop.Verbs1.Provider` and `org.freedesktop.Verbs1.Call`. A
  breaking change introduces new interfaces, such as `Verbs2`, which a broker
  can serve alongside the old ones during a transition. The bus name
  `org.freedesktop.Verbs` does not change.
- Additive changes, such as new methods, options or `details` keys, increase
  the `version` property. Callers MUST ignore option and `details` keys they do
  not recognise.
- This document is version 0.1 (draft). It becomes 1.0 when published as
  stable. All names are provisional until then and are expected to be accepted
  under the freedesktop.org namespace before 1.0.

## 14. Future work

These topics are deliberately left out of version 0.1:

- **Current context.** Letting a provider tell the broker what the user is
  looking at, such as the open document or selected email, so an assistant
  can resolve "this". Until then, providers can expose a read-only verb such
  as `get_current_view`.
- **Typed entities.** Typed objects with display names, icons and lookup
  queries, instead of opaque string IDs.
- **Standard verb domains.** Shared verb names and schemas per domain, such as
  `mail.send`, so an assistant can use any mail application the same way.
- **System policy for `none` and `prompt` verbs.** A system-wide, per-verb
  allow or ask policy that all assistants follow, instead of leaving it to
  each assistant.
- **X11 guarantees.** Any mitigation for the limits in Section 12.4.
- **Headless use.** Using Verbs outside a graphical session, for example over
  SSH or in a server environment.
