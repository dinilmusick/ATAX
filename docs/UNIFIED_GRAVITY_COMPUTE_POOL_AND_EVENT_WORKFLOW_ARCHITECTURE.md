# Unified Gravity Compute Pool and Event-Driven Techne Execution

Status: Foundational architecture contract and implementation handoff.

## Purpose

Establish one canonical, provider-neutral compute resource pool for ATAX. Ferna, Terra, Techne, Hydra, and other modules must not maintain independent compute inventories, provider selectors, account rotators, or competing queues. They submit typed workload requests to the same Gravity resource and execution-routing substrate, using different consumer profiles.

This document defines the architecture and acceptance requirements. It does not claim production integration is complete.

## Non-negotiable constraints

1. GitHub Codespaces are categorically forbidden. Never use Codespaces for a Terra Burrow, deployment, application endpoint/runtime, general-purpose compute, workflow execution, or fallback. Do not advertise it as an eligible Gravity resource. Do not add a Codespaces route, preference, adapter, or retention lifecycle. This is a hard exclusion, not a low score.
2. Repository-hosted CI (GitHub Actions, GitLab CI, Bitbucket Pipelines, Gitea Actions and equivalents) is allowed only for work explicitly scoped to that repository's own build/test/release lifecycle. Never use it as generic Techne compute or endpoint/runtime hosting.
3. CircleCI, Semaphore, Buildkite and AppVeyor are non-repository CI compute candidates when their actual adapters support the workload and account/source constraints are satisfied.
4. Supabase Edge Functions and other database-adjacent edge functions are exceptional lightweight resources only. Never use them for normal workflow execution, decomposition, orchestration, long-running work, large payloads, or general compute. Supabase is primarily the durable state/event substrate, not the compute fleet.
5. FMRL remains an explicitly approved, fenced last-resort path under existing restrictions; it is not a general compute provider or router.

## 1. One resource pool, multiple workload profiles

The pool is a normalized view over existing canonical provider accounts, Vault credentials, resource discovery, worker/deployment registries, health, quota, and usage sources. Do not create a second provider-account registry or duplicate secrets.

A resource may be a CI execution environment, sandbox/container, cloud VM, ATAX Remote worker, deployment/runtime platform, database edge runtime, or another verified execution environment. A provider appears in a profile only when its real adapter advertises the required capabilities. Registration alone is not proof of eligibility.

Ownership:
- Gravity owns resource normalization, hard exclusions, eligibility, scoring, selection, fallback, reservations, and decision provenance.
- Ferna owns Furnace lifecycle and submits development/build/test requirements.
- Terra owns Burrow lifecycle and submits deployment/runtime requirements.
- Techne owns workflow semantics and deterministic decomposition; it asks Gravity to place each execution unit and has no second allocator.
- Hydra owns storage correctness and recovery; bounded sync/hash/transfer/reconciliation work may request compute through Gravity. Storage placement remains Hydra's responsibility.
- Neura owns inference semantics; inference endpoints are not silently treated as general compute.

Existing Gravity domains (compute, hosting, AI inference, intelligence, storage) remain semantically meaningful. A shared resource source can publish capability-qualified descriptors into applicable domains; persistent hosting must not be misclassified as an ephemeral VM.

### Consumer profiles

| Consumer | Workload intent | Typical eligible resources |
|---|---|---|
| Ferna Furnace | Development, build, test, packaging, interactive workspace | ATAX Remote, non-repository CI, Daytona/E2B/verified sandboxes, eligible cloud compute |
| Terra Burrow: full-stack app | Persistent frontend/API hosting, edge runtime, networking and deployment | Cloudflare, Vercel, Railway, Fly, Render and verified hosting providers |
| Terra Burrow: CLI/backend job | Transient command, scheduled or batch work | ATAX Remote, non-repository CI, eligible VM/container providers |
| Techne | Bounded node execution based on resource, duration, state and IO requirements | ATAX Remote, non-repository CI, sandboxes and eligible cloud compute |
| Hydra | Bounded sync, hashing, transfer, reconciliation and integrity jobs | ATAX Remote, eligible transient compute and narrowly scoped provider-native jobs |
| Neura | Model inference | Verified inference endpoints through Neura's Gravity profile |

A full-stack application should use persistent hosting/runtime, not a CI job as an endpoint host. A CLI/backend task may use transient non-repository CI or a compute worker.

