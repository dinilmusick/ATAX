# ATAX Distributed Capability Workflow Delegation Contract

Status: **Foundational design / implementation handoff**

This document establishes the transport-neutral contract for delegating Capability Workflow execution units to other ATAX execution environments. It is deliberately compatible with the current Linux, macOS, Android, and iOS ATAX Remote applications. Future external cloud compute deployments may implement the same contract; they MUST NOT require a second workflow protocol. The Cloudflare deployment that registered a workflow is excluded from executing that workflow's workload. Other registered ATAX Cloudflare deployment replicas are eligible distributed execution targets for bounded chunks when their advertised capabilities, resource limits, health, and concurrency permit. A separately registered external Cloud Remote worker (including one hosted by another provider account) is a distinct execution target and may be used.

## 1. Objective

Allow the ATAX MCP control plane to coordinate a Techne Workflow while its nodes execute on external ATAX Remote workers, non-repository CI, and external cloud compute resources.

The coordinator remains responsible for workflow semantics, dependency readiness, durable run state, reconciliation, and the final workflow receipt. Execution targets perform only the assigned bounded unit and return a verifiable result.

This is a fleet execution layer, not a replacement workflow engine, a global scheduler, or a new capability invocation surface.

## 2. Non-goals

- Do not replace or fork the existing Capability Workflow engine.
- Do not invoke capability endpoints through a new direct execution path. Capability execution remains exclusively through Capability Workflows.
- Do not execute workflow nodes on the same Cloudflare deployment that registered the workflow. That deployment performs validation, durable admission, decomposition, dispatch, and reconciliation. Other ATAX Cloudflare deployment replicas may execute compatible bounded workflow chunks.
- Do not require Vercel Remote or other future external cloud targets for the first implementation.
- Nodes may execute on enrolled ATAX Remote machines, including a user's local machine when it is registered as a Remote worker; the Cloudflare MCP Worker itself never executes workflow nodes.
- Do not introduce a permanently resident central scheduler or a single global active worker.
- Do not transfer or hydrate an entire Brain to an execution target.
- Do not assume desktop, mobile, and future cloud runtimes have identical operating-system facilities.

## 3. Existing foundations to reuse

Implementation MUST inspect and reuse these existing contracts rather than duplicate them:

- Server-side Capability Workflow execution, dependency wiring, workflow revisions, run history, checkpoints, authorization, and bounded receipts in `tools/atax-mcp/capability-workflow-service.mjs` and the shared workflow contract.
- Recursive FMRL v2.1 envelope and receipt rollup in `tools/atax-mcp/fmrl-recursive-envelope.mjs`.
- WorkSocket claim / occupy / completion and execution-environment delegation surfaces.
- ATAX deployment registration and health may be used for control-plane/hosting metadata, but ATAX deployments are not workflow execution targets.
- Existing Remote worker registration, heartbeat, queue, and compute execution facilities.
- Existing Remote fleet parity contract in `docs/atax-remote-fleet-parity-contract.md`.

The current MCP consolidation contract is authoritative: use the supported consolidated surfaces and their registered operations. Do not reintroduce retired or speculative MCP operation names.

## 4. Execution environment model

An execution environment is an eligible external runtime able to accept a bounded workflow execution unit. The workflow-origin Cloudflare deployment is control-plane-only for that run; peer ATAX deployment replicas are eligible bounded execution targets.

Initial target classes:

| Target class | Initial members |
|---|---|
| `remote_device` | Linux, macOS, Android, iOS ATAX Remote |
| `cloud_remote` | Eligible peer ATAX Cloudflare deployments and other external cloud compute targets (for example, Vercel Remote deployments); never the deployment that registered the current workflow |

The target class is descriptive, not a separate protocol. Every target implements the same logical contract and advertises a capability/runtime profile.

A worker advertisement SHOULD include:

- Stable worker/deployment identity and canonical endpoint identity.
- Target class, platform, architecture, runtime/version.
- Supported execution capabilities and workflow protocol versions.
- Availability state, last heartbeat, active invocation count, maximum concurrency.
- Optional region and dispatch weight.
- Supported payload/artifact transport modes.
- Authentication identity and authorization scope (never credentials).

Do not conflate the existing deployment registry and local-device registry. Preserve their ownership and lifecycle semantics; provide a normalized execution-target view/adaptor over them if needed.

## 5. Delegation boundary

The smallest independently dispatchable unit is a validated Capability Workflow node execution. A bounded nested Capability Workflow MAY be delegated as a child workflow when the existing workflow model and recursion rules permit it.

The coordinator MUST:

