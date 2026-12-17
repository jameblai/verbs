---
title: Connections and confirmation
---

# Connections and confirmation levels

Verbs splits responsibilities across three separate components:

| Component    | Owns                                                                                                                                                        | Cannot do                                                                               |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| **Client**   | Choosing when to connect and which action to call. Asking the user before `prompt` actions.                                                                 | Talk to a provider directly, fake or answer broker prompts or probe unapproved actions. |
| **Broker**   | Caller identity, installed provider discovery, saved connections, comparing approved actions against live actions, queueing, rate limits and GTK 4 prompts. | Start stopped apps, validate arguments against `inputSchema` or rewrite arguments.      |
| **Provider** | Defining actions and confirmation levels, validating arguments against `inputSchema` and running actions inside the user's open app session.                | Accept calls from anyone except the broker.                                             |

## Connections

A connection is the user's permission for one client to use one provider's actions. A client must be connected to a provider before it can call `ListActions` or `Invoke` for that provider.

```mermaid
flowchart TD
    start["Client calls RequestConnection"] --> id{"Provider app ID given?"}
    id -- No --> chooser["Broker shows chooser of running providers"]
    chooser -- Picked --> exists{"Already connected with nothing new to approve?"}
    chooser -- Cancelled --> denied["Finished with denied or prompt_unavailable"]
    id -- Yes --> exists
    exists -- Yes --> connected["Finished with status 0, no prompt"]
    exists -- No --> running{"Provider running?"}
    running -- Yes --> prompt["Broker shows connection prompt"]
    running -- No --> notRunning["Finished with not_running"]
    prompt -- Allow --> store["Broker saves connection and approved levels"]
    store --> connected
    prompt -- "Deny or unavailable" --> denied
```

For a sandboxed client naming a stopped provider, the broker opens a window asking you to launch the app and sends `not_running` only after you close it.

### What the broker saves

For each connection, the broker stores:

- the client's app ID and whether the client was sandboxed,
- the provider's app ID,
- each approved action's name and confirmation level.

The broker stores connections in `$XDG_STATE_HOME/verbs`, or `~/.local/state/verbs`, outside sandboxed apps' writable directories. Connections persist across app reinstalls and account changes inside a provider. You can inspect and revoke any connection at any time in the broker's settings window by running `verbs settings` or calling `OpenSettings`. Revocations take effect immediately and send `ConnectionChanged` to the client. Denials are not stored.

### When a provider changes its actions

Providers can change their action list at runtime, for example when you enable a feature or switch accounts. The broker compares the provider's live actions against what you approved:

| Change in provider                                                           | What the broker does                                             |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| New action added                                                             | Hidden from the client until you approve it by connecting again. |
| Level became less strict, such as `always` to `prompt` or `prompt` to `none` | Hidden from the client until you approve the new level.          |
| Level became stricter, such as `none` to `prompt` or `prompt` to `always`    | Applies the stricter level immediately without asking again.     |
| Action disappears and later returns at the same or stricter level            | Stays approved.                                                  |

When an already-connected client calls `RequestConnection` to approve pending changes, the connection prompt shows only the new or less strict actions waiting for approval.

## Confirmation levels

Every action declares one of three confirmation levels. If a provider omits `confirmation`, the broker treats it as `always`.

| Level    | Who confirms        | What happens on `Invoke`                                                                                                                                                                     |
| -------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `none`   | Nobody              | The broker forwards the call straight to the provider.                                                                                                                                       |
| `prompt` | Client, recommended | The broker forwards the call without showing a broker prompt. The provider recommends that clients ask the user first. For example, `@verbs/mcp-bridge` uses MCP elicitation when supported. |
| `always` | Broker, every call  | The broker shows a GTK 4 call prompt with the exact arguments before forwarding the call. The choice is never remembered.                                                                    |

```mermaid
flowchart TD
    start["Client calls Invoke"] --> approved{"Connected and action approved?"}
    approved -- No --> deniedAccess["D-Bus AccessDenied error"]
    approved -- Yes --> running{"Provider running?"}
    running -- No --> notRunning["Finished with not_running"]
    running -- Yes --> level{"Confirmation level?"}
    level -- "none or prompt" --> forward["Broker forwards call to provider"]
    level -- always --> prompt["Broker shows GTK 4 call prompt"]
    prompt -- Allow --> forward
    prompt -- "Deny or unavailable" --> blocked["Call ends. Broker never contacts provider."]
    forward --> reply["Provider returns CallToolResult"]
```

## Choosing the right level for an action

Give each action the strictest level required by the most harmful call its arguments allow. If one action can reach both safe and dangerous effects, such as writing a regular note versus overwriting a startup script, split it into separate actions with different levels.

### When to use `always`

Use `always` when an action:

- reaches other people, such as sending, posting, publishing, sharing, inviting, commenting or replying,
- spends money, such as buying, paying, subscribing, donating or transferring funds,
- sends client-chosen data to an external server outside the user's account in the app, including opening a URL,
- changes security or account settings, or reveals stored secrets such as passwords, keys or tokens,
- destroys data permanently in a way the user cannot undo inside the app,
- runs code, shell commands, scripts or macros.

### When to use `prompt`

Use at least `prompt` when an action:

- changes saved data or settings in a way the user can undo, such as creating, editing, moving, archiving or moving items to the trash.

### When to use `none`

Use `none` when an action:

- is read-only, or
- changes only transient state that is not saved and is trivial to undo, such as media playback or switching the active view.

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
