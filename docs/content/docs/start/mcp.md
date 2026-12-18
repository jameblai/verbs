---
title: MCP server
description: Let Claude, Cursor and other MCP clients call actions in your desktop apps.
---

`@useverbs/mcp` lets any MCP client, such as Claude Code or Cursor, use the apps on your desktop through Verbs. It needs Node.js 22+ and the [broker installed](/start/install).

## Add Verbs to your MCP client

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

### Choose the app ID

Verbs saves your connections under the assistant's app ID, and prompts use it to name the assistant.

- **If your MCP client is a Flatpak**, remove `--app-id` and its value. Flatpak gives the client an app ID that cannot be faked, and the server uses it.
- **If your MCP client is not sandboxed**, replace `com.example.Assistant` with an app ID for your assistant:
  - If the client has a desktop file, use the file name without `.desktop`. For `com.example.Assistant.desktop`, use `com.example.Assistant`. Prompts then show the name from the desktop file.
  - Otherwise, choose a reverse-DNS name such as `dev.example.ClaudeCode`. Prompts show the app ID itself.

You can set `VERBS_APP_ID` instead of passing `--app-id`. See [Identity and security](/concepts/identity-and-security#unsandboxed-apps-and-scripts) for every way the broker identifies callers.

## Try it

1. Start the example notes app by following [Run the demo app](/start/notes-demo#run-the-demo-app).
2. Ask your assistant: "What apps can you use through Verbs?" It lists **Verbs Notes**.
3. Ask: "Connect to Verbs Notes and create a note called Groceries that says Milk." The broker shows a connection prompt. Click **Allow**. Creating a note is a `prompt` action, so the assistant should ask you before it creates the note.
4. Ask: "Empty the trash in Verbs Notes." Emptying the trash is an `always` action, so the broker shows a call prompt with the exact details.

To remove the connection, open **Verbs Settings** from your desktop menu or run `verbs settings`.

## Tools the server gives your assistant

The server gives your assistant five tools:

- `verbs_list_apps` lists installed apps that support Verbs and whether the assistant is connected to each one.
- `verbs_request_connection` asks you to connect the assistant to an app. It takes a `reason` shown in the prompt and an optional `app_id`. Without `app_id`, the broker asks you to pick from the running apps.
- `verbs_search_actions` finds approved actions in connected apps.
- `verbs_describe_action` shows what arguments an action accepts and when it needs approval.
- `verbs_call_action` passes the arguments to the app and returns the result.

> **Do not always allow `verbs_call_action`.** Every action goes through `verbs_call_action`, so your MCP client sees one tool for all of them. If you tell the client to always allow that tool, it no longer asks before any action in any app. Actions at the `always` level still show the broker's prompt, and `prompt` actions still ask you through MCP elicitation if your client supports it.

## How confirmation levels work through the server

| Confirmation level | What happens through `@useverbs/mcp`                                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `none`             | Runs immediately with no prompt.                                                                                                           |
| `prompt`           | Asks you in a form if your MCP client supports MCP elicitation. Otherwise the assistant should ask you in chat before it calls the action. |
| `always`           | The broker opens its own call prompt showing the exact arguments before the app runs the action.                                           |

## Troubleshooting

- **"the caller has no app ID"**: the broker could not tell which app the server belongs to. Add `--app-id` as described in [Choose the app ID](#choose-the-app-id).
- **The server cannot reach the broker**: it connects to `DBUS_SESSION_BUS_ADDRESS`, or `$XDG_RUNTIME_DIR/bus` or `/run/user/<uid>/bus` when that is unset. Make sure your MCP client runs inside your desktop session.
