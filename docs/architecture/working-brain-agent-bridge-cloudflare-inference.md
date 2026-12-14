# Working Brain Multi-Workspace, Agent Bridge, and Cloudflare Inference

Status: foundational PR; implementation handoff required.

## Scope

This change set adds three coordinated capabilities while preserving the existing deterministic router and the current 64D Brain geometry:

1. Expose every persisted Working Brain in the UI, with create/select/refresh controls.
2. Add an optional agent-assisted Working Brain route and a general MCP agent-message bridge.
3. Add Cloudflare Workers AI as an inference provider alongside existing providers.

The ordinary deterministic Working Brain routing path remains available and is the default. Agent-assisted routing is an explicit opt-in path.

## Architectural invariants

- Supabase remains canonical durable state. In-memory Worker state is a cache/projection only.
- Multiple Working Brains remain independent; their mounted Long-Term Brains, masks, viewport and history must not leak across one another.
- MCP request routing is request-scoped. It must not mutate the globally selected UI Working Brain or another MCP client's session binding.
- The 384D language embedding layer may rank/select Working Brain candidates. Existing 64D contextual distortion/resonance and focal viewport retrieval remain separate capabilities until measured otherwise.
- Agent messaging targets already-running, externally-created agent sessions. ATAX MUST NOT create, spawn, or schedule agents. A missing agent is a clear unavailable result, never a hidden spawn fallback.
- Agent proposals to create a Working Brain are proposals. A distinct authorized Working Brain creation operation persists the brain; it must not select it globally unless the caller explicitly requests a UI selection.
- Cloudflare Workers AI uses the same provider contract, weighted rotation, authorization, error normalization and capacity-observation path as other inference providers. Never report token usage as Cloudflare neuron usage.
- Never store or expose API tokens in provider list responses, logs, tool results or UI.

## Existing implementation observations

- `server/domainSpaceService.ts` already returns `workingBrains` and exposes list/create/update/select endpoints.
- `tools/atax-mcp/visual-store.mjs` already persists a `workingBrains` collection and active ID.
- `src/components/BrainsView.tsx` currently hydrates and renders only a singular `workingBrain` card. The new `WorkingBrainsPanel` is a reusable foundation; integrate it into the existing page and wire it to the canonical endpoints.
- `tools/atax-mcp/worker.mjs` registers tools from module arrays. Add the new agent bridge tools to that registry and the canonical module routing/discovery manifest.
- `tools/atax-mcp/inference-tools.mjs` has weighted account failover. This PR adds Cloudflare without changing existing provider semantics.
- `tools/atax-mcp/provider-manifests.mjs` already models Cloudflare as a compute/deploy provider; this PR adds its inference capability contract so the existing provider-account UI can expose it.
- Open PR #1974 modifies `server/ataxInferenceTrickle.ts`, `server/supabaseSubstrate.ts`, `src/components/IntelligenceRouterView.tsx`, `src/components/settings/ProvidersAccountsView.tsx`, `tools/atax-mcp/inference-tools.mjs`, `tools/atax-mcp/worker.mjs`, and related readiness files. This PR intentionally branches from `main` and does not include or alter PR #1974. There are intentional overlapping edits in `inference-tools.mjs`; the handoff agent must compose both patches, preserving PR #1974's multi-message/tool-call/readiness behavior and this PR's Cloudflare provider path. The `worker.mjs` changes are in separate regions but must be merged and revalidated together.

## MCP agent bridge contract

The foundational tool module defines:

- `atax_agent_sessions_list`: list registered live agent sessions.
- `atax_agent_message`: message one registered agent session.
- `atax_working_brain_route_agent`: ask an agent to recommend an existing Working Brain or propose a new one.

The host injects `env.__ataxAgentBridge` with `listAgents()` and `sendMessage(input)`, and `env.__workingBrainAgentRouter` with `route(input)`. Implement adapters using the existing canonical session/agent registry and messaging transport. Do not invent a new agent lifecycle, table, or RPC until the existing registry and persistence contracts have been inspected.

A route result is one of:
- `select_existing` with `workingBrainId`
- `create_working_brain` with a named `workingBrainDraft`
- `clarify`
- `no_match`

Every result is explicitly request-scoped and sets `mutateGlobalSelection: false`.

## Cloudflare Workers AI provider

