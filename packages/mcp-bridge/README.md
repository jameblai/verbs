# @verbs/mcp-bridge

Stdio MCP server (run with Bun) that bridges connected Verbs providers into MCP
tools.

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

- Omit `--app-id` if the MCP client already has a process app ID (e.g. Flatpak
  or desktop-launched app); otherwise pass `--app-id` or set `VERBS_APP_ID`.
- Uses `DBUS_SESSION_BUS_ADDRESS`, falling back to `$XDG_RUNTIME_DIR/bus` or
  `/run/user/<uid>/bus`.

## Tools

- `verbs_list_apps` — lists available providers.
- `verbs_request_connection` — asks the user to connect to a provider (or pick
  one if `app_id` is omitted).
- `<app_id>__<action>` — one tool per approved action (e.g.
  `org_example_Mail__send`). Updates live via `notifications/tools/list_changed`.

For `prompt` actions, the bridge uses MCP form elicitation when supported, and
otherwise notes in the description to ask the user first. For `always` actions,
the broker shows a system prompt.

## Tests

```sh
bun test            # unit tests
bun run test:dbus   # integration tests (requires built broker or VERBS_BROKER)
```
