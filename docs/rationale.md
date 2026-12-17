---
title: Rationale
---

# Verbs rationale

This document explains why [Verbs](/) is designed the way it is.

## Why

Other platforms let applications describe what they can do, so assistants and
system features can act on the user's behalf: App Intents on macOS and iOS,
AppFunctions on Android and App Actions on Windows. The Linux desktop has no
equivalent.

AI assistants such as Claude and ChatGPT reach most applications through cloud
MCP servers that require their own sign-in. Verbs is local-first. An installed,
signed-in application exposes its actions directly, and the client acts through
that existing session. The same actions are useful to launchers, voice control
and scripts, so nothing in the design is specific to AI.

## Why existing mechanisms are not enough

- **`org.freedesktop.Application` and desktop entry `Actions`.**
  `ActivateAction` takes untyped parameters and returns nothing. Desktop entry
  actions take no caller-supplied arguments; they run a fixed `Exec=` command
  or call `ActivateAction` with an empty parameter list. Neither has
  descriptions, schemas, results or consent. Adding those would change an
  interface many applications already implement.
- **GApplication actions.** The `org.gtk.Actions` interface allows at most one
  parameter described only by a GVariant type signature, with no field names,
  schema, description or result. Flatpak blocks sandboxed callers unless they
  have access to the whole application.
- **KRunner runners and GNOME Shell search providers.** Both return search
  results, not structured actions.
- **MPRIS.** MPRIS defines a fixed set of media operations.
- **AT-SPI.** AT-SPI drives the user interface rather than actions, so it
  breaks when the interface changes. It exposes everything on screen and has no
  consent model.
- **A local MCP server shipped with each application.** The user has to
  configure every client for every application. A separate server does not
  share the running application's state, and nothing on the desktop asks the
  user before a high-risk action.

## Why not an xdg-desktop-portal

An earlier draft was an experimental xdg-desktop-portal interface. Over several
years, portal maintainers rejected the closest precedent, a NativeMessaging
portal that let browsers call other applications. Their reasoning applies to
Verbs too. Portals mediate system resources, not calls between applications. A
portal prompt can only say "application X wants to talk to application Y",
while only Y knows what access it grants. Most desktop applications also do not
expect hostile callers. Upstream moved NativeMessaging into a separate service
outside xdg-desktop-portal.

Maintainers prefer application-to-application interfaces to follow recent
freedesktop.org intents. An application exports a D-Bus interface on its
`org.freedesktop.Application` path and lists it with `Implements=`. A
sandboxed application cannot inspect `/proc` to check its callers itself, so
that approach requires bus-level identity such as the dbus `Containers1`
proposal, open since 2017.

Verbs follows that design for providers and adds a broker that can identify
callers today. Because Verbs needs no upstream approval, developers can build,
test and change it independently, just as MPRIS evolved before desktops adopted
it.

## Why a broker

- **One place to find applications.** Clients ask the broker for installed
  providers instead of configuring each client for each application.
- **One permission for sandboxed clients.** A Flatpak client needs only
  `--talk-name=nz.blair.Verbs` instead of a separate permission for every
  application it calls. Flathub reviewers can audit that single permission.
- **Centralised identity and consent.** The broker manages caller identity,
  connections and revocation so each client and provider does not invent its
  own.
- **Shared system prompts.** Every client gets prompts without writing its own
  user interface, and no client can draw or fake them.
- **Real enforcement for sandboxed clients.** For unsandboxed clients, the
  broker provides one consistent consent model, though it cannot stop a
  malicious program.

Without a broker, each provider would have to identify callers, store
permissions and draw prompts itself. A sandboxed client would also need a
separate permission for every application it calls.

## Why there is no trust label

An earlier draft labelled app IDs as verified or unverified, counting a Flatpak
as verified only if none of its permissions let it escape the sandbox. Keeping
that permission list accurate was hard. It marked most Flathub applications
unverified, and users would have learnt to ignore the label.

Verbs follows xdg-desktop-portal instead. A sandboxed application's app ID
comes from its sandbox, so the application cannot fake it. An unsandboxed
application gets its app ID from its systemd unit or `SetName`, so the
application can choose any name. Portal dialogs show no trust label and do not
judge a Flatpak's permissions, because Flathub review and the user's decision
to install cover that. Unsandboxed programs running as the user can do anything
the user can, so no desktop component treats them as a security boundary.

One rule remains. An unsandboxed program cannot use the app ID of an installed
Flatpak, no matter how the broker derived that ID, so a script cannot appear as
a sandboxed client or provider in a prompt. Any program can create a systemd
scope named like a Flatpak scope, so this rule applies to every route.
Connections also record whether the client was sandboxed. A connection approved
for a command-line program therefore never applies to a Flatpak installed later
with the same app ID.

