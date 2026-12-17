# @useverbs/cli

`@useverbs/cli` is a command-line Verbs client for scripts and testing. It connects to the [Verbs broker](https://verbs.blair.nz/start/install.html) in your Linux desktop session. See [the CLI docs](https://verbs.blair.nz/start/cli.html) for full usage and exit codes.

Install the `verbs` command globally with npm or Bun:

```sh
npm install -g @useverbs/cli
# or
bun install -g @useverbs/cli
```

Running `verbs` directly requires Node.js 22+, even if you installed it with Bun. To run without a global install, use `npx @useverbs/cli@latest apps` (Node.js 22+) or `bunx --bun @useverbs/cli@latest apps` (Bun).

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
