---
title: CLI
---

# Command-line client

`@useverbs/cli` is a command-line client for testing providers and calling actions from scripts. It connects to the [Verbs broker](/start/install) in your Linux desktop session.

## Install the CLI

Install the `verbs` command globally with npm or Bun:

```sh
npm install -g @useverbs/cli
# or
bun install -g @useverbs/cli
```

Running `verbs` directly requires Node.js 22+, even if you installed it with Bun. To run the CLI without a global install, use one of these commands:

```sh
npx @useverbs/cli@latest apps       # Node.js 22+
bunx --bun @useverbs/cli@latest apps # Bun, no Node.js required
```

## Common commands

```sh
# List installed providers
verbs apps

# Request a connection to a provider
verbs connect org.example.Mail --reason "Send the nightly report"

# List approved actions for a connected provider
verbs actions org.example.Mail

# Call an action with key=value arguments
verbs call org.example.Mail send_email \
  --arg to:='["ada@example.com"]' \
  --arg subject="Nightly report" \
  --arg body="All checks passed."

# Call an action with a raw JSON object
verbs call org.example.Mail search_messages '{"query": "invoice"}'

# Drop a connection
verbs disconnect org.example.Mail

# Open the broker settings window
verbs settings
```

Press Ctrl-C during `verbs connect` or `verbs call` to send `Cancel` to the broker and close any open prompt.

## Global flags

| Flag          | Default             | Purpose                                                                 |
| ------------- | ------------------- | ----------------------------------------------------------------------- |
| `--app-id ID` | `nz.blair.VerbsCli` | Claims an app ID with `SetName`. Connections belong to this app ID.     |
| `--json`      | Off                 | Writes JSON results to stdout and `{ _tag, message }` errors to stderr. |

Use `--arg key=value` for string values and `--arg key:=json` for numbers, booleans, arrays or objects. Run `verbs --help` or `verbs <command> --help` for full flag details.

## Exit codes

| Code  | Meaning                                                                          |
| ----- | -------------------------------------------------------------------------------- |
| `0`   | Success.                                                                         |
| `1`   | General failure, such as the broker not running.                                 |
| `2`   | Invalid command-line usage or app ID.                                            |
| `3`   | Denied by the user.                                                              |
| `4`   | Provider is not running.                                                         |
| `5`   | Access denied because the client is not connected or the action is not approved. |
| `6`   | The action ran and returned `isError: true`.                                     |
| `130` | Cancelled with Ctrl-C.                                                           |
