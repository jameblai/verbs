# Verbs specification

Version 0.1 (draft).

| File                                                                 | Contents                                        |
| -------------------------------------------------------------------- | ----------------------------------------------- |
| [verbs.md](verbs.md)                                                 | The specification                               |
| [rationale.md](rationale.md)                                         | Why the design is the way it is. Not normative  |
| [dbus/nz.blair.Verbs1.xml](dbus/nz.blair.Verbs1.xml)                 | Broker interface, used by clients and providers |
| [dbus/nz.blair.VerbsProvider1.xml](dbus/nz.blair.VerbsProvider1.xml) | Provider interface, implemented by applications |
| [schema/action.schema.json](schema/action.schema.json)               | JSON Schema for action definitions              |

Verbs is independent of freedesktop.org and xdg-desktop-portal.

The [`conformance`](conformance) folder holds shared test cases that every
implementation in this repository must pass.