1. Resolve and authorize the workflow and immutable revision.
2. Resolve node inputs from already completed upstream outputs.
3. Validate node eligibility and side-effect confirmation before dispatch.
4. Select local execution or an eligible remote target.
5. Persist the dispatch intent before sending it.
6. Reconcile the returned receipt into the parent run and unlock dependent nodes.

The target MUST NOT independently reinterpret the parent workflow graph or schedule unrelated nodes. It executes only the assigned unit and returns a bounded receipt.

## 6. Versioned logical execution envelope

The following is an illustrative logical shape, not a claim that these fields or endpoint names are already implemented:

```json
{
  "protocol": "atax-workflow-execution-v1",
  "dispatchId": "dispatch_<stable-id>",
  "workflowId": "workflow_<id>",
  "workflowRevision": 7,
  "runId": "run_<id>",
  "nodeId": "node_<id>",
  "parentDispatchId": null,
  "executionKind": "workflow_node",
  "target": {
    "class": "remote_device",
    "workerId": "remote-linux-01"
  },
  "idempotencyKey": "<runId>:<nodeId>:<attempt>",
  "deadline": "<ISO-8601 timestamp>",
  "inputs": {
    "mode": "inline_or_artifact_refs",
    "value": {}
  },
  "policy": {
    "confirmationSatisfied": true,
    "maxAttempts": 2
  },
  "fmrl": {
    "protocol": "fmrl-recursive-v2.1",
    "runId": "<child-run-id>",
    "rootRunId": "<root-run-id>",
    "parentRunId": "<parent-run-id>",
    "depth": 1,
    "maxDepth": 3,
    "cycleGuard": [],
    "budgetRemaining": 50,
    "scarcityTierCap": "tier_4_local_worker"
  }
}
```

The implementation MUST derive and validate the FMRL envelope using the existing helper functions. It MUST NOT trust caller-supplied depth, budget, cycle guard, or scarcity tier without parent-bound validation.

Inputs SHOULD be bounded inline values or durable artifact references. Large payloads and context must use supported artifact/reference transport, not repeated Brain dumps. Credentials and raw provider secrets MUST never be embedded in an envelope.

## 7. Receipt contract

A target returns a bounded, correlated receipt:

```json
{
  "protocol": "atax-workflow-execution-v1",
  "dispatchId": "dispatch_<stable-id>",
  "workflowId": "workflow_<id>",
  "runId": "run_<id>",
  "nodeId": "node_<id>",
  "workerId": "remote-linux-01",
  "status": "succeeded",
  "attempt": 1,
  "startedAt": "<ISO-8601 timestamp>",
  "completedAt": "<ISO-8601 timestamp>",
  "output": {
    "mode": "inline_or_artifact_ref",
    "value": {}
  },
  "error": null,
  "evidence": [],
  "children": []
}
```

Statuses MUST be normalized and documented, at minimum: `accepted`, `running`, `succeeded`, `failed`, `timed_out`, `cancelled`, `rejected`, and `expired`.

The coordinator MUST authenticate the source, correlate all IDs, validate schema and size bounds, verify artifact ownership/access, and persist the receipt before treating the node as complete. A target-reported success is not itself independent verification of the output.

## 8. Dispatch, placement, and lifecycle

Placement policy MUST support:

- `local_only`: execute in the coordinator.
- `remote_preferred`: use an eligible remote target, fall back locally only under explicit policy.
- `remote_required`: fail clearly if no eligible target is available.
- `automatic`: choose based on declared requirements, target health, capacity, concurrency, and configured cost/priority policy.

The first implementation SHOULD use the existing worker/deployment registries and balancing logic. It MUST filter stale, disabled, draining, incompatible, unauthorized, and capacity-exhausted targets.

Do not add a central global scheduler. The workflow run coordinator may dispatch its own ready nodes; durable work/dispatch records and atomic claims prevent duplicate ownership. Existing WorkSocket semantics remain authoritative where the work is represented as a WorkSocket.

Lifecycle:

1. Persist a dispatch intent with stable dispatch and idempotency IDs.
2. Claim/reserve capacity atomically or through the existing authoritative claim mechanism.
3. Deliver the envelope over authenticated transport.
4. Target acknowledges acceptance and renews its lease/heartbeat while running.
5. Target persists/returns a receipt.
6. Coordinator validates and commits the result/checkpoint.
7. Coordinator releases capacity and schedules newly ready dependent nodes.

A timeout or lost connection MUST NOT be interpreted as proof that execution did not occur. Reconcile by dispatch ID/idempotency key before retrying.

## 9. Reliability and security invariants

