# Verbs: rationale

This document explains why [Verbs](verbs.md) is designed the way it is. It is
not normative.

## Why

Other platforms let applications describe what they can do, so assistants and
system features can act on the user's behalf: App Intents on macOS and iOS,
AppFunctions on Android and App Actions on Windows. The Linux desktop has no
equivalent.

AI assistants such as Claude or ChatGPT mostly reach applications through MCP
servers, which are usually cloud services with their own sign-in. Verbs is
local-first: an application that is installed and signed in exposes its
actions directly, and the client acts through the application's existing
session. The same actions are useful to launchers, voice control and scripts,
so nothing in the design is specific to AI.

## Why existing mechanisms are not enough

- **`org.freedesktop.Application` and desktop entry `Actions`.**
  `ActivateAction` takes untyped parameters and returns nothing. Desktop entry
  actions only launch the application. Neither has descriptions, schemas,
  results or consent, and adding them would change the meaning of an
  interface many applications already implement.
- **GApplication actions (`org.gtk.Actions`).** At most one untyped
  parameter, no description and no result. Flatpak blocks sandboxed callers
  unless they get access to the whole application.
- **KRunner runners and GNOME Shell search providers.** Built for search
  results, not structured actions.
- **MPRIS.** A fixed set of media operations.
- **AT-SPI.** Drives the user interface rather than actions, breaks when the
  interface changes, exposes everything on screen, and has no consent model.
- **A local MCP server shipped with each application.** Every client has to be
  configured for every application, the server does not share the running
  application's state, and nothing on the desktop asks the user before a
  high-risk action.

## Why not an xdg-desktop-portal

An earlier draft was an experimental xdg-desktop-portal interface. Portal
maintainers have rejected the closest precedent, a NativeMessaging portal
that let browsers call other applications, over several years. Their
reasoning applies to Verbs too: portals mediate system resources, not calls
between applications; a portal's prompt can only say "application X wants to
talk to application Y", while only Y knows what is being granted; and the
called application was not written for hostile callers. Upstream moved
NativeMessaging into a separate service outside xdg-desktop-portal.

Maintainers prefer interfaces between applications to be specified the way
recent freedesktop.org intents are: a D-Bus interface that the application
exports on its `org.freedesktop.Application` path and lists with
`Implements=`. The application would then check its callers itself, which
needs the dbus `Containers1` proposal, open since 2017.

Verbs follows that shape for providers, and adds a broker as the stopgap that
can identify callers today. Because Verbs depends on nobody else's approval,
it can be built, tried and changed independently, as MPRIS was before it was
widely adopted.

## Why a broker

- **One place to find applications**, instead of configuring each client for
  each application.
- **Sandboxed clients can take part** with a single permission,
  `--talk-name=nz.blair.Verbs`, instead of one per application they might
  ever use. Flathub reviewers can see that permission.
- **Identity, connections and revocation in one place**, instead of every
  client and provider inventing its own.
- **Prompts every client gets** without writing its own, which the client
  cannot draw or fake.
- **Real enforcement for sandboxed clients.** For unsandboxed clients the broker
  still gives one consistent consent model, but cannot stop a malicious
  program.

Without a broker, each provider would have to identify callers, store
permissions and draw prompts itself, and a sandboxed client would need a
separate permission for every application it calls.

## Why there is no trust label

An earlier draft labelled app IDs as verified or unverified, and counted a
Flatpak as verified only if none of its permissions let it escape the
sandbox. Keeping that list right was hard, it marked most Flathub
applications unverified, and users would have learned to ignore the label.

Verbs follows xdg-desktop-portal instead. A sandboxed application's app ID
comes from its sandbox and cannot be faked; an unsandboxed application's comes
from its systemd unit or `SetName` and can be chosen freely. Portal dialogs
show no trust label, and portals do not judge a Flatpak's permissions, which
Flathub review and the user's decision to install already cover. Unsandboxed
programs running as the user can do anything the user can, so no desktop
component treats them as a boundary.

One rule remains: an unsandboxed program cannot use the app ID of an installed
Flatpak, however that ID was derived, so that a script cannot appear as a
sandboxed client or provider in a prompt. Any program can create a systemd
scope named like the ones Flatpak uses, so the rule applies to every route.
Connections also record whether the client was sandboxed, so a connection
approved for a command-line program does not pass to a Flatpak that is later
installed with the same app ID.

