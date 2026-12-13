# ATAX Agent Work Continuity & Hierarchical Delegation

**Status:** Implemented end-to-end (contract, durable Supabase schema/RPCs, RPC allowlisting, MCP WorkSockets operations, universal delegation guidance across MCP and transient runners, per-run budget enforcement, and comprehensive tests). Independent verification and PR review remain before merge.

## Objective

Keep every agent at its assigned abstraction level while making delegation, bounded context use, and cross-agent continuity the default ATAX operating pattern. A coordinator may establish a Vision, delegate its Goals, and continue shaping the larger plan. Goal-level agents define strategy and acceptance criteria, then delegate Tasks. Task-level agents complete bounded leaf work and report when the parent Goal needs additional sibling Tasks.

## Agent Spawning, Working Brains & Persistent Brains

ATAX supports both externally invoked MCP clients (ChatGPT, Gemini, IDEs, etc.) **and** ATAX-spawned agents driven by available quota/usage across configured AI inference providers:

- **Periodic & handoff-driven spawning**: ATAX spawns agents via `atax_work_socket_agent_handoff` and `atax_work_socket_periodic_attend` (using available inference-provider quota) to complete open WorkSockets left by MCP clients inside **Working Brains (temporary brains)**.
- **Frozen Persistent Brains & repeatable Vision flows**: A **Persistent Brain** is frozen and all work inside its sockets is considered complete. Loading a Persistent Brain into a **Working Brain (temporary brain)** allows resetting its Vision flows to incomplete so the entire Vision flow can be executed again (including on a schedule).
- **Continuity across both external and ATAX-spawned agents**: Append-only WorkSocket journals, per-run token budgets, and handoff envelopes ensure any agent (external MCP client or ATAX-spawned inference agent) can pick up unfinished work cleanly without repeating verified steps.

## Existing infrastructure reused

- Canonical `atax_request` and `atax_request_commit` hydration/lineage.
- `resolveAgentWork` for shared work resolution.
- `claimWorkSocketAtomically` and `commitWorkSocketOutcome` for exclusive claims, fencing, and outcome persistence.
- Existing WorkSocket/WorkNode hierarchy and decomposition validation: Vision -> Goal -> Task; Task is a leaf.
- Existing Cortex/preemptive guidance middleware (`tools/atax-mcp/preemptive-guidance.mjs`).
- Existing 7-module MCP surface (`shared/atax-module-registry.mjs`, `tools/atax-mcp/module-tools.mjs`) and PR #1968 Working Brain session-isolation contract.

## Hierarchical delegation guidance

Every context-bearing request (`atax_request` in `work`, `hydrate`, `inspect`, and `continue` modes), preemptive Vision/Goal guidance, and transient inference execution path (`server/ataxInferenceTrickle.ts`, `server/agentHandoffRunner.ts`) uses the shared `buildDelegationGuidance` / `buildGeneralHierarchyGuidance` / `formatDelegationGuidancePrompt` builders from `shared/agent-work-continuity-contract.mjs`.

| Level | Owns | Delegates |
|---|---|---|
| Vision | Outcome, scope, constraints, and success definition | Goals |
| Goal | Strategy, milestones, dependencies, and acceptance criteria | Tasks |
| Task | One bounded executable unit and evidence | No Task children; record decomposition need and return to the parent Goal for sibling Task decomposition if oversized |

Delegation is selective and parallel where work is genuinely separable, dependencies and acceptance criteria are explicit, parent accountability is preserved, and coordination cost is justified.

## Append-only WorkSocket journal

The journal (`public.atax_work_socket_agent_journal`) is separate from mutable WorkSocket fields and protected by a `BEFORE UPDATE OR DELETE` immutability trigger, RLS, and `service_role`-only grants.

- **Required fields**: WorkSocket type/ID, agent identity, unique agent-run identity, event type/status/timestamp, concise summary, completed and remaining items, findings, blockers, next action, observed token usage, and handoff lineage.
- **Corrections & idempotency**: Corrections are appended as new events referencing `supersedes_entry_id` (verified within the same principal and WorkSocket scope). Optional `idempotency_key` deduplicates retries without creating duplicate rows.
- **Secret scrubbing**: `scrubSensitiveText` and `scrubSensitiveMetadata` redact bearer tokens, API keys, JWTs, and secret assignments prior to persistence.
- **Bounded hydration & stable pagination**: `atax_work_socket_agent_journal_list_v1` uses deterministic keyset pagination on `(created_at DESC, entry_id DESC)`. `buildBoundedJournalSummary` provides a bounded recent window, accumulated completed work and findings, latest remaining work/blockers/next action, and a continuation cursor.

