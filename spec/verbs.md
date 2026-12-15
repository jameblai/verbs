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
4. [Identity](#4-identity)
5. [Providers and discovery](#5-providers-and-discovery)
6. [Verb definitions](#6-verb-definitions)
7. [Connect grants](#7-connect-grants)
8. [Confirmation](#8-confirmation)
9. [Prompts](#9-prompts)
10. [Calls](#10-calls)
11. [Limits and timeouts](#11-limits-and-timeouts)
12. [Portal interface](#12-portal-interface)
13. [Handler interface](#13-handler-interface)
14. [Prompt backend interface](#14-prompt-backend-interface)
15. [Provider interface](#15-provider-interface)
16. [Localization](#16-localization)
17. [Security considerations](#17-security-considerations)
18. [Privacy considerations](#18-privacy-considerations)
19. [Accessibility considerations](#19-accessibility-considerations)
20. [Conformance](#20-conformance)
21. [Versioning](#21-versioning)
22. [Future work](#22-future-work)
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
  `ActivateAction` takes an action name and a list of untyped parameters and
  returns nothing. Desktop entry actions only launch the application. Neither
  has descriptions, schemas, results or a consent step. Verbs could be seen as
  the extension of `org.freedesktop.Application` that adds them, but adding
  all of that to an existing interface would change its meaning for every
  application that already implements it.
- **GApplication actions (`org.gtk.Actions`).** Actions have a name and at
  most one `GVariant` parameter, with no description and no return value.
  Unsandboxed programs can call them freely. Flatpak's D-Bus proxy blocks
  sandboxed callers unless they are given access to the whole application,
  with no per-action consent.
- **KRunner D-Bus runners and GNOME Shell search providers.** These answer
  text queries with matches the user can activate. They are built for search,
  not for structured actions with typed input and output.
- **MPRIS.** A good standard for one domain, media players, with a fixed set
  of operations. Verbs needs arbitrary, application-defined actions.
- **AT-SPI.** Automation tools can already drive applications through the
  accessibility tree, and this is how most "computer use" agents work today.
  It operates on user interface widgets rather than actions, breaks when the
  interface changes, exposes everything on screen, and has no consent model.
- **A local MCP server shipped with the application.** An application can
  ship an MCP server that clients start as a separate process, for example
  with `flatpak run --command=`. Every client then has to be configured for
  every application by hand, the server is a second process that does not
  share the running application's state, and nothing on the desktop asks the
  user before a high-risk action.

Verbs adds what these lack: application-defined actions with descriptions and
JSON Schemas, structured results, discovery, and a consent model that the
desktop enforces.

### 1.3 Goals

- Let any desktop application expose verbs with descriptions that clients can
  use without extra configuration.
- Let clients find and connect to applications that offer verbs, without
  learning what else the user has installed.
- Give the user control over which clients can reach which applications.
- Require the user's explicit approval, through a prompt drawn by the desktop,
  for high-risk verbs such as sending a message.
- Stay close enough to MCP that existing MCP clients can use Verbs through a
  bridge.
- Keep the code inside xdg-desktop-portal small, and let desktop environments
  support Verbs with their existing dialogs before they add dedicated ones.

### 1.4 Non-goals

- Replacing cloud MCP servers. Applications whose data lives in the cloud may
  still prefer a remote MCP server.
- Forcing applications to expose anything. A vendor decides which verbs, if
  any, its application offers.
- Defining a user interface for clients.
- Protecting against malicious unsandboxed programs (Section 17.1).

## 2. Conventions and terminology

The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD",
"SHOULD NOT", "RECOMMENDED", "MAY" and "OPTIONAL" in this document are to be
interpreted as described in [RFC 2119] and [RFC 8174] when, and only when, they
appear in all capitals.

Each requirement names the component it applies to. A SHOULD or SHOULD NOT on
data that one component produces is a recommendation to that component only.
Components that receive the data MUST NOT reject it, or treat it differently,
because it does not follow a recommendation. They MAY reject it when it breaks
a MUST.

| Term | Meaning |
| --- | --- |
| Verb | An action that an application exposes, described by a verb definition. |
| Provider | An application that exposes verbs. |
| Client | A program that discovers and invokes verbs, such as an AI assistant, a launcher or a script. |
| Portal | The `org.freedesktop.portal.experimental.Verbs1` interface in xdg-desktop-portal. |
| Handler | The service that keeps track of providers and forwards calls to them (Section 3). |
| Prompt backend | The desktop environment's component that draws Verbs prompts (Section 14). |
| App ID | An application's identifier, as xdg-desktop-portal determines it (Section 4). For desktop applications this is the desktop file ID without `.desktop`, for example `org.example.Mail`. |
| Verified | An app ID that the portal took from a sandbox, so the application cannot choose it (Section 4.1). |
| Connect grant | A record that the user has allowed one client to use one provider's verbs. |
| Call | A single invocation of a verb. |

[RFC 2119]: https://www.rfc-editor.org/rfc/rfc2119
[RFC 8174]: https://www.rfc-editor.org/rfc/rfc8174

## 3. Architecture

Verbs has five components. Clients and providers never talk to each other
directly.

- **Clients** call the portal interface
  `org.freedesktop.portal.experimental.Verbs1`.
- **The portal** is a thin frontend in xdg-desktop-portal. It identifies
  callers, checks and stores connect grants, asks the prompt backend to show
  prompts, and forwards everything else to the handler.
- **The handler** is a separate service that owns the provider registry, the
  verb cache, activation and call forwarding. It exports
  `org.freedesktop.handler.portal.experimental.Verbs1` and accepts calls only
  from the portal. This follows the experimental Credential portal, which
  forwards to a handler service in the same way.
- **The prompt backend** is part of the desktop environment. It draws the
  chooser, connect prompts and call prompts through
  `org.freedesktop.impl.portal.experimental.Verbs`. A desktop environment that
  has not implemented it yet can rely on the existing
  `org.freedesktop.impl.portal.Access` dialog instead (Section 9.4).
- **Providers** register with the portal when they start, export
  `org.freedesktop.portal.experimental.VerbsProvider1`, and accept calls to it
  only from the handler.

Providers call the portal rather than the handler, because Flatpak lets
sandboxed applications talk to `org.freedesktop.portal.*` names by default and
to nothing else. The portal forwards those calls to the handler together with
the provider's app ID. The handler calls providers directly, which the Flatpak
D-Bus proxy allows.

```mermaid
flowchart TD
    start["Client calls Invoke"] --> grant{"Connected to this app?"}
    grant -- No --> notConnected["Error: NotAllowed"]
    grant -- Yes --> level{"Confirmation level?"}
    level -- "none or prompt" --> handler["Handler forwards the call to the app"]
    level -- always --> prompt["Prompt asks the user to allow or deny"]
    prompt -- Allow --> handler
    prompt -- "Deny, or cannot be shown" --> denied["Call ends. The app never hears about it."]
    handler --> running{"App running?"}
    running -- Yes --> run["App runs the verb, reports progress and the result"]
    running -- "No, but activatable" --> activate["Handler starts the app"]
    activate --> run
    running -- "No, not activatable" --> notRunning["Call ends: not_running"]
```

For `prompt` verbs, the client asks the user before it calls `Invoke`
(Section 8.1), so the portal forwards them without a prompt of its own.

### 3.1 Payload encoding

Everything that Verbs itself defines uses native D-Bus types. The contents that
providers define, which are verb definitions, call arguments and call results,
are carried as strings containing JSON ([RFC 8259]).

D-Bus types cannot express descriptions, enumerations, optional fields or
unions, all of which a client needs to call a verb correctly. JSON Schema can
express them, and MCP already uses it for the same purpose. The experimental
Credential portal also carries JSON in strings.

Every component that produces a JSON string MUST encode it as UTF-8 with a
single JSON value. Section 11 sets size limits.

[RFC 8259]: https://www.rfc-editor.org/rfc/rfc8259

## 4. Identity

### 4.1 How callers are identified

The portal identifies clients and providers in the same way as every other
xdg-desktop-portal interface:

- **Sandboxed applications.** For Flatpak and Snap applications, the portal
  reads the app ID from the sandbox metadata, which the application cannot
  change. These IDs are **verified**, except for Flatpak applications that
  have access to the X11 socket (Section 17.6).
- **Unsandboxed applications.** For applications installed without a sandbox,
  for example from a distribution package, the portal derives the app ID from
  the process's systemd unit, or uses the ID the application registered with
  `org.freedesktop.host.portal.Registry`. An unsandboxed application can
  choose either, so these IDs are **unverified**.

Nobody else decides whether an app ID is verified. Only the sandbox can make
it trustworthy.

### 4.2 Callers without an app ID

Programs started from a terminal, such as command-line assistants and MCP
bridges, often have no app ID. The portal MUST reject every Verbs method from
a caller whose app ID is empty, with `org.freedesktop.portal.Error.NotAllowed`.
Such a client MUST register an app ID with
`org.freedesktop.host.portal.Registry.Register` before it uses Verbs.

### 4.3 Showing identity to the user

Every prompt names the client and the provider. The prompt backend MUST show
a short, unobtrusive note when either app ID is unverified, for example
"Unverified app". It SHOULD NOT present this as an error, because most
clients are unsandboxed today.

## 5. Providers and discovery

### 5.1 Desktop file marker

A provider MUST declare that it implements Verbs in its desktop entry, using
the standard `Implements` key:

```ini
[Desktop Entry]
Name=Mail
Exec=example-mail
Implements=org.freedesktop.portal.experimental.VerbsProvider1;
DBusActivatable=true
```

The handler finds providers by scanning desktop entries in the standard
`applications` directories under `$XDG_DATA_HOME` and `$XDG_DATA_DIRS`.

A provider SHOULD be `DBusActivatable`, as the Desktop Entry specification
recommends for applications that implement interfaces. A provider that is not
activatable can only be reached while it is running.

### 5.2 Object path

The provider MUST export the provider interface on the same object path as its
`org.freedesktop.Application` interface: the app ID with every `.` replaced by
`/` and every `-` replaced by `_`, prefixed with `/`. For example,
`org.example.Mail` uses `/org/example/Mail`.

### 5.3 Registration

When it starts, a provider MUST call `RegisterProvider` on the portal.

1. The portal identifies the provider (Section 4) and forwards the
   registration to the handler, with the provider's unique bus name, app ID
   and whether the app ID is verified.
2. The handler MUST reject the registration if no installed desktop entry
   with that app ID has the `Implements` marker (Section 5.1), or if another
   connection that is still on the bus is already registered for the same app
   ID. The first registration wins.
3. If the registration succeeds, `RegisterProvider` returns the handler's
   unique bus name.

From then on:

- the handler MUST call the provider only on its registered connection;
- the portal MUST accept provider methods, such as `CompleteCall`, only from
  a registered provider's connection, and MUST pass the provider's app ID to
  the handler with them;
- the provider MUST accept calls to its interface only from the handler's
  unique name that `RegisterProvider` returned (Section 15.1).

The registration ends when the provider's connection closes. The provider
MUST watch the handler's bus name with `NameOwnerChanged` and register again
if the handler restarts.

### 5.4 Verb lists

After registration, the handler calls the provider's `ListVerbs` method and
caches the result. When its verbs change, the provider calls
`NotifyVerbsChanged` on the portal, and the handler fetches the list again.

The handler SHOULD keep its cache across sessions, keyed by app ID and
locale, so that clients can list the verbs of providers that are not running.
A cached list may be out of date (Section 5.5), so the handler MUST mark
lists that did not come from a running provider as cached. The handler SHOULD
discard a provider's cached list when the provider's desktop entry changes,
and MAY limit how many locales it keeps per provider.

### 5.5 Why verb lists are dynamic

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

The trade-off is that the handler has no verbs for a provider that has never
run, and a cached list may be stale until the provider runs again. When a
client asks to connect to a provider with no cached verbs, the handler starts
it if it is activatable (Section 5.6).

### 5.6 Activation

When the handler needs a provider that is not registered, to forward a call or
to fetch its verbs for a connect prompt:

- If the provider is `DBusActivatable`, the handler MUST start it with the
  bus's `StartServiceByName` method, which does not open a window, and wait
  for it to register (Section 11.2 sets the time limit). The provider SHOULD
  handle calls without opening a window, unless the verb needs one.
- Otherwise, or if the provider does not register in time, the call ends with
  reason `not_running`. The client SHOULD ask the user to open the
  application.

## 6. Verb definitions

### 6.1 Format

A verb definition is a JSON object. Its format is derived from the MCP `Tool`
definition in [MCP revision 2025-11-25][mcp-tools], with the differences listed
in Section 6.3. Verbs defines the format itself, so later MCP revisions do not
change it. The normative schema is
[`schema/verb.schema.json`](schema/verb.schema.json).

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `name` | string | Yes | Identifier, unique within the provider. See Section 6.2. |
| `title` | string | No | Human-readable name, such as "Send email". Localized (Section 16). |
| `description` | string | No | What the verb does and when to use it. Localized (Section 16). |
| `inputSchema` | object | Yes | JSON Schema for the arguments. Its `type` MUST be `"object"`. |
| `outputSchema` | object | No | JSON Schema for `structuredContent` in the result. Its `type` MUST be `"object"`. |
| `annotations` | object | No | Hints about the verb's behaviour: `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`. |
| `confirmation` | string | No | `"none"`, `"prompt"` or `"always"`. Defaults to `"always"`. See Section 8. |

The requirements in this table apply to the provider. Providers SHOULD give
every verb a `title` and a `description`, and every property in `inputSchema`
a `description`. Descriptions are read by clients to decide when and how to
call a verb, and are shown to users in prompts, so providers SHOULD write them
to make sense to both.

`inputSchema` and `outputSchema` use JSON Schema 2020-12 when they have no
`$schema` field. A provider MAY name another dialect with `$schema`. Providers
MUST NOT use `$ref` references to anything outside the schema itself. No
component fetches remote resources while handling a schema, and neither the
portal nor the handler validates arguments against schemas (Section 10.5).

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

### 6.2 Names

Verb names follow MCP's tool name rules. A provider SHOULD use names between
1 and 128 characters long that contain only ASCII letters, digits, underscore
(`_`), hyphen (`-`) and dot (`.`). Names are case-sensitive.

A provider MUST NOT use an empty name, and MUST NOT give two verbs the same
name. The handler MUST drop verbs that break these two rules from the list,
and MUST NOT drop verbs for any other naming reason. Different providers MAY
use the same verb name, because a verb is always addressed together with its
app ID.

### 6.3 Differences from MCP

Compared with the MCP `Tool` definition in revision 2025-11-25:

- `confirmation` is added (Section 8). MCP has no equivalent field.
- `title` and `description` are localized (Section 16).
- `name` uniqueness is scoped to a provider rather than to a server.
- MCP's `icons`, `execution` and `_meta` fields MAY appear. Verbs gives them no
  meaning, and the portal and handler pass them to clients unchanged.
  Long-running calls are handled by Verbs itself (Section 10), not by
  `execution`.

Verbs covers only MCP tools. MCP resources, prompts, sampling and elicitation
have no equivalent.

### 6.4 Annotations

Annotations are hints from the provider. Clients MUST NOT treat them as
guarantees, and they do not change a verb's confirmation level: a provider
MAY give a verb with `readOnlyHint: true` the level `prompt` or `always`.

### 6.5 Referring to objects

Verbs that act on an object, such as an email or a document, refer to it by an
opaque string ID that another verb returned, for example `"msg:4812"`. IDs are
defined by the provider. Clients MUST treat them as opaque.

Prompts show arguments as they are, so the user sees `msg:4812` rather than
the subject of the email. Typed objects with display names would fix this,
and are future work (Section 22).

### 6.6 Results

A verb's result is a JSON object with the same shape as the MCP
`CallToolResult`:

| Field | Type | Description |
| --- | --- | --- |
| `content` | array | Content blocks: `text`, `image`, `audio`, `resource_link` or `resource`, as defined by MCP. |
| `structuredContent` | object | Optional. Machine-readable result. The provider MUST make it validate against `outputSchema` when one is declared. |
| `isError` | boolean | Optional. `true` when the verb ran but failed, for example because a recipient address was rejected. |

Providers report errors in the verb's own work with `isError`. The portal
reports protocol errors, such as an unknown verb or a denied call, as D-Bus
errors or call outcomes (Section 10).

Providers SHOULD return large or binary content, such as files, as a
`resource_link` with a `file://` URI rather than inline. How a sandboxed client
gets access to such a file is future work (Section 22).

## 7. Connect grants

A client MUST hold a connect grant for a provider before it can list or invoke
that provider's verbs. Grants stop programs from using applications the user
never meant them to reach.

### 7.1 Requesting a grant

The client calls `RequestConnection`, with or without an app ID.

- **Without an app ID**, the portal asks the prompt backend to show a
  **chooser** listing the installed providers. The user picks one, and the
  same dialog becomes the connect prompt for it. The client only learns which
  provider the user picked. This works like the FileChooser portal, where a
  sandboxed application only learns about the file the user chose.
- **With an app ID**, the portal shows the connect prompt for that provider
  directly. A client can learn app IDs from `ListApps` (Section 7.5) or from
  the user.

Before showing the prompt, the portal gets the provider's verbs from the
handler, which starts the provider if it has no cached verbs and is
activatable. The connect prompt (Section 9.2) shows what the client will get.

```mermaid
flowchart TD
    start["Client calls RequestConnection"] --> id{"App ID given?"}
    id -- No --> chooser["Chooser: the user picks an app"]
    id -- Yes --> exists{"Already connected, and nothing new to approve?"}
    chooser --> exists
    exists -- Yes --> connected["Connected, no prompt shown"]
    exists -- No --> prompt["Prompt lists the actions the client will get"]
    prompt -- Allow --> store["Portal stores the grant"]
    store --> connected
    prompt -- "Deny, or cannot be shown" --> denied["Not connected"]
```

A connect prompt covers exactly one provider. The portal MUST NOT offer a way
to connect a client to every provider at once.

A client MUST NOT have more than one `RequestConnection` waiting at a time.
The portal MUST reject a second one with `org.freedesktop.portal.Error.Failed`,
and MAY limit how often a client can request connections. The portal does not
remember denials, so a client may ask again later.

Desktop environments MAY require the user to authenticate before a grant is
stored. This specification does not require it.

### 7.2 What a grant covers

A grant covers exactly the verbs the user was shown. For each verb, the portal
stores a snapshot of:

- its confirmation level;
- a **definition hash**: the SHA-256 of the JSON Canonicalization Scheme
  ([RFC 8785]) serialization of an object with the verb's `inputSchema`,
  `outputSchema` and `annotations`, after removing every `title` and
  `description` key at any depth.

Titles and descriptions are left out so that translations and wording changes
do not need a new approval.

[RFC 8785]: https://www.rfc-editor.org/rfc/rfc8785

### 7.3 Changes after a grant

When a provider's verbs change, the portal compares each verb with the
client's snapshot:

- **New verbs, verbs whose definition hash changed, and verbs whose
  confirmation level became less strict** MUST be hidden from the client until
  the user approves them. The client sees them after it calls
  `RequestConnection` again, which shows a prompt listing only the changes.
- **Removed verbs and stricter levels** take effect immediately.

For example, if `read_message` gains a `forward_to` argument, it disappears
from the client's list until the user approves the new version.

### 7.4 Storing and revoking grants

The portal stores grants in the xdg-desktop-portal permission store, in the
table `verbs`:

- **Entry ID**: the provider's app ID.
- **Permissions**: for each client app ID with a grant, the single permission
  `yes`.
- **Data**: an `a{sv}` dictionary keyed by client app ID. Each value is an
  `a{s(ss)}` dictionary from verb name to (confirmation level, definition
  hash).

The user MUST be able to revoke grants. Revoking means removing the client's
permission from the entry. Desktop environments need to add a settings page
for this table, as existing settings pages only show the tables they know.

- A client MAY drop its own grant by calling `Disconnect`.
- The portal MUST watch the permission store's `Changed` signal, so that a
  grant revoked anywhere takes effect at once and the portal emits
  `ConnectionChanged` to the affected client.

### 7.5 Listing providers

`ListApps` returns, for each provider, its name, whether the client is
connected, and whether the provider's app ID is verified.

- For **sandboxed clients**, `ListApps` MUST return only the providers the
  client is connected to. Sandboxed clients use the chooser (Section 7.1) to
  connect to new ones.
- For **unsandboxed clients**, `ListApps` returns every installed provider,
  because those clients can read desktop entries anyway.

`ListApps` MUST NOT tell a client whether a provider is running unless the
client is connected to it. `ListVerbs` and `Invoke` MUST fail with
`org.freedesktop.portal.Error.NotAllowed` for providers the client is not
connected to.

## 8. Confirmation

Every verb has a confirmation level that says who must approve each call.
Providers MUST classify their verbs by the rules in Section 8.2.

### 8.1 Levels

| Level | Who confirms | Meaning |
| --- | --- | --- |
| `none` | Nobody | The client may call the verb without asking. |
| `prompt` | The client | The client SHOULD ask the user before each call. The client MAY let the user remember the choice. |
| `always` | The desktop | The portal MUST get the user's approval through a prompt before every call. Nobody can remember the choice. |

When `confirmation` is absent, the level is `always`, so a provider that
forgets the field gets the strictest behaviour.

The portal cannot check how a client handles `prompt` verbs. For these, the
connect prompt presents the client's promise to ask as the client's claim,
not as something the desktop guarantees (Section 9.2). `always` exists for the
cases where that promise is not enough: a client running unattended, or one
that has been manipulated by prompt injection (Section 17.3).

### 8.2 Classification rules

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

### 8.3 Examples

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

## 9. Prompts

### 9.1 Prompt backend

The portal shows three kinds of dialog through the prompt backend
(Section 14): the chooser, connect prompts and call prompts. The prompt
backend MUST:

- render every text field supplied by a provider or client as plain text,
  never as markup;
- show the provider's text, the client's text and the arguments as visibly
  separate parts, so that one cannot pass for another;
- let the user scroll through long content rather than cutting it off;
- draw call prompts for `always` verbs as system-modal dialogs owned by the
  desktop shell or compositor, not attached to the client's window;
- show call prompts even when the client is not the focused application. It
  MAY first show a notification that opens the prompt.

### 9.2 Connect prompt

The connect prompt names the client and the provider and lists the verbs the
client will get, grouped by level, together with the client's reason. It
SHOULD read like this example, translated into the user's language:

```text
Allow Claude to use Mail?

Claude can do these without asking you:
  Search messages, Read a message
Claude says it will ask you before:
  Archive a message, Move to trash, Create a draft
Mail will ask you each time before Claude can:
  Send email, Empty trash

Reason given by Claude: "To help you sort and answer your email."
```

The first group SHOULD say plainly that these verbs run without any
confirmation, because their results may leave the device (Section 18).

### 9.3 Call prompt

For an `always` verb, the call prompt shows, as separate parts:

1. the client, the provider and the verb's `title` (or `name`), for example
   "Allow Claude to send an email with Mail?";
2. the verb's `description`, from the provider;
3. the arguments, as a list of names and values;
4. the client's `reason`, if it gave one, labelled as the client's claim, for
   example `Reason given by Claude: "You asked me to reply to Sam."`.

The prompt offers exactly two outcomes, allow and deny, and no way to remember
the choice. The provider is not contacted until the user allows the call.

### 9.4 Fallback: the Access dialog

A desktop environment that does not implement the Verbs prompt backend can
show connect and call prompts through the existing
`org.freedesktop.impl.portal.Access` interface. The Access dialog has a single
text body, so the portal MUST first make the text safe:

- remove control characters and Unicode bidirectional formatting characters;
- replace newlines inside any value with spaces;
- escape `<`, `>` and `&`, because some backends interpret markup;
- cut the `reason` to 256 characters, each argument value to 100 characters,
  and the argument list to 10 entries, marking anything that was cut;
- list at most 10 verbs per group in a connect prompt, followed by "and N
  more".

With the Access fallback:

- there is no chooser, so `RequestConnection` without an app ID ends with
  reason `prompt_unavailable`;
- the desktop may refuse to show a dialog, for example GNOME Shell only shows
  one for the focused application. The call then ends with reason
  `prompt_unavailable`.

### 9.5 When a prompt cannot be shown

If the prompt backend cannot show a prompt, or the user denies it, the call
or connection fails closed: nothing is granted, and the provider never sees
the call.

The portal MUST NOT show a connect prompt or a call prompt to a client that
holds an active RemoteDesktop or InputCapture portal session, because that
client could operate the prompt itself. The request ends with reason
`prompt_unavailable`.

The portal MUST show at most one call prompt per client at a time, and MUST
queue further `always` calls from that client until the current prompt is
answered. Section 11 limits the queue.

## 10. Calls

### 10.1 Invoking a verb

Calls follow the `Request` pattern of xdg-desktop-portal.

1. The client calls `Invoke`, and the portal returns at once with a request
   handle: an object path implementing `org.freedesktop.portal.Request`.
2. While the call runs, the portal MAY emit `Progress` signals that name the
   handle.
3. When the call ends, the portal emits one `Response` signal on the handle,
   and the handle object is removed.

The handle's object path is
`/org/freedesktop/portal/desktop/request/SENDER/TOKEN`, as for every portal
request: `SENDER` is the caller's unique bus name with the initial `:` removed
and every `.` replaced by `_`, and `TOKEN` is the `handle_token` option. The
client can subscribe to `Response` on the handle, and to `Progress` on the
portal, before calling `Invoke`, so it cannot miss them.

The portal MUST send `Response` and `Progress` only to the client that made
the call, never broadcast, because they carry call results.

### 10.2 Call context

When the handler forwards a call, it gives the provider:

- `call_id` (s): an identifier chosen by the handler. The handler MUST make it
  unpredictable and MUST NOT reuse it while it runs.
- `caller_app_id` (s): the client's app ID.
- `caller_verified` (b): whether that app ID is verified (Section 4.1).
- `confirmed` (b): `true` if the user allowed an `always` prompt for this
  call.
- `locale` (s): the client's locale (Section 16).
- `activation_token` (s): only if the client passed one. A token the provider
  can use to show or raise a window, if the verb needs one.

`caller_app_id`, `caller_verified` and `confirmed` are for logging and display
only. They are not a security mechanism.

### 10.3 Outcomes

The `Response` signal carries a response code and a results dictionary, as
for every portal request:

| Code | Meaning | `reason` |
| --- | --- | --- |
| 0 | The verb ran. `result` holds its result, which may still have `isError: true`. | none |
| 1 | The user denied the call. | none |
| 2 | The call ended any other way. | `failed`, `not_running` or `prompt_unavailable` |

Results dictionary:

- `result` (s): the JSON result, for code 0.
- `reason` (s): for code 2, one of the reasons above.
- `error_message` (s): optional. A human-readable explanation.

### 10.4 Lifecycle

- **Cancelling.** A client cancels a call by calling `Close` on the request
  handle. As for every portal request, no `Response` is sent after `Close`.
  If the call is waiting for a prompt, the portal closes the prompt. If the
  provider is running the call, the handler asks it to stop with `Cancel`.
  The provider MAY finish the call anyway, for example if stopping would
  leave data inconsistent. The handler discards the result either way.
- **The client goes away.** If the client's connection to the bus closes, the
  portal closes any prompt waiting for that client's calls. Calls that the
  provider is already running continue to the end, and the handler discards
  their results. The handler does not cancel them, because the user may have
  approved them.
- **The provider goes away.** If the provider's connection closes while it is
  running a call, the call ends with reason `failed`.
- **Ownership.** The portal passes the calling provider's app ID with every
  `ReportProgress` and `CompleteCall`. The handler MUST accept them only for
  calls it forwarded to that provider, and MUST ignore any `call_id` that does
  not belong to it. A `status` other
  than 0 or 2 in `CompleteCall` counts as 2 with reason `failed`.

### 10.5 Validation

Neither the portal nor the handler validates call arguments against
`inputSchema`. The portal and handler MUST check that arguments are a
well-formed JSON object within the limits in Section 11, and MUST fail other
calls with `org.freedesktop.portal.Error.InvalidArgument`. Providers MUST
validate arguments against their own schemas before acting on them.

This keeps schema processing, and the risk of malicious schemas, out of the
trusted components.

## 11. Limits and timeouts

### 11.1 Limits

The portal and handler MUST enforce these limits, and MUST reject anything
larger with `org.freedesktop.portal.Error.InvalidArgument`:

| Item | Limit |
| --- | --- |
| Call arguments | 1 MiB of JSON |
| Call result | 1 MiB of JSON |
| A provider's verb list | 4 MiB of JSON |
| `reason` | 256 characters |
| Queued `always` calls per client | 8 |

### 11.2 Timeouts

These timeouts protect the desktop. Calls that legitimately take a long time,
such as exporting a video, are not limited.

- **Activation.** The handler MUST wait at most 10 seconds for a provider it
  started to register, and then end the call with reason `not_running`.
- **Progress.** Providers SHOULD call `ReportProgress` at least once a minute
  during long calls. The handler MAY end a call with reason `failed` after 10
  minutes without progress or completion.
- **Prompts.** Prompts do not time out. The client can cancel with `Close`.

## 12. Portal interface

The portal interface is `org.freedesktop.portal.experimental.Verbs1`, on the
bus name `org.freedesktop.portal.Desktop` at `/org/freedesktop/portal/desktop`.
The full introspection data, with the errors each method can return, is in
[`dbus/org.freedesktop.portal.experimental.Verbs1.xml`](dbus/org.freedesktop.portal.experimental.Verbs1.xml).

The interface has methods for clients and methods for providers. Every method
that takes `parent_window` uses the xdg-desktop-portal window identifier
convention. The portal uses `parent_window` to place the chooser and the
Access fallback. Call prompts from the Verbs prompt backend are not attached
to it (Section 9.1).

The portal uses only the standard `org.freedesktop.portal.Error` errors.
Outcomes that are not errors are reported as `reason` values (Section 10.3).

### 12.1 Client methods

#### `ListApps(a{sv} options) → (a(sa{sv}) apps)`

Lists providers (Section 7.5). Each entry is an app ID and a dictionary with:

- `name` (s): the localized name from the desktop entry;
- `connected` (b): whether the caller holds a grant;
- `verified` (b): whether the provider's app ID is verified;
- `running` (b): whether the provider is registered. Present only when
  `connected` is true.

#### `RequestConnection(s parent_window, s app_id, a{sv} options) → (o handle)`

Asks the user to connect the caller to a provider (Section 7.1). `app_id` is
empty to show the chooser. Returns a request handle. Its `Response` reports 0
if the user allowed it, with `app_id` (s) in the results, 1 if the user denied
it, and 2 with a `reason` otherwise. If the caller already holds a grant and
there is nothing new to approve, the response is 0 and no prompt is shown.
Options:

- `handle_token` (s): see Section 10.1.
- `reason` (s): why the client wants to connect, shown in the prompt.

#### `Disconnect(s app_id) → ()`

Removes the caller's grant for a provider. Does nothing if there is none.

#### `ListVerbs(s app_id, a{sv} options) → (s verbs, a{sv} info)`

Returns the verbs the caller is allowed to see (Section 7.3) as a JSON array of
verb definitions. `info` contains:

- `etag` (s): an opaque value that changes whenever the caller's list
  changes. It reflects only the verbs the caller can see.
- `cached` (b): `true` if the list came from the cache rather than from the
  running provider (Section 5.4).

Options:

- `locale` (s): see Section 16.

#### `Invoke(s parent_window, s app_id, s verb, s arguments, a{sv} options) → (o handle)`

Invokes a verb. `arguments` is a JSON object. Returns a request handle
(Section 10.1). Options:

- `handle_token` (s): see Section 10.1.
- `reason` (s): why the client is making this call, shown in call prompts.
- `locale` (s): see Section 16.
- `activation_token` (s): passed to the provider (Section 10.2).

### 12.2 Provider methods

The portal MUST reject these methods, except `RegisterProvider`, with
`org.freedesktop.portal.Error.NotAllowed` unless they come from a registered
provider's connection.

#### `RegisterProvider(a{sv} options) → (s handler)`

Registers the caller as a provider (Section 5.3). Returns the handler's unique
bus name, the only name the provider accepts calls from.

#### `NotifyVerbsChanged() → ()`

Tells the portal that the provider's verb list changed.

#### `ReportProgress(s call_id, d progress, d total, s message) → ()`

Reports progress for a call. `total` is 0 when unknown. `message` MAY be
empty.

#### `CompleteCall(s call_id, u status, s result, a{sv} details) → ()`

Reports that a call ended. `status` is 0 if the verb ran, with `result`
holding its JSON result, or 2 otherwise, with `details` holding `reason`
(`failed`) and optionally `error_message`. The provider MUST call
`CompleteCall` exactly once for every call it accepted, including cancelled
ones.

### 12.3 Signals

All signals are sent only to the client concerned, never broadcast.

#### `Progress(o handle, d progress, d total, s message)`

Progress for one of the client's calls.

#### `VerbsChanged(s app_id, s etag)`

The verbs the client can see for a provider changed.

#### `ConnectionChanged(s app_id, b connected)`

The client's grant for a provider was created or revoked.

### 12.4 Properties

#### `version` (u, read-only)

The version of the interface. This document describes version 1. The
interface version is independent of the document version.

## 13. Handler interface

The handler owns the bus name
`org.freedesktop.handler.portal.experimental.Verbs` and exports
`org.freedesktop.handler.portal.experimental.Verbs1` at
`/org/freedesktop/handler/portal/Verbs`. The full introspection data is in
[`dbus/org.freedesktop.handler.portal.experimental.Verbs1.xml`](dbus/org.freedesktop.handler.portal.experimental.Verbs1.xml).

The handler MUST reject every call that does not come from the owner of
`org.freedesktop.portal.Desktop`. The handler is not sandboxed, so it can look
up that owner.

The handler interface is internal to Verbs: clients and providers never call
it. Its methods mirror the portal's, with the caller's identity added by the
portal:

- `RegisterProvider(s sender, s app_id, b verified, a{sv} options) → (s handler)`
- `ListProviders(a{sv} options) → (a(sa{sv}) providers)`
- `ListVerbs(s app_id, a{sv} options) → (s verbs, a{sv} info)`
- `Invoke(s call_id, s app_id, s verb, s arguments, a{sv} context) → ()`
- `Cancel(s call_id) → ()`
- `NotifyVerbsChanged(s app_id) → ()`
- `ReportProgress(s app_id, s call_id, d progress, d total, s message) → ()`
- `CompleteCall(s app_id, s call_id, u status, s result, a{sv} details) → ()`

It emits `CallProgress`, `CallCompleted` and `VerbsChanged` signals, sent only
to the portal.

## 14. Prompt backend interface

The prompt backend exports `org.freedesktop.impl.portal.experimental.Verbs`,
following the usual portal backend conventions. The full introspection data is
in
[`dbus/org.freedesktop.impl.portal.experimental.Verbs.xml`](dbus/org.freedesktop.impl.portal.experimental.Verbs.xml).

Every method takes a request handle, which the portal uses to close the dialog
early, and returns a response code (0 allowed, 1 denied, 2 other) and a
results dictionary.

#### `ChooseProvider(o handle, s app_id, s parent_window, a(sa{sv}) providers, a{sv} options) → (u response, a{sv} results)`

Shows the chooser. `app_id` is the client. Each provider entry is an app ID
and a dictionary with `name` (s), `verified` (b) and `verbs` (s), a JSON array
of the provider's verbs. The backend MAY show the connect prompt for the
chosen provider in the same dialog. Results: `app_id` (s), the chosen
provider.

#### `ConfirmConnection(o handle, s app_id, s parent_window, s provider_app_id, a{sv} details, a{sv} options) → (u response, a{sv} results)`

Shows a connect prompt (Section 9.2). `details` contains:

- `client_name` (s), `client_verified` (b);
- `provider_name` (s), `provider_verified` (b);
- `verbs` (a(sss)): each verb's level, title and description, in the groups of
  Section 9.2;
- `changes_only` (b): `true` when the prompt lists only changes since the last
  grant (Section 7.3);
- `reason` (s): the client's reason, if any.

#### `ConfirmCall(o handle, s app_id, s provider_app_id, a{sv} details, a{sv} options) → (u response, a{sv} results)`

Shows a call prompt (Section 9.3). It takes no `parent_window`, because call
prompts are system-modal. `details` contains:

- `client_name` (s), `client_verified` (b);
- `provider_name` (s), `provider_verified` (b);
- `title` (s) and `description` (s) of the verb;
- `arguments` (a(ss)): each argument's name and its value as JSON text;
- `reason` (s): the client's reason, if any.

## 15. Provider interface

A provider exports `org.freedesktop.portal.experimental.VerbsProvider1` on its
application object path (Section 5.2). The full introspection data is in
[`dbus/org.freedesktop.portal.experimental.VerbsProvider1.xml`](dbus/org.freedesktop.portal.experimental.VerbsProvider1.xml).

### 15.1 Caller check

The provider MUST reject every method call on this interface, including
property reads, unless it comes from the handler's unique name that
`RegisterProvider` returned, replying with
`org.freedesktop.portal.Error.NotAllowed`.

This check does not use well-known names, so it works inside the Flatpak
sandbox, where the D-Bus proxy hides names the application has no permission
to see. The proxy does let incoming method calls through, which is why the
provider must check the caller itself.

### 15.2 Methods

#### `ListVerbs(a{sv} options) → (s verbs)`

Returns the provider's verb definitions as a JSON array. Options:

- `locale` (s): see Section 16.

#### `Invoke(s call_id, s verb, s arguments, a{sv} context) → ()`

Starts a call. `context` carries the fields in Section 10.2. The method returns
once the call has started. The provider reports progress with
`ReportProgress` and the outcome with `CompleteCall` on the portal.

#### `Cancel(s call_id) → ()`

Asks the provider to stop a call (Section 10.4).

### 15.3 Properties

#### `version` (u, read-only)

The version of the provider interface. This document describes version 1.

## 16. Localization

Clients pass their locale as a BCP 47 language tag, such as `de-DE`, in the
`locale` option of `ListVerbs` and `Invoke`. If a client gives none, the
portal uses the session's locale. The portal and handler pass the locale on
to the provider.

Providers SHOULD return `title` and `description`, and the property
descriptions in `inputSchema` and `outputSchema`, in the requested language
when they have a translation, and in English otherwise. Verb names, argument
names and argument values are not localized.

The handler caches verb lists separately for each locale.

## 17. Security considerations

### 17.1 Threat model

Verbs follows the xdg-desktop-portal security model: the user's desktop
session is trusted, and sandboxed applications are not.

For **sandboxed clients with a verified app ID**, Verbs enforces:

- a client cannot reach a provider without a connect grant;
- a client cannot run an `always` verb without the user's approval, and
  cannot answer the prompt itself.

For **unsandboxed clients**, connect grants and prompts still guard against
mistakes and against clients manipulated by the content they read
(Section 17.3), but they are not a security boundary. An unsandboxed program
can choose its app ID, inject input into prompts, read other processes'
memory or edit the permission store.

Verbs does not protect against a provider that misclassifies its own verbs.

### 17.2 Provider identity

An unsandboxed program can register under another application's app ID while
the real application is not running, and then receive calls meant for it. The
first registration wins (Section 5.3), and the handler starts activatable
providers itself, which limits this. Clients and prompts show whether a
provider's app ID is verified (Sections 7.5 and 9).

### 17.3 Prompt injection

A client that reads untrusted content, such as an email containing
instructions, may be manipulated into calling verbs the user did not ask for.
Connect grants limit which providers are reachable, and `always` verbs still
need the user's approval. In a call prompt, the arguments show exactly what
will happen, and the client's reason is labelled as the client's claim,
because a manipulated client can write a convincing but false reason. Calls to
`none` and `prompt` verbs depend on the client's own safeguards, which is why
the classification rules in Section 8.2 put every action that reaches other
people in `always`.

### 17.4 Trusted path

A prompt is only useful if the client that asked for it cannot answer it:

- Sandboxed applications cannot inject input on current Wayland desktops,
  unless they hold a RemoteDesktop or InputCapture session. The portal does
  not show prompts to clients with such a session (Section 9.5).
- Call prompts are system-modal and owned by the desktop (Section 9.1), so the
  client cannot draw over them.
- Unsandboxed programs can inject keyboard and pointer input into any window
  on current desktops, including prompts.

### 17.5 Inherited identity

Every process a client starts inherits its sandbox or systemd unit, and so
its identity, including MCP bridges and commands the client runs for the user.
All of them share the client's grants. Users should connect only clients
whose child processes they trust.

### 17.6 X11

On X11, any client can read input and inject events into other windows.
Flatpak applications with access to the X11 socket can do the same on a
Wayland session. The portal MUST treat such applications as unverified, and no
guarantee in this specification holds for them or on X11 sessions.

### 17.7 Denial of service

Each client can have only one connection request and a limited number of
call prompts waiting (Sections 7.1 and 11.1), so a client cannot flood the
user with dialogs. The size limits in Section 11.1 protect the portal and
handler from very large payloads.

## 18. Privacy considerations

- **Data leaving the device.** Many clients, including most AI assistants,
  send what they read to remote services. After a single connect grant, a
  client can call `none` verbs, such as reading every email, with no further
  prompt. The connect prompt therefore lists these verbs first and says
  plainly that they run without asking (Section 9.2).
- **Installed applications.** Sandboxed clients cannot list providers they are
  not connected to. They connect through the chooser and learn only which
  provider the user picked (Section 7.5).
- **Arguments before approval.** The provider never sees a call's arguments
  before the user allows the call.
- **Logging.** The portal and handler MUST NOT log call arguments or results
  by default. They MAY keep a record of which client called which verb and
  when, which the user can view, and SHOULD let the user clear it.
- **Signals.** Call results and progress are sent only to the client that made
  the call (Section 10.1).

## 19. Accessibility considerations

- Prompts are drawn by the desktop, so they work with the screen readers,
  keyboard navigation and assistive input the desktop already supports.
- Refusing prompts to clients with RemoteDesktop or InputCapture sessions
  (Section 9.5) only affects the requesting client. The prompt backend MUST NOT
  block assistive technologies, such as on-screen keyboards, switch access or
  voice control, that the user relies on to operate the desktop.
- Providers SHOULD give every verb a `title`, because prompts show it to the
  user.

## 20. Conformance

- The **portal** conforms if it implements Section 12 and enforces Sections
  4.2, 7, 9.4, 9.5, 10.1, 10.4, 10.5 and 11.
- The **handler** conforms if it implements Section 13 and enforces Sections
  5.3, 5.4, 5.6, 6.2, 10.2 and 11.
- A **prompt backend** conforms if it implements Section 14 and meets
  Section 9.1.
- A **provider** conforms if it registers as in Section 5.3, implements
  Section 15, validates its arguments (Section 10.5) and classifies its verbs
  as in Section 8.2.
- A **client** conforms if it uses only the portal interface and asks the user
  before calling `prompt` verbs (Section 8.1).

A conformance test suite is future work (Section 22).

## 21. Versioning

- Interface names carry a major version, as the xdg-desktop-portal
  experimental convention requires. A breaking change introduces new
  interfaces, such as `Verbs2`, which can be served alongside the old ones
  during a transition.
- Additive changes, such as new methods, options or results keys, increase the
  `version` property. Every component MUST ignore options, results keys and
  dictionary keys it does not recognise.
- This document is version 0.1 (draft). When the interfaces are promoted from
  experimental, they are renamed without `experimental`, as the portal
  convention requires, and the document becomes 1.0.

## 22. Future work

These topics are deliberately left out of version 0.1:

- **Current context.** Letting a provider tell the portal what the user is
  looking at, such as the open document or selected email, so a client can
  resolve "this". Until then, providers can expose a read-only verb such as
  `get_current_view`.
- **Typed entities.** Typed objects with display names, icons and lookup
  queries, instead of opaque string IDs. These would also let prompts show
  "Invoice March" instead of `msg:4812`.
- **Standard verb domains.** Shared verb names and schemas per domain, such as
  `mail.send`, so a client can use any mail application the same way.
- **Remembered denials.** A "don't ask again" option, together with a way for
  the user to undo it.
- **System policy for `none` and `prompt` verbs.** A desktop-wide, per-verb
  allow or ask policy that all clients follow.
- **Settings pages.** Guidance for desktop settings pages that list and revoke
  Verbs grants.
- **Files.** Passing files between clients and providers with file
  descriptors or the document portal.
- **Toolkit integration.** Letting GTK, Qt and Electron applications expose
  verbs through their existing action APIs.
- **Conformance tests and implementations** in xdg-desktop-portal, a handler
  and desktop prompt backends.
- **Headless use.** Using Verbs outside a graphical session.

## Appendix A. MCP mapping

This appendix is informative. It describes how an MCP bridge, which is an MCP
server that acts as a Verbs client, can expose verbs to MCP clients that
implement [MCP revision 2025-11-25][mcp-tools].

### A.1 Identity

An MCP client usually starts the bridge as a child process, so the bridge
inherits the client's identity (Section 17.5). Grants therefore belong to the
MCP client, such as Claude Desktop, and not to the bridge. A bridge started
from a terminal has no app ID and has to register one first (Section 4.2).

### A.2 Tools

The bridge exposes two management tools: one that lists connected providers,
backed by `ListApps`, and one that connects to a provider, backed by
`RequestConnection`, with or without an app ID.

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
| `notifications/cancelled` | `Close` on the request handle. |
| Response code 0 | Return `result` as the `CallToolResult`. |
| Response code 1 | Return a `CallToolResult` with `isError: true`, saying the user denied the call. |
| Response code 2 | Return a `CallToolResult` with `isError: true` and the `reason` and `error_message`. |

### A.4 Confirmation

For `prompt` verbs, the MCP client is responsible for asking the user. Clients
that understand `_meta["org.freedesktop.verbs/confirmation"]` should ask before
every `prompt` verb. Other clients fall back on their usual tool approval
settings. `always` verbs need no handling in the MCP client, because the
portal shows the prompt.