- At-least-once delivery is acceptable; duplicate side effects are not. Use idempotency keys and capability-specific idempotency guarantees.
- Persist intent before dispatch and persist accepted/result transitions durably.
- Leases expire; stale workers cannot complete a dispatch after ownership has moved without passing fencing/version checks.
- Retry only according to bounded policy; distinguish transient transport failures from deterministic execution failures.
- Cancellation propagates to child dispatches where supported and is recorded even if a target is offline.
- Enforce workflow owner/tenant authorization at dispatch, target acceptance, artifact access, and receipt commit.
- Never transmit Brain-wide context, provider secrets, bearer tokens, or credentials in execution payloads.
- Preserve existing capability confirmation gates for writes and side effects.
- Enforce recursion depth, cycle protection, budget inheritance, and scarcity-tier non-escalation using Recursive FMRL.
- Bound inline input/output sizes, receipt sizes, log sizes, execution time, and concurrency.
- Record enough audit evidence to explain placement, attempt, target, outcome, and verification.

## 10. Remote platform parity

The first implementation targets the four existing Remote apps:

| Platform | Requirement |
|---|---|
| Linux | Register/heartbeat, advertise execution profile, accept and execute envelope, return receipt |
| macOS | Same logical contract using macOS transport/runtime facilities |
| Android | Same logical contract subject to OS background-execution and connectivity constraints |
| iOS | Same logical contract subject to OS background-execution and connectivity constraints |

The contract MUST be independent of platform-specific process APIs. Mobile targets may be unavailable while suspended; dispatch policy must respect actual online/foreground/background execution capability and never promise continuous availability.

Future external cloud compute apps may implement the same registration, advertisement, authenticated acceptance, execution, artifact, and receipt contracts. Only the ATAX Cloudflare deployment that registered the current workflow is control-plane-only for that run. Peer ATAX Cloudflare deployments may accept compatible workflow workload chunks.

## 11. Required implementation work

### A. Contract and schema
- Define shared versioned envelope, receipt, status, target advertisement, and dispatch-state schemas.
- Add strict validation, normalization, size limits, and compatibility tests.
- Define durable dispatch persistence and migration/RPC requirements after inspecting existing ledgers to avoid duplicate tables.

### B. Coordinator integration
- Integrate dispatch into the existing Capability Workflow node execution path.
- Keep local execution as a first-class placement.
- Support parallel ready nodes, dependencies, nested workflows, cancellation, timeout, retry, and resume.
- Keep the MCP-facing workflow API and bounded receipt compatible unless an explicitly versioned change is required.

### C. Target adapters
- Add a shared logical Remote execution contract.
- Implement/adapt Linux and macOS first, then Android and iOS without changing the protocol.
- Reuse existing authenticated Remote messaging/transport and local worker queue where appropriate.
- Do not add an execution adapter for ATAX deployments or the Cloudflare Worker. Add adapters only for eligible external cloud compute targets.

### D. Verification
- Unit tests for schema, policy, idempotency, FMRL inheritance, cycle/depth, and receipt validation.
- Integration tests with an in-process fake target and persisted dispatch store.
- Multi-target test: one workflow run executes nodes locally and on at least two distinct registered Remote targets.
- Failure tests: target disappears after acceptance, duplicate delivery, late receipt, lease expiry, retry, cancellation, partial child failure, coordinator restart, and artifact authorization.
- Platform contract tests proving all four Remote clients accept the same versioned envelope and emit the same receipt shape.
- End-to-end test must prove the parent workflow resumes dependent nodes and returns one correct bounded root receipt.

## 12. Acceptance criteria

The delegation layer is complete only when:

1. An MCP client starts one ordinary Capability Workflow through the existing supported MCP surface.
2. The workflow coordinator dispatches independent nodes across at least two distinct existing ATAX Remote targets, while another node may execute locally.
3. Dependent nodes wait for committed upstream receipts and receive the correct outputs.
4. The same dispatch protocol and receipt schema work across Linux, macOS, Android, and iOS implementations (with platform availability constraints accurately represented).
5. Duplicate delivery does not duplicate a protected side effect.
6. A lost target/coordinator connection can be reconciled and the run can resume without losing committed results.
7. Nested delegation obeys Recursive FMRL v2.1 depth, cycle, budget, scarcity, and receipt-rollup rules.
8. No full Brain dump or secret is required to execute a delegated node.
9. Existing local-only workflows continue to pass unchanged.
10. Additional external cloud compute providers can be added later by implementing the same target adapter contract. The workflow-origin Cloudflare deployment remains excluded; peer ATAX Cloudflare deployments are eligible cloud-remote targets.

## 13. Suggested implementation sequence for the completing agent

