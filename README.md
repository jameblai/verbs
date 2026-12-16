# Verbs

Draft specification and reference implementation for Linux desktop applications
to expose actions over D-Bus through a user-session broker. Early exploration;
nothing is stable.

Documentation: [verbs.blair.nz](https://verbs.blair.nz)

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