Verbs departs from the portal in one place: `SetName` needs no desktop file.
The portal's Registry requires one, but unsandboxed callers are trusted
anyway, and the requirement only makes scripts harder to write.

Like the portal, the broker falls back to the caller's PID when the bus gives
no `ProcessFD`. A PID can be reused while the broker reads it, but exploiting
that needs a caller that exits yet keeps its D-Bus connection, and gains it
nothing an unsandboxed process could not do anyway. Current buses provide
`ProcessFD`, which cannot be reused.

## Why only Flatpak

A broker that does not understand a sandbox sees its applications as
unsandboxed, and would let them choose any app ID with `SetName`. Snap app IDs
such as `snap.firefox` also do not match desktop file IDs. Version 0.1
therefore supports only Flatpak, and gives callers in any other sandbox it
recognises an empty app ID, so they cannot take part rather than take part
with the wrong identity.

## Why remote desktop is out of scope

The user grants remote desktop and input-sharing sessions explicitly, and
their purpose is to control the computer, including dialogs. The broker cannot
see which application holds such a session, so it cannot exclude that
application's input. Protecting prompts against them needs the compositor,
and is future work.

## Why clients choose request IDs

The bus never times out a waiting call, but GDBus, libdbus and many bindings
give up after 25 seconds by default, and a call waiting for the user easily
takes longer. So the method replies at once and the result follows as a
signal sent to that client alone, which works with every library's defaults
and passes the Flatpak D-Bus proxy without extra permissions.

Most libraries, GDBus and zbus among them, drop signals nobody has subscribed
to, and do not promise to hand over a method reply before a signal that
followed it. If the broker chose the ID, a fast result could arrive before the
client knew what to look for. With an ID the client chose and a subscription
made in advance, as xdg-desktop-portal does with its `handle_token`, there is
no race. Because IDs are scoped to the D-Bus connection, a client can only
cancel its own requests.

Between the broker and a provider, the broker is the caller and waits without
a timeout, so providers implement `Invoke` as an ordinary method.

## Why action lists are dynamic

App Intents, AppFunctions and Windows App Actions declare actions in static
metadata. Verbs lists them at runtime, because the right set often depends on
state only the application knows:

- **Feature flags.** Not every user has every feature.
- **Account and subscription.** A personal and an enterprise account may offer
  different actions.
- **Context size.** Assistants pay a cost for every action they are shown.

The cost is that only running providers can be listed or called. Starting
providers on demand is future work.

## Why JSON in D-Bus strings

D-Bus types cannot express descriptions, enumerations, optional fields or
unions, all of which a client needs to call an action correctly. JSON Schema
can, and MCP already uses it.

## Why `always` is the default

A provider that forgets the `confirmation` field gets the strictest
behaviour, so a lazily converted MCP server fails safe.

## Why `prompt` is only a recommendation

The broker cannot see whether a client asks the user, so `prompt` is the
provider's recommendation and the connection prompt presents it that way.
`always` exists for the actions where a recommendation is not enough.

## Why connections store levels and not schemas

A connection records each approved action's name and level. Hashing the full
definition would also catch changed arguments, but the provider is trusted
anyway and can change what an action does without changing its schema, so the
extra complexity would not buy a real guarantee.

## Why sandboxed clients cannot see what is running

Clients want to show the applications they can connect to in their own
interface, so every client can list the installed providers. Which of them are
running is more sensitive: it changes through the day and reveals what the
user is doing, such as joining a meeting. Flatpak already hides other
processes from sandboxed applications, and Verbs does the same for providers a
sandboxed client is not connected to. `RequestConnection` shows a window even
when the named application is not running, so a sandboxed client cannot learn
it that way either. The xdg-desktop-portal OpenURI interface makes a similar
trade: its `SchemeSupported` method tells sandboxed applications whether an
application for a URI scheme is installed, but not which or whether it runs.

## Relationship to MCP

The action format is derived from the MCP tool definition at revision
2025-11-25 and is defined by the specification itself, so later MCP changes do
not affect it. An MCP server can act as a Verbs client and expose connected
providers' actions as MCP tools. If the MCP client is a Flatpak, or was
started from the desktop's application launcher, which runs applications in
their own systemd scope or service, the bridge it starts shares its identity
and connections. If the MCP client named itself with `SetName`, the bridge
does not inherit that name and has to call `SetName` itself.
