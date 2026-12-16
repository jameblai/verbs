# UI fixtures

Each file is one JSON line as the broker writes it to `verbs-prompter` or
`verbs-settings`. Render one with:

```sh
verbs-prompter < ui/fixtures/call-worst.json
verbs-settings < ui/fixtures/settings-worst.json
```

| Fixture                        | What it shows                                                                                                                    |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `call-demo.json`               | An ordinary call prompt.                                                                                                         |
| `call-worst.json`              | Long names and action title, a long description, mixed-script and right-to-left values, an escaped U+202E, undeclared arguments. |
| `call-max-action-name.json`    | An action name of 1024 bytes, shown because the action has no title.                                                             |
| `chooser-one.json`             | A chooser with one provider.                                                                                                     |
| `chooser-many.json`            | A chooser with 50 providers.                                                                                                     |
| `chooser-empty.json`           | A chooser with no providers.                                                                                                     |
| `chooser-worst.json`           | Shared names, a right-to-left name, a long name, wide and missing icons, and an `Icon` value with an extension.                  |
| `connection-one-action.json`   | A connection prompt with one action.                                                                                             |
| `connection-no-actions.json`   | A connection prompt for a provider that offers no actions.                                                                       |
| `connection-many-actions.json` | A connection prompt with 120 actions.                                                                                            |
| `connection-worst.json`        | A right-to-left provider name, a client name with U+202E, a long app ID, and actions in several scripts.                         |
| `not-running-worst.json`       | A right-to-left provider name that another app shares, and a wide icon.                                                          |
| `settings-empty.json`          | The settings window with no connections.                                                                                         |
| `settings-one.json`            | The settings window with one connection.                                                                                         |
| `settings-many.json`           | The settings window with 25 clients.                                                                                             |
| `settings-worst.json`          | Sandboxed and unsandboxed clients with the same name, 120 approved actions, wide and missing icons, and right-to-left names.     |
