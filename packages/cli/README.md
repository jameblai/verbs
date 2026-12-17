# @verbs/cli

`@verbs/cli` is a command-line Verbs client for scripts and testing. It runs on Bun. See [the CLI docs](../../docs/start/cli.md) for full usage and exit codes.

```sh
verbs apps
verbs connect org.example.Mail --reason "Send the nightly report"
verbs actions org.example.Mail
verbs call org.example.Mail send_email --arg to:='["ada@example.com"]' --arg subject="Report"
verbs call org.example.Mail search_messages '{"query": "invoice"}'
verbs disconnect org.example.Mail
verbs settings
```

- `--app-id ID` claims an app ID with `SetName`. It defaults to `nz.blair.VerbsCli`.
- `--json` writes JSON results to stdout and `{ _tag, message }` errors to stderr.

Run `verbs --help` or `verbs <command> --help` for all options.
