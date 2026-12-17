---
title: Action schemas and results
---

# Action definitions, schemas and results

Verbs action definitions come from the MCP `Tool` definition at revision `2025-11-25`, with an added `confirmation` field. Call results use the MCP `CallToolResult` shape. Verbs covers MCP tools only, with no equivalent of MCP resources, prompts, sampling or tasks.

Download the JSON Schema for action definitions from [action.schema.json](/schema/action.schema.json).

## Complete action definition example

Here is a JSON action definition returned by a provider's `ListActions`:

```json
{
  "name": "send_email",
  "title": "Send email",
  "description": "Send an email from the user's account. It is delivered immediately and cannot be recalled.",
  "inputSchema": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "type": "object",
    "properties": {
      "to": {
        "type": "array",
        "items": { "type": "string" },
        "description": "Recipient email addresses."
      },
      "subject": {
        "type": "string",
        "description": "Subject line."
      },
      "body": {
        "type": "string",
        "description": "Plain-text body."
      }
    },
    "required": ["to", "subject", "body"]
  },
  "outputSchema": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "type": "object",
    "properties": {
      "messageId": { "type": "string" },
      "sentAt": { "type": "string", "format": "date-time" }
    },
    "required": ["messageId", "sentAt"]
  },
  "annotations": {
    "openWorldHint": true
  },
  "confirmation": "always"
}
```

### Fields

| Field            | Type              | Required | Description                                                                                                                      |
| ---------------- | ----------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `name`           | `string`          | Yes      | Unique identifier within the provider.                                                                                           |
| `title`          | `string`          | No       | Human-readable label shown in prompts, such as `"Send email"`.                                                                   |
| `description`    | `string`          | No       | What the action does and when to call it.                                                                                        |
| `inputSchema`    | `object`          | Yes      | JSON Schema 2020-12 for call arguments. Its root `type` is `"object"`.                                                           |
| `outputSchema`   | `object`          | No       | JSON Schema 2020-12 for `structuredContent`. Its root `type` is `"object"`.                                                      |
| `annotations`    | `object`          | No       | Hints: `title`, `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`. Hints never change confirmation behaviour. |
| `confirmation`   | `string`          | No       | `"none"`, `"prompt"` or `"always"`. Defaults to `"always"`.                                                                      |
| `icons`, `_meta` | `array`, `object` | No       | Optional MCP fields passed through unchanged. The broker never fetches icon URLs.                                                |
| `execution`      | `object`          | No       | Optional MCP task field. Libraries pass it through unchanged and clients ignore it.                                              |

When displaying an action name in a prompt, the broker uses `title`, then `annotations.title`, then `name`. Write `title`, `description` and argument descriptions in the language of the user's session, or in English if that language is unavailable.

## Schema and naming rules

- Use JSON Schema `2020-12`. If `$schema` is present, set it to `"https://json-schema.org/draft/2020-12/schema"`.
- Keep all `$ref` pointers internal to the schema, such as `#/$defs/Note`. `@useverbs/sdk` rejects external references.
- Prefer action names of 1 to 128 ASCII letters, digits, `_`, `-` and `.`.

### How the broker filters invalid definitions

When the broker parses a provider's action list, it drops:

- entries that are not JSON objects,
- entries whose `name` is empty, over 1024 bytes in UTF-8 or contains `U+0000`,
- both entries when two actions share the same `name`,
- entries without an `inputSchema` object whose `type` is `"object"`.

If a provider sends an unknown `confirmation` value, the broker treats it as `"always"`. If the whole action list exceeds 4 MiB of JSON, the broker treats the provider as having no actions.

## Call arguments and validation boundary

The broker and provider split validation:

```mermaid
flowchart TD
    client["Client sends JSON string"]
    broker["Broker checks JSON, depth and size"]
    provider["Provider validates schema and runs handler"]

    client --> broker
    broker -- "Forwards exact string" --> provider
```

The broker never rewrites arguments or validates them against `inputSchema`. It forwards the client's exact JSON string so the provider receives the exact numbers and values that the call prompt displayed to the user.

## Result examples

Every action returns a JSON object of at most 1 MiB in the MCP `CallToolResult` shape.

### Structured result

When an action declares `outputSchema`, return both `structuredContent` and a text block in `content`. `@useverbs/sdk` generates both:

```json
{
  "content": [
    {
      "type": "text",
      "text": "{\"messageId\":\"msg:4812\",\"sentAt\":\"2026-12-17T10:00:00Z\"}"
    }
  ],
  "structuredContent": {
    "messageId": "msg:4812",
    "sentAt": "2026-12-17T10:00:00Z"
  }
}
```

### Plain text result

```json
{
  "content": [
    {
      "type": "text",
      "text": "Archived 3 messages."
    }
  ]
}
```

### User-facing action failure

When an action ran and failed for a normal domain reason, such as a missing record or invalid input, set `isError: true` instead of failing the D-Bus call:

```json
{
  "content": [
    {
      "type": "text",
      "text": "No note has the ID \"note:999\""
    }
  ],
  "isError": true
}
```

## Designing arguments for prompts

- Use opaque string IDs, such as `"msg:4812"`, when one action refers to an object returned by another action. Clients do not parse those IDs.
- For `always` actions, pass values that decide who is affected, such as email recipients or share targets, as explicit arguments instead of hiding them behind an opaque ID. The call prompt can only display the arguments in the call.
- Do not let an omitted optional argument make an `always` action affect more targets than a provided argument would.
