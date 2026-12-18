---
title: Limits and errors
description: Broker limits, Finished signal statuses and @useverbs/sdk error tags.
---

## Broker limits

The broker enforces these limits per client, keyed by app ID and sandboxed state, and per provider:

| Item                                                      | Limit                   | When exceeded                                                                 |
| --------------------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------- |
| Call arguments JSON sent by a client                      | 1 MiB                   | Rejected with `org.freedesktop.DBus.Error.InvalidArgs`.                       |
| Call arguments JSON nesting depth                         | 64 levels               | Rejected with `org.freedesktop.DBus.Error.InvalidArgs`.                       |
| `reason` option length                                    | 256 Unicode code points | Rejected with `org.freedesktop.DBus.Error.InvalidArgs`.                       |
| Calls waiting for a prompt per client                     | 8                       | Rejected with `org.freedesktop.DBus.Error.LimitsExceeded`.                    |
| Open `Invoke` and `RequestConnection` requests per client | 64                      | Rejected with `org.freedesktop.DBus.Error.LimitsExceeded`.                    |
| Open `RequestConnection` requests per client              | 1                       | Rejected with `org.freedesktop.DBus.Error.LimitsExceeded`.                    |
| Call result JSON returned by a provider                   | 1 MiB                   | Call ends with `Finished` status `2`, reason `failed`.                        |
| Provider action list JSON                                 | 4 MiB                   | Broker treats the provider as having no actions.                              |
| Provider `ListActions` timeout                            | 25 seconds              | Broker treats the provider as having no actions until `NotifyActionsChanged`. |
| Action name length                                        | 1024 UTF-8 bytes        | The broker drops the action definition.                                       |

## `Finished` signal statuses

`RequestConnection` and `Invoke` finish with a `Finished(request_id, status, results)` signal:

| Status | Meaning                   | Keys in `results`                                                                                                     |
| ------ | ------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `0`    | Success.                  | For `RequestConnection`, `app_id`. For `Invoke`, `result` holds a JSON `CallToolResult` that may set `isError: true`. |
| `1`    | Denied by the user.       | None.                                                                                                                 |
| `2`    | Ended without succeeding. | `reason` is `failed`, `not_running`, `prompt_unavailable` or `cancelled`, with an optional `error_message`.           |

Once the broker forwards an `Invoke` call to a provider, `failed` or `cancelled` does not mean the action did not run. Clients should not retry automatically unless the action sets `annotations.idempotentHint: true`.

## `@useverbs/sdk` error tags

Every error thrown by setup functions or returned inside `{ success: false, error }` carries a `_tag` property.

### Client and request errors

| `_tag`              | Cause                                                                                                                                               |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Denied`            | User clicked Deny in a connection or call prompt, ending with `Finished` status `1`.                                                                |
| `NotRunning`        | Provider is not running, ending with `Finished` reason `not_running`. Ask the user to open the app.                                                 |
| `PromptUnavailable` | Broker could not display a prompt, ending with `Finished` reason `prompt_unavailable`.                                                              |
| `Cancelled`         | Client's `AbortSignal` fired or the broker ended the request with `cancelled`.                                                                      |
| `RequestFailed`     | Request ended with `failed` because of an unknown provider, provider exit, broker restart or unrecognised reason.                                   |
| `AccessDenied`      | Caller has no app ID, is not connected to the provider or has not approved the action, including nonexistent actions.                               |
| `InvalidAppId`      | App ID is not a valid D-Bus well-known bus name.                                                                                                    |
| `InvalidArgs`       | Malformed arguments JSON, duplicate keys, unpaired surrogate escapes, nesting over 64 levels, arguments over 1 MiB or `reason` over 256 characters. |
| `LimitsExceeded`    | Too many open requests or waiting prompts for this client.                                                                                          |
| `NameRejected`      | Broker rejected `SetName` for a Flatpak passing another app ID, invalid name or installed Flatpak app ID.                                           |
| `BrokerGone`        | Broker is not running with `reason: "not-running"`, or exited during a call with `reason: "exited"`.                                                |
| `BrokerError`       | Broker returned an unexpected D-Bus error name.                                                                                                     |
| `InvalidReply`      | Broker reply or `CallToolResult` JSON did not match the expected shape.                                                                             |
| `BusFailed`         | Session D-Bus could not be reached or the bus connection dropped.                                                                                   |
| `ClientClosed`      | Method called after `client.close()`, or open request aborted by `client.close()`.                                                                  |

### Provider errors

| `_tag`               | Cause                                                                          |
| -------------------- | ------------------------------------------------------------------------------ |
| `InvalidAppId`       | Provider app ID is not a valid D-Bus well-known bus name.                      |
| `InvalidActionNames` | One or more action names are empty, over 1024 UTF-8 bytes or contain `U+0000`. |
| `ActionListTooLarge` | Serialised action definitions exceed 4 MiB.                                    |
| `NameTaken`          | Another D-Bus connection already owns the provider's app ID.                   |
| `ResultTooLarge`     | A handler's JSON result exceeded 1 MiB. Reported through `onError`.            |
| `BusFailed`          | Session D-Bus could not be reached or failed.                                  |
