# WorkSocket Delegation and Context-Budget Contract

Status: implemented and wired across the canonical MCP module surface (`atax_module_worksockets`), preemptive guidance, `atax_request` hydration, and Supabase task-ledger / socket-budget adapters. No new database migration is required.

## Purpose

Keep each transient agent working at the abstraction level of its assigned WorkSocket. The agent owns the current node's outcome and delegates separable lower-level work rather than expanding its own scope until it becomes overwhelmed.

ATAX is the durable state substrate. It does not create, schedule, or host the next agent. The external agent/orchestrator uses the persisted handoff package to assign another transient agent.

## Hierarchy

| Assigned node | Appropriate child work |
|---|---|
| Vision | Goals |
| Goal | Tasks |
| Task | Further task atomisation only through the existing canonical socket-atomisation contract |

Delegation is not permission to create arbitrary graph depth. Preserve parent/child relationships, dependencies, acceptance criteria, evidence requirements, system/Working-Brain scope, and independent verification.

## Existing persistence and metering to reuse

Do not create a parallel journal or budget ledger.

- public.task_events is already append-only and contains heartbeat/checkpoint, handoff, loop-iteration, claim/recovery and completion events.
- task_ledger_heartbeat_claim persists the current step and bounded heartbeat_context under the active task claim/fencing token, and appends a heartbeat event.
- task_ledger_record_loop_iteration records structured iteration inputs, outputs, observations and criterion results under the task fence.
- task_ledger_record_handoff is specifically the former-holder/lost-lease audit path. Do not misuse it for a voluntary handoff while a claim is still active.
- socket_task_budgets, socket_usage_events and socket_overflow_reports are the existing durable budget/usage surfaces. tools/socket-budget/index.mjs supplies conservative deterministic metering. Its UTF-8 byte upper-bound estimator is not an exact provider tokenizer; native provider usage and hidden/request overhead remain separate guards.
- Existing atomic claim, heartbeat, release, submit, verification and socket atomisation RPCs remain authoritative.

A normal voluntary handoff should: check the live claim; append a checkpoint through the fenced heartbeat/checkpoint path; confirm persistence; release the current claim through the canonical release RPC; then return a continuation envelope. If persistence or release is unconfirmed, do not tell the external orchestrator that the socket is ready for reassignment. A stale/fenced-out holder must stop writes; it may only use the existing bounded former-lease handoff event path.

## Context-budget behavior

The authoritative budget is the server-owned persisted snapshot for the current WorkSocket, not a caller-provided counter or chat estimate.

- Below 80%: continue at the assigned abstraction level.
- At or above 80% of any applicable directional or combined limit: prepare a checkpoint and continuation handoff if work remains.
- At a hard limit: stop admitting further context/output, persist the last safely admitted checkpoint if the lease is still valid, and do not continue work on the exhausted socket.
- Unknown/unconfigured budget: report unknown; do not invent a token limit or treat missing accounting as unlimited capacity.

The current socket-budget estimator deliberately uses UTF-8 byte upper bounds plus per-transfer overhead. Do not describe it as exact model-token measurement. Integrate actual provider usage where available as an additional cap.

## Append-only continuation journal

The next agent needs the complete bounded event history relevant to the socket, not merely the mutable latest description.

A checkpoint should record:
- agent/session attribution and timestamp;
- status (in_progress, partially_completed, blocked, ready_for_handoff, completed);
- concise summary;
- completed work and remaining work;
- discoveries/findings and blockers;
- evidence/reference identifiers;
- explicit next action;
- budget snapshot and reason for handoff.

The service must hydrate the journal in chronological order with a bounded page/limit, preserve event IDs/timestamps/provenance, and separately expose the latest task snapshot. Do not rewrite older journal entries. The mutable task row remains the current summary; task_events remains the audit trail.

## External handoff envelope

The envelope contains the WorkSocket identity/level, latest checkpoint, bounded journal tail, remaining work, blockers, acceptance criteria, evidence references, verification state, and budget snapshot. It must not contain credentials, provider secrets, or unbounded context dumps.

The envelope is a handoff artifact, not an agent-dispatch command. The external orchestrator determines the next agent and supplies the envelope through its supported agent-creation mechanism.

## Implemented Runtime Surface

All delegation and context-budget operations are exposed through the existing `atax_module_worksockets` MCP module (preserving the 7-module public surface):

