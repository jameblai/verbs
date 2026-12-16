# Verbs

Draft specification and reference implementation for Linux desktop applications
to expose actions over D-Bus through a user-session broker. Early exploration;
nothing is stable.

## Getting Started

Requires Bun, Rust, GTK 4 development files and D-Bus.

```sh
bun install
cargo build
bun run check
```

Run tests on a private session bus:

```sh
dbus-run-session -- cargo test
cargo clippy --all-targets -- -D warnings
(cd packages/verbs && bun run test:dbus)
```

`bun run test:dbus` also runs in `packages/cli`, `packages/mcp-bridge` and
`examples/notes`.

## More

- [Specification](spec/verbs.md) and [rationale](spec/rationale.md) (local docs site: `bun run docs:dev`)
- [Broker](broker/README.md) — building, running and installing `verbs-broker`
- [Notes example](examples/notes/README.md) — end-to-end demo provider
- [Glossary](GLOSSARY.md) — project terminology
