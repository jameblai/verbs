# @verbs/mcp-bridge

`@verbs/mcp-bridge` is a stdio MCP server on Bun that exposes actions from connected Verbs providers as MCP tools. See [the MCP bridge docs](../../docs/start/mcp-bridge.md) for full setup details.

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

Omit `--app-id` if your MCP client is a Flatpak or runs in a desktop-matched systemd user scope or service. Otherwise pass `--app-id` or set `VERBS_APP_ID`.
