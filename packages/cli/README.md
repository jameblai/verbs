# @verbs/cli

`@verbs/cli` is a command-line Verbs client for scripts and testing that runs on
Bun.

```sh
verbs apps
verbs connect org.example.Mail --reason "Send the nightly report"
verbs actions org.example.Mail
verbs call org.example.Mail send_email --arg to=ada@example.com --arg urgent:=true
verbs call org.example.Mail send_email '{"to": "ada@example.com"}'
verbs disconnect org.example.Mail
verbs settings
verbs --app-id org.example.Script apps
```

- `--app-id ID` claims an app ID through `SetName`. It defaults to
  `nz.blair.VerbsCli`.
- `--json` prints JSON results to stdout and `{ _tag, message }` errors to
  stderr.

Run `verbs --help` or `verbs <command> --help` for full usage. Ctrl-C cancels
open `connect` and `call` requests.

## Exit codes

| Code | Meaning                                                                   |
| ---- | ------------------------------------------------------------------------- |
| 0    | Success                                                                   |
| 1    | General failure, such as the broker not running                           |
| 2    | Invalid arguments or app ID                                               |
| 3    | Denied by user                                                            |
| 4    | Provider not running                                                      |
| 5    | Access denied because the client is not connected or action is unapproved |
| 6    | Action failed with `isError: true`                                        |
| 130  | Cancelled with Ctrl-C                                                     |
