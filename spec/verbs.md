# Verbs Specification

**Version:** 0.1 (draft)
**Date:** 2026-12-15
**Status:** Draft. Every name, interface and behaviour in this document may change before 1.0.

## Abstract

Verbs lets desktop applications on Linux expose actions, called verbs, to
programs that act on the user's behalf: AI assistants, launchers, voice
control, scripts and other automation. An application describes each verb with
a name, a description and JSON Schemas for its input and output. Clients
discover and invoke verbs through an xdg-desktop-portal interface, which
controls which clients may reach which applications and asks the user to
confirm high-risk actions.

The verb format is derived from the Model Context Protocol (MCP) tool
definition, so MCP clients can use Verbs through a generic bridge.

## Table of contents

1. [Introduction](#1-introduction)
2. [Conventions and terminology](#2-conventions-and-terminology)
3. [Architecture](#3-architecture)
4. [Providers and discovery](#4-providers-and-discovery)
5. [Verb definitions](#5-verb-definitions)
6. [Connect grants](#6-connect-grants)
7. [Confirmation](#7-confirmation)
8. [Calls](#8-calls)
9. [Portal interface](#9-portal-interface)
10. [Provider interface](#10-provider-interface)
11. [Localization](#11-localization)
12. [Security considerations](#12-security-considerations)
13. [Privacy considerations](#13-privacy-considerations)
14. [Accessibility considerations](#14-accessibility-considerations)
15. [Conformance](#15-conformance)
16. [Versioning](#16-versioning)
17. [Future work](#17-future-work)
- [Appendix A. MCP mapping](#appendix-a-mcp-mapping)

## 1. Introduction

### 1.1 Motivation

Other platforms let applications describe what they can do, so that system
features and assistants can act on the user's behalf: App Intents on macOS
and iOS, AppFunctions on Android, and App Actions on Windows. The Linux
desktop has no equivalent.

The main use case today is AI assistants, such as Claude or ChatGPT, which
need to know what an application can do, what each action needs as input and
what it returns. Most of them reach applications through MCP servers. Those
are usually cloud services with their own sign-in, so the user signs in to the
application and then again to connect the assistant. Verbs takes a local-first
approach instead. An application that is already installed and signed in
exposes its verbs directly, and the client acts through the application's
existing session.

The same actions are useful to launchers, voice control, scripting and
accessibility tools, so Verbs is not specific to AI.

### 1.2 Why existing mechanisms are not enough

Linux desktops already have several ways to reach into applications. None of
them covers this use case:

- **`org.freedesktop.Application` and desktop entry `Actions`.**
  `ActivateAction` takes an action name and a list of untyped parameters.
  Desktop entry actions only launch the application. Neither has
  descriptions, schemas or results.
- **GApplication actions (`org.gtk.Actions`).** Actions have a name and at
  most one `GVariant` parameter, with no description of what they do or what
  the parameter means, and no return value. Any program on the session bus
  can call them, with no consent step.
- **KRunner D-Bus runners and GNOME Shell search providers.** These answer
  text queries with matches the user can activate. They are built for search,
  not for structured actions with typed input and output.
- **MPRIS.** A good standard for one domain, media players, with a fixed set
  of operations. Verbs needs arbitrary, application-defined actions.
- **AT-SPI.** Automation tools can already drive applications through the
  accessibility tree, and this is how most "computer use" agents work today.
  It operates on user interface widgets rather than actions, breaks when the
  interface changes, exposes everything on screen, and has no consent model.

Verbs adds what these lack: application-defined actions with descriptions and
JSON Schemas, structured results, and a consent model that the desktop
enforces.

### 1.3 Goals

- Let any desktop application expose verbs with descriptions that clients can
  use without extra configuration.
- Let clients discover installed applications that offer verbs.
- Give the user control over which clients can reach which applications.
- Require the user's explicit approval, through a desktop-drawn prompt, for
  high-risk verbs such as sending a message.
- Stay close enough to MCP that existing MCP clients can use Verbs through a
  bridge.
- Work on any desktop environment without new user interface code, by reusing
  existing portal dialogs.

### 1.4 Non-goals

- Replacing cloud MCP servers. Applications whose data lives in the cloud may
  still prefer a remote MCP server.
- Forcing applications to expose anything. A vendor decides which verbs, if
  any, its application offers.
- Defining a user interface for clients.
- Protecting against malicious unsandboxed programs (Section 12.1).

## 2. Conventions and terminology

The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD",
"SHOULD NOT", "RECOMMENDED", "MAY" and "OPTIONAL" in this document are to be
interpreted as described in [RFC 2119] and [RFC 8174] when, and only when, they
appear in all capitals.

| Term | Meaning |
| --- | --- |
| Verb | An action that an application exposes, described by a verb definition. |
| Provider | An application that exposes verbs. |
| Client | A program that discovers and invokes verbs, such as an AI assistant, a launcher or a script. |
| Portal | The implementation of the `org.freedesktop.portal.experimental.Verbs1` interface, normally part of xdg-desktop-portal. |
| Backend | The desktop environment's portal backend, which draws dialogs for the portal. |
| App ID | An application's identifier: its desktop file ID without the `.desktop` suffix, for example `org.example.Mail`. |
| Connect grant | A record that the user has allowed one client to use one provider's verbs. |
| Call | A single invocation of a verb. |
| Sandboxed | Running under Flatpak or Snap, so that the portal can verify the app ID. |

[RFC 2119]: https://www.rfc-editor.org/rfc/rfc2119
[RFC 8174]: https://www.rfc-editor.org/rfc/rfc8174

## 3. Architecture

Verbs is an xdg-desktop-portal interface. Clients and providers both talk to
the portal over the D-Bus session bus, and never to each other.

- **Clients** call the portal interface `org.freedesktop.portal.experimental.Verbs1`.
- **Providers** register with the portal when they start, export the
  `org.freedesktop.portal.experimental.VerbsProvider1` interface, and accept
  calls to it only from the portal.
- **The portal** identifies clients and providers, stores connect grants in the
  portal permission store, asks the backend to show prompts, caches verb lists
  and forwards calls.
- **The backend** shows prompts through the existing
  `org.freedesktop.impl.portal.Access` interface. Desktop environments do not
  need to implement anything new.

```mermaid
flowchart TD
    start["Client calls Invoke"] --> grant{"Connected to this app?"}
    grant -- No --> notConnected["Error: NotAllowed"]
    grant -- Yes --> known{"Verb exists and arguments valid?"}
    known -- No --> invalid["Error: UnknownVerb or InvalidArguments"]
    known -- Yes --> level{"Confirmation level?"}
    level -- "none or prompt" --> running{"App running?"}
    level -- always --> prompt["Prompt asks the user to allow or deny"]
    prompt -- Allow --> running
    prompt -- "Deny, or cannot be shown" --> denied["Call ends as denied. The app never hears about it."]
    running -- Yes --> forward["Portal forwards the call to the app"]
    running -- "No, but activatable" --> activate["Portal starts the app"]
    activate --> forward
    running -- "No, not activatable" --> notRunning["Call ends: not_running"]
    forward --> done["App runs the verb, reports progress and the result"]
```

For `prompt` verbs, the client asks the user before it calls `Invoke`
(Section 7.1), so the portal forwards them without a prompt of its own.

### 3.1 Payload encoding

Everything that Verbs itself defines uses native D-Bus types. The contents that
providers define, which are verb definitions, call arguments and call results,
are carried as strings containing JSON ([RFC 8259]).

D-Bus types cannot express descriptions, enumerations, optional fields or
unions, all of which a client needs to call a verb correctly. JSON Schema can
express them, and MCP already uses it for the same purpose.

All JSON strings MUST be encoded as UTF-8 and MUST contain a single JSON value.
A single JSON payload SHOULD NOT exceed 1 MiB. Larger content, such as files,
SHOULD be passed by reference (Section 5.6).

[RFC 8259]: https://www.rfc-editor.org/rfc/rfc8259

## 4. Providers and discovery

### 4.1 Desktop file marker

A provider MUST declare that it implements Verbs in its desktop entry, using
the standard `Implements` key:

```ini
[Desktop Entry]
Name=Mail
Exec=example-mail
Implements=org.freedesktop.portal.experimental.VerbsProvider1;
DBusActivatable=true
```

The portal finds providers by scanning desktop entries in the standard
`applications` directories under `$XDG_DATA_HOME` and `$XDG_DATA_DIRS`.

A provider SHOULD be `DBusActivatable`, as the Desktop Entry specification
recommends for applications that implement interfaces. A provider that is not
activatable can only be reached while it is running.

### 4.2 Object path

The provider MUST export the provider interface on the same object path as its
`org.freedesktop.Application` interface: the app ID with every `.` replaced by
`/` and every `-` replaced by `_`, prefixed with `/`. For example,
`org.example.Mail` uses `/org/example/Mail`.

### 4.3 Registration

When it starts, a provider MUST call `RegisterProvider` on the portal. The
portal determines the provider's app ID in the same way it does for any other
portal caller (Section 12.2), and records the caller's unique bus name as the
provider's connection. From then on:

- the portal calls the provider only on that connection;
- the portal accepts provider methods, such as `CompleteCall`, only from that
  connection;
- the provider accepts calls to its interface only from the unique name that
  answered its `RegisterProvider` call (Section 10.1).

If another connection is already registered for the same app ID and is still
connected, the portal MUST reject the new registration with
`org.freedesktop.portal.Error.Failed`. The registration ends when the
provider's connection closes.

Registration means the portal never trusts a well-known bus name, which an
unsandboxed program could claim while the real provider is not running.

### 4.4 Verb lists

After registration, the portal calls the provider's `ListVerbs` method and
caches the result. When its verbs change, the provider calls
`NotifyVerbsChanged` on the portal, and the portal fetches the list again.

The portal SHOULD keep its cache across sessions, keyed by app ID and locale,
so that clients can list the verbs of providers that are not running. The
portal SHOULD discard a provider's cached list when the provider's desktop
entry changes, for example after an update.

### 4.5 Why verb lists are dynamic

App Intents, AppFunctions and Windows App Actions declare actions in static
metadata that is extracted at build time or installed with the application.
Verbs deliberately does not. Verbs are listed at runtime by the running
provider, because the right set of verbs often depends on state that only the
application knows:

- **Feature flags.** Not every user has every feature, so a verb for a feature
  the user does not have should not be listed.
- **Account and subscription.** A personal account and an enterprise account
  may offer different actions.
- **Context size.** Clients such as AI assistants pay a cost for every verb
  they are shown. Listing only the verbs that apply keeps that cost down.

The trade-off is that the portal has no verbs for a provider that has never
run. When a client asks to connect to such a provider and the provider is
activatable, the portal starts it to fetch its verbs (Section 6.1).

### 4.6 Providers that are not running

When a client invokes a verb of a provider that is not registered:

- If the provider is `DBusActivatable`, the portal MUST start it through D-Bus
  activation, wait for it to register, and then forward the call. The portal
  MAY give up if the provider does not register in a reasonable time, and the
  call then ends with reason `not_running`. The provider SHOULD handle the
  call without opening a window, unless the verb needs one.
- Otherwise, the call ends with reason `not_running`. The client SHOULD ask
  the user to open the application.

## 5. Verb definitions

### 5.1 Format

A verb definition is a JSON object. Its format is derived from the MCP `Tool`
definition in [MCP revision 2025-11-25][mcp-tools], with the differences listed
in Section 5.3. Verbs defines the format itself, so later MCP revisions do not
change it. The normative schema is
[`schema/verb.schema.json`](schema/verb.schema.json).

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `name` | string | Yes | Identifier, unique within the provider. See Section 5.2. |
| `title` | string | No | Human-readable name, such as "Send email". Localized (Section 11). |
| `description` | string | No | What the verb does and when to use it. Localized (Section 11). |
| `inputSchema` | object | Yes | JSON Schema for the arguments. MUST be a valid JSON Schema object. |
| `outputSchema` | object | No | JSON Schema for `structuredContent` in the result. |
| `annotations` | object | No | Hints about the verb's behaviour: `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`. |
| `confirmation` | string | No | `"none"`, `"prompt"` or `"always"`. Defaults to `"always"`. See Section 7. |

Providers SHOULD give every verb a `title` and a `description`, and every
property in `inputSchema` a `description`. Descriptions are read by clients to
decide when and how to call a verb, and are also shown to users, so they
SHOULD be written to make sense to both.

`inputSchema` and `outputSchema` use JSON Schema 2020-12 when they have no
`$schema` field. A schema MAY name another dialect with `$schema`. Schemas
MUST NOT contain `$ref` references to anything outside the schema itself, and
the portal MUST NOT fetch remote resources while processing a schema.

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

[mcp-tools]: https://modelcontextprotocol.io/specification/2025-11-25/server/tools

### 5.2 Names

Verb names follow MCP's tool name rules. A name SHOULD be between 1 and 128
characters long and SHOULD contain only ASCII letters, digits, underscore
(`_`), hyphen (`-`) and dot (`.`). Names are case-sensitive and MUST be unique
within a provider. Different providers MAY use the same verb name, because a
verb is always addressed together with its app ID.

### 5.3 Differences from MCP

Compared with the MCP `Tool` definition in revision 2025-11-25:

- `confirmation` is added (Section 7). MCP has no equivalent field.
- `title` and `description` are localized (Section 11).
- `name` uniqueness is scoped to a provider rather than to a server.
- MCP's `icons`, `execution` and `_meta` fields MAY appear. Verbs gives them no
  meaning, and the portal passes them to clients unchanged. Long-running calls
  are handled by Verbs itself (Section 8), not by `execution`.

Verbs covers only MCP tools. MCP resources, prompts, sampling and elicitation
have no equivalent.

### 5.4 Annotations

Annotations are hints from the provider. Clients MUST NOT treat them as
guarantees, and they do not change a verb's confirmation level: a verb with
`readOnlyHint: true` MAY still be `prompt` or `always`.

### 5.5 Referring to objects

Verbs that act on an object, such as an email or a document, refer to it by an
opaque string ID that another verb returned, for example `"msg:4812"`. IDs are
defined by the provider. Clients MUST treat them as opaque.

### 5.6 Results

A verb's result is a JSON object with the same shape as the MCP
`CallToolResult`:

| Field | Type | Description |
| --- | --- | --- |
| `content` | array | Content blocks: `text`, `image`, `audio`, `resource_link` or `resource`, as defined by MCP. |
| `structuredContent` | object | Optional. Machine-readable result. MUST validate against `outputSchema` when one is declared. |
| `isError` | boolean | Optional. `true` when the verb ran but failed, for example because a recipient address was rejected. |

Errors in the verb's own work are reported with `isError`. Errors in the
protocol, such as an unknown verb or a denied call, are reported as D-Bus
errors or call outcomes (Section 8).

Providers SHOULD return large or binary content, such as files, as a
`resource_link` with a `file://` URI rather than inline. How a sandboxed client
gets access to such a file is left to future work (Section 17).

## 6. Connect grants

A client MUST hold a connect grant for a provider before it can list or invoke
that provider's verbs. Grants stop programs from using applications the user
never meant them to reach.

### 6.1 Requesting a grant

The client calls `RequestConnection` with the provider's app ID and a short
reason. If the provider has no cached verbs and is activatable, the portal
first starts it to fetch them. The portal then asks the backend to show a
prompt through `org.freedesktop.impl.portal.Access`, with:

- **title**: "Allow CLIENT to use APP?", using the client's and provider's
  names from their desktop entries;
- **subtitle**: "Unverified: this program is not sandboxed" when the client's
  identity could not be verified (Section 12.2), and empty otherwise;
- **body**: the verbs the client will get, grouped by confirmation level, and
  the client's reason, labelled as written by the client (Section 6.2);
- **grant_label** "Allow" and **deny_label** "Don't allow".

```mermaid
flowchart TD
    start["Client calls RequestConnection for one app"] --> exists{"Already connected?"}
    exists -- Yes --> connected["Connected, no prompt shown"]
    exists -- No --> prompt["Prompt lists the actions the client will get"]
    prompt -- Allow --> store["Portal stores the grant"]
    store --> connected
    prompt -- "Deny, or cannot be shown" --> denied["Not connected"]
```

One request covers exactly one provider. The portal MUST NOT offer a way to
connect a client to every provider at once.

Desktop environments MAY require the user to authenticate before a grant is
stored. This specification does not require it.

### 6.2 Connect prompt body

The body SHOULD read like this example, translated into the user's language:

```text
Without asking you first:
  Search messages, Read a message
After asking you in Claude:
  Archive a message, Move to trash, Create a draft
Only after you approve each time:
  Send email, Empty trash

Claude says: "To help you sort and answer your email."
```

The first group SHOULD state plainly that the client can use these verbs
without any confirmation, because their results may leave the device
(Section 13).

### 6.3 Changes after a grant

A grant covers the verbs the user was shown. If a provider later adds verbs,
or lowers a verb's confirmation level, the portal MUST NOT show those changes
to the client until the user approves them. The client sees the changed verbs
after it calls `RequestConnection` again, which shows a prompt listing only
the changes. Removed verbs and stricter levels take effect immediately.

### 6.4 Storing and revoking grants

The portal stores grants in the xdg-desktop-portal permission store, in a
table named `verbs`, keyed by provider app ID, with the client app ID as the
permission owner. Settings applications that already list portal permissions
can show and revoke them.

- The user MUST be able to list and revoke grants.
- A client MAY drop its own grant by calling `Disconnect`.
- When a grant is created or revoked, the portal emits `ConnectionChanged` to
  the affected client.

### 6.5 Visibility

`ListApps` lists every installed provider, so that a client can offer to
connect. `ListVerbs` and `Invoke` fail with
`org.freedesktop.portal.Error.NotAllowed` for providers the client is not
connected to. `ListApps` MUST NOT tell a client whether a provider it is not
connected to is running.

## 7. Confirmation

Every verb has a confirmation level that says who must approve each call.
Providers MUST classify their verbs by the rules in Section 7.2.

### 7.1 Levels

| Level | Who confirms | Meaning |
| --- | --- | --- |
| `none` | Nobody | The client may call the verb without asking. |
| `prompt` | The client | The client SHOULD ask the user before each call. It MAY let the user remember the choice. |
| `always` | The desktop | The portal MUST show a prompt before every call. Nobody can remember the choice. |

When `confirmation` is absent, the level is `always`, so a provider that
forgets the field gets the strictest behaviour.

The portal cannot check how a client handles `prompt` verbs. A connect grant
means the user trusts that client to follow this rule. `always` exists for the
cases where that trust is not enough: a client running unattended, or one that
has been manipulated by prompt injection (Section 12.3).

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
  accounts, or reveals secrets such as stored passwords or tokens.
- **Destroys data permanently.** It deletes data in a way the user cannot undo
  in the application.

A verb MUST be at least `prompt` if it changes the user's data or the
application's state in a way the user can undo, such as creating, editing,
moving, renaming, archiving or moving to the trash.

A verb MAY be `none` only if it is read-only and reveals nothing beyond what
the application already shows the user.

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
| Password manager | `reveal_password` | `always` | Reveals a secret |
| Chat | `set_status` | `always` | Visible to other people |

### 7.4 Prompts for `always` verbs

For an `always` verb, the portal MUST get the user's approval before
forwarding the call. It first calls the provider's `SummarizeCall` method to
get a one-line, human-readable summary of the pending call, then asks the
backend to show a prompt through `org.freedesktop.impl.portal.Access`, with:

- **title**: "Allow CLIENT to VERB TITLE?", for example "Allow Claude to send
  an email?";
- **subtitle**: the provider's name, and "Unverified: this program is not
  sandboxed" when the client's identity could not be verified;
- **body**, in this order:
  1. the provider's summary, labelled as coming from the provider, for example
     `Mail: Send "Invoice March" to x@example.com`;
  2. the client's `reason`, if it gave one, labelled as the client's claim,
     for example `Claude says: "You asked me to reply to Sam."`;
  3. the call's arguments as readable key and value lines, each value
     shortened to at most 200 characters and the whole list to at most 20
     lines;
- **grant_label** "Allow" and **deny_label** "Deny";
- no choices, so the user cannot remember the decision.

If `SummarizeCall` fails or the provider is not running, the portal shows the
prompt without a summary.

If the user denies the call, or the backend cannot show the prompt, the call
ends as denied (Section 8.3) and the provider never sees it. Backends may
refuse to show a prompt, for example because the client's window is not
focused or another prompt is already showing. In that case the call ends with
reason `prompt_unavailable`, so the client can ask the user to switch to it
and try again.

The portal MUST show at most one `always` prompt per client at a time, and
MUST queue further calls from that client until the current prompt is
answered.

### 7.5 Trusted path

A prompt is only useful if the client that asked for it cannot answer it.
Clients SHOULD pass their window identifier as `parent_window`, so the backend
can place the prompt correctly, but the prompt itself is drawn by the backend
or the desktop shell, never by the client or the provider.

For sandboxed clients, the backend MUST NOT let the client's own input
injection operate the prompt. Current desktops already block sandboxed
applications from injecting input, so this needs no new work.

For unsandboxed clients, current desktops cannot stop a program from
injecting keyboard and pointer input into the prompt. The prompt still works
as a check against mistakes and manipulated clients, but not against a
malicious unsandboxed program (Section 12.1). Backends SHOULD use the
strongest protection the desktop offers, such as a shell-drawn modal dialog.

## 8. Calls

### 8.1 Invoking a verb

Calls follow the `Request` pattern of xdg-desktop-portal.

1. The client calls `Invoke`, and the portal returns at once with a request
   handle: an object path implementing `org.freedesktop.portal.Request`.
2. While the call runs, the portal MAY emit `Progress` signals for the handle.
3. When the call ends, the portal emits one `Response` signal on the handle,
   and the handle object is removed.

The handle's object path is
`/org/freedesktop/portal/desktop/request/SENDER/TOKEN`, as for every portal
request: `SENDER` is the caller's unique bus name with the initial `:` removed
and every `.` replaced by `_`, and `TOKEN` is the `handle_token` option. The
client can subscribe to the handle's signals before calling `Invoke` and
cannot miss them.

The portal MUST send `Response` and `Progress` only to the client that made
the call, never broadcast, because they carry call results.

### 8.2 Call context

When the portal forwards a call, it gives the provider:

- `call_id` (s): an identifier chosen by the portal. It MUST be unpredictable
  and MUST NOT be reused while the portal runs.
- `caller_app_id` (s): the client's app ID.
- `caller_verified` (b): whether that app ID was verified (Section 12.2).
- `confirmed` (b): `true` if the user approved an `always` prompt for this
  call.
- `locale` (s): the client's locale (Section 11).
- `activation_token` (s): optional. A token the provider can use to show or
  raise a window, if the verb needs one.

`caller_app_id`, `caller_verified` and `confirmed` are for logging and display
only. They are not a security mechanism.

### 8.3 Outcomes

The `Response` signal carries a response code and a results dictionary, as
for every portal request:

| Code | Meaning | `reason` |
| --- | --- | --- |
| 0 | The verb ran. `result` holds its result, which may still have `isError: true`. | none |
| 1 | The user denied the call. | none |
| 2 | The call ended any other way. | `cancelled`, `failed`, `not_running` or `prompt_unavailable` |

Results dictionary:

- `result` (s): the JSON result, for code 0.
- `reason` (s): for code 2, one of the reasons above.
- `error_message` (s): optional. A human-readable explanation.

### 8.4 Lifecycle

- **Cancelling.** A client MAY ask for a call to stop by calling `Cancel`. If
  the call is waiting for an `always` prompt, the portal closes the prompt and
  the call ends with reason `cancelled`. If the provider is running the call,
  the portal forwards the request. The provider MAY finish the call anyway,
  for example if stopping would leave data inconsistent. The client always
  gets a `Response`.
- **The client goes away.** If the client calls `Close` on the request handle,
  or its connection to the bus closes, the portal closes any prompt that is
  waiting for that call. Calls that the provider is already running continue
  to the end, and the portal discards their results.
- **The provider goes away.** If the provider's connection closes while it is
  running a call, the call ends with reason `failed`.
- **Timeouts.** There is no required timeout. Clients that give up on a call
  SHOULD cancel it. The portal MAY end a call with reason `failed` if the
  provider reports no progress for a long time.

### 8.5 Validation

The portal SHOULD validate arguments against the verb's `inputSchema` before
showing any prompt or forwarding the call, and SHOULD fail invalid calls with
`org.freedesktop.portal.experimental.Verbs1.Error.InvalidArguments`. Providers
MUST validate arguments themselves as well.

## 9. Portal interface

The portal interface is `org.freedesktop.portal.experimental.Verbs1`, on the
bus name `org.freedesktop.portal.Desktop` at `/org/freedesktop/portal/desktop`.
The full introspection data is in
[`dbus/org.freedesktop.portal.experimental.Verbs1.xml`](dbus/org.freedesktop.portal.experimental.Verbs1.xml).

The interface has two groups of methods: those called by clients and those
called by providers. Every method that takes `parent_window` uses the
xdg-desktop-portal window identifier convention.

### 9.1 Client methods

#### `ListApps(a{sv} options) → (a(sa{sv}) apps)`

Lists all installed providers. Each entry is an app ID and a dictionary with:

- `name` (s): the localized name from the desktop entry;
- `connected` (b): whether the caller holds a grant;
- `running` (b): whether the provider is registered. Only present when
  `connected` is true.

#### `RequestConnection(s parent_window, s app_id, s reason, a{sv} options) → (o handle)`

Asks the user to connect the caller to a provider (Section 6). Returns a
request handle. Its `Response` reports 0 if the user allowed it, 1 if the user
denied it, and 2 with a `reason` otherwise. If the caller already holds a
grant and no changes need approval, the response is 0 and no prompt is shown.
Options:

- `handle_token` (s): see Section 8.1.

#### `Disconnect(s app_id) → ()`

Removes the caller's grant for a provider. Does nothing if there is none.

#### `ListVerbs(s app_id, a{sv} options) → (s verbs, s etag)`

Returns the provider's verbs as a JSON array of verb definitions, and an
opaque `etag` that changes whenever the list changes. Returns the cached list
if the provider is not running. If there is no cached list and the provider is
activatable, the portal starts it first. Otherwise it fails with `NoVerbs`.
Options:

- `locale` (s): see Section 11.

#### `Invoke(s parent_window, s app_id, s verb, s arguments, a{sv} options) → (o handle)`

Invokes a verb. `arguments` is a JSON object. Returns a request handle
(Section 8.1). Options:

- `handle_token` (s): see Section 8.1.
- `reason` (s): why the client is making this call, shown in `always`
  prompts (Section 7.4).
- `locale` (s): see Section 11.

#### `Cancel(o handle) → ()`

Asks for a call to stop (Section 8.4).

### 9.2 Provider methods

The portal MUST reject these methods, except `RegisterProvider`, unless they
come from the registered connection of the provider concerned.

#### `RegisterProvider(a{sv} options) → ()`

Registers the caller as a provider (Section 4.3).

#### `NotifyVerbsChanged(s etag) → ()`

Tells the portal that the provider's verb list changed.

#### `ReportProgress(s call_id, d progress, d total, s message) → ()`

Reports progress for a call. `total` is 0 when unknown. `message` MAY be
empty.

#### `CompleteCall(s call_id, u status, s result, a{sv} details) → ()`

Reports that a call ended. `status` is 0 if the verb ran, with `result`
holding its JSON result, or 2 otherwise, with `details` holding `reason`
(`cancelled` or `failed`) and optionally `error_message`. A provider MUST call
`CompleteCall` exactly once for every call it accepted.

### 9.3 Signals

All signals are sent only to the client concerned, never broadcast.

#### `Progress(o handle, d progress, d total, s message)`

Progress for one of the client's calls.

#### `VerbsChanged(s app_id, s etag)`

A provider's verb list changed. Sent to connected clients.

#### `ConnectionChanged(s app_id, b connected)`

The client's grant for a provider was created or revoked.

### 9.4 Properties

#### `version` (u, read-only)

The version of the interface. This document describes version 1. The
interface version is independent of the document version.

### 9.5 Errors

The portal uses the standard portal errors where they fit, and adds three of
its own:

| Error | Meaning |
| --- | --- |
| `org.freedesktop.portal.Error.NotFound` | No provider with that app ID is installed. |
| `org.freedesktop.portal.Error.NotAllowed` | The caller has no grant for that provider, or a provider method came from the wrong connection. |
| `org.freedesktop.portal.Error.InvalidArgument` | A malformed option or argument, such as an invalid `handle_token`. |
| `org.freedesktop.portal.Error.Failed` | Any other failure, such as a conflicting provider registration. |
| `org.freedesktop.portal.experimental.Verbs1.Error.UnknownVerb` | The provider has no verb with that name. |
| `org.freedesktop.portal.experimental.Verbs1.Error.InvalidArguments` | The call arguments are not valid JSON or do not match `inputSchema`. |
| `org.freedesktop.portal.experimental.Verbs1.Error.NoVerbs` | The provider is not running, not activatable, and has no cached verbs. |

The introspection data lists which errors each method can return.

## 10. Provider interface

A provider exports `org.freedesktop.portal.experimental.VerbsProvider1` on its
application object path (Section 4.2). The full introspection data is in
[`dbus/org.freedesktop.portal.experimental.VerbsProvider1.xml`](dbus/org.freedesktop.portal.experimental.VerbsProvider1.xml).

### 10.1 Caller check

A provider MUST reject every method call on this interface, including property
reads, unless it comes from the unique bus name that answered its
`RegisterProvider` call, replying with
`org.freedesktop.portal.Error.NotAllowed`. If that connection goes away, the
provider MUST register again before accepting calls.

This check does not use well-known names, so it works inside the Flatpak
sandbox, where the D-Bus proxy hides names the application has no permission
to see.

### 10.2 Methods

#### `ListVerbs(a{sv} options) → (s verbs, s etag)`

Returns the provider's verb definitions as a JSON array, and an opaque `etag`
that changes whenever the list changes. Options:

- `locale` (s): see Section 11.

#### `Invoke(s call_id, s verb, s arguments, a{sv} context) → ()`

Starts a call. `context` carries the fields in Section 8.2. The method returns
once the call has started. The provider reports progress with
`ReportProgress` and the outcome with `CompleteCall` on the portal.

#### `Cancel(s call_id) → ()`

Asks the provider to stop a call (Section 8.4).

#### `SummarizeCall(s verb, s arguments, a{sv} options) → (s summary)`

Returns a one-line, human-readable summary of what a call would do, for an
`always` prompt, for example `Send "Invoice March" to x@example.com`. MUST NOT
have side effects. Options:

- `locale` (s): see Section 11.

### 10.3 Properties

#### `version` (u, read-only)

The version of the provider interface. This document describes version 1.

## 11. Localization

Clients pass their locale as a BCP 47 language tag, such as `de-DE`, in the
`locale` option of `ListVerbs` and `Invoke`. If a client gives none, the
portal uses the session's locale. The portal passes the locale on to the
provider.

Providers SHOULD return `title` and `description`, and the property
descriptions in `inputSchema` and `outputSchema`, in the requested language
when they have a translation, and in English otherwise. Verb names, argument
names and argument values are not localized. The provider's call summary
(Section 7.4) SHOULD use the user's language.

The portal caches verb lists separately for each locale.

## 12. Security considerations

### 12.1 Threat model

Verbs follows the xdg-desktop-portal security model: the user's desktop
session is trusted, and sandboxed applications are not.

For **sandboxed clients**, Verbs enforces:

- a client cannot reach a provider without a connect grant;
- a client cannot run an `always` verb without the user's approval, and
  cannot answer the prompt itself.

For **unsandboxed clients**, connect grants and prompts still guard against
mistakes and against clients manipulated by the content they read
(Section 12.3), but they are not a security boundary. An unsandboxed program
can fake its identity, inject input into prompts, read other processes'
memory or edit the permission store.

Verbs does not protect against a provider that misclassifies its own verbs.

### 12.2 Identity

The portal identifies clients and providers in the same way as every other
portal:

- For Flatpak and Snap applications, the sandbox provides a verified app ID.
- For unsandboxed applications, the portal derives the app ID from the
  process's systemd scope or similar information, which the process can
  choose.

The portal MUST mark unverified identities in every prompt and MUST report
`caller_verified: false` to providers.

### 12.3 Prompt injection

A client that reads untrusted content, such as an email containing
instructions, may be manipulated into calling verbs the user did not ask for.
Connect grants limit which providers are reachable, and `always` verbs still
need the user's approval. In an `always` prompt, the provider's summary comes
first and the client's reason is labelled as the client's claim, because a
manipulated client can write a convincing but false reason. Calls to `none`
and `prompt` verbs depend on the client's own safeguards, which is why the
classification rules in Section 7.2 put every action that reaches other people
in `always`.

### 12.4 Inherited identity

Every process a client starts inherits its sandbox or systemd scope, and so
its identity, including MCP bridges and commands the client runs for the user.
All of them share the client's grants. Users should connect only clients
whose child processes they trust.

### 12.5 Spoofed results

Provider methods are accepted only from the provider's registered connection,
and `call_id`s are unpredictable, so another program cannot report progress or
results for a call it does not own.

### 12.6 X11

On X11, any client can read input and inject events into other windows. No
guarantee in this specification holds on X11.

## 13. Privacy considerations

- **Data leaving the device.** Many clients, including most AI assistants,
  send what they read to remote services. After a single connect grant, a
  client can call `none` verbs, such as reading every email, with no further
  prompt. The connect prompt therefore lists these verbs first and says
  plainly that they run without asking (Section 6.2).
- **Installed applications.** `ListApps` reveals which providers are
  installed, which is the same information the desktop entries already expose
  to unsandboxed programs. It does not reveal whether a provider is running
  unless the client is connected to it.
- **Logging.** The portal MUST NOT log call arguments or results by default.
  It MAY keep a record of which client called which verb and when, which the
  user can view, and SHOULD let the user clear it.
- **Signals.** Call results and progress are sent only to the client that made
  the call (Section 8.1).

## 14. Accessibility considerations

- Prompts are drawn by the desktop's existing portal dialogs, so they work
  with the screen readers, keyboard navigation and assistive input the
  desktop already supports.
- The trusted-path rule (Section 7.5) only stops the requesting client from
  operating its own prompt. It MUST NOT block assistive technologies, such as
  on-screen keyboards, switch access or voice control, that the user relies on
  to operate the desktop.
- Providers SHOULD give every verb a `title`, because prompts show it to the
  user.

## 15. Conformance

- A **portal** conforms if it implements Section 9 and enforces Sections 4.3,
  6, 7.4, 7.5, 8 and 12.5.
- A **provider** conforms if it registers as in Section 4.3, implements
  Section 10, and classifies its verbs as in Section 7.2.
- A **client** conforms if it uses only the portal interface and asks the user
  before calling `prompt` verbs (Section 7.1).

A conformance test suite is future work (Section 17).

## 16. Versioning

- Interface names carry a major version: `Verbs1` and `VerbsProvider1`, as the
  xdg-desktop-portal experimental convention requires. A breaking change
  introduces `Verbs2` and `VerbsProvider2`, which a portal can serve alongside
  the old interfaces during a transition.
- Additive changes, such as new methods, options or results keys, increase the
  `version` property. Callers MUST ignore options and results keys they do not
  recognise.
- This document is version 0.1 (draft). When the interface is promoted from
  experimental, it is renamed to `org.freedesktop.portal.Verbs`, as the portal
  convention requires, and the document becomes 1.0.

## 17. Future work

These topics are deliberately left out of version 0.1:

- **Current context.** Letting a provider tell the portal what the user is
  looking at, such as the open document or selected email, so a client can
  resolve "this". Until then, providers can expose a read-only verb such as
  `get_current_view`.
- **Typed entities.** Typed objects with display names, icons and lookup
  queries, instead of opaque string IDs.
- **Standard verb domains.** Shared verb names and schemas per domain, such as
  `mail.send`, so a client can use any mail application the same way.
- **System policy for `none` and `prompt` verbs.** A desktop-wide, per-verb
  allow or ask policy that all clients follow.
- **A dedicated prompt backend.** A richer backend interface than
  `impl.portal.Access`, for example to show raw arguments on demand.
- **Files.** Passing files between clients and providers with file
  descriptors or the document portal.
- **Toolkit integration.** Letting GTK, Qt and Electron applications expose
  verbs through their existing action APIs.
- **Conformance tests and implementations** in xdg-desktop-portal and desktop
  backends.
- **Headless use.** Using Verbs outside a graphical session.

## Appendix A. MCP mapping

This appendix is informative. It describes how an MCP bridge, which is an MCP
server that acts as a Verbs client, can expose verbs to MCP clients that
implement [MCP revision 2025-11-25][mcp-tools].

### A.1 Identity

An MCP client usually starts the bridge as a child process, so the bridge
inherits the client's identity (Section 12.4). Grants therefore belong to the
MCP client, such as Claude Desktop, and not to the bridge.

### A.2 Tools

The bridge exposes two management tools: one that lists providers, backed by
`ListApps`, and one that connects to a provider, backed by
`RequestConnection`.

For every connected provider, the bridge exposes each verb as an MCP tool:

| MCP | Verbs |
| --- | --- |
| `name` | A prefix derived from the app ID, `_`, and the verb name. The prefix is the last component of the app ID in lower case, for example `mail_send_email`. If two providers produce the same prefix, the bridge uses more components of the app ID until the names are unique. Names longer than 128 characters are shortened with a hash suffix. |
| `title`, `description`, `inputSchema`, `outputSchema`, `annotations`, `icons`, `execution` | Copied unchanged. |
| `confirmation` | Moved to `_meta["org.freedesktop.verbs/confirmation"]`. |

The bridge emits `notifications/tools/list_changed` when it receives
`VerbsChanged` or `ConnectionChanged`.

### A.3 Calls

| MCP | Verbs |
| --- | --- |
| `tools/call` | `Invoke`, then wait for `Response`. |
| Progress token in the request | Forward each `Progress` signal as `notifications/progress`. |
| `notifications/cancelled` | `Cancel`. |
| Response code 0 | Return `result` as the `CallToolResult`. |
| Response code 1 | Return a `CallToolResult` with `isError: true`, saying the user denied the call. |
| Response code 2 | Return a `CallToolResult` with `isError: true` and the `reason` and `error_message`. |

### A.4 Confirmation

For `prompt` verbs, the MCP client is responsible for asking the user. Clients
that understand `_meta["org.freedesktop.verbs/confirmation"]` should ask before
every `prompt` verb. Other clients fall back on their usual tool approval
settings. `always` verbs need no handling in the MCP client, because the
portal shows the prompt.
