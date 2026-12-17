---
title: Install
---

# Install Verbs

Verbs has three Rust binaries that run in your Linux user session:

- `verbs-broker` handles D-Bus calls, checks caller identity, stores connections and routes approved calls to providers.
- `verbs-prompter` draws GTK 4 chooser, connection and call prompts.
- `verbs-settings` draws the GTK 4 window where you inspect and revoke connections.

## Requirements

Building the Rust binaries requires Rust, D-Bus and GTK 4.10+ development headers. On Fedora, install `gtk4-devel`. On Debian or Ubuntu, install `libgtk-4-dev`.

## Build from source

Clone the repository and build the workspace:

```sh
git clone https://git.blair.nz/jamesblair/verbs
cd verbs
cargo build --release
```

Cargo writes `verbs-broker`, `verbs-prompter` and `verbs-settings` into `target/release/`.

## Install in your user session

Install the binaries, desktop file, systemd user unit and D-Bus activation file under `~/.local`:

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
busctl --user call org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus ReloadConfig
```

D-Bus starts `verbs-broker.service` on the first client call. If you install to a prefix other than `~/.local`, update `ExecStart` in `verbs-broker.service`.

Verify that the broker starts on demand by opening the settings window with the [published CLI](/start/cli):

```sh
npx @useverbs/cli@latest settings       # Node.js 22+
bunx --bun @useverbs/cli@latest settings # Bun, no Node.js required
```

## Run the broker manually during development

You can run the broker directly in a terminal without installing the systemd unit:

```sh
target/debug/verbs-broker \
  [--prompter gui|fixed:allow|fixed:deny] \
  [--helper-dir DIR] \
  [--state-dir DIR]
```

| Flag           | Default                                           | Purpose                                                                    |
| -------------- | ------------------------------------------------- | -------------------------------------------------------------------------- |
| `--prompter`   | `gui`                                             | Shows GTK 4 prompts. Use `fixed:allow` or `fixed:deny` in automated tests. |
| `--helper-dir` | Broker directory or `../libexec/verbs`            | Directory containing `verbs-prompter` and `verbs-settings`.                |
| `--state-dir`  | `$XDG_STATE_HOME/verbs` or `~/.local/state/verbs` | Directory where the broker stores saved connections.                       |

## Next steps

- Connect an AI assistant with the [MCP bridge](/start/mcp-bridge).
- Try Verbs end to end with the [Notes demo](/start/notes-demo).
- Inspect providers and call actions from the terminal with the [CLI](/start/cli).
