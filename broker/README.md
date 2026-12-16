# Verbs broker

The reference broker for Verbs. It owns `nz.blair.Verbs` on the session bus,
implements `nz.blair.Verbs1` as described in [the spec](../spec/verbs.md),
stores connections, and asks the user before risky calls. Prompt and settings
windows are separate helper programs, `verbs-prompter` and `verbs-settings`,
built from [`ui/`](../ui) with GTK 4.

## Building

From the repository root:

```sh
cargo build --release
```

This builds `verbs-broker`, `verbs-prompter` and `verbs-settings` into
`target/release/`. The helpers need the GTK 4 development files (`gtk4-devel`
on Fedora).

## Running

```sh
verbs-broker [--prompter gui|tty] [--helper-dir DIR] [--state-dir DIR]
```

- `--prompter gui` shows prompts in windows drawn by `verbs-prompter`.
  `--prompter tty` asks on the broker's controlling terminal instead. The
  default is `gui` when `WAYLAND_DISPLAY` or `DISPLAY` is set, and `tty`
  otherwise.
- `--helper-dir DIR` is where `verbs-prompter` and `verbs-settings` are. By
  default the broker uses its own directory if `verbs-prompter` is there, and
  otherwise `../libexec/verbs` relative to its own executable.
- `--state-dir DIR` is where connections are stored. The default is
  `$XDG_STATE_HOME/verbs`, or `~/.local/state/verbs`.

Prompts are in English only. Call prompts open without the client's
activation token on purpose, so the desktop may open them behind the active
window; it then marks them in the taskbar as needing attention.

## Installing

The broker needs no root. To install under a prefix such as `~/.local`:

```sh
prefix=~/.local
install -Dm755 target/release/verbs-broker "$prefix/bin/verbs-broker"
install -Dm755 target/release/verbs-prompter "$prefix/libexec/verbs/verbs-prompter"
install -Dm755 target/release/verbs-settings "$prefix/libexec/verbs/verbs-settings"
install -Dm644 broker/data/nz.blair.VerbsSettings.desktop \
  "$prefix/share/applications/nz.blair.VerbsSettings.desktop"
install -Dm644 broker/data/nz.blair.Verbs.service \
  "$prefix/share/dbus-1/services/nz.blair.Verbs.service"
```

With this layout the broker finds its helpers in `libexec/verbs/` without
`--helper-dir`.

`nz.blair.Verbs.service` lets the session bus start the broker the first time
a client calls it. Its `Exec` line must be an absolute path, so edit it to
point at the installed `verbs-broker` for the prefix you used, for example
`Exec=/home/alice/.local/bin/verbs-broker`. The session bus reads
`~/.local/share/dbus-1/services/`; for another prefix, put the file in a
`dbus-1/services` directory under one of `$XDG_DATA_DIRS`.
