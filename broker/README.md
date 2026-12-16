# Verbs broker

Reference broker implementing `nz.blair.Verbs1` on `nz.blair.Verbs`
([spec](../spec/verbs.md)). Prompt and settings windows are handled by the
GTK 4 helpers `verbs-prompter` and `verbs-settings` in [`ui/`](../ui).

## Building

From the repository root (requires GTK 4 development files, e.g. `gtk4-devel`
on Fedora):

```sh
cargo build --release
```

Outputs `verbs-broker`, `verbs-prompter` and `verbs-settings` to
`target/release/`.

## Running

```sh
verbs-broker [--prompter gui|fixed:allow|fixed:deny] [--helper-dir DIR]
             [--state-dir DIR]
```

- `--prompter`: `gui` (default) shows GTK prompts; `fixed:allow` and
  `fixed:deny` auto-answer for development and tests only.
- `--helper-dir DIR`: directory containing `verbs-prompter` and
  `verbs-settings` (defaults to the broker's directory, or `../libexec/verbs`).
- `--state-dir DIR`: connection store directory (defaults to
  `$XDG_STATE_HOME/verbs` or `~/.local/state/verbs`).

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

D-Bus activates `verbs-broker.service` on first client call. For a different
prefix, update `ExecStart` in `verbs-broker.service`.
