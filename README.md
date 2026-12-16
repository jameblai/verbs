# Verbs

Verbs is an experimental specification for Linux desktop applications to expose
actions, their parameters and descriptions to AI assistants and other
automation. Applications expose actions over D-Bus, and a user-session broker
controls which clients may call them and asks the user before high-risk
actions.

It explores what an OS-level equivalent of macOS App Intents, Android
AppFunctions or Windows App Actions could look like on the Linux desktop.

Status: early exploration, nothing is stable.

## Layout

| Path          | Contents                                                                    |
| ------------- | --------------------------------------------------------------------------- |
| `spec/`       | The Verbs specification, rationale, D-Bus interfaces and action JSON Schema |
| `GLOSSARY.md` | The words this project uses, and the ones to avoid                          |

Planned:

| Path                      | Contents                                                                                               |
| ------------------------- | ------------------------------------------------------------------------------------------------------ |
| `broker/`                 | The Verbs broker, in Rust, on the bus name `nz.blair.Verbs`, with its prompt and settings windows      |
| `packages/verbs/`         | TypeScript library for providers and clients, which also owns the app ID bus name for Electron apps    |
| `packages/cli/`           | `verbs` command for scripts and testing, which handles request IDs and signals                         |
| `packages/mcp-bridge/`    | MCP server that exposes Verbs actions to MCP clients such as Claude Desktop. Will hold the MCP mapping |
| `examples/electron-demo/` | Electron demo application that exposes actions                                                         |
