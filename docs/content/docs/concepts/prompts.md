---
title: Prompts and settings
description: The chooser, connection, call and settings windows the broker draws for you.
---

The broker draws every permission window itself, in its own process. Assistants and apps cannot change these windows, so what you see is what the broker will do.

## Chooser prompt

When a client asks to connect without naming an app, the broker asks you to pick one of the apps that are running. The client learns only which app you picked, not which other apps are open.

![Chooser prompt asking which running app Claude should use, listing Mail, Verbs Notes, Calendar and Files](/screenshots/chooser-prompt.png)

## Connection prompt

The connection prompt appears when a client asks to use an app. It shows:

- the client and the app, with the app's ID under its name,
- the app's actions, grouped by confirmation level,
- the client's reason for connecting, labelled as the client's claim.

![Connection prompt asking whether to allow Claude to use Mail, grouping actions by confirmation level and showing Claude's reason](/screenshots/connection-prompt.png)

## Call prompt

Before the app runs an `always` action, the broker shows a call prompt with four sections:

1. The client, the app and the action.
2. The app's description of the action.
3. The exact arguments the client sent. The prompt marks any argument the action does not declare.
4. The client's reason, if it gave one, labelled as the client's claim.

The prompt offers **Allow** and **Deny** only, and asks again on every call. The app never sees the call unless you click **Allow**.

![Call prompt asking whether to allow Claude to use Send email in Mail, showing the description, arguments and client reason](/screenshots/call-prompt.png)

## Settings window

Open **Verbs Settings** from your desktop menu, or run `verbs settings`, to see every saved connection and remove any of them. Removing a connection takes effect immediately.

![Verbs Settings window showing Claude connected to Mail and Verbs Notes, with approved actions grouped by level and Remove buttons](/screenshots/settings.png)

## How prompts protect you

- **No accidental clicks.** Allow is never the default button. The buttons ignore clicks and key presses for 500 ms after the window appears or gains focus, so a click meant for another window cannot approve a prompt. Escape still closes the prompt immediately, which counts as Deny.
- **No pop-ups over your work.** A client cannot bring a call prompt to the front of your screen. Connection prompts can come to the front, because you start connecting from the client's own window.
- **Plain text only.** App descriptions, action names, arguments and reasons always show as plain text, never formatted.
- **Hidden characters made visible.** Invisible Unicode characters that could disguise text, such as right-to-left overrides, show as escapes like `\u{202e}`. Look-alike characters, such as a Cyrillic `а` in place of a Latin `a`, are not marked.
- **Nothing cut off.** Long lists and descriptions scroll. Argument values over 4 KiB are shortened, and the prompt says how many bytes it left out.
- **Accessible.** Prompts use standard GTK 4 widgets that work with screen readers and switch access.

## When many calls arrive at once

- **One prompt at a time.** If a client sends several `always` calls at once, the broker shows them one by one. It holds up to 8 calls per client, including the one on screen.
- **Deny clears the queue.** Denying a call prompt also denies the client's other waiting `always` calls, and the client must wait 5 seconds before it can open another prompt.
- **Changed actions close the prompt.** If the app changes or removes the action, or quits, while the prompt is open, the broker closes the prompt and the call fails. It never runs a call whose meaning changed after you saw it.
- **Cancelled calls close the prompt.** If the client cancels a call, its prompt closes. If the app has already started the call, it keeps running and the broker discards the result.

## Details for developers

- The prompt names an action by its `title`, then `annotations.title`, then `name`.
- Call prompts mark arguments that are not in `inputSchema.properties`, keep numbers exactly as the client wrote them and decode strings before showing them.
- Escaped characters are those in Unicode categories `Cc`, `Cf`, `Zl` and `Zp`, except line feeds in descriptions and reasons, which show as line breaks.
