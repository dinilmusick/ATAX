# Persistent, Reusable & Composable Techne Workflows

This document defines the canonical persistent workflow registry, reuse-first MCP client protocol, nested workflow composition rules, and thin-client remote dispatch boundary in ATAX 3.0.

## 1. Four Distinct Workflow Categories

| Category | `kind` | `scope` | Retention | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| Temporary execution | `temporary` | `temporary` | 24h TTL | One-off execution graph; never promoted automatically. |
| Persistent reusable workflow | `saved` | `reusable` | Durable | Canonical catalog entry discovered and invoked via `sub_workflow`. |
| Workflow instance | `saved` | `reusable` (run record) | Append-only run | Immutable snapshot run record created when executing a definition. |
| Goal-scoped instance | `saved` | `goal_instance` | Durable | Independent copy attached to a Goal with `sourceWorkflowId` + `sourceWorkflowRevision` provenance. |

## 2. Canonical Registry Metadata

Every workflow record carries:
- Stable `id` (`w_...`), human-readable `name`, `description`, `slug`, `tags`.
- `inputSchema` / `outputSchema`.
- `graphSignature` (`wf_sig_...`) — deterministic structural fingerprint independent of layout coordinates and labels, used for equivalence detection.
- `dependencies` — automatically extracted `workflow:<id>`, `capability:<cap>/<endpoint>`, and `module:<kind>/<op>` references.
- `revision`, `status` (`draft`, `queued`, `running`, `completed`, `failed`, `blocked`, `deprecated`, `expired`).
- `accessScope` and `executionPermissions`.
- Soft-deprecation metadata: `deprecatedAt`, `deprecationReason`, `replacementWorkflowId` (preserves revision history and existing references).

## 3. Mandatory Reuse-First Protocol for MCP Clients

Before composing a new workflow through `atax_workflow`:
1. Call `discover` (returns `reusableWorkflows` + `reusePolicy` alongside capabilities and module nodes) or `search` (queries only persistent saved reusable workflows, excluding temporary runs and deprecated workflows by default).
2. Call `inspect` on matching candidates to verify descriptions, revisions, and input/output schemas.
3. Reuse an existing workflow when it satisfies the request.
4. Compose existing workflows using `sub_workflow` nodes when multiple operations are required — do not duplicate their internal graphs.
5. Create a new workflow via `compose` (optionally with `prevent_duplicate: true` / `reuse_existing: true`) only when no equivalent reusable workflow exists.
6. Promote generally reusable workflows with `save`. One-off temporary executions are not auto-promoted.

## 4. Nested Composition, Cycles & Observability

- Workflows invoke other workflows using `sub_workflow` nodes with typed inputs/outputs, explicit mapping, bounded depth (`MAX_SUBWORKFLOW_DEPTH = 4`), execution budgets, timeouts, error propagation, and cancellation propagation.
- Direct and indirect cycles are rejected at compose, save, edit, and execution time (`TRANSITIVE_WORKFLOW_CYCLE`).
- Nested execution receipts preserve `callProvenance` (`parentWorkflowId`, `parentWorkflowRevision`, `parentRunId`, `callerNodeId`, `calleeWorkflowId`, `calleeWorkflowRevision`, `calleeRunId`, `depth`, `callChain`) and `nestedRuns`.
- `history` returns category `counts` (`total`, `temporary`, `savedReusable`, `goalInstances`, `deprecated`) and supports filtering by `scope`, `capability_id`, `dependency_workflow_id`, `include_deprecated`, and `deprecated_only`.

## 5. Thin-Client Cloudflare MCP & Remote Workers

The Cloudflare Worker `atax_workflow` service is an authenticated routing and orchestration layer: it authenticates MCP clients, enforces authorization, discovers reusable workflows, resolves references, dispatches jobs/chunks to eligible remote workers via the canonical Techne runtime, tracks provenance, and propagates cancellation and failures. Machine-specific automation runs on the selected remote worker.
