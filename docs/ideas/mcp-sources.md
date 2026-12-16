# Idea: MCP sources in the broker

Status: parked, not approved. Design notes kept for later.

## Goal

- Let users plug any MCP server into Verbs once and use its tools from every
  assistant through the broker, like Executor (https://executor.sh/).
- **Rejected:** wrapping each MCP server as a provider with its own desktop
  file and app ID. The user finds it unnatural and says it leaves bloat on the
  system.
- The user accepts that the Verbs spec may not cover all of MCP.

## Related parts of the spec and code

- `spec/verbs.md`: §3 Identity, §4 Providers (§4.2 the broker MUST NOT start
  apps), §5.3 Differences from MCP, §6.2 What is stored, §7 Confirmation
  (§7.1 the provider classifies levels), §9 Calls, §14 Future work.
- `spec/rationale.md`, if it exists, for the reasons behind the current design.
- `packages/mcp-bridge`: the existing bridge that exposes Verbs actions to
  MCP clients (the opposite direction).
- `packages/verbs`: TS provider library (`desktop.ts`, `define-action.ts`).
- `broker/src/broker/providers.rs`, `broker/src/gui_prompter.rs`: provider
  handling, and an existing example of a helper process split out of the
  broker.

## Proposed design (not approved)

- **Sources**: MCP servers configured in the broker settings, separate from
  desktop-file providers. The broker acts as an MCP client to them.
  Connections and approvals work as they do for providers.
- **Identity namespace**: sources get IDs such as `mcp:github` that can never
  collide with app IDs, and `ListApps` reports each entry's kind.
- **Confirmation**: the user sets levels per tool in settings, defaulting to
  `always`. `readOnlyHint` may be offered as a suggestion but is never applied
  automatically, because annotations come from an untrusted server. This
  changes the classification model in §7.1.
- **Adding a source runs code** (stdio command, unsandboxed). Sources are
  therefore added only in the settings window, never over D-Bus, the same
  rule as connection storage in §6.2.
- **Lifecycle**: the broker (or helper) may start stdio sources on demand.
  §4.2 forbids this only for apps.
- **Auth**: OAuth for HTTP sources runs from settings. Tokens go in the Secret
  Service, and clients never see them.
- **Elicitation** from a source goes through the broker's trusted prompt UI.
  Sampling is refused. Resources and prompts stay in future work (tools only).
- **Architecture**: keep the MCP client, process supervision and OAuth out of
  the broker. A `verbs-sources` helper, spawned by the broker, does that work
  and talks to the broker over an inherited private pipe. The broker trusts it
  because the broker spawned it, and it appears on D-Bus like a set of
  providers. It could be written in Rust (the rmcp crate) or in TS on
  `packages/verbs`.
- **Separate, later**: tool search/describe/call meta-tools in `mcp-bridge`,
  as Executor does, to keep assistants' context small once there are many
  sources.

## Executor notes (from executor.sh docs, 2026-12)

- Exposes one MCP endpoint with a fixed tool set: skills, search, describe,
  call, execute (sandboxed JS), resume.
- Stores credentials and OAuth tokens itself, and agents never see them.
- Approval modes: automatic, model, browser, native (MCP form elicitation).
  Per-tool rules can allow, deny or require approval. Connections can be
  scoped to chosen apps and tools. Approvals expire after 15 minutes, and it
  has no approval memory.

## Open questions

- Should the helper be Rust or TS?
- Is the `mcp:` ID prefix acceptable, or should sources share reverse-DNS
  naming?
- Should sources be optional in the spec, or required of every broker?
- Should elicitation and resources be in v0.1 scope?
