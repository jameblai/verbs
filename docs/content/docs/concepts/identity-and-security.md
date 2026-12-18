---
title: Identity and security
description: How the broker identifies callers, verifies providers and where its security boundaries are.
---

## In short

- **Verbs protects you best from sandboxed apps.** A Flatpak assistant can only use apps you connected it to, cannot fake another app's identity and, on typical Wayland desktops, cannot click the broker's prompts. This holds only if the Flatpak lacks broad permissions such as full home directory or X11 access.
- **For programs outside a sandbox, Verbs guards against mistakes, not malware.** It stops an assistant from using apps you did not connect and asks before risky actions, including when a prompt-injected AI tries something you did not ask for. A malicious program running as you could already control your desktop without Verbs.
- **Verbs trusts apps to label their own actions.** An app decides which actions need your confirmation. Connect clients only to apps you trust.
- **Data you let an assistant read leaves Verbs' control.** Once an assistant reads your messages, Verbs cannot control where it sends them.

[Security boundaries and limits](#security-boundaries-and-limits) has the full list. The rest of this page explains how the broker identifies callers and apps.

Verbs checks who is calling before it checks permissions or shows a prompt. Its identity rules follow the same model as `xdg-desktop-portal`.

## How the broker identifies callers

When a process connects to the broker over D-Bus, the broker asks the bus daemon for `GetConnectionCredentials`. It prefers `ProcessFD` to avoid PID reuse and falls back to `ProcessID`. The broker then classifies the caller into one of three groups:

```mermaid
flowchart TD
    caller["Incoming D-Bus caller"] --> fp{"/.flatpak-info present in caller root?"}
    fp -- Yes --> flatpak["Sandboxed Flatpak, ID from .flatpak-info"]
    fp -- No --> other{"Snap cgroup or /.linyaps?"}
    other -- Yes --> blocked["Other sandbox, empty app ID, blocked"]
    other -- No --> host["Unsandboxed process"]
    host --> unit{"Systemd user unit matches a .desktop file?"}
    unit -- "Yes, and not an installed Flatpak" --> hostId["App ID from systemd unit"]
    unit -- No --> setname["Empty app ID until caller uses SetName"]
```

### Flatpak callers

- The broker reads the `name` key from `[Application]` in `/.flatpak-info` relative to the process root. Flatpak writes this file outside the application's control, and the Flatpak D-Bus proxy carries the same file.
- A Flatpak client or provider needs `--talk-name=nz.blair.Verbs` in its sandbox permissions.
- A Flatpak caller may call `SetName` only with its own app ID, which changes nothing. This lets the same client code run inside and outside Flatpak.
- Callers in other detected sandboxes, including Snap and Linyaps, receive an empty app ID and are blocked so the broker never misidentifies them as unsandboxed apps.

### Unsandboxed apps and scripts

- If the process runs inside a systemd user scope or service whose unescaped name matches an installed `.desktop` file, such as `app-gnome-org.example.Mail-1234.scope`, the broker uses that app ID.
- An unsandboxed caller may also call `SetName` once per D-Bus connection, before any method other than `OpenSettings`, to claim a valid D-Bus well-known name or override an app ID inherited from its systemd unit. `SetName` requires no desktop file.
- Child processes inherit an app ID through Flatpak or a systemd unit, never through `SetName`. Command-line clients should call `SetName` so they do not inherit a terminal emulator's connections.

### Protecting Flatpak app IDs from spoofing

An unsandboxed process can never obtain the app ID of an installed Flatpak, whether through a systemd unit name or through `SetName`. Connections also record whether the client was sandboxed, so a connection approved for an unsandboxed command-line client never transfers to a Flatpak installed later with the same app ID.

## Provider verification

The broker watches bus names matching installed `.desktop` files that list `Implements=nz.blair.VerbsProvider1;`. When a bus name has an owner, the broker identifies that owner and ignores it if:

- it is sandboxed and its Flatpak app ID does not match the bus name, or
- it is unsandboxed and the bus name is the app ID of an installed Flatpak.

If an app is installed both natively and as a Flatpak, the broker ignores the unsandboxed copy. Give a local development build its own app ID, such as `org.example.Mail.Devel`, with a matching desktop file.

The broker sends `ListActions` and `Invoke` to the provider's **unique** bus name so D-Bus never auto-starts a stopped app. Providers reject every `ListActions` and `Invoke` call unless it comes from the current unique owner of `nz.blair.Verbs`.

## Privacy of running applications

Every client with an app ID can call `ListApps` to see which installed apps declare `nz.blair.VerbsProvider1`. Knowing which apps are open is more sensitive because it reveals what you are doing.

- **Unsandboxed clients** receive `running` and `pending` for every installed provider.
- **Sandboxed clients** receive `running` and `pending` only for providers they are already connected to.
- When a sandboxed client calls `RequestConnection` for an unconnected provider that is not running, the broker still opens a window asking you to launch the app and sends `not_running` only when you close it. That stops sandboxed clients from probing which apps are open.

## Security boundaries and limits

Be clear about what Verbs enforces and what it does not:

- **Sandboxed clients on Wayland.** A Flatpak client cannot reach a provider without a connection, cannot answer prompts through accessibility APIs and on typical Wayland compositors cannot synthesise input into broker prompt windows.
- **Sandbox escapes.** A Flatpak with broad host permissions, such as full session bus access, home directory write access, X11 or input devices, has the same capabilities as an unsandboxed program. The broker does not inspect Flatpak permission lists.
- **Unsandboxed programs.** Any unsandboxed program running as your user can already choose its app ID, read or edit `~/.local/state/verbs` and act as you on the desktop. For unsandboxed clients, such as a local MCP client or script, connections and prompts guard against mistakes and prompt-injected AI calls, not hostile malware.
- **Shared app IDs.** A terminal, editor, extension host or plugin system that passes its app ID to child processes shares its connections with everything it runs.
- **X11 and remote desktop.** On X11, any app can send input to any other window. Remote desktop and input-sharing sessions approved by the user can also click prompts.
- **Providers share their access.** Connecting a client to a provider lets the client run whatever that provider's approved actions can do. Verbs relies on each provider to set accurate confirmation levels and do what its descriptions say.
- **Prompt injection and opaque IDs.** Untrusted content read by an AI assistant can try to trick it into calling dangerous actions. Connections limit which apps the assistant can reach, and `always` prompts show the exact arguments. Avoid hiding recipients or targets behind opaque IDs in `always` actions so the prompt stays meaningful.
- **Look-alike characters.** Prompts escape control and format characters, but do not mark visually similar characters in names or values.
- **Connections persist across reinstalls.** Reinstalling a provider or switching accounts inside it does not revoke saved connections.
- **Data leaving the device.** Once a client calls a `none` action, such as reading messages, Verbs cannot control where the client sends the returned data.
- **Logging.** The broker does not log call arguments or results by default.
