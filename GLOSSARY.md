# Glossary

The words this project uses, in the spec, the code and the docs. The terms
table in [spec/verbs.md](spec/verbs.md#1-conventions) is normative; this file
adds the words to avoid. Use one word for one thing.

| Use | Meaning | Don't use |
| --- | --- | --- |
| **Verbs** | The project and its D-Bus names (`nz.blair.Verbs`, `Verbs1`). Only a name. | "a verb" for an action |
| **action** | Something an application can do for a client, such as `send_email`. | verb, tool, intent, command, capability, skill, function |
| **action definition** | The JSON object describing an action: name, schemas, confirmation level. | tool definition, manifest, spec |
| **provider** | An application that exposes actions. | server, host, plugin, extension, target |
| **client** | A program that calls actions, such as an AI assistant or a script. | assistant (except as an example of a client), agent, consumer, caller (except in code that checks the caller of a D-Bus method) |
| **broker** | The user-session service that implements `nz.blair.Verbs1`. | portal, daemon, server, hub, proxy |
| **app ID** | An application's identifier, for example `org.example.Mail`. | bundle ID, package name, application name |
| **connection** | The user's permission for one client to use one provider's actions. | grant, link, pairing, authorization, session |
| **confirmation level** | `none`, `prompt` or `always`. | permission level, risk level, safety level |
| **prompt** | The Allow/Deny window the broker shows. | dialog, popup, consent screen, approval |
| **call** | One invocation of an action. | run, execution, tool call |
| **request ID** | The ID a client picks for one `RequestConnection` or `Invoke`. | handle, token, job ID |
| **sandboxed** | Running in a Flatpak sandbox. | confined, verified, trusted |

## Exceptions

- **MCP names stay MCP names.** Types and fields copied from MCP keep their
  names, such as `CallToolResult` and `inputSchema`, so they match MCP.
- **D-Bus terms stay D-Bus terms.** A D-Bus connection (one client process on
  the bus) is not a connection in the sense above; say "D-Bus connection" for
  it.
