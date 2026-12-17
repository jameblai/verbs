---
title: MCP bridge
---

# Connect an AI assistant with the MCP bridge

`@useverbs/mcp` is a stdio MCP server that requires Node.js 22+ or Bun. It connects to the Verbs broker as a client and exposes a fixed set of MCP tools for discovering and calling approved actions from your connected desktop apps.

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

The bridge always exposes five tools:

1. `verbs_list_apps` lists installed providers and shows whether each one is running and connected.
2. `verbs_request_connection` asks you to connect the assistant to a provider. The assistant passes a `reason` shown in the prompt and an optional `app_id`. If the assistant omits `app_id`, the broker shows you a chooser of running providers. The result includes the connected app's ID.
3. `verbs_search_actions` searches approved actions by `query` and/or `app_id`. To browse one app, pass `app_id` without a query. Search returns compact summaries, including each action's exact `app_id` and `action`. For another page, pass the returned `next_offset` as `offset` with the same search. If the available actions change between pages, restart the search from the first page.
4. `verbs_describe_action` takes `app_id` and `action` and returns the full input schema, any output schema and provider annotations, and approval instructions.
5. `verbs_call_action` takes `app_id`, `action`, and an `arguments` object. It uses the action's current confirmation level and returns the provider's result.

After you approve a connection, the assistant can search for that app's actions immediately in the same session. The MCP tool list stays the same when connections or actions change.

## How confirmation levels work in the bridge

| Confirmation level | Behaviour through `@useverbs/mcp`                                                                                                        |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `none`             | Runs immediately with no prompt.                                                                                                         |
| `prompt`           | Uses MCP form elicitation if the MCP client supports it. Otherwise `verbs_describe_action` tells the assistant to ask you first in chat. |
| `always`           | The broker opens its own GTK 4 call prompt showing the exact arguments before forwarding the call.                                       |