Support two execution paths under the same provider ID:
- Native Worker binding `env.AI.run(model, input)` when available.
- Cloudflare account REST API for external runtimes, using account ID plus a scoped API token.

Use the official OpenAI-compatible chat-completions route for REST. The REST integration uses the official OpenAI-compatible `/ai/v1/chat/completions` endpoint and optionally sends `cf-aig-gateway-id` for Workers AI and dynamic routes. The current default model is a configurable example, not a permanent catalog guarantee. Cloudflare's newer `createAI` provider in the Agents SDK also exposes AI Gateway catalog models, dynamic routes, streaming, structured outputs and agentic tool use, but it requires the Agents SDK and AI SDK peer dependencies; retain the lightweight fetch adapter unless the completed design demonstrates that those SDK features are needed. The handoff agent must verify current model IDs, supported request fields, output shape, API token scopes, and Cloudflare's then-current pricing/quota details against official documentation before enabling production defaults. The free allocation is a daily neuron budget; it is not an unlimited or guaranteed free model tier. Do not synthesize neuron accounting from token counts. Persist only confirmed quota observations.

Required configuration:
- `CLOUDFLARE_ACCOUNT_ID` or the existing per-account `CLOUDFLARE_ACCOUNT_ID_<ALIAS>`
- A scoped token via the canonical provider vault (`CF_KEY_<ALIAS>` / `CLOUDFLARE_TOKEN_<ALIAS>`), or the existing AI inference configuration (`AI_KEY_cloudflare__<ALIAS>` / `AI_INFERENCE_ACCOUNTS_JSON`)
- Optional `ai_gateway_id` in provider account metadata or `CLOUDFLARE_AI_GATEWAY_ID`
- Native Worker deployments may use the `AI` binding and should not require an API token for that path.

## Acceptance criteria for completion

### Working Brains
- UI renders all persisted Working Brains, count, active UI selection, create/select actions, empty/loading/error states.
- UI list is refreshed from canonical API after MCP-created or API-created Working Brains.
- Creating a Working Brain does not silently destroy or overwrite another Working Brain.
- Select operation updates only the intended UI/global selection; MCP session selection remains independent.
- Tests cover two or more Working Brains, persistence reload, selection isolation, and UI list behavior.

### Agent bridge
- Tools are registered in the public MCP tools/list and routed through the proper canonical module.
- List/message operations are principal-scoped and reject unregistered or unauthorized agents.
- Agent messages have bounded payloads, conversation/request IDs, correlation IDs, and deterministic timeouts.
- Agent-assisted route is opt-in, bounded, auditable, and returns a proposal; no hidden agent creation or scheduling.
- The ordinary deterministic route remains the default and works without any agent adapter.
- Tests cover absent adapters, unauthorized agent IDs, timeout, stale sessions, invalid result shapes, create proposals, clarification, and no global selection mutation.

### Cloudflare inference
- Cloudflare appears in provider listing and inference account configuration without exposing secrets.
- Native binding and REST paths are tested independently.
- Weighted rotation/failover and 429 cooldown behavior work.
- Native binding errors and REST errors normalize to existing inference result shape.
- Cloudflare neuron quota is tracked separately from token usage and unknown quota is represented as unknown.
- Existing provider tests remain green.

### PR integration and merge safety
- Keep this PR open and do not merge it.
- Do not merge or rewrite PR #1974.
- Before any merge, inspect both PRs' current bases, heads, changed files, overlapping hunks and CI.
- Rebase/retarget only after the owner explicitly authorizes a merge plan. Preserve both PR branches and resolve conflicts by composing behavior, not choosing one side wholesale.


## Official Cloudflare references

- Workers AI OpenAI-compatible endpoints: https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/
- Cloudflare Agents SDK `createAI` provider: https://developers.cloudflare.com/agents/models/ai-sdk/
- AI Gateway REST API and gateway routing: https://developers.cloudflare.com/ai-gateway/get-started/
- Workers AI pricing and daily neuron allocation: https://developers.cloudflare.com/workers-ai/platform/pricing/

The REST endpoint currently used by the scaffold is `/accounts/{account_id}/ai/v1/chat/completions`. Cloudflare documents `/ai/v1/responses` separately for agentic workflows; adding that request/response protocol should be a separate, tested extension rather than pretending the chat-completions schema supports it.
