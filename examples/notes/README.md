# Verbs Notes

Verbs Notes is a demo Electron notes app that acts as a Verbs provider with app ID `nz.blair.VerbsNotes`. See [the Notes demo docs](https://verbs.blair.nz/start/notes-demo/) for the full walkthrough.

## Quick start

Run from the repository root inside a Linux desktop session:

```sh
bun install
bun run --cwd packages/verbs build
cargo build
target/debug/verbs-broker
```

In a second terminal:

```sh
bun run --cwd examples/notes install-desktop
bun run --cwd examples/notes start
```

Remove the desktop file with `bun run --cwd examples/notes uninstall-desktop`.
