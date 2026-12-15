# AppActions: rationale

This document explains why the [AppActions portal](app-actions.md) is designed
the way it is. It is not normative.

## Why

Other platforms let applications describe what they can do, so assistants and
system features can act on the user's behalf: App Intents on macOS and iOS,
AppFunctions on Android and App Actions on Windows. The Linux desktop has no
equivalent.

AI assistants such as Claude or ChatGPT mostly reach applications through MCP
servers, which are usually cloud services with their own sign-in. AppActions
is local-first: an application that is installed and signed in exposes its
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

## Why a portal

- **One place to find applications**, instead of configuring each client for
  each application.
- **Sandboxed applications can take part.** Flatpak applications can talk to
  portals by default, but not to arbitrary services.
- **Identity, connections and revocation in one place**, instead of every
  assistant inventing its own.
- **Prompts drawn by the desktop**, which clients cannot fake and every
  client gets without writing its own.
- **Real enforcement for sandboxed clients.** For unsandboxed clients the
  portal still gives one consistent consent model, but cannot stop a
  malicious program.

## Why a separate handler

The experimental Credential portal forwards its work to a handler service.
AppActions does the same, so the portal process only identifies callers,
stores connections and asks for prompts, while JSON handling, the provider
registry and calls into applications stay outside it.

## Why a dedicated prompt backend

Prompts need to keep the provider's text, the client's reason and the
arguments visibly separate, and to show long content. The existing Access
dialog has a single short text body, which GNOME shows as plain text and KDE
may render as markup, and GNOME Shell only shows it for the focused
application. Experimental portals also need their own backend to start. So
AppActions requires its own backend.

## Why action lists are dynamic

App Intents, AppFunctions and Windows App Actions declare actions in static
metadata. AppActions lists them at runtime, because the right set often
depends on state only the application knows:

- **Feature flags.** Not every user has every feature.
- **Account and subscription.** A personal and an enterprise account may offer
  different actions.
- **Context size.** Assistants pay a cost for every action they are shown.

The cost is that only running providers can be listed or called. Starting
providers on demand is future work.

## Why JSON in D-Bus strings

D-Bus types cannot express descriptions, enumerations, optional fields or
unions, all of which a client needs to call an action correctly. JSON Schema
can, MCP already uses it, and the Credential portal also carries JSON in
strings.

## Why `always` is the default

A provider that forgets the `confirmation` field gets the strictest
behaviour, so a lazily converted MCP server fails safe.

## Why `prompt` is only a recommendation

The portal cannot see whether a client asks the user, so `prompt` is the
provider's recommendation and the connection prompt presents it that way.
`always` exists for the actions where a recommendation is not enough.

## Why connections store levels and not schemas

A connection records each approved action's name and level. Hashing the full
definition would also catch changed arguments, but the provider is trusted
anyway and can change what an action does without changing its schema, so the
extra complexity would not buy a real guarantee.

## Why sandboxed clients cannot list every provider

The list of applications installed says things about the user, such as which
password manager, health or finance applications they use. A sandboxed client
only learns about providers it is connected to, and connects to new ones
through a chooser, as the FileChooser portal does for files.

## Relationship to MCP

The action format is derived from the MCP tool definition at revision
2025-11-25 and is defined by the specification itself, so later MCP changes do
not affect it. An MCP server can act as an AppActions client and expose
connected providers' actions as MCP tools. Because it usually runs as a child
of the MCP client, it inherits the MCP client's identity.
