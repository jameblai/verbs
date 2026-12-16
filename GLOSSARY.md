# Verbs

Verbs lets Linux desktop applications offer **actions** to programs acting on
the user's behalf, such as AI assistants, through a **broker** that asks the
user before high-risk actions run. "Verbs" is only the project's name. The
terms table in [spec/verbs.md](spec/verbs.md#1-conventions) is normative.

## Language

### Parties

**Provider**:
An application that offers **actions**.
_Avoid_: Server, host, plugin, extension, target

**Client**:
A program that calls **actions**, such as an AI assistant or a script.
_Avoid_: Agent, consumer, and assistant when used as a synonym for **client**

**Broker**:
The user-session service between **clients** and **providers** that implements
`nz.blair.Verbs1`.
_Avoid_: Portal, daemon, server, hub, proxy

**App ID**:
An application's identifier, such as `org.example.Mail`, that names a
**client** or **provider**.
_Avoid_: Bundle ID, package name, application name

**Sandboxed**:
Running in a Flatpak sandbox, which gives an application an **app ID** it
cannot fake.
_Avoid_: Confined, verified, trusted

### Actions

**Action**:
Something a **provider** can do for a **client**, such as `send_email`.
_Avoid_: Verb, tool, intent, command, capability, skill, function

**Action definition**:
The JSON object describing an **action**: its name, schemas and
**confirmation level**. This format follows MCP's `Tool` definition, so MCP
field names such as `inputSchema` stay.
_Avoid_: Tool definition, manifest

**Confirmation level**:
How much an **action** needs the user's approval: `none`, `prompt` or
`always`.
_Avoid_: Permission level, risk level, safety level

**Call**:
One invocation of an **action** by a **client**.
_Avoid_: Run, execution, tool call

**Request ID**:
The ID a **client** picks for one **call** or one request for a
**connection**.
_Avoid_: Handle, token, job ID

### Consent

**Connection**:
The user's permission for one **client** to use one **provider**'s **actions**.
It is not a D-Bus connection, which is one process attached to the bus.
_Avoid_: Grant, link, pairing, authorization, session

**Prompt**:
The Allow/Deny window the **broker** shows the user, for a **connection** or
for a **call** to an `always` **action**.
_Avoid_: Dialog, popup, consent screen, approval
