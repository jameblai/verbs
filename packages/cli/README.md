# @useverbs/cli

`@useverbs/cli` is a command-line Verbs client for scripts and testing. It connects to the [Verbs broker](https://verbs.blair.nz/start/install/) in your Linux desktop session. See [the CLI docs](https://verbs.blair.nz/start/cli/) for full usage and exit codes.

Install the `verbs` command globally:

```sh
npm install -g @useverbs/cli
```

The CLI needs Node.js 22+. To run it without a global install, use `npx @useverbs/cli@latest apps`.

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