ATAX Remote workers should be preferred when online, healthy, authorized, compatible and available. Express this as a Gravity profile preference, never a module-local bypass or first-worker selector. Stale, suspended, draining, platform-restricted or capacity-exhausted workers are ineligible.

Resource descriptors expose only non-secret metadata: stable resource/provider/account/resource IDs; class and operations; platform/architecture/runtime/specs; ephemeral/persistent lifecycle; capacity/concurrency/quota/usage/cost; health/probe/heartbeat; protocol and payload limits; restrictions and eligibility reason. Resolve credentials only inside the selected provider adapter.

## 2. Unified routing and queue contract

There is one logical compute-routing API and one durable execution-unit lifecycle. Provider-specific queues/adapters may exist behind it (for example, CI dispatch versus Remote worker polling), but they do not own provider selection or duplicate workload state.

Lifecycle: normalize request -> select consumer profile -> discover -> hard-filter -> score -> claim/reserve -> dispatch -> receipt -> reconcile -> release.

Each dispatch preserves workflow/run/node or module operation identity, selected profile and immutable requirements, stable dispatch/idempotency IDs, opaque provider/account/resource identity, attempt/lease/fencing/deadline/cancellation, bounded inputs or artifact references, result receipt, verification evidence, usage and timestamps. Retryable failures must re-run Gravity selection rather than blindly retrying the same resource.

## 3. Workflow persistence before execution

The Cloudflare MCP Worker is an admission/control-plane interface, not the durable workflow store or general compute engine.

On workflow creation/execution, the entry Worker authenticates and authorizes the caller, validates the graph/revision/budgets/confirmations/inputs, then durably writes the workflow snapshot, run record and initial event/dispatch intent to Supabase. The state and event intent must commit atomically using a transactional outbox or equivalent. It returns an accepted response with workflow/run/correlation IDs; it does not await the complete workflow.

Inline/temporary workflows may not exist only in Worker memory. Their durable records retain their declared TTL. Persist bounded inputs and artifact references, not unbounded payloads or full Brain context.

## 4. Deterministic decomposition and competing consumers

Decomposition is deterministic over the persisted immutable workflow graph and typed dependencies, not an LLM inventing execution fragments at runtime.

The coordinator resolves the persisted graph, computes ready nodes from dependencies/contracts/requirements/budgets/side-effect gates, and persists stable dispatch intents with immutable node/revision/input snapshots before enqueueing. Independent ready nodes may run concurrently within workflow/provider limits. A dependent node becomes ready only after upstream receipts and outputs are validated and durably committed.

Multiple Cloudflare Worker replicas, ATAX Remote workers and provider consumers may be awakened by the same durable event stream. They must not each decompose and execute the entire workflow. They compete to atomically claim eligible work using leases and fencing. The winner executes the bounded unit; others observe it as claimed or ineligible. This prevents duplicate ownership and broadcast storms while allowing horizontal scaling.

Cloudflare Worker replicas may execute explicitly compatible bounded tasks, but are not the default destination for heavy or long-running work and must obey platform CPU, wall-time, memory, payload and concurrency limits.

## 5. Supabase events, not heavy Edge Functions

Supabase is the canonical durable state/event substrate. Prefer database transactions, transactional outbox or Supabase Queues, atomic claim primitives, and lightweight event notifications/wake-ups.

Notifications are hints, not the source of truth. Consumers claim durable pending records and validate lease/fencing ownership before execution. Delivery may be at-least-once; idempotency and atomic claims prevent duplicate side effects. Realtime/Webhooks may wake consumers, while polling/claiming allows recovery after missed notifications.

Do not perform heavy decomposition, orchestration, provider calls, workflow execution or result processing in Supabase Edge Functions. Avoid high-volume fan-out carrying complete workflow payloads; publish small run/dispatch references and let eligible consumers claim work. Do not introduce a permanent global scheduler.

## 6. Result reconciliation

Providers return normalized receipts correlated to dispatch IDs. The coordinator validates owner/tenant, fencing token, artifact ownership, schema and size bounds, then durably commits the node output/checkpoint. Only after commit may dependent nodes unlock. When all required nodes complete or a terminal failure/cancellation is reconciled, persist one final bounded root receipt. Caller completion must not depend on the original Worker request remaining alive.

## 7. Reuse and migration requirements

Reuse the existing Gravity engine/resource sources/provider manifests/Vault, workflow run/checkpoint persistence, workflow_node_dispatches, distributed workflow contract/dispatcher, and existing Remote worker/deployment registries. Extend them; do not create a competing workflow engine, provider registry, dispatch table, queue, or global scheduler.

