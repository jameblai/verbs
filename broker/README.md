# Verbs broker

This crate implements the reference Verbs broker for `nz.blair.Verbs1` on
`nz.blair.Verbs`, defined in the [specification](../spec/verbs.md). The GTK 4
helpers `verbs-prompter` and `verbs-settings` in [`ui/`](../ui) draw prompt and
settings windows.

## Building

Building requires GTK 4 development files, such as `gtk4-devel` on Fedora. Run
from the repository root:

```sh
cargo build --release
```

Cargo writes `verbs-broker`, `verbs-prompter` and `verbs-settings` to
`target/release/`.

## Running

```sh
verbs-broker [--prompter gui|fixed:allow|fixed:deny] [--helper-dir DIR]
             [--state-dir DIR]
```

- `--prompter` sets the prompt mode. The default, `gui`, shows GTK prompts. Use
  `fixed:allow` or `fixed:deny` to answer automatically during development and
  tests.
- `--helper-dir DIR` sets the directory that contains `verbs-prompter` and
  `verbs-settings`. It defaults to the broker's directory or
  `../libexec/verbs`.
- `--state-dir DIR` sets the connection store directory. It defaults to
  `$XDG_STATE_HOME/verbs` or `~/.local/state/verbs`.

## Installing

To install without root under `~/.local`:

```sh
prefix=~/.local
install -Dm755 target/release/verbs-broker "$prefix/bin/verbs-broker"
install -Dm755 target/release/verbs-prompter "$prefix/libexec/verbs/verbs-prompter"
install -Dm755 target/release/verbs-settings "$prefix/libexec/verbs/verbs-settings"
install -Dm644 broker/data/nz.blair.VerbsSettings.desktop \
  "$prefix/share/applications/nz.blair.VerbsSettings.desktop"
install -Dm644 broker/data/verbs-broker.service \
  ~/.config/systemd/user/verbs-broker.service
install -Dm644 broker/data/nz.blair.Verbs.service \
  ~/.local/share/dbus-1/services/nz.blair.Verbs.service
systemctl --user daemon-reload
```

D-Bus activates `verbs-broker.service` on the first client call. For a different
prefix, update `ExecStart` in `verbs-broker.service`.
