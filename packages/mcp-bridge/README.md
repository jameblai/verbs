# @useverbs/mcp

`@useverbs/mcp` is a stdio MCP server that exposes a fixed set of MCP tools to discover and call actions from connected Verbs providers. It requires Node.js 22+ or Bun. See [the MCP bridge docs](https://verbs.blair.nz/start/mcp-bridge) for full setup details.

## Configuration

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

Omit `--app-id` if your MCP client is a Flatpak or runs in a desktop-matched systemd user scope or service. Otherwise pass `--app-id` or set `VERBS_APP_ID`.