Keep Techne as the canonical graph/runtime. Preserve WorkSocket for long-term Vision/Goal planning; this rapid direct workflow execution path does not require WorkSockets. Keep the canonical MCP entrypoint and do not expose a second public execution surface.

## 8. Implementation sequence

1. Inventory provider/account sources, manifests, resource adapters, Gravity profiles, production call sites, queues, dispatch tables/RPCs, workflow admission and node execution.
2. Normalize resource descriptors and consumer profiles; reconcile provider IDs and adapter capabilities.
3. Enforce Codespaces hard exclusion, split repository-hosted CI from non-repository CI, and enforce lightweight-only database-edge policy at final Gravity eligibility.
4. Guarantee durable workflow snapshot + run + outbox/event commit before acknowledgement; remove request-local-only execution.
5. Persist deterministic ready-node dispatch intents and atomically claim across Worker/Remote/provider consumers.
6. Route each unit through Gravity and persist decision provenance.
7. Validate/commit receipts, unlock dependencies, reconcile expired leases, retry safely and finalize root runs.
8. Verify real ATAX Remote routing, a non-repository CI route, Terra persistent hosting, Hydra sync placement, and absence of heavy Edge Function execution.

## 9. Acceptance criteria

- All modules use one normalized compute resource catalogue and Gravity routing/dispatch contract.
- Consumer profiles produce different eligible candidate sets without separate resource pools or selectors.
- ATAX Remote is preferred when eligible and available.
- CircleCI, Semaphore, Buildkite and AppVeyor are non-repository CI candidates when adapter capabilities permit.
- Repository-hosted CI is restricted to explicitly repository-scoped jobs.
- Codespaces is rejected by final Gravity policy for every compute/hosting/deployment profile.
- Terra full-stack apps use persistent hosting; transient CLI/backend jobs may use non-repository CI or compute workers.
- Hydra sync/verification can use the shared pool without weakening storage integrity.
- Every temporary/saved workflow and run is durable before async execution begins or the MCP caller is acknowledged.
- Decomposition is deterministic, revision-bound and persisted; only ready nodes dispatch.
- Multiple Worker replicas and external consumers compete safely without duplicate ownership or protected side effects.
- Results are validated and committed before dependencies run.
- Supabase Edge Functions are not used for heavy workflow orchestration or execution.
- No duplicate scheduler, provider registry, queue, workflow engine or public MCP execution surface is introduced.
- Tests cover idempotency, leases/fencing, duplicate events, stale workers, provider outages, rerouting, recovery, dependency order, cancellation and profile exclusions.

## 10. Handoff boundary

This PR establishes the architecture contract and the first hard policy guardrails. The completing agent must implement remaining production integrations, migrations/RPC changes only where necessary, tests, and evidence-backed verification. Do not claim completion based only on this document or mocked routing tests.

## 11. Implementation Status & Verification Outcomes (PR #2050)

All six workstreams have been implemented and verified locally (157/157 tests across 22 suites, including all 17 PR #2050 scenarios in `tools/atax-mcp/unified-gravity-event-workflows.test.mjs`).

### Live Verification via Atax 2 MCP (2026-12-22T07:50:20Z, workflow `w_Ncvni_mMpZKe`, run `r_MZdlQ6LznsMy`)
- Verified live Vault provider accounts across non-repo CI (`circleci`, `buildkite`, `semaphore`, `appveyor` — all 4 healthy and auth-verified across 16 CI accounts), cloud sandboxes (`daytona`, `e2b`), persistent hosting (`cloudflare`, `vercel`, `fly`, `render`, `snapdeploy`), and zero Codespaces in Terra catalog/accounts.
- Verified live Terra Burrows (`Pocket Calc`, `Cron Atlas` on Cloudflare Pages) and Hydra Hydrive (`hdrv_mxsnnmyy_jti3otqt`, healthy, 9 primary + 2 mirror shards).
- **Honest live gaps pending rollout**:
  1. All 5 registered ATAX Remote workers (`totalCount: 5`, `onlineCount: 0`, `staleCount: 5`) were offline/stale during verification.
  2. Live Atax 2 Cloudflare Worker is still running the pre-PR #2050 production build and Supabase migration `20261222120000_unified_gravity_event_workflows.sql` is pending owner merge/apply.
