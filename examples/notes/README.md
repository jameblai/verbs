# Verbs Notes

A small Electron notes app that is a Verbs provider with the app ID
`nz.blair.VerbsNotes`. Its window updates as a client calls its actions, so you
can watch an assistant work.

| Action                                                               | Level    | Why (spec Section 7.1)                       |
| -------------------------------------------------------------------- | -------- | -------------------------------------------- |
| `list_notes`, `read_note`, `search_notes`                            | `none`   | Read-only                                    |
| `create_note`, `move_to_trash`, `restore_note`                       | `prompt` | Changes saved notes in a way the user undoes |
| `edit_note`                                                          | `always` | Replaces text that cannot be got back        |
| `empty_trash`                                                        | `always` | Destroys notes permanently                   |
| `share_note`, only while **Enable sharing** is checked in the window | `always` | Reaches other people                         |

Sharing is simulated: `share_note` only records the address on the note.
Notes are saved to `notes.json` in Electron's user data directory
(`~/.config/Verbs Notes`).

## Running

From the repository root, on a Linux desktop session:

```sh
bun install
cargo build
target/debug/verbs-broker              # shows prompt windows; --prompter tty asks in its terminal
bun run --cwd examples/notes install-desktop  # writes ~/.local/share/applications/nz.blair.VerbsNotes.desktop
bun run --cwd examples/notes start            # builds and opens the window
```

Then call it with the `verbs` command:

```sh
alias verbs="bun $PWD/packages/cli/src/main.ts"
verbs connect nz.blair.VerbsNotes --reason "Try the demo"
verbs call nz.blair.VerbsNotes create_note --arg title=Groceries --arg body=Milk
verbs call nz.blair.VerbsNotes list_notes
verbs call nz.blair.VerbsNotes empty_trash   # the broker asks first
```

Checking **Enable sharing** adds `share_note`, which stays hidden from
connected clients until they connect again and the user approves it (spec
Section 6.2).

Or point an MCP client at `packages/mcp-bridge/src/main.ts` (see its README)
and ask the assistant to tidy your notes. `bun run uninstall-desktop` removes
the desktop file.

## Layout

The notes store (`src/notes.ts`), its file (`src/notes-file.ts`) and the
actions (`src/actions.ts`) are plain TypeScript without Electron. `src/main.ts`
wires them to the window and the bus; `src/preload.ts` and `src/renderer.ts`
are the sandboxed window.

## Tests

`bun test` runs the store and action tests. `bun run test:dbus` also runs the
provider against the real broker on a private bus; build the broker first, or
set `VERBS_BROKER` to its path.
