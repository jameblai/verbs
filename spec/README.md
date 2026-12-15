# AppActions specification

Version 0.1 (draft). Part of the Verbs project.

| File | Contents |
| --- | --- |
| [app-actions.md](app-actions.md) | The specification |
| [rationale.md](rationale.md) | Why the design is the way it is. Not normative |
| [dbus/org.freedesktop.portal.experimental.AppActions1.xml](dbus/org.freedesktop.portal.experimental.AppActions1.xml) | Portal interface, used by clients and providers |
| [dbus/org.freedesktop.handler.portal.experimental.AppActions.xml](dbus/org.freedesktop.handler.portal.experimental.AppActions.xml) | Handler interface, used only by the portal |
| [dbus/org.freedesktop.impl.portal.experimental.AppActions.xml](dbus/org.freedesktop.impl.portal.experimental.AppActions.xml) | Prompt backend interface, implemented by desktop environments |
| [dbus/org.freedesktop.portal.experimental.AppActionsProvider1.xml](dbus/org.freedesktop.portal.experimental.AppActionsProvider1.xml) | Provider interface, implemented by applications |
| [schema/action.schema.json](schema/action.schema.json) | JSON Schema for action definitions |

AppActions is written as an experimental xdg-desktop-portal interface. It has
not been proposed to or accepted by freedesktop.org.
