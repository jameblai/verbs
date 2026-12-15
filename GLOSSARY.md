# Verbs

Verbs lets Linux desktop applications offer **actions** to programs acting on
the user's behalf, such as AI assistants, through a **broker** that asks the
user before anything risky happens. "Verbs" is only the project's name.

These words are binding in the spec, the code and the docs: identifiers use
them too, so `grant` in code is a bug, not a style choice. The terms table in
[spec/verbs.md](spec/verbs.md#1-conventions) is normative where the two differ.

## Parties

| Term | Meaning | Avoid |
| --- | --- | --- |
| **Provider** | An application that offers **actions**. | Server, host, plugin, extension: they suggest a separate process or add-on, but a provider is the app itself |
| **Client** | A program that calls **actions**, such as an AI assistant or a script. | Agent, consumer; "assistant" only as an example of a **client**, since scripts and launchers are clients too |
| **Broker** | The user-session service between **clients** and **providers** that implements `nz.blair.Verbs1`. | Portal: Verbs is deliberately not an xdg-desktop-portal. Daemon, hub, proxy |
| **App ID** | An application's identifier, such as `org.example.Mail`, naming a **client** or **provider**. | Bundle ID, package name, application name |
| **Sandboxed** | Running in a Flatpak sandbox, which gives an application an **app ID** it cannot fake. | Verified, trusted, confined: Verbs has no trust label |

## Actions

| Term | Meaning | Avoid |
| --- | --- | --- |
| **Action** | Something a **provider** can do for a **client**, such as `send_email`. | Verb: that's the project name. Tool: MCP's word, and actions aren't only for AI. Intent, command, capability, skill |
| **Action definition** | The JSON object describing an **action**: its name, schemas and **confirmation level**. Mirrors MCP's `Tool`, so MCP field names such as `inputSchema` stay. | Tool definition, manifest |
| **Confirmation level** | How much an **action** needs the user's approval: `none`, `prompt` or `always`. | Permission level, risk level, safety level |
| **Call** | One invocation of an **action** by a **client**. | Run, execution, tool call |
| **Request ID** | The ID a **client** picks for one **call** or one request for a **connection**. | Handle, token, job ID |

## Consent

| Term | Meaning | Avoid |
| --- | --- | --- |
| **Connection** | The user's permission for one **client** to use one **provider**'s **actions**. Not a D-Bus connection, which is one process attached to the bus. | Grant: sounds permanent, but connections are revocable. Link, pairing, authorization, session |
| **Prompt** | The Allow/Deny window the **broker** shows the user, for a **connection** or for a **call** to an `always` **action**. | Dialog, popup, consent screen, approval |
