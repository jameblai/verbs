---
title: Choosing confirmation levels
description: Pick the right confirmation level for each action your app offers.
---

Every action you define has a confirmation level that decides who confirms each call:

- `none` runs without asking.
- `prompt` tells the client to ask the user first.
- `always` makes the broker show the user a prompt with the exact arguments on every call.

See [Connections and confirmation](/concepts/connections-and-confirmation#confirmation-levels) for how the broker enforces each level.

Give each action the strictest level required by the most harmful call its arguments allow. If one action can reach both safe and dangerous effects, such as writing a regular note versus overwriting a startup script, split it into separate actions with different levels.

## When to use `always`

Use `always` when an action:

- reaches other people, such as sending, posting, publishing, sharing, inviting, commenting or replying,
- spends money, such as buying, paying, subscribing, donating or transferring funds,
- sends client-chosen data to an external server outside the user's account in the app, including opening a URL,
- changes security or account settings, or reveals stored secrets such as passwords, keys or tokens,
- destroys data permanently in a way the user cannot undo inside the app,
- runs code, shell commands, scripts or macros.

## When to use `prompt`

Use `prompt` when an action changes saved data or settings in a way the user can undo, such as creating, editing, moving, archiving or moving items to the trash.

## When to use `none`

Use `none` when an action is read-only, or changes only temporary state that is not saved and is easy to undo, such as playing media or switching the active view.

## Examples by application

| Application      | Actions                                            | Level    | Reason                 |
| ---------------- | -------------------------------------------------- | -------- | ---------------------- |
| Mail             | `search_messages`, `read_message`                  | `none`   | Read-only              |
| Mail             | `archive_message`, `move_to_trash`, `create_draft` | `prompt` | Undoable change        |
| Mail             | `send_email`, `reply`, `forward`                   | `always` | Reaches other people   |
| Mail             | `empty_trash`                                      | `always` | Permanent deletion     |
| Files            | `list_folder`, `read_file`                         | `none`   | Read-only              |
| Files            | `move`, `rename`, `trash`                          | `prompt` | Undoable change        |
| Files            | `delete_permanently`                               | `always` | Permanent deletion     |
| Files            | `create_share_link`                                | `always` | Reaches other people   |
| Music            | `now_playing`, `play`, `pause`, `next_track`       | `none`   | Read-only or transient |
| Music            | `add_to_playlist`                                  | `prompt` | Undoable change        |
| Music            | `buy_album`                                        | `always` | Spends money           |
| Password manager | `list_items`                                       | `none`   | Read-only, names only  |
| Password manager | `reveal_password`                                  | `always` | Reveals a secret       |
| Chat             | `set_status`                                       | `always` | Visible to others      |
| Terminal         | `run_command`                                      | `always` | Runs commands          |
| Browser          | `open_url`                                         | `always` | Sends data to a server |
