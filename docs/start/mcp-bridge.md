---
title: MCP bridge
---

# Connect your AI assistant to desktop apps

The Verbs MCP bridge lets an assistant use actions that your Linux desktop apps offer. For example, you can ask it to find a note in Verbs Notes. You decide which apps the assistant can connect to, and Verbs asks for approval when an action requires it.

## Add Verbs to your assistant

With [Verbs installed](/start/install) and Node.js 22 or later, add a `verbs` server to your assistant’s MCP configuration. If your assistant uses JSON for MCP settings, the entry looks like this:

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

If you use Bun instead of Node.js, set `command` to `bunx` and remove `-y` from `args`.

Replace `com.example.Assistant` with the app ID you want Verbs to use for this assistant. Giving a terminal-based assistant its own ID keeps its connections separate from the terminal’s. If the assistant already runs as a Flatpak or in a systemd user scope or service tied to its desktop app, you can omit `--app-id` and the ID after it. See [how Verbs identifies apps](/concepts/identity-and-security) for details.

## Try it with an app

1. Open a desktop app that supports Verbs, such as Verbs Notes.
2. Ask your assistant: **“Connect to Verbs Notes and list my notes.”**
3. Check the app and assistant named in the connection prompt, then choose **Allow** if you want to connect them.

Your assistant can use approved actions as soon as you connect. You don’t need to restart the conversation. If it can’t find the app, make sure the app is open and try again.

## When Verbs asks for approval

A connection lets the assistant use the app’s approved actions. That doesn’t mean every action runs without asking. The app sets a confirmation level for each action:

- **No confirmation:** The action runs without asking again.
- **Ask first:** The assistant requests approval through its interface or in chat.
- **Always ask:** Verbs opens a desktop prompt showing what the assistant is about to do.

You can remove a connection later in Verbs Settings. See [Connections and confirmation](/concepts/connections-and-confirmation) for more on what a connection allows.