| Operation | Scope | Purpose |
|---|---|---|
| `atax_work_socket_delegation_inspect` | `atax:read` | Inspect a WorkSocket's abstraction level, delegation guidance, authoritative server-side budget snapshot, latest checkpoint, and bounded append-only journal slice. |
| `atax_work_socket_delegation_budget_check` | `atax:read` | Evaluate authoritative server-side context budget (`socket_task_budgets` + `socket_usage_events` + `tools/socket-budget/index.mjs` UTF-8 upper-bound meter + optional native provider usage guard). Never trusts caller-supplied snapshots as authorization. |
| `atax_work_socket_delegation_checkpoint` | `atax:write` | Persist an append-only structured progress checkpoint via canonical fenced `task_ledger_heartbeat_claim` (preserving all prior `public.task_events` entries and rejecting stale fencing tokens). |
| `atax_work_socket_delegation_handoff` | `atax:write` | Execute the voluntary fenced handoff lifecycle: validate active claim -> persist checkpoint -> confirm persistence (never release on failure) -> release claim via `task_ledger_release_claim` (never mark ready for reassignment if release is unconfirmed) -> return bounded external continuation envelope. |
| `atax_work_socket_delegation_continuation` | `atax:read` | Hydrate bounded, lazy continuation context for the next externally created agent (parent/child relationships, socket snapshot, latest checkpoint, bounded journal tail, completed/remaining work, findings, blockers, evidence references, acceptance criteria, dependencies, budget usage/remaining capacity, and independent-verification gate) with strict principal and Working Brain isolation. |
| `atax_work_socket_former_lease_handoff` | `atax:write` | Record a bounded append-only lost-lease handoff note via `task_ledger_record_handoff` strictly when the caller's lease has been lost (rejects active-claim misuse with `active_claim_use_fenced_checkpoint`). |

### Deterministic Guidance Wiring

- `tools/atax-mcp/preemptive-guidance.mjs` composes deterministic `delegationGuidance` via `buildDelegationGuidance` on `atax_upsert_node`, `atax_claim_socket`, `atax_commit_socket`, `atax_query_graph`, `atax_work_socket_discover`, `atax_request`, `atax_work_socket_upsert`, `atax_visual_vision_create`, `atax_visual_goal_create`, `atax_visual_domain_node_create`, and all 6 delegation operations.
- `tools/atax-mcp/request-orchestration.mjs` attaches `delegation_guidance` to `atax_request` responses aligned with PR #1968's Conversation / Planning / Work three-modality boundaries.
- `tools/atax-mcp/worker.mjs` registers the 6 delegation operations and reconciles `ATAX_INTRO_DOCUMENTATION`, `DUAL_MODALITY_INSTRUCTIONS`, and `buildClientSystemPrompt` with the external-only agent architecture.
- Canonical Supabase RPCs (`task_ledger_check_claim`, `task_ledger_heartbeat_claim`, `task_ledger_release_claim`, `task_ledger_record_handoff`) and tables (`public.task_events`, `public.socket_task_budgets`, `public.socket_usage_events`, `public.socket_overflow_reports`) are reused directly; no new database migration or parallel table is introduced.

## Integration map

1. Integrate shared/work-socket-delegation-contract.mjs with the canonical action-aware preemptive guidance and atax_request hydration. Keep this deterministic contextual guidance separate from opportunistic tips.
2. Reconcile with PR #1968's Conversation/Planning/Work boundary and external-only transient-agent rule. Do not restore legacy autoDecompose, internal agent handoff, waitUntil LLM dispatch, or periodic agent scheduling behavior.
3. Wire tools/atax-mcp/work-socket-delegation-service.mjs to the existing task ledger adapters:
   - read the current WorkSocket/task snapshot;
   - read a principal/Brain-scoped, bounded task_events journal;
   - read authoritative socket_task_budgets / socket_usage_events accounting;
   - check the active claim/fencing token;
   - append a checkpoint through the canonical fenced heartbeat/checkpoint RPC;
   - release through the canonical claim-release RPC.
4. Ensure the same guidance and continuation contract is available to every incoming external agent and every supported connection mode. No process-local state may be authoritative.
5. Make continuation hydration part of canonical work context, not a full journal dump on every unrelated request. Use lazy, bounded retrieval with provenance.
6. Keep task atomisation behind the existing canonical atomisation/evidence/verification gates. Do not introduce a new task-child creation path.
7. Add additive migrations only if the existing task_events/budget schema cannot express the required fields. Inspect live canonical Supabase definitions first; do not create a second journal/budget table or weaken RLS.
8. Add focused contract, adapter, concurrency/fencing, budget-boundary, reconnect/continuation, and cross-principal/Brain-isolation tests.
9. Verify node --test tools/atax-mcp/work-socket-delegation.test.mjs, existing socket-budget and task-ledger tests, full repository tests, typecheck/build, Worker bundle, and live Supabase behavior. Record which checks were actually run; do not infer live verification from mocks.

## Acceptance criteria

- Every agent is explicitly guided to stay at its assigned hierarchy level and delegate lower-level work.
- A budget approaching/exhausted decision is derived from authoritative persisted accounting.
- Progress is append-only and a subsequent agent receives the checkpoint plus bounded journal history.
- Checkpoint persistence is confirmed before claim release; failed persistence never releases the claim.
- A stale claim cannot write a checkpoint or release a newer holder's claim.
- ATAX never creates/schedules agents; external agent creation remains outside the substrate.
- Existing task ledger, socket budget, atomisation, evidence, and independent verification contracts are reused without parallel state systems.
