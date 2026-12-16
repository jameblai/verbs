# Conformance cases

Both the Rust broker and the TypeScript library run these shared test cases.

| File                                 | Section | Covers                              |
| ------------------------------------ | ------- | ----------------------------------- |
| [`arguments.json`](arguments.json)   | 9.3     | Argument checks on `Invoke`         |
| [`actions.json`](actions.json)       | 5.2     | Dropping invalid action definitions |
| [`unit-names.json`](unit-names.json) | 3       | App IDs from systemd unit names     |

Update matching cases here whenever rules in `verbs.md` change.
