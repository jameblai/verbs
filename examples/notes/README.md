# Verbs Notes

Verbs Notes is a demo Electron notes application that acts as a Verbs provider
with app ID `nz.blair.VerbsNotes`.

| Action                                                               | Level    | Reason                   |
| -------------------------------------------------------------------- | -------- | ------------------------ |
| `list_notes`, `read_note`, `search_notes`                            | `none`   | Read-only                |
| `create_note`, `move_to_trash`, `restore_note`                       | `prompt` | Undoable change          |
| `edit_note`                                                          | `always` | Overwrites text          |
| `empty_trash`                                                        | `always` | Permanent deletion       |
| `share_note`, available when you check **Enable sharing** in the app | `always` | Simulated external share |

The application saves notes to `notes.json` in `~/.config/Verbs Notes`.

## Running

Run these commands from the repository root in a Linux desktop session:

```sh
bun install
cargo build
target/debug/verbs-broker
bun run --cwd examples/notes install-desktop
bun run --cwd examples/notes start
```

Call actions with the CLI:

```sh
alias verbs="bun $PWD/packages/cli/src/main.ts"
verbs connect nz.blair.VerbsNotes --reason "Try the demo"
verbs call nz.blair.VerbsNotes create_note --arg title=Groceries --arg body=Milk
verbs call nz.blair.VerbsNotes list_notes
verbs call nz.blair.VerbsNotes empty_trash
```

Run `bun run --cwd examples/notes uninstall-desktop` to remove the desktop file.
