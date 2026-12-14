# Multi-Working-Brain, Agent Bridge, and Cloudflare Inference

Status: foundational PR; implementation and verification handoff required.

## Core Working Brain architecture

Working Brains are a collection of independent, temporary, purpose-specific brains, equivalent peers to Persistent Brains. There is no global active Working Brain, no singular authoritative Working Brain, and no implicit default brain for MCP clients.

Each Working Brain has its own identity, description, semantic/context state, Persistent Brain mounts and distortion configuration, goals/tasks/memories/evidence, lifecycle, and usage history.

### Mandatory MCP client selection

Every MCP client must explicitly select a Working Brain before any Working-Brain-scoped context or operation:

1. Call the Working Brain catalogue/list operation.
2. Prefer reusing a suitable existing Working Brain.
3. Create a new Working Brain only when no existing brain is suitable for the client's purpose.
4. Retain the returned Working Brain ID in the client's own session/request state.
5. Supply that ID on every brain-scoped context, memory, goal, task, viewport, mount, distortion, history, and agent-message operation.

There is no semantic router for Working Brain selection. The MCP client makes the choice using the catalogue. ATAX validates and enforces the explicit ID; it does not infer a brain, silently fall back to another brain, or mutate a global active selection.

A client may explicitly change its own selection by selecting another catalogue entry. That selection affects only that client's session/request state. Multiple clients and concurrent requests may use different Working Brains simultaneously.

The UI may provide a local browsing/inspection choice, but it must not present that choice as a globally authoritative active Working Brain or use it as the implicit scope for MCP operations.

### Creation and reuse

Creation is a separate explicit operation. Creating a Working Brain must not select it globally, overwrite another brain, or make it authoritative. The catalogue must expose all available Working Brains with stable IDs and enough descriptive metadata for MCP clients to choose reuse versus creation.

### Failure behavior

- Missing workingBrainId on a brain-scoped operation: reject with structured WORKING_BRAIN_SELECTION_REQUIRED and instructions to list/select first.
- Unknown or inaccessible ID: reject; never fall back to another brain.
- Stale ID: return a clear not-found/stale-selection error and require catalogue refresh.
- No suitable existing brain: client may create a new one, then explicitly use its returned ID.
- No hidden semantic routing, global active ID, or auto-selection.

## Scope

This change set lays foundations for:
1. Exposing all persisted Working Brains in the UI and API catalogue.
2. Mandatory explicit Working Brain selection by every MCP client.
3. A general MCP bridge for communicating with already-running ATAX agents.
4. Cloudflare Workers AI as an inference provider alongside existing providers.

## Architectural invariants

- Supabase remains canonical durable state. In-memory Worker state is a cache/projection only.
- Working Brains are independent peers. Their mounted Persistent Brains, masks, viewport and history must not leak across one another.
- Request/session selection is client-owned and explicit; no global active Working Brain exists.
- 64D contextual distortion/resonance, spatial organization and focal viewport remain intact. This PR does not add a 384D Working Brain router.
- Agent messaging targets already-running, externally-created agent sessions. ATAX MUST NOT create, spawn, or schedule agents.
- Agent messages must include the explicitly selected workingBrainId.
- Cloudflare Workers AI uses the same provider contract, weighted rotation, authorization, error normalization and capacity-observation path as other inference providers. Never report token usage as Cloudflare neuron usage.
- Never store or expose API tokens in provider list responses, logs, tool results or UI.

## MCP agent bridge contract

- atax_agent_sessions_list: list registered live agent sessions.
- atax_agent_message: message one registered agent session; mandatory workingBrainId.
- ATAX does not provide an agent-based Working Brain router or chooser endpoint. The MCP client chooses from the catalogue.
- Host adapters must connect to the canonical agent/session registry and message transport. Do not invent a new agent lifecycle, table, or RPC until existing contracts are inspected.

## Cloudflare Workers AI provider

Support two execution paths under the same provider ID:
- Native Worker binding env.AI.run() when available.
- Cloudflare account REST API for external runtimes, using account ID plus a scoped API token.

Use the official OpenAI-compatible chat-completions route for REST. Optional AI Gateway routing uses CLOUDFLARE_AI_GATEWAY_ID / cf-aig-gateway-id. The Agents SDK createAI integration is a separate higher-level option; retain the lightweight fetch adapter unless the full SDK features are needed. Verify model IDs, supported request fields, output shape, token scopes, and current quota/pricing against official documentation before production defaults. Free allocation is a daily neuron budget, not unlimited inference. Do not synthesize neuron accounting from token counts.

## Acceptance criteria

### Working Brains and explicit selection
- UI renders all persisted Working Brains and their stable IDs/descriptions.
- MCP catalogue/list operation returns all accessible Working Brains.
- Client system instructions require catalogue -> reuse/create -> explicit ID -> scoped operations.
- Every brain-scoped MCP tool requires or derives an explicitly validated ID from the requesting client's own session binding; no global active ID fallback.
- Missing, stale, or inaccessible IDs fail closed with structured errors.
- Creating a brain does not select it globally or overwrite another.
- Multiple clients can concurrently use different Working Brains without cross-talk.
- Tests cover two or more brains, explicit selection, missing IDs, stale IDs, creation/reuse, and concurrent client isolation.

### Agent bridge
- Tools are registered in MCP tools/list and routed through the canonical module registry.
- List/message operations are principal-scoped and reject unregistered or unauthorized agents.
- Messages require Working Brain ID, bounded payloads, correlation IDs and deterministic timeouts.
- No agent spawn/schedule functionality is added.
- Tests cover absent adapters, unauthorized IDs, timeout, stale sessions and mandatory brain scope.

### Cloudflare inference
- Cloudflare appears in provider listing and inference account configuration without exposing secrets.
- Native binding and REST paths are tested independently.
- Weighted rotation/failover and 429 cooldown behavior work.
- Neuron quota is tracked separately from token usage; unknown quota remains unknown.
- Existing provider tests remain green.

### PR integration and merge safety
- Keep this PR open and do not merge it.
- Do not merge or rewrite PR #1974.
- Inspect both PRs' bases, heads, changed files, overlapping hunks and CI before integration.
- Preserve both PR branches and compose overlapping changes; do not accept one side wholesale.

## Implementation notes for handoff

The current BrainsView contains legacy single-workingBrain state and legacy endpoints for mount, mask, viewport and related operations. The added collection panel is only a UI foundation. Complete the refactor so every operation receives the selected brain ID explicitly, and the UI's local inspection selection never becomes a global or cross-client authority. Remove or retire legacy APIs that implicitly resolve a global working brain only after all callers have been migrated and compatibility has been assessed.

The existing buildClientSystemPrompt currently emits activeWorkingBrainId and isActive-style catalogue metadata. Replace this with neutral catalogue metadata and mandatory explicit selection instructions. Never tell clients there is an active/default Working Brain.

## Official Cloudflare references

- Workers AI OpenAI-compatible endpoints: https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/
- Cloudflare Agents SDK createAI: https://developers.cloudflare.com/agents/models/ai-sdk/
- AI Gateway: https://developers.cloudflare.com/ai-gateway/get-started/
- Workers AI pricing and daily neuron allocation: https://developers.cloudflare.com/workers-ai/platform/pricing/
