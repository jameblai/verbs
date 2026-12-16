# Conformance cases

Both the Rust broker and the TypeScript library run these shared test cases.

| File                                 | Covers                              |
| ------------------------------------ | ----------------------------------- |
| [`arguments.json`](arguments.json)   | Argument checks on `Invoke`         |
| [`actions.json`](actions.json)       | Dropping invalid action definitions |
| [`unit-names.json`](unit-names.json) | App IDs from systemd unit names     |

Update matching cases here whenever broker validation rules change.
