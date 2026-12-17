---
title: MCP bridge
---

# Connect an AI assistant with the MCP bridge

`@verbs/mcp-bridge` is a stdio MCP server that runs on Bun. It connects to the Verbs broker as a client and exposes every approved action from your connected desktop apps as an MCP tool.

```mermaid
flowchart TD
    assistant["MCP client, such as Claude or Cursor"]
    bridge["@verbs/mcp-bridge"]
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
      "command": "bun",
      "args": [
        "/path/to/verbs/packages/mcp-bridge/src/main.ts",
        "--app-id",
        "com.example.Assistant"
      ]
    }
  }
}
```

### App ID and `--app-id`

- Leave out `--app-id` if your MCP client is a Flatpak or runs in a desktop-matched systemd user scope or service. The bridge inherits the client's process app ID and shares its connections.
- Pass `--app-id ID` or set `VERBS_APP_ID` when the MCP client runs unsandboxed without a desktop-matched systemd user unit. The bridge calls `SetName` with that app ID.

The bridge connects to `DBUS_SESSION_BUS_ADDRESS`. If unset, it falls back to `$XDG_RUNTIME_DIR/bus` or `/run/user/<uid>/bus`.

## Tools exposed to the assistant

The bridge always exposes two management tools:

- `verbs_list_apps` lists installed providers and tells the assistant whether it is connected to each one.
- `verbs_request_connection` asks you to connect the assistant to a provider. It takes a `reason` shown in the prompt and an optional `app_id`. If the assistant omits `app_id`, the broker shows a chooser of running providers.

Once you approve a connection, each approved action becomes a tool named `<app_id>__<action>`. Characters outside `A-Z`, `a-z`, `0-9`, `_` and `-` become `_`, so `send_email` on `org.example.Mail` appears as `org_example_Mail__send_email` while hyphens stay as `-`. When a provider adds, changes or removes actions, the bridge notifies the MCP client with `notifications/tools/list_changed`.

## How confirmation levels work in the bridge

| Confirmation level | Behaviour through `@verbs/mcp-bridge`                                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `none`             | Runs immediately with no prompt.                                                                                                            |
| `prompt`           | Uses MCP form elicitation if the MCP client supports it. Otherwise the bridge tells the assistant in the tool description to ask you first. |
| `always`           | The broker opens its own GTK 4 call prompt showing the exact arguments before forwarding the call.                                          |
