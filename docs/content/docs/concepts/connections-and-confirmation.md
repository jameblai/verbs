---
title: Connections and confirmation
description: How clients connect to providers and when the broker asks you before an action runs.
---

Before an assistant or script can use an app, you approve a **connection** once. After that, each action's **confirmation level** decides whether anyone asks again: some actions run straight away, some ask in the assistant's chat, and risky ones show a broker prompt every time.

Each part of Verbs is limited in what it can do:

| Part         | Cannot                                                        |
| ------------ | ------------------------------------------------------------- |
| **Client**   | Talk to an app directly or see actions you have not approved. |
| **Broker**   | Start apps that are not running or change a call's arguments. |
| **Provider** | Accept calls from anything except the broker.                 |

## Connections

A connection is the user's permission for one client to use one provider's actions. A client must be connected to a provider before it can list or call that provider's actions.

```mermaid
flowchart TD
    start["Client asks to connect"] --> id{"Client named an app?"}
    id -- No --> chooser["Broker asks you to pick a running app"]
    chooser -- Picked --> exists{"Already connected with nothing new to approve?"}
    chooser -- Cancelled --> denied["Request ends as denied"]
    id -- Yes --> exists
    exists -- Yes --> connected["Connected"]
    exists -- No --> running{"App running?"}
    running -- Yes --> prompt["Broker shows connection prompt"]
    running -- No --> notRunning["Request ends as not running"]
    prompt -- Allow --> store["Broker saves the connection and approved actions"]
    store --> connected
    prompt -- Deny --> denied
```

If a sandboxed client names an app that is not running, the broker asks you to open the app and ends the request only after you close that window. See [Privacy of running applications](/concepts/identity-and-security#privacy-of-running-applications) for why.

### What the broker saves

For each connection, the broker stores:

- the client's app ID and whether the client was sandboxed,
- the provider's app ID,
- each approved action's name and confirmation level.

The broker stores connections in `$XDG_STATE_HOME/verbs`, or `~/.local/state/verbs`, outside sandboxed apps' writable directories. Connections persist across app reinstalls and account changes inside a provider. You can review and remove any connection at any time in **Verbs Settings**, which you can open from your desktop menu or with `verbs settings`. Removing a connection takes effect immediately, and the client is told straight away. Denials are not saved.

### When a provider changes its actions

Providers can change their action list at runtime, for example when you enable a feature or switch accounts. The broker compares the provider's live actions against what you approved:

| Change in provider                                                           | What the broker does                                             |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| New action added                                                             | Hidden from the client until you approve it by connecting again. |
| Level became less strict, such as `always` to `prompt` or `prompt` to `none` | Hidden from the client until you approve the new level.          |
| Level became stricter, such as `none` to `prompt` or `prompt` to `always`    | Applies the stricter level immediately without asking again.     |
| Action disappears and later returns at the same or stricter level            | Stays approved.                                                  |

When an already-connected client asks to connect again to approve these changes, the connection prompt shows only the new or less strict actions waiting for approval.

## Confirmation levels

Every action declares one of three confirmation levels. If a provider omits `confirmation`, the broker treats it as `always`.

| Level    | Who confirms        | What happens when a client calls the action                                                                                                                                                   |
| -------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `none`   | Nobody              | The broker forwards the call straight to the provider.                                                                                                                                        |
| `prompt` | Client, recommended | The broker forwards the call without its own prompt. The client is expected to ask the user first. For example, `@useverbs/mcp` asks through MCP elicitation when the MCP client supports it. |
| `always` | Broker, every call  | The broker shows a call prompt with the exact arguments before forwarding the call. It asks every time and never remembers your answer.                                                       |

```mermaid
flowchart TD
    start["Client calls an action"] --> approved{"Connected and action approved?"}
    approved -- No --> deniedAccess["Call refused"]
    approved -- Yes --> running{"App running?"}
    running -- No --> notRunning["Call ends as not running"]
    running -- Yes --> level{"Confirmation level?"}
    level -- "none or prompt" --> forward["Broker forwards the call to the app"]
    level -- always --> prompt["Broker shows a call prompt"]
    prompt -- Allow --> forward
    prompt -- "Deny, or the prompt cannot open" --> blocked["Call ends. The app never sees it."]
    forward --> reply["App returns the result"]
```

If you are building an app, see [Choosing confirmation levels](/build/confirmation-levels) for which level to give each action.
