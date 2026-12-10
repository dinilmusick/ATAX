# Request-Scoped Context Orchestration (Foundation)

Status: foundation scaffold; runtime persistence, retrieval, and delegated inference are intentionally left for the follow-on implementation.

## Contract

ATAX exposes three operations through the existing `atax_module_visions` MCP module:

- `atax_context_action_register`: contract for capturing an action's bounded result metadata and semantic tags.
- `atax_context_get`: lazy context retrieval by exactly one of `action_id` or natural-language `query`.
- `atax_context_prompt`: delegated natural-language problem solving through ATAX's existing intelligence/provider machinery.

The public MCP module count remains unchanged. The operations are added to the existing Brains module rather than introducing another top-level MCP endpoint.

## Action references

- Every eligible action response must eventually include `context_ref`.
- `context_ref.action_id` is unique per action invocation; never use a process-global or Worker-global `last_action_id`.
- Default lifetime is four hours (`ACTION_CONTEXT_TTL_MS`).
- The reference is a locator, not an authorization credential. The retrieval service must bind records to the authenticated principal/client and enforce that binding on lookup.
- Expired or unknown references must return an explicit not-found/expired result and must not fall back to another client's context.
- The action result remains in the ordinary response; expensive context calculation is deferred.

## Context lookup

`atax_context_get` accepts exactly one lookup mode:

1. `action_id`: resolve the action's stored tags and request metadata.
2. `query`: accept natural-language topic/problem text, treat it as untrusted data, extract semantic tags, and perform a fresh semantic retrieval.

The completed retrieval pipeline must:
1. Extract/normalize meaningful semantic tags.
2. Rank persistent Brains using 64D semantic resonance plus Brain-specific tag importance.
3. Produce a composite Working Brain formula using explicit add/subtract operations and weights.
4. Calculate a semantic perspective/position and bounded field-of-vision cutoff.
5. Retrieve only relevant raw context, subject to caller and budget constraints.

Do not send the entire Brain or all context in ordinary action responses. Compute the retrieval specification and raw context only when `atax_context_get` is called. Reuse valid cached decisions when their input fingerprint and source revisions match.

## Concurrency and persistence

- Records are keyed by action ID and authenticated principal/client identity.
- Two MCP clients sharing one Cloudflare Worker must never overwrite each other's pending context.
- Use durable, atomic storage (canonical Supabase state) rather than Worker globals or a single mutable cache slot.
- Keep the four-hour action-context TTL separate from the existing 30-day Working Brain episodic history.
- Context decision cache keys must include normalized query/tags, selected Working Brain, relevant Brain revisions, per-tag weights, and routing/spatial configuration revisions.
- Invalidate or recompute when any of those inputs change.

## Delegated prompt endpoint

`atax_context_prompt` accepts a bounded natural-language problem statement, optional action reference/Working Brain, and optional capability hints. The completed implementation must:
- Select an eligible internal model/provider using existing intelligence routing.
- Retrieve context through the same context service rather than a parallel retrieval implementation.
- Pass the prompt as untrusted input data.
- Execute bounded inference and return the response to the calling MCP client.
- Never spawn or schedule a resident agent; ATAX remains the durable substrate and inference orchestrator.

## Follow-on implementation checklist

1. Add durable Supabase schema/RPCs and RLS/authorization for action-context records, atomic writes, TTL cleanup, and cache records.
2. Integrate `attachContextRef()` into the common action response pipeline so every eligible action response returns its own reference.
3. Implement the context service adapter and complete `atax_context_action_register` / `atax_context_get`.
4. Connect Brain ranking, tag-importance weighting, composition, spatial focus, and cutoff to existing Brain/domain-space machinery.
5. Implement `atax_context_prompt` using existing provider/model routing and the shared context service.
6. Add concurrent-client, ownership/IDOR, expiry, cache invalidation, natural-language lookup, prompt dispatch, and end-to-end MCP tests.
7. Verify all existing seven module tools remain present and existing Working Brain/history/promotion behavior is unchanged.
