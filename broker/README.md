# Verbs broker

This crate implements the Verbs user-session broker and exports `nz.blair.Verbs1` on `nz.blair.Verbs`. The GTK 4 helpers `verbs-prompter` and `verbs-settings` in [`ui/`](../ui) draw prompt and settings windows.

To install the broker in your user session, run `./install.sh` from the repository root. See [the install guide](https://verbs.blair.nz/start/install/) for details.

## Building

Building requires GTK 4.10+ development headers, such as `gtk4-devel` on Fedora or `libgtk-4-dev` on Debian and Ubuntu. Run from the repository root:

```sh
cargo build --release
```

Cargo writes `verbs-broker`, `verbs-prompter` and `verbs-settings` to `target/release/`.

## Running

```sh
verbs-broker [--prompter gui|fixed:allow|fixed:deny] [--helper-dir DIR]
             [--state-dir DIR]
```

- `--prompter` sets the prompt mode. The default, `gui`, shows GTK 4 prompts. Use `fixed:allow` or `fixed:deny` during development and tests.
- `--helper-dir DIR` sets the directory containing `verbs-prompter` and `verbs-settings`. It defaults to the broker's directory or `../libexec/verbs`.
- `--state-dir DIR` sets the connection store directory. It defaults to `$XDG_STATE_HOME/verbs` or `~/.local/state/verbs`.
