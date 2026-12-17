# @useverbs/mcp

`@useverbs/mcp` is a stdio MCP server. It lets assistants find and call approved actions in connected apps. It requires Node.js 22+ or Bun. See [the MCP bridge docs](https://verbs.blair.nz/start/mcp-bridge.html) for setup.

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
