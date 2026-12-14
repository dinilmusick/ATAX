# Mandatory Working Brain Selection and Lazy Context Contract

Status: foundation PR; implementation handoff required.

## Invariants

1. Working Brains are independent peer workspaces. There is no global active, privileged, first-created, first-listed, or default Working Brain.
2. Every MCP client establishes a stable client/session identity and explicitly selects an existing Working Brain or creates one through the session-selection operation before invoking operational endpoints.
3. Missing selection is a structured rejection (WORKING_BRAIN_SELECTION_REQUIRED); an unknown, deleted, or inaccessible selection fails closed. Never choose another workspace.
4. The selected Working Brain identity is part of every subsequent request's server-validated session envelope. When an operation accepts a Working Brain ID, the wrapper propagates the selected ID and rejects conflicting IDs.
5. Selection does not hydrate context. Ordinary operations return their result plus the selected Working Brain identity and lazy context/memory guidance. The MCP client calls atax_context_get only when additional context is needed.
6. Action context registration and retrieval are scoped to the selected Working Brain. An action reference cannot be replayed under a different Working Brain.
7. Durable discoveries, decisions, constraints, and execution knowledge should be recorded in the selected Working Brain. Do not silently store them in Primary Brain or a default workspace.

## Bootstrap

- MCP clients send a stable Mcp-Session-Id or X-Atax-Client-Id.
- atax_session_brain_options lists available workspaces without hydrating them.
- The client prefers reusing a suitable existing Working Brain; create a new one only when none is suitable.
- atax_session_brain_select validates the choice and persists the client-scoped binding.
- operations.list and the selection bootstrap operations remain callable before selection; operational endpoints do not.

## Lazy response guidance

Every successful operational response should include the selected Working Brain ID and a natural-language note that:
- the selected Working Brain is where this work belongs;
- atax_context_get can retrieve additional context using the response context_ref/action_id and the same working_brain_id;
- relevant discoveries and decisions should be recorded with atax_domain_space_memory_store in visions:working:<working_brain_id>;
- context was not automatically hydrated.

## Modalities

Conversation may use lightweight selection metadata without hydrating context. Planning and Work require a selected Working Brain. Self-improvement is an always-available activity, not a separate modality. The universal session contract prevents operational requests from silently acquiring a default workspace.

## Known follow-up work

- Audit every tool, REST route, resource, and internal agent entrypoint for missing-ID paths and implicit store calls.
- Ensure session identity survives all supported MCP transports and clients; fail clearly if a stable session key is absent.
- Propagate session identity through module state aggregation, nested tool calls, internal inference agents, request continuation, commits, and handoffs.
- Complete integration tests for two simultaneous clients selecting different Working Brains, missing selection, mismatched IDs, deleted selections, lazy context retrieval, and memory write-back.
- Remove legacy active fields and all remaining fallback references from persisted visual-state migration and frontend contracts without breaking old data.
- Verify no context is hydrated by the wrapper merely because a Working Brain is selected.
