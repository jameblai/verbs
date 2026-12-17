---
title: MCP bridge
---

# Connect an AI assistant with the MCP bridge

`@useverbs/mcp` is a stdio MCP server that requires Node.js 22+ or Bun. It connects to the Verbs broker so your assistant can find and call approved actions in connected desktop apps.

```mermaid
flowchart TD
    assistant["MCP client, such as Claude or Cursor"]
    bridge["@useverbs/mcp"]
    broker["Verbs broker, nz.blair.Verbs"]
    provider["Running provider app"]

    assistant -- "MCP over stdio" --> bridge
    bridge -- "nz.blair.Verbs1 over D-Bus" --> broker
    broker -- "nz.blair.VerbsProvider1 over D-Bus" --> provider
```

The MCP client never talks to your desktop apps directly. The broker checks permissions, prompts you before high-risk actions and forwards approved calls to the running app.

## Configure your MCP client

Add a `verbs` server to your MCP client configuration:

```json
{
  "mcpServers": {
    "verbs": {
      "command": "npx",
      "args": ["-y", "@useverbs/mcp", "--app-id", "com.example.Assistant"]
    }
  }
}
```

### App ID and `--app-id`

- Leave out `--app-id` if your MCP client is a Flatpak or runs in a desktop-matched systemd user scope or service. The bridge inherits the client's process app ID and shares its connections.
- Pass `--app-id ID` or set `VERBS_APP_ID` when the MCP client runs unsandboxed without a desktop-matched systemd user unit. The bridge calls `SetName` with that app ID.

The bridge connects to `DBUS_SESSION_BUS_ADDRESS`. If unset, it falls back to `$XDG_RUNTIME_DIR/bus` or `/run/user/<uid>/bus`.

## Tools exposed to the assistant

The bridge exposes five tools:

- `verbs_list_apps` lists installed providers and tells the assistant whether it is connected to each one.
- `verbs_request_connection` asks you to connect the assistant to a provider. It takes a `reason` shown in the prompt and an optional `app_id`. If the assistant omits `app_id`, the broker shows a chooser of running providers.
- `verbs_search_actions` finds approved actions in connected apps.
- `verbs_describe_action` shows what arguments an action accepts and when it needs approval.
- `verbs_call_action` passes the arguments to the app and returns the result.

After you approve a connection, the assistant can find and call the app's actions in the same session. The MCP tool list does not change.

Because every action goes through `verbs_call_action`, your MCP client sees one tool for all of them. If you tell the client to always allow that tool, it no longer asks before any action. Actions at the `always` level still show the system prompt, and `prompt` actions still ask through elicitation when the client supports it.

## How confirmation levels work in the bridge

| Confirmation level | Behaviour through `@useverbs/mcp`                                                                                                   |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `none`             | Runs immediately with no prompt.                                                                                                    |
| `prompt`           | Uses MCP form elicitation if the MCP client supports it. Otherwise the assistant should ask you in chat before it calls the action. |
| `always`           | The broker opens its own GTK 4 call prompt showing the exact arguments before forwarding the call.                                  |
