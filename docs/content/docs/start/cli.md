---
title: CLI
description: Test providers and call actions from your shell or scripts with the verbs command.
---

`@useverbs/cli` is a command-line client for testing providers and calling actions from scripts.

## Install the CLI

The CLI needs Node.js 22+. Install the `verbs` command globally:

```sh
npm install -g @useverbs/cli
```

Or run it without installing:

```sh
npx @useverbs/cli@latest apps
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
