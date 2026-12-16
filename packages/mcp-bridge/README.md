# @verbs/mcp-bridge

`verbs-mcp` is an MCP server, run over stdio with Bun, that is a Verbs client.
Its tools are the approved actions of every provider it is connected to, plus
two tools to find and connect to apps.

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

If the MCP client does not pass `DBUS_SESSION_BUS_ADDRESS` on, the bridge
uses the user bus socket in `XDG_RUNTIME_DIR` or `/run/user/<uid>`. Set the
variable in `env` only to use another bus.

### Identity

The broker identifies the bridge by its process (Section 3 of the
specification). If the MCP client is a Flatpak, or runs in a systemd scope or
service of its own, as apps started from the desktop's launcher do, the bridge
shares its app ID and connections: leave `--app-id` out. Otherwise, such as
for a client started from a terminal, or one that named itself with `SetName`,
pass the client's app ID with `--app-id` or `VERBS_APP_ID`, and the bridge
calls `SetName` with it. A Flatpak cannot use `--app-id`.

## Tools

Each action becomes a tool named `<app ID>__<action>`, with every character
outside `A-Z a-z 0-9 _ -` replaced by `_`: `org.example.Mail` and `send` give
`org_example_Mail__send`. Names that are longer than 128 characters, or that
two actions share, end in `_` and the first 8 hex digits of the SHA-256 of
`<app ID>\0<action>` instead. Actions whose names still clash are left out.

The tool's title is the action's title followed by the app's name, and its
description starts by naming the app. The rest of the definition passes
through, except `execution`, because Verbs has no MCP tasks.

| Level    | The description starts with                                |
| -------- | ---------------------------------------------------------- |
| `none`   | nothing more                                               |
| `prompt` | an instruction to ask the user before calling              |
| `always` | a note that the system asks the user to approve every call |

If the MCP client supports form elicitation, the bridge asks the user itself
before each call of a `prompt` action: a yes/no question that names the
action, the app and the arguments. The description then says that calling
the tool asks the user, instead of telling the assistant to ask. If the user
declines, the action is not called and the result has `isError: true`.

`verbs_list_apps` lists the apps that offer actions, and
`verbs_request_connection` asks the user to connect to one, with a reason;
without an `app_id`, the user picks the app. The
broker's prompt protects the user, so the assistant may call it on its own.
The server sends `notifications/tools/list_changed` when actions or
connections change, or the broker restarts.

## Results

A call returns the provider's result as it is. Denials, apps that are not
running, revoked access, prompts that cannot be shown, failures and
cancellations become results with `isError: true` that explain what happened;
the bridge never retries. When a call fails after it may have reached the app,
for example because the broker or the bus went away, the result says the
action may have run and should not be called again without checking. Cancelling the MCP request cancels the Verbs
request.

## Tests

```sh
bun test                # unit tests
bun run test:dbus       # also the end-to-end test, on a private bus
```

The end-to-end test needs a built broker at `target/debug/verbs-broker`,
or `VERBS_BROKER` set to one.
