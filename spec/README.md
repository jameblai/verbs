# Verbs specification

This directory contains draft version 0.1 of the Verbs specification.

| File                                                                 | Contents                                   |
| -------------------------------------------------------------------- | ------------------------------------------ |
| [verbs.md](verbs.md)                                                 | The specification                          |
| [rationale.md](rationale.md)                                         | Non-normative design rationale             |
| [dbus/nz.blair.Verbs1.xml](dbus/nz.blair.Verbs1.xml)                 | Broker interface for clients and providers |
| [dbus/nz.blair.VerbsProvider1.xml](dbus/nz.blair.VerbsProvider1.xml) | Provider interface for applications        |
| [schema/action.schema.json](schema/action.schema.json)               | JSON Schema for action definitions         |

Verbs is independent of freedesktop.org and xdg-desktop-portal.

The [`conformance`](conformance) folder contains shared test cases that every
implementation in this repository must pass.