1. Inspect the current consolidated MCP operation catalogue, WorkSocket execution-environment delegation, workflow executor, Remote messaging/queue, registries, migrations, and all four Remote repositories. Confirm actual runtime parity before assuming a function exists.
2. Produce a code-level integration map and identify the existing authoritative dispatch/claim primitive. Reuse it; do not create a competing queue or scheduler.
3. Implement shared contracts and durable dispatch lifecycle with tests.
4. Integrate one server-side workflow node with one Linux/macOS Remote target end-to-end.
5. Extend the same contract to the remaining Remote apps and deployment adapter.
6. Complete multi-target failure/recovery tests and document verified platform coverage.

The completing agent owns implementation, migrations, tests, deployment verification, and a final evidence-backed handoff. This foundational PR intentionally does not claim those implementation tasks are complete.

## Implementation Reference (PR #1991)

### Modules & Schema
- **Transport-Neutral Protocol & Placement Contract**: `shared/distributed-workflow-contract.mjs` (`atax-workflow-execution-v1`, target normalization with honest Android/iOS background restriction modeling, FMRL v2.1 monotonicity validator, envelope/receipt builders and validators, proportional least-used fleet placement).
- **Capability Workflow Contract Integration**: `shared/capability-workflow-contract.mjs` (optional `node.placement`, `definition.policy.placement`, `definition.policy.maxParallelNodes`, and bounded distributed/FMRL step metadata on receipts).
- **Durable Dispatch Migration & Atomic RPCs**: `supabase/migrations/20261216053000_distributed_workflow_dispatches.sql` (`workflow_node_dispatches` table, optional execution profile columns on `atax_local_workers`, `ON CONFLICT DO UPDATE` fix on `atax_mcp_workflow_run_record_v1`, and 7 `SECURITY DEFINER` RPCs for idempotent create, `FOR UPDATE SKIP LOCKED` claim, fenced heartbeat, fenced idempotent completion, cancellation, listing, and lease expiration reconciliation).
- **Coordinator Dispatcher**: `tools/atax-mcp/distributed-workflow-dispatcher.mjs` (`createWorkflowDispatchStore`, `listNormalizedExecutionTargets`, `createRemoteDeviceTargetAdapter`, `createHttpPushTargetAdapter`, `createDistributedWorkflowDispatcher`).
- **Capability Workflow Engine**: `tools/atax-mcp/capability-workflow-service.mjs` (parallel DAG ready-node wave scheduling, fleet placement, durable dispatch lifecycle, Recursive FMRL v2.1 sub-workflow delegation, `resumeWorkflowRun`, and `cancelWorkflowRun`).
- **Authenticated Remote Dispatch HTTP Endpoints**: `tools/atax-mcp/local-worker-routes.mjs` & `tools/atax-mcp/local-worker-store.mjs` (`POST /api/remote/dispatches/poll`, `POST /api/remote/dispatches/:dispatchId/accept`, `POST /api/remote/dispatches/:dispatchId/heartbeat`, `POST /api/remote/dispatches/:dispatchId/receipt`, `GET /api/remote/dispatches/:dispatchId`, plus execution profile fields on `/api/remote/register` and `/api/remote/heartbeat`).
- **Remote Platform Parity Engine & Adapters**:
  - `tools/remote-workflow-executor/remote-workflow-executor.mjs`
  - `tools/remote-workflow-executor/adapters/linux-adapter.mjs`
  - `tools/remote-workflow-executor/adapters/macos-adapter.mjs`
  - `tools/remote-workflow-executor/adapters/android-adapter.mjs` (enforces `foreground_active`, `foreground_service`, `bg_task_bounded`, `suspended`)
  - `tools/remote-workflow-executor/adapters/ios-adapter.mjs` (enforces `foreground_active`, `bg_task_bounded` 25s limit, `suspended`)
  - `tools/remote-workflow-executor/adapters/cloud-remote-adapter.mjs` (future-ready interface for eligible external cloud compute targets; not for the ATAX Cloudflare Worker)

### Verification Suites
- `tools/atax-mcp/distributed-workflow-contract.test.mjs` — fleet normalization, placement, security, secret/Brain-dump/artifact guards, FMRL v2.1 inheritance.
- `tools/atax-mcp/distributed-workflow-execution.test.mjs` — E2E multi-target acceptance (local + parallel Linux & macOS + dependent merge), nested `sub_workflow` FMRL rollup, idempotency, lease expiry, late receipt rejection, failover retry, coordinator restart (`resumeWorkflowRun`), cancellation, and partial failure isolation.
- `tools/atax-mcp/remote-platform-parity.test.mjs` — Linux/macOS HTTP `/api/remote/dispatches/*` parity, Android/iOS background restriction parity, and future eligible external cloud-compute fleet parity.
