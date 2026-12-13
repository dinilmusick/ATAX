# ATAX Agent Work Continuity & Hierarchical Delegation

**Status:** Foundation contract and durable-schema scaffold. Runtime wiring and independent verification remain follow-up work.

## Objective

Keep every agent at its assigned abstraction level while making delegation, bounded context use and cross-agent continuity the default ATAX operating pattern. A coordinator may establish a Vision, delegate its Goals, and continue shaping the larger plan. Goal-level agents define strategy and acceptance criteria, then delegate Tasks. Task-level agents complete bounded leaf work and report when the parent Goal needs additional sibling Tasks.

## Lifecycle boundary

ATAX is the durable work substrate, not an agent host or scheduler. Agents are created externally by ChatGPT, IDE or orchestrator runtimes. ATAX must never spawn, schedule or keep resident agents. ATAX exposes structured delegation guidance and a durable handoff packet that an external host may use to route or instantiate an agent. A handoff request is not proof that an agent was spawned.

## Existing infrastructure to reuse

- Canonical atax_request and atax_request_commit hydration/lineage.
- resolveAgentWork for shared work resolution.
- claimWorkSocketAtomically and commitWorkSocketOutcome for exclusive claims, fencing and outcome persistence.
- Existing WorkSocket/WorkNode hierarchy and decomposition validation: Vision -> Goal -> Task; Task is a leaf.
- Existing Cortex/preemptive guidance middleware.
- Existing durable WorkSocket/agent records only where compatible with external agent ownership. Do not create another scheduler or WorkSocket graph.

## Hierarchical delegation guidance

Every context-bearing request and WorkSocket execution hydration should include compact delegation_guidance derived from the assigned socket level.

| Level | Owns | Delegates |
|---|---|---|
| Vision | Outcome, scope, constraints and success definition | Goals |
| Goal | Strategy, milestones, dependencies and acceptance criteria | Tasks |
| Task | One bounded executable unit and evidence | No Task children; request sibling Task decomposition from the parent Goal if oversized |

The instruction is normative: remain accountable for the assigned level, but do not personally implement every lower-level detail. Delegation is selective, not indiscriminate fan-out. Require separable work, explicit dependencies and acceptance, parent accountability, and coordination-cost justification. Respect concurrency, quota, deadlines and claim leases.

## Append-only WorkSocket journal

The journal is separate from mutable WorkSocket description/status/result fields. Each agent run appends events; it never overwrites another agent's notes.

Required fields: WorkSocket type/ID, agent identity, unique agent-run identity, event type/status/timestamp, concise summary, completed and remaining items, findings, blockers, next action, observed token usage and handoff lineage.

A later agent must receive the relevant ordered journal before executing. Hydration must be bounded: provide a recent window plus compact summary and continuation cursor. Pagination must be stable and deterministic. Corrections are new events referencing prior events; no silent update/delete. Scrub secrets and enforce payload limits before persistence.

## Per-agent, per-WorkSocket context budget

A budget belongs to one agent run on one WorkSocket, never to a Worker isolate or global agent profile. Track maximum tokens, actual observed usage, reserved/in-flight tokens, remaining budget, warning threshold and last checkpoint.

At the warning threshold (initial contract target: 20% remaining), the agent checkpoints progress, summarizes unfinished work and prepares handoff. At exhaustion, it must not begin another model/tool execution cycle; it records a final checkpoint and releases/expires its claim through the canonical lease path. Budget exhaustion never authorizes another agent to bypass the atomic claim.

Provider-reported usage is authoritative when available. Estimated counts must be labeled estimates. If reliable accounting is unavailable, use a conservative bounded-turn/character fallback and expose the accounting mode. Child budgets are bounded by parent remaining budget and child profile cap. Never double-count physical token usage across parent/child records.

## Handoff and recovery

A handoff packet includes exact WorkSocket identity and claim state, outgoing agent/run identity, latest status, bounded journal continuation, completed/remaining/findings/blockers/next action, budget state, acceptance criteria, dependencies and evidence references.

The receiving agent rehydrates the canonical WorkSocket, verifies handoff and claimability, reads the journal, acquires the atomic claim, then continues. The packet is context, not authorization. On unexpected stop, the existing lease/recovery mechanism remains authoritative; a journal cannot revive an expired claim.

## Proposed MCP surface

Preserve the existing seven top-level module tools. Add operations under the existing WorkSockets module:
- atax_work_socket_agent_journal_append
- atax_work_socket_agent_journal_get
- atax_work_socket_agent_budget_checkpoint

Existing handoff/status responses should later include journal cursor and budget summary. atax_request should return delegation_guidance for resolved WorkSockets; hydrate-only requests without a selected socket should return the compact general hierarchy rule. External and internal transient-agent adapters must call the same guidance builder. No raw spawn/scheduler endpoint is added.

## Foundation files

- shared/agent-work-continuity-contract.mjs — pure normalization, hierarchy guidance, budget projection and handoff envelope.
- tools/atax-mcp/agent-work-continuity-service.mjs — adapter-injected service seam with no in-memory persistence fallback.
- tools/atax-mcp/agent-work-continuity-tools.mjs — scoped MCP operation definitions for journal append/read and budget checkpoints.
- tools/atax-mcp/request-orchestration.mjs — adds level-specific guidance to resolved candidates and the recommended WorkSocket.
- tools/atax-mcp/preemptive-guidance.mjs — replaces internal-agent spawning instructions with external-host delegation, journaling and budget handoff rules.
- tools/atax-mcp/agent-work-continuity.test.mjs — pure contract coverage and integration TODOs.
- supabase/migrations/20261213140000_agent_work_continuity_foundation.sql — append-only journal and per-run budget schema/RPC foundation.

## Required completion work

1. Finish and validate the migration against the canonical schema, including RPC allowlisting, principal-scoped ownership checks and safe grants.
2. Implement/register MCP operations, preserving seven-module surface and module scope checks.
3. Integrate guidance into atax_request hydration, WorkSocket resolution and every transient-agent execution prompt.
4. Persist checkpoints before release, timeout, cancellation, failure and budget handoff; receiving agents must read the journal before claim/execute.
5. Implement usage accounting, budget reservation/reconciliation, hard stop and parent/child budget propagation without bypassing leases.
6. Add end-to-end tests for sequential resume, interrupted-agent recovery, concurrency races, principal isolation, bounded journal hydration, budget exhaustion and no double-counting.
7. Run focused tests, full npm test, npm run lint, frontend build and Worker bundle checks on the exact PR head. Verify migration/RPCs in an isolated database; do not apply experimental migrations to production.
8. Keep this PR open until all gates pass and independent verification is recorded.

## Acceptance criteria

- Every agent receives the same hierarchy/delegation instruction at its correct level.
- No execution occurs without the canonical atomic claim.
- Progress is append-only and durable across agent runs and Worker restarts.
- Successive agents receive completed/remaining work, findings, blockers and next action.
- Budgets are per agent-run/socket, measured honestly, and stop new work at exhaustion.
- Budget handoff never silently marks work complete.
- ATAX never spawns or schedules agents.
- No second WorkSocket graph, scheduler or process-local durable-state cache is introduced.
- Independent verification remains mandatory.
