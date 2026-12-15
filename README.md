# Verbs

Verbs is an experimental specification for Linux desktop applications to expose
actions, their parameters and descriptions to AI assistants and other
automation. The specification defines AppActions, an experimental
xdg-desktop-portal interface.

It explores what an OS-level equivalent of macOS App Intents, Android
AppFunctions or Windows App Actions could look like on the Linux desktop.

Status: early exploration, nothing is stable.

## Layout

| Path | Contents |
| --- | --- |
| `spec/` | The AppActions specification, rationale, D-Bus interfaces and action JSON Schema |

Planned:

| Path | Contents |
| --- | --- |
| `broker/` | Prototype daemon, in Rust. Implements the AppActions handler service and a simple prompt backend, plus a stand-in for the portal frontend on the bus name `nz.blair.Verbs` until it exists in xdg-desktop-portal |
| `packages/verbs/` | TypeScript library for providers |
| `packages/mcp-bridge/` | MCP server that exposes AppActions to MCP clients such as Claude Desktop. Will hold the MCP mapping |
| `examples/electron-demo/` | Electron demo application that exposes actions |