## Per-agent-run, per-WorkSocket context budget

Budgets (`public.atax_work_socket_agent_budgets`) are scoped to `(principal_id, work_socket_type, work_socket_id, agent_run_id)`—never to a Worker isolate or global agent profile.

- **Accounting modes**: `provider_reported` (authoritative), `estimated` (explicitly labeled `is_estimate: true`), and `bounded_turn_fallback` (conservative turn-based fallback when provider usage and estimates are unavailable).
- **Reservation & reconciliation**: `createRunBudgetTracker` tracks in-flight `reserved_tokens`, reconciles actual or labeled estimated usage on completion, releases reservations on failure/cancel without phantom consumption, and deduplicates increments via `usage_event_id` (enforced both in `createRunBudgetTracker` and in `atax_work_socket_agent_budget_checkpoint_v1`).
- **Parent/child propagation**: Child budgets are capped at `min(requested_max_tokens, parent_remaining_tokens)` without mutating parent `consumed_tokens` (preventing physical token double-counting).
- **Warning & hard stop**: At the warning threshold (default 20% remaining), `state` becomes `handoff_recommended` and agents checkpoint and prepare handoff. At exhaustion (`remaining_tokens === 0`), `state` becomes `exhausted`, `can_initiate_execution` becomes `false`, and `stop_policy` enforces stopping new execution, persisting a checkpoint, and releasing the claim through the canonical lease lifecycle without ever bypassing atomic claim enforcement.

## Handoff and recovery

`buildContinuityHandoffEnvelope` and `service.prepareRecoveryContext` enforce the 6-step receiving-agent protocol:
1. Rehydrate the canonical WorkSocket and verify claimability.
2. Read the bounded WorkSocket journal history.
3. Understand completed and remaining work.
4. Inspect blockers and the recommended next action.
5. Acquire the canonical atomic claim (handoff packets are context, never authorization).
6. Continue without repeating verified work, checkpointing before release, failure, timeout, cancellation, or budget handoff.

Independent verification remains mandatory (`independent_verification_required: true`, `self_verification_allowed: false`).

## Registered MCP surface & allowlisted RPCs

The seven top-level MCP module tools are preserved unchanged. Three operations are registered under `atax_module_worksockets` via `tools/atax-mcp/worker.mjs`:
- `atax_work_socket_agent_journal_append` (`atax:write`)
- `atax_work_socket_agent_journal_get` (`atax:read`)
- `atax_work_socket_agent_budget_checkpoint` (`atax:write`)

Four canonical RPCs are registered in `CANONICAL_RPC_ALLOWLIST` (`tools/atax-mcp/data-api-ledger.mjs`):
- `atax_work_socket_agent_journal_append_v1`
- `atax_work_socket_agent_journal_list_v1`
- `atax_work_socket_agent_budget_checkpoint_v1`
- `atax_work_socket_agent_budget_get_v1`

## Implemented files

- `shared/agent-work-continuity-contract.mjs` — universal hierarchy guidance, prompt formatter, secret scrubbing, journal normalization, bounded hydration, `createRunBudgetTracker`, and handoff envelope.
- `tools/atax-mcp/agent-work-continuity-service.mjs` — adapter-injected continuity service, `createSupabaseContinuityAdapters`, `prepareRecoveryContext`, and `checkpointBeforeRelease` with zero in-memory persistence fallback.
- `tools/atax-mcp/agent-work-continuity-tools.mjs` — scoped MCP operation definitions for journal append/get and budget checkpoints.
- `tools/atax-mcp/data-api-ledger.mjs` — `CANONICAL_RPC_ALLOWLIST` entries for all four continuity RPCs.
- `tools/atax-mcp/worker.mjs` — registers continuity tools in `atax_module_worksockets` and updates orientation/system prompt to external-only agent lifecycle.
- `tools/atax-mcp/request-orchestration.mjs` — attaches level-specific or general `delegation_guidance` across all request modes and continuity steps in `work` mode.
- `tools/atax-mcp/preemptive-guidance.mjs` — enforces external-host hierarchical delegation, journaling, and budget-handoff guidance.
- `server/ataxInferenceTrickle.ts` & `server/agentHandoffRunner.ts` — inject the shared universal delegation guidance and continuity/budget hooks into transient execution paths.
- `supabase/migrations/20261213140000_agent_work_continuity_foundation.sql` — append-only journal table/trigger, per-run budget table, and all four `service_role`-only RPCs.
- `tools/atax-mcp/agent-work-continuity.test.mjs` — comprehensive contract, service, concurrency, pagination, budget, principal-isolation, and live 7-module MCP tests.
