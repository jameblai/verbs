# @verbs/mcp-bridge

`@verbs/mcp-bridge` is a stdio MCP server that runs on Bun and exposes actions
from connected Verbs providers as MCP tools.

## Configuration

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

- Omit `--app-id` if the MCP client already has a process app ID, such as a
  Flatpak or desktop-launched application. Otherwise pass `--app-id` or set
  `VERBS_APP_ID`.
- The bridge connects to `DBUS_SESSION_BUS_ADDRESS`, or falls back to
  `$XDG_RUNTIME_DIR/bus` or `/run/user/<uid>/bus`.

## Tools

- `verbs_list_apps` lists available providers.
- `verbs_request_connection` asks the user to connect to a provider, or to pick
  one if `app_id` is omitted.
- `<app_id>__<action>` exposes one tool per approved action, such as
  `org_example_Mail__send`. The bridge updates the list through
  `notifications/tools/list_changed`.

For `prompt` actions, the bridge uses MCP form elicitation if the MCP client
supports it. Otherwise the bridge tells the client in the tool description to
ask the user first. For `always` actions, the broker shows a system prompt.
