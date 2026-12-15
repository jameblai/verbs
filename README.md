# Verbs

Verbs is an experimental specification for Linux desktop applications to expose
actions, their parameters and descriptions to AI assistants and other
automation. It is designed as an experimental xdg-desktop-portal interface.

It explores what an OS-level equivalent of macOS App Intents, Android
AppFunctions or Windows App Actions could look like on the Linux desktop.

Status: early exploration, nothing is stable.

## Layout

| Path | Contents |
| --- | --- |
| `spec/` | The Verbs specification, D-Bus interfaces and verb JSON Schema |

Planned:

| Path | Contents |
| --- | --- |
| `broker/` | Prototype daemon, in Rust. Implements the Verbs handler service, plus a stand-in for the portal frontend on the bus name `nz.blair.Verbs` until it exists in xdg-desktop-portal |
| `packages/verbs/` | TypeScript library for providers |
| `packages/mcp-bridge/` | MCP server that exposes Verbs to MCP clients such as Claude Desktop |
| `examples/electron-demo/` | Electron demo application that exposes verbs |
