# Conformance cases

Shared test data that every implementation in this repository must pass. The
Rust broker loads every file in its tests and the TypeScript library loads
those that apply to it (all but `unit-names.json`), so the spec, the broker and the library cannot drift apart silently.

| File                                 | Covers                                            |
| ------------------------------------ | ------------------------------------------------- |
| [`arguments.json`](arguments.json)   | Argument checks on `Invoke` (Section 9.3)         |
| [`actions.json`](actions.json)       | Dropping invalid action definitions (Section 5.2) |
| [`unit-names.json`](unit-names.json) | App IDs from systemd unit names (Section 3)       |

When a rule in `verbs.md` changes, change or add the matching cases here in the
same commit. The D-Bus introspection XML in [`../dbus`](../dbus) is the other
half of the contract: implementations test that what they export matches it.
