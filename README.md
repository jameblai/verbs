<div align="center">

# Verbs

Connect assistants and scripts to Linux desktop apps with type-safe actions.

[Documentation](https://verbs.blair.nz)

</div>

## Getting started

[Install the broker](https://verbs.blair.nz/start/install/) with `./install.sh` to use Verbs in your Linux desktop session. Then [install or run the published CLI](https://verbs.blair.nz/start/cli/) to list providers and call actions.

## Develop from source

Building and checking Verbs requires Bun, Rust, GTK 4 development headers and D-Bus.

```sh
bun install
cargo build
bun run check
```
