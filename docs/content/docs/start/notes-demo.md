---
title: Notes demo
description: Run an example provider app to see connections, confirmation levels and prompts.
---

Verbs Notes is an example notes app in `examples/notes` that offers actions through Verbs. Use it to see connections, confirmation levels and prompts working together, from your assistant or from the CLI.

## Actions in Verbs Notes

| Action                                         | Confirmation level | Why                                                                                      |
| ---------------------------------------------- | ------------------ | ---------------------------------------------------------------------------------------- |
| `list_notes`, `read_note`, `search_notes`      | `none`             | Read-only.                                                                               |
| `create_note`, `move_to_trash`, `restore_note` | `prompt`           | Undoable change.                                                                         |
| `edit_note`                                    | `always`           | Overwrites existing text.                                                                |
| `empty_trash`                                  | `always`           | Permanent deletion.                                                                      |
| `share_note`                                   | `always`           | Pretends to share a note. Appears only when you select **Enable sharing** in the window. |

## Run the demo app

The demo needs [Bun](https://bun.sh) and the [installed broker](/start/install). Run these commands from the root of the repository you cloned during install:

```sh
bun install
bun run --cwd packages/verbs build
bun run --cwd examples/notes install-desktop
bun run --cwd examples/notes start
```

The Verbs Notes window opens. Keep it open while you try the demo.

## Try it with your assistant

If you set up the [MCP bridge](/start/mcp-bridge), follow its [Try it](/start/mcp-bridge#try-it) steps.

## Try it with the CLI

[Install the CLI](/start/cli), then run these commands in another terminal.

```sh
# 1. Connect to Verbs Notes (opens the connection prompt)
verbs connect nz.blair.VerbsNotes --reason "Try the demo"

# 2. Create and list notes
verbs call nz.blair.VerbsNotes create_note --arg title="Groceries" --arg body="Milk"
verbs call nz.blair.VerbsNotes list_notes

# 3. Call an always-confirmed action (opens the call prompt)
verbs call nz.blair.VerbsNotes empty_trash
```

## Add an action while the app runs

Apps can change their actions at any time. Verbs hides new actions until you approve them.

1. Select **Enable sharing** in the Verbs Notes window. The app adds a `share_note` action.
2. Run `verbs apps`. Verbs Notes shows that it has actions waiting for approval.
3. Run `verbs connect nz.blair.VerbsNotes --reason "Approve sharing"`. The connection prompt lists only the new `share_note` action.

## Clean up

When you finish, close the window and remove the demo's desktop file:

```sh
bun run --cwd examples/notes uninstall-desktop
```
