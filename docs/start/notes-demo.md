---
title: Notes demo
---

# Try the Verbs Notes demo

`examples/notes` is an Electron notes application that acts as a Verbs provider with app ID `nz.blair.VerbsNotes`. Use it to see connections, confirmation levels, dynamic action updates and prompts working together.

## Actions exposed by Verbs Notes

| Action                                         | Confirmation level | Why                                                                                      |
| ---------------------------------------------- | ------------------ | ---------------------------------------------------------------------------------------- |
| `list_notes`, `read_note`, `search_notes`      | `none`             | Read-only.                                                                               |
| `create_note`, `move_to_trash`, `restore_note` | `prompt`           | Undoable change.                                                                         |
| `edit_note`                                    | `always`           | Overwrites existing text.                                                                |
| `empty_trash`                                  | `always`           | Permanent deletion.                                                                      |
| `share_note`                                   | `always`           | Simulated external share. Appears only when you select **Enable sharing** in the window. |

Verbs Notes saves notes to `notes.json` in `~/.config/Verbs Notes`.

## Run the demo

Run these commands from the repository root inside a Linux desktop session (requires Rust, Bun, D-Bus and GTK 4.10+ development headers):

```sh
bun install
bun run --cwd packages/verbs build
cargo build
```

Start the broker in one terminal:

```sh
target/debug/verbs-broker
```

Install the demo desktop file and start the Electron app in a second terminal:

```sh
bun run --cwd examples/notes install-desktop
bun run --cwd examples/notes start
```

[Install the CLI](/start/cli), then call actions from a third terminal. If you’re using Bun without Node.js, replace `verbs` with `bunx --bun @useverbs/cli@latest` throughout the demo.

```sh
# 1. Connect to Verbs Notes (opens the GTK 4 connection prompt)
verbs connect nz.blair.VerbsNotes --reason "Try the demo"

# 2. Create and list notes
verbs call nz.blair.VerbsNotes create_note --arg title="Groceries" --arg body="Milk"
verbs call nz.blair.VerbsNotes list_notes

# 3. Call an always-confirmed action (opens the GTK 4 call prompt)
verbs call nz.blair.VerbsNotes empty_trash
```

## Try dynamic actions

1. Check **Enable sharing** inside the Verbs Notes window. The app calls `provider.setActions(...)` to add `share_note`.
2. Run `verbs apps`. Verbs Notes now shows pending actions waiting for approval.
3. Run `verbs connect nz.blair.VerbsNotes --reason "Approve sharing"`. The connection prompt lists only the new `share_note` action.

## Clean up

Remove the installed desktop file when you finish:

```sh
bun run --cwd examples/notes uninstall-desktop
```