Verbs departs from the portal in one place. `SetName` needs no desktop file.
The portal's Registry requires one, yet the desktop already trusts unsandboxed
callers, and that requirement makes scripts harder to write.

Like the portal, the broker falls back to the caller's PID when the bus gives
no `ProcessFD`. The kernel can reuse a PID while the broker reads it.
Exploiting that race requires a caller that exits while keeping its D-Bus
connection open, and gives it no capability an unsandboxed process does not
already have. Current buses provide `ProcessFD`, which avoids PID reuse.

## Why only Flatpak

A broker that does not recognise a sandbox treats its applications as
unsandboxed and lets them pick any app ID with `SetName`. Snap app IDs such as
`snap.firefox` also do not match desktop file IDs. Version 0.1 therefore
supports only Flatpak. It gives callers in any other recognised sandbox an
empty app ID, blocking them rather than accepting the wrong identity.

## Why remote desktop is out of scope

The user grants remote desktop and input-sharing sessions to control the
computer, including dialogs. The broker cannot see which application holds a
session, so it cannot exclude that application's input. Protecting prompts
against remote input requires compositor support and is future work.

## Why clients choose request IDs

By default, the bus never times out a waiting call, but GDBus, libdbus and many
bindings time out after 25 seconds by default. A call waiting for the user often
takes longer. Instead, the method replies at once and the broker sends the
result later as a signal to that client alone. That pattern works with every
library's defaults and passes the Flatpak D-Bus proxy without extra permissions.

Most libraries, including GDBus and zbus, drop signals that have no subscriber.
They also do not promise to deliver a method reply before a signal sent right
after it. If the broker chose the ID, a fast result could arrive before the
client knew which ID to watch for. When the client chooses the ID and
subscribes in advance, as xdg-desktop-portal does with `handle_token`, there is
no race. Because the broker scopes IDs to one D-Bus connection, a client can
cancel only its own requests.

Between the broker and a provider, the broker is the caller and waits without
a timeout, so providers implement `Invoke` as an ordinary method.

## Why action lists are dynamic

App Intents, AppFunctions and Windows App Actions declare action schemas in
static build or package metadata, even where apps can toggle declared actions at
runtime. Verbs lists and replaces action definitions at runtime, because the
right set often depends on state only the application knows and Linux has no
single build-time metadata extractor across toolkits:

- **Feature flags.** Not every user has every feature.
- **Account and subscription.** A personal and an enterprise account may offer
  different actions.
- **Context size.** Assistants use context window space for every action
  listed.

The trade-off is that clients can list actions and call only running providers.
Starting providers on demand is future work.

## Why JSON in D-Bus strings

D-Bus types cannot express descriptions, enumerations, optional fields or
unions, all of which a client needs to call an action correctly. JSON Schema
can, and MCP already uses it.

## Why `always` is the default

A provider that omits `confirmation` gets the strictest behaviour, so a
converted MCP server defaults to prompting the user.

## Why `prompt` is only a recommendation

The broker cannot see whether a client asks the user, so `prompt` is the
provider's recommendation and the connection prompt presents it that way.
`always` exists for the actions where a recommendation is not enough.

## Why connections store levels and not schemas

A connection records each approved action's name and level. Hashing the full
definition would catch changed arguments. The user already trusts the provider,
however, and a provider can change what an action does without changing its
schema. The extra complexity would not add a real guarantee.

## Why sandboxed clients cannot see what is running

Clients often show connectable applications in their own interface, so every
client can list installed providers. Knowing which providers are running is
more sensitive. That list changes through the day and reveals what the user is
doing, such as joining a meeting. Flatpak hides other processes from sandboxed
applications, and Verbs does the same for providers a sandboxed client is not
connected to. `RequestConnection` shows a window even when the named
application is not running, so a sandboxed client cannot probe running status
that way either. The xdg-desktop-portal OpenURI interface makes a similar
trade-off. Its `SchemeSupported` method tells sandboxed applications whether a
handler for a URI scheme is installed, but not which one or whether it is
running.

## Relationship to MCP

The action format comes from the MCP tool definition at revision 2025-11-25.
Because Verbs defines the format directly, later MCP revisions do not change
it. An MCP server can act as a Verbs client and expose connected providers'
actions as MCP tools. A bridge started by a Flatpak MCP client, or by an MCP
client launched in a desktop-matched systemd user scope or service, shares that
client's identity and connections. If the MCP client named itself with
`SetName`, the bridge does not inherit that name and must call `SetName` itself.
