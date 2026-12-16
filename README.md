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

| Path                   | Contents                                                                    |
| ---------------------- | --------------------------------------------------------------------------- |
| `spec/`                | The Verbs specification, rationale, D-Bus interfaces and action JSON Schema |
| `GLOSSARY.md`          | The words this project uses, and the ones to avoid                          |
| `broker/`              | The broker, in Rust, on the bus name `nz.blair.Verbs`                       |
| `protocol/`            | Messages and prompt texts shared by the broker and its windows              |
| `ui/`                  | The GTK4 prompt and settings windows the broker starts                      |
| `packages/verbs/`      | TypeScript library for providers and clients                                |
| `packages/cli/`        | `verbs`, a command-line client for scripts and testing                      |
| `packages/mcp-bridge/` | `verbs-mcp`, an MCP server that exposes connected apps' actions as tools    |
| `examples/notes/`      | An Electron notes app that exposes actions                                  |
| `docs/ideas/`          | Ideas parked for later                                                      |

## Development

Requires Bun, Rust, GTK 4 development files and D-Bus.

```sh
bun install
cargo build
bun run check
```

`bun run check` checks formatting, lint and types. Tests run on a private
session bus:

```sh
dbus-run-session -- cargo test
cargo clippy --all-targets -- -D warnings
(cd packages/verbs && bun run test:dbus)
```

`bun run test:dbus` works the same in `packages/cli`, `packages/mcp-bridge` and
`examples/notes`. CI runs all of these on every pull request.

To try it, run `target/debug/verbs-broker` in a desktop session, then start the
notes example and connect to it with `verbs`; see `examples/notes/README.md`.
