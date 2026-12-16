# UI fixtures

These fixtures contain JSON lines in the format the broker writes to
`verbs-prompter` and `verbs-settings`:

```sh
verbs-prompter < ui/fixtures/call-worst.json
verbs-settings < ui/fixtures/settings-worst.json
```

The `*-empty`, `*-one`, `*-many` and `call-demo` fixtures cover normal counts.
The table below lists edge-case fixtures.

| Fixture                     | Covers                                                                                                   |
| --------------------------- | -------------------------------------------------------------------------------------------------------- |
| `call-worst.json`           | Long names, titles and descriptions, mixed-script and RTL values, escaped U+202E, undeclared arguments   |
| `call-max-action-name.json` | 1024-byte action name shown with no title                                                                |
| `chooser-worst.json`        | Shared names, RTL and long names, wide or missing icons, `Icon` with extension                           |
| `connection-worst.json`     | RTL provider name, client name with U+202E, long app ID, multi-script actions                            |
| `not-running-worst.json`    | Shared RTL provider name, wide icon                                                                      |
| `settings-worst.json`       | Sandboxed and unsandboxed clients sharing a name, 120 approved actions, wide or missing icons, RTL names |
