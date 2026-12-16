# @verbs/cli

The `verbs` command lists Verbs providers, connects to them and calls their
actions, for scripts and testing. It runs with Bun and never prompts: the
broker asks the user.

```sh
verbs --app-id org.example.Script apps
verbs --app-id org.example.Script connect org.example.Mail --reason "Send the nightly report"
verbs --app-id org.example.Script actions org.example.Mail
verbs --app-id org.example.Script call org.example.Mail send_email --arg to=ada@example.com --arg urgent:=true
verbs --app-id org.example.Script call org.example.Mail send_email '{"to": "ada@example.com"}'
verbs --app-id org.example.Script disconnect org.example.Mail
```

| Command                                      | Does                                                                     |
| -------------------------------------------- | ------------------------------------------------------------------------ |
| `apps`                                       | Lists providers: app ID, name, and whether running, connected or pending |
| `connect <app-id> [--reason TEXT]`           | Asks the user to connect, and waits for the answer                       |
| `disconnect <app-id>`                        | Removes the connection                                                   |
| `actions <app-id>`                           | Lists approved actions: name, confirmation level, title and description  |
| `call <app-id> <action> [JSON \| --arg ...]` | Calls an action and prints its result. Takes `--reason TEXT`             |
| `settings`                                   | Shows the broker's settings window, where the user removes connections   |

Arguments to `call` are a JSON object, passed on as written, or built from
`--arg key=value` (a string) and `--arg key:=JSON` (any JSON value).

Global options:

- `--app-id ID` claims an app ID with `SetName`. Commands in a terminal often
  have no app ID of their own, and the broker refuses callers without one.
- `--json` prints results as JSON on stdout and errors as a JSON object with
  the error's `_tag` and `message` on stderr.

Ctrl-C cancels an open `connect` or `call` request before exiting.

## Exit codes

| Code | Meaning                                                                |
| ---- | ---------------------------------------------------------------------- |
| 0    | Success                                                                |
| 1    | Any other failure, such as the broker not running                      |
| 2    | Invalid command line or app ID                                         |
| 3    | The user denied the request                                            |
| 4    | The provider is not running                                            |
| 5    | Access denied: no app ID, not connected, or the action is not approved |
| 6    | The action ran but failed: its result has `isError: true`              |
| 130  | Cancelled with Ctrl-C                                                  |

## Tests

`bun test` runs the argument parsing tests. `bun run test:dbus` also runs the
CLI against the real broker on a private bus; build the broker first with
`cargo build` in `broker/`, or set `VERBS_BROKER` to its path.
