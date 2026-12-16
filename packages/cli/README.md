# @verbs/cli

Command-line Verbs client for scripts and testing (runs with Bun).

```sh
verbs apps
verbs connect org.example.Mail --reason "Send the nightly report"
verbs actions org.example.Mail
verbs call org.example.Mail send_email --arg to=ada@example.com --arg urgent:=true
verbs call org.example.Mail send_email '{"to": "ada@example.com"}'
verbs disconnect org.example.Mail
verbs --app-id org.example.Script apps
```

| Command                                      | Does                                                                   |
| -------------------------------------------- | ---------------------------------------------------------------------- |
| `apps`                                       | Lists providers and connection status                                  |
| `connect <app-id> [--reason TEXT]`           | Requests a connection from the user                                    |
| `disconnect <app-id>`                        | Removes a connection                                                   |
| `actions <app-id>`                           | Lists approved actions                                                 |
| `call <app-id> <action> [JSON \| --arg ...]` | Calls an action (`--arg k=v` string, `--arg k:=JSON` JSON, `--reason`) |
| `settings`                                   | Opens the broker's settings window                                     |

Global options:

- `--app-id ID`: claims an app ID via `SetName` (default `nz.blair.VerbsCli`).
  Pass a separate ID for scripts that should not share connections.
- `--json`: prints JSON results to stdout and `{ _tag, message }` errors to
  stderr.

Run `verbs --help` or `verbs <command> --help` for full usage. Ctrl-C cancels
in-flight `connect` and `call` requests.

## Exit codes

| Code | Meaning                                              |
| ---- | ---------------------------------------------------- |
| 0    | Success                                              |
| 1    | General failure (e.g. broker not running)            |
| 2    | Invalid arguments or app ID                          |
| 3    | Denied by user                                       |
| 4    | Provider not running                                 |
| 5    | Access denied (not connected or action not approved) |
| 6    | Action failed (`isError: true`)                      |
| 130  | Cancelled with Ctrl-C                                |

## Tests

```sh
bun test            # unit tests
bun run test:dbus   # integration tests (requires built broker or VERBS_BROKER)
```
