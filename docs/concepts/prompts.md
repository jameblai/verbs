---
title: Prompts
---

# Broker prompts and settings

The broker runs `verbs-prompter` and `verbs-settings` to draw every chooser, connection prompt, call prompt and settings window in its own GTK 4 process. Neither clients nor providers can customise or embed these windows.

```mermaid
flowchart TD
    broker["verbs-broker"]
    prompter["verbs-prompter, GTK 4"]
    settings["verbs-settings, GTK 4"]

    broker <-- "Prompt JSON / reply" --> prompter
    broker <-- "Connections / revocations" --> settings
```

## Prompt safeguards

Every prompt window enforces these rules:

- **Plain text only.** Provider descriptions, action names, argument values and client reasons render as plain text, never markup.
- **Visible separation.** The window separates provider text, call arguments and the client's reason into distinct sections and labels the reason as the client's claim.
- **500 ms input guard.** Allow is never the default button. The prompt buttons ignore clicks and key presses for 500 ms after the window appears or gains focus so an accidental click meant for another window cannot approve a prompt. Escape still cancels immediately.
- **Control character escaping.** Unicode control, format, line separator and paragraph separator characters in categories `Cc`, `Cf`, `Zl` and `Zp` render as visible escapes such as `\u{202e}`, except line feeds kept as line breaks inside descriptions and client reasons. Prompts do not mark look-alike characters in names or values.
- **Scrollable long content.** Long lists and descriptions scroll rather than clipping. The prompt shortens argument values longer than 4 KiB and shows how many bytes it omitted.
- **Focus rules.** Call prompts never receive an activation token from the client, so a background client cannot push a call prompt on top of your work. Connection prompts may use an activation token because you trigger connecting from the client window.
- **Accessibility.** Prompts use standard GTK 4 widgets compatible with screen readers and switch access.

## Chooser prompt

When a client calls `RequestConnection` with an empty `app_id`, or `chooseApp` in TypeScript, the broker shows a list of running providers. The client learns only which provider you picked.

![Chooser prompt asking which running app Claude should use, listing Mail, Verbs Notes, Calendar and Files](/screenshots/chooser-prompt.png)

## Connection prompt

The connection prompt names the client and the provider, displays the provider's app ID underneath its name, groups the actions by confirmation level and quotes the client's reason:

![Connection prompt asking whether to allow Claude to use Mail, grouping actions by confirmation level and showing Claude's reason](/screenshots/connection-prompt.png)

When a sandboxed client asks to connect to a provider that is not running, the broker shows a window asking you to open the application first and ends the request with `not_running` only after you close it.

## Call prompt

Before forwarding any `always` action, the broker shows a call prompt with four distinct sections:

1. The client name, provider name and action name. The broker picks `title`, then `annotations.title`, then `name`.
2. The action's `description`.
3. The call arguments as quoted names and values, keeping numbers exactly as written, decoding and control-escaping strings and shortening values over 4 KiB. The prompt marks any argument not declared in `inputSchema.properties`.
4. The client's `reason`, if provided, labelled as the client's claim.

The prompt offers **Allow** and **Deny** only. The broker never contacts the provider unless you click **Allow**.

![Call prompt asking whether to allow Claude to use Send email in Mail, showing the description, arguments and client reason](/screenshots/call-prompt.png)

## Queueing, cooldown and cancellation

- **One prompt at a time per client.** If a client sends multiple `always` calls at once, the broker shows the first prompt and queues up to 7 more, for 8 waiting calls total per client.
- **Deny clears the queue.** Denying a call prompt also ends every queued `always` call from that client with status `1` and starts a short cooldown before the client can open another prompt.
- **Definition changes abort the call.** If the provider changes an action's definition, revokes it or leaves the bus while a prompt is open, the broker closes the prompt and ends the call with `failed` rather than forwarding a call whose meaning changed.
- **Client cancellation.** Calling `Cancel`, or aborting an `AbortSignal` in `@useverbs/sdk`, closes any waiting or queued prompt immediately. If the call has already been forwarded to the provider, it keeps running and the broker discards the result.

## Settings window

Run `verbs settings`, call `OpenSettings` on the broker or launch **Verbs Settings** from your desktop menu to view every saved connection and revoke access immediately.

![Verbs Settings window showing Claude connected to Mail and Verbs Notes, with approved actions grouped by level and Remove buttons](/screenshots/settings.png)
