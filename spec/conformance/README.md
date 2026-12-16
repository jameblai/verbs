# Conformance cases

Shared test data run by both the Rust broker and the TypeScript library.

| File                                 | Covers                                            |
| ------------------------------------ | ------------------------------------------------- |
| [`arguments.json`](arguments.json)   | Argument checks on `Invoke` (Section 9.3)         |
| [`actions.json`](actions.json)       | Dropping invalid action definitions (Section 5.2) |
| [`unit-names.json`](unit-names.json) | App IDs from systemd unit names (Section 3)       |

Update matching cases here whenever rules in `verbs.md` change.
