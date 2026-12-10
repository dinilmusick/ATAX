# Request-Scoped Context Orchestration

Status: **Implemented** (durable Supabase schema/RPCs, automatic action-reference attachment, lazy 64D+3D context retrieval, revision-aware caching, and bounded delegated prompt execution).

## Contract

ATAX exposes three production operations through the existing `atax_module_visions` (Brains) MCP module without increasing the seven top-level MCP module tools:

- `atax_context_action_register`: registers a bounded, secret-scrubbed request-scoped action record with normalized semantic tags and returns a unique four-hour `context_ref` bound to the authenticated principal/client.
- `atax_context_get`: lazily retrieves bounded, request-scoped context using **exactly one** of `action_id` or natural-language `query`.
- `atax_context_prompt`: submits a natural-language problem statement for bounded internal inference through ATAX's existing intelligence/provider routing, coupled with context retrieved from the shared context service.

## Action references

- Every eligible MCP action response automatically receives a unique `context_ref` in the common `worker.mjs` action-response pipeline via `attachContextRef()`.
- `context_ref.action_id` is generated uniquely per invocation (`crypto.randomUUID()`); no process-global or Worker-global `last_action_id` slot exists.
- Default lifetime is four hours (`ACTION_CONTEXT_TTL_MS = 14400000`).
- The reference is a locator, never an authorization credential. Records are bound to `(principal_id, client_id)` and enforced on every lookup.
- Expired, unknown, or cross-client references return an explicit error (`expired`, `not_found`, `forbidden`) and never fall back to another client's context.
- Original action results are preserved untouched; expensive Brain composition and spatial retrieval are deferred until `atax_context_get` or `atax_context_prompt` is called.

## Context lookup & composite Brain routing

`atax_context_get` supports exactly two lookup modes:

1. **Action-derived context (`action_id`)**: resolves the caller-owned action record's stored metadata and semantic tags.
2. **Natural-language context (`query`)**: treats query text as untrusted data, extracts and normalizes semantic tags, and performs fresh semantic retrieval.

The retrieval pipeline (`tools/atax-mcp/context-service.mjs`):
1. Extracts and normalizes meaningful semantic tags while filtering generic boilerplate.
2. Ranks persistent Brains via 64D semantic resonance (`computeBrainResonance64`) incorporating per-Brain `tagWeights` (tag importance) as a bounded modifier within 64D resonance.
3. Generates a composite Working Brain formula (`include_brains` with `op: 'add'`, `subtract_brains` with `op: 'subtract'`, explicit weights, and 64D distortion composed via `composeBrainDistortions`).
4. Separately computes the **64D Brain semantic fabric perspective** and the **3D domain-space roaming position** (`projectTagsTo3D`), along with an adaptive `field_of_vision_radius` and `relevance_threshold`.
5. Retrieves and returns only bounded, relevant raw context (`global_rules`, `rule_sets`, `memories`, `work_items`, `capabilities`) capped by `max_context_chars`.
6. Records Working Brain usage history (`recordWorkingBrainUsage`) while preserving the existing multiple persistent Working Brain list, 30-day rolling episodic history (`EPISODIC_RETENTION_DAYS`), and promotion machinery (`promoteWorkingBrainToLongTerm`).

## Concurrency, caching, and Supabase durability

Migration: `supabase/migrations/20261210120000_request_scoped_context_orchestration.sql`

- Tables:
  - `public.atax_action_context_records` (4-hour rolling TTL, RLS enabled, principal/client indexes)
  - `public.atax_context_retrieval_cache` (4-hour rolling TTL, RLS enabled, principal/client + `action_id` indexes)
- Atomic `SECURITY DEFINER` RPCs (registered in `CANONICAL_RPC_ALLOWLIST` in `tools/atax-mcp/data-api-ledger.mjs`):
  - `atax_context_action_register_v1` (refuses cross-principal/client overwrites on `action_id`)
  - `atax_context_action_get_v1` (enforces ownership and deletes/rejects expired rows)
  - `atax_context_cache_get_v1` (principal/client-scoped cache lookup with hit counter)
  - `atax_context_cache_put_v1` (atomic principal/client-scoped upsert)
  - `atax_context_expired_cleanup_v1` (bounded expiry cleanup, strictly separate from 30-day Working Brain history)
- Cache keys incorporate `principal_id`, `client_id`, `mode`, normalized sorted semantic tags, selected Working Brain composition/revision, all persistent Brains' revisions and `tagWeights`, `SEMANTIC_PROJECTION_VERSION`, `CONTEXT_ROUTING_REVISION`, and `max_context_chars`. Any change automatically invalidates/recomputes.

## Delegated prompt endpoint

`atax_context_prompt`:
- Validates and wraps user prompt text via `buildDelegatedPromptEnvelope` (`prompt_is_untrusted_input: true`).
- Retrieves bounded context through the exact same `retrieveContext` service as `atax_context_get` (enforcing ownership and expiry if `action_id` is provided).
- Selects an eligible internal provider/model via `atax_intelligence_model_catalog_v2` + `rankIntelligenceCandidates` (incorporating `preferred_capabilities` and semantic domain tags) with fallback to configured free-tier providers.
- Couples context (`<retrieved_atax_context>`) and untrusted user input (`<untrusted_user_prompt>`) behind explicit prompt-injection boundary instructions.
- Executes bounded inference (`max_tokens <= 2048`) via `executeWeightedInference` and scrubs any credentials/secrets.
- Never spawns or schedules resident agents (`resident_agent_spawned: false`).
