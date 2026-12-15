# Unified Capability Workflow Execution Architecture

Status: architectural foundation / implementation contract  
Target: `dinilmusick/ATAX`  
Branch: `feat/unified-capability-workflow-execution`

## Objective

Make Capability Workflows ATAX's single agent-facing execution abstraction. Agents should compose and execute workflows rather than invoke individual Stock or Custom Capability endpoints in isolation. ATAX executes the graph server-side, passes node outputs directly to downstream inputs, and returns bounded receipts. This is the Code-Mode interaction model: intermediate payloads remain inside ATAX unless an agent explicitly requests a checkpoint.

This change unifies three currently separate concepts:

1. Native ATAX module operations become **Stock Capabilities**.
2. User-registered integrations and capabilities become **Custom Capabilities**.
3. Capability Workflows become the common composition and execution format for short-lived work, saved reusable workflows, and task-contained workflows.

## Terminology contract

| Canonical term | Meaning |
| --- | --- |
| Stock Capability | A built-in ATAX capability backed by one or more native ATAX operations/endpoints. |
| Custom Capability | A user-created or user-connected capability, including API, MCP, script, repository, and other supported endpoint bindings. |
| Capability Endpoint | One callable operation belonging to a Stock or Custom Capability. A capability may expose multiple endpoints. |
| Capability Workflow | A directed composition of Stock and/or Custom Capability endpoints, with typed inputs/outputs, branching, subworkflow calls, checkpoints, validation, and execution policy. |
| Temporary Workflow | A principal-bound, editable workflow instance created for immediate work and retained in the temporary execution ledger for 24 hours. |
| Saved Workflow | A persistent, reusable Capability Workflow definition. It is the durable counterpart to temporary workflow instances. |
| Task Workflow | The same Capability Workflow definition and execution contract, referenced/owned by a durable Task. It is not a second workflow format or runner. |

The old user-facing term **module** is removed from the capability model and UI. Existing module implementation files may remain as internal adapters during migration; they must not define a second public capability taxonomy.

## Execution boundary

### Direct MCP access

The MCP client-facing execution surface must not expose individual Stock or Custom Capability endpoints as independently invokable tools. The primary execution surface is workflow management and execution.

Direct access remains appropriate for a narrow control plane that is necessary to:
- bootstrap and explicitly select a Working Brain;
- hydrate or inspect bounded context;
- discover Stock and Custom Capability metadata and endpoint schemas;
- create, validate, inspect, edit, checkpoint, execute, rerun, list, and save workflows;
- interact with durable WorkSockets for long-running Vision / Goal / Task work.

Control-plane calls must not become a back door for executing individual capability endpoints. Existing legacy tool names and module wrappers must be denied, hidden, or routed through a workflow-only compatibility policy before the new surface becomes authoritative.

### Internal execution

The workflow executor invokes capability endpoints server-side through the existing capability adapters and authorization checks. It must preserve provider/account routing, quotas, endpoint side-effect declarations, confirmation requirements, timeouts, and secret isolation.

Node output is passed directly to downstream node input in the same execution context. Raw intermediate responses are not returned to the MCP client by default.

## Workflow lifecycle

A temporary workflow is an independently addressable object, not an agent-session cache entry.

- Generate compact, URL-safe IDs (the foundation helper uses a 14-character `w_` identifier).
- Bind each workflow and run to the authenticated principal/tenant.
- Persist the workflow definition, revision, status, timestamps, run records, and checkpoint references in canonical Supabase storage.
- Retain temporary workflow records and their run/checkpoint history for **24 hours** from creation, with deterministic expiry and cleanup.
- Never key isolation by a single global Worker cache, current Working Brain, or agent session. Multiple agents may create and operate workflows concurrently on one Cloudflare deployment.
- A workflow ID identifies the editable workflow. A separate run ID identifies each execution attempt. Checkpoint reads must require both IDs and the requested node/phase.
- Return the compact workflow ID and a bounded execution receipt. Do not return every node payload, trace, or provider response unless explicitly requested through checkpoint inspection.

### Checkpoints

The workflow definition can declare checkpoint capture at node input, node output, or both boundaries. During execution, ATAX records only the declared checkpoints. The agent can request a specific checkpoint by workflow ID, run ID, node ID, and phase. A checkpoint lookup returns only that requested payload plus minimal metadata.

Checkpoint capture is opt-in and bounded. Apply payload size limits, redaction, retention, and authorization before persistence or retrieval. A checkpoint is diagnostic evidence, not a mutable substitute for the workflow definition.

### Edit and rerun

Agents may inspect a temporary workflow, edit its nodes/edges/checkpoint declarations, validate it, and rerun it. Editing increments the workflow revision. Every run stores the exact immutable definition revision it executed against. Rerunning creates a new run ID; it never overwrites prior run history. The workflow ID remains stable across edits.

### Persistent workflows

Saved workflows use the same canonical definition schema, endpoint references, graph validation, executor, checkpoint contract, and run model as temporary workflows. Saving promotes/copies a validated definition into durable workflow storage; it must not create a parallel workflow engine.

## Stock and Custom Capability model

- Stock Capabilities are registered from the native ATAX capability catalogue and map each supported native operation to a stable capability endpoint identity.
- Custom Capabilities remain user-owned registrations and may contain multiple endpoints.
- Both kinds use the same endpoint schema, typed input/output contract, authorization model, and workflow node representation.
- Capability identity and endpoint identity are distinct. Workflow nodes reference both; a node must not embed executable credentials.
- Existing `atax_module_*` adapters can initially serve as internal Stock Capability providers. Their implementation can be refactored incrementally without duplicating module logic.
- Capability discovery returns compact metadata and schemas. Full definitions, large skill content, and integration details are fetched only when needed.

## One workflow model across Vision → Goal → Task

Long-running work remains in the durable Vision → Goal → Task / WorkSocket hierarchy.

- Agents should create or reuse a relevant Working Brain and create a Vision for substantial, persistent work.
- A Vision decomposes into Goals; Goals decompose into finite Tasks; dependencies and WorkSocket claims remain canonical.
- A Task is a durable work container whose execution plan is a Capability Workflow reference/definition. The task does not maintain a separate visual workflow DSL or separate executor.
- A large effort is represented as many small Tasks and focused workflows, composed through task/goal/vision dependencies and flows. Do not build one monolithic workflow for a long-running project.
- Short, self-contained work uses a Temporary Workflow and does not require creating a Vision/Goal/Task hierarchy.
- WorkSocket lease, fencing, evidence, and independent-verification rules remain unchanged. Workflow execution must not bypass durable task ownership.

## UI contract

The Capability Workflows tab has two vertically ordered sections:

1. **Recent / Temporary Workflows** — compact square tiles showing workflow ID/name, current or final state, and timestamps. Reuse the existing WorkSocket LED status semantics (green success, red failure, active/running, blocked/waiting) rather than inventing a second status language. Tiles open workflow history, run details, checkpoints, and edit/rerun controls.
2. **Saved Workflows** — persistent reusable workflow tiles using the same visual tile system, icon treatment, status language, and interaction conventions.

The task workflow editor should use the same workflow canvas, node types, endpoint selectors, checkpoint controls, validation, and execution history. UI migration must preserve existing task graph data until a verified migration or compatibility adapter is available.

## Bounded response contract

Default workflow responses should contain only:
- workflow ID and run ID;
- workflow revision and status;
- compact per-step/node status summaries;
- final output summary or a bounded output reference;
- checkpoint references and failure location when applicable;
- timestamps, duration, and expiry.

Do not inline full node inputs/outputs, full execution traces, large capability definitions, or provider responses by default. Provide explicit, narrowly scoped inspection operations for these data.

## Security and reliability invariants

- Principal/tenant authorization is checked on every workflow, run, and checkpoint read/write.
- Workflow IDs are identifiers, never authorization tokens.
- Enforce endpoint scopes, side-effect policy, confirmation requirements, and capability status at execution time (not only at compose time).
- Validate schemas, graph references, data types, dependency cycles, subworkflow cycles, and bounded fan-out before execution.
- Apply per-node and whole-run timeouts, concurrency limits, payload limits, and safe failure propagation.
- Never persist raw credentials or secret-bearing endpoint configuration in workflow definitions, run logs, or checkpoints.
- Checkpoint payloads require explicit capture policy, redaction, size limits, and principal-bound retrieval.
- Temporary workflow expiry is server-enforced and must not depend on an in-memory timer.
- Run records are append-only. A rerun creates a new run record.
- Workflow execution must not weaken WorkSocket fencing or independently verified task completion.

## Existing implementation to converge

The current repository contains several overlapping foundations:
- `shared/atax-module-registry.mjs` defines public module wrappers.
- `tools/atax-mcp/module-tools.mjs` wraps native operations behind those module names.
- `tools/atax-mcp/capability-tools.mjs` and `shared/capability-endpoints.mjs` implement the user capability registry and endpoint adapter.
- `tools/atax-mcp/code-execution-tools.mjs` currently exposes `atax_workflow_compose`, which plans a capability composition but is not the complete temporary execution lifecycle.
- `src/utils/taskWorkflowRunner.ts` and `server/taskWorkflowService.ts` implement a separate task-node workflow representation and runner.
- `src/components/WorkflowsView.tsx` renders the saved visual workflow canvas.
- `supabase/migrations/20261208100000_standardise_capability_endpoints.sql` establishes standardized capability endpoint records.

The new implementation must converge these systems rather than add another parallel runner or definition format.

## Implementation sequence

### Phase 1 — Contract and compatibility foundation
- Adopt Stock / Custom Capability terminology in shared contracts and discovery metadata.
- Define one canonical workflow definition schema and stable endpoint references.
- Add compact temporary workflow, run, and checkpoint IDs and 24-hour retention metadata.
- Add owner-scoped persistence tables/RPC contracts and deterministic cleanup.
- Preserve old task workflow records behind an explicit adapter.

### Phase 2 — Workflow execution service
- Implement compose, validate, execute, inspect, edit, rerun, checkpoint read, history list, save/promote, and expiry operations.
- Reuse capability endpoint invocation and provider routing internally.
- Execute node-to-node dataflow inside the Worker; return bounded receipts.
- Ensure concurrency and principal isolation for multiple simultaneous MCP clients.

### Phase 3 — MCP enforcement
- Expose the workflow control/execution interface as the only capability execution path.
- Hide or reject direct individual capability endpoint invocation from MCP clients.
- Keep narrowly scoped brain/session/context and durable WorkSocket control-plane operations.
- Add negative tests proving legacy direct calls cannot execute side effects.

### Phase 4 — Tasks and UI convergence
- Make each Task reference/contain the canonical workflow definition.
- Adapt legacy task graphs to the canonical workflow model; retain rollback/compatibility until migration verification.
- Add temporary workflow history tiles above saved workflow tiles.
- Reuse WorkSocket LED states and tile styling.
- Make task editor and saved workflow editor share the same canvas and run-inspection components.

### Phase 5 — Verification and rollout
- Unit, integration, migration, authorization, concurrency, retention, checkpoint, rerun, and MCP surface tests.
- Live test multiple independent agents/workflows on one deployed Worker.
- Verify no individual capability endpoint is callable through the MCP client surface.
- Verify long-term tasks continue to obey WorkSocket lease/fencing and independent verification.
- Roll out with compatibility telemetry; remove legacy public surfaces only after clients have migrated.

## Acceptance criteria

- [ ] Stock and Custom Capabilities are the only capability categories exposed to agents and UI.
- [ ] Native ATAX module operations are callable as Stock Capability endpoints inside workflows.
- [ ] Custom capability endpoints are callable in the same workflow graph.
- [ ] MCP agents cannot directly invoke a single capability endpoint to perform work.
- [ ] A workflow can be composed, validated, executed, inspected, edited, and rerun.
- [ ] Workflow execution passes outputs internally without client-side payload relay.
- [ ] Input/output checkpoints are opt-in and individually retrievable.
- [ ] Temporary workflow IDs are compact and unique; separate run IDs isolate reruns.
- [ ] Temporary workflow history is persisted and available for 24 hours.
- [ ] Concurrent agents can operate independent workflows without cross-session/cache collisions.
- [ ] Saved workflows and temporary workflows share the same schema and executor.
- [ ] Every Task uses the same Capability Workflow definition/executor.
- [ ] Temporary workflow and saved workflow UI sections share tile/status semantics.
- [ ] Short tasks are directed to temporary workflows; persistent efforts are directed to Vision → Goal → Task → WorkSocket.
- [ ] Default MCP responses remain bounded and do not expose all intermediate payloads.
- [ ] Existing durable WorkSocket ownership and verification invariants remain intact.

## Current PR foundation scope

This initial foundation adds the shared lifecycle contract and tests for compact IDs, owner binding, 24-hour expiry, run isolation, and node input/output checkpoint records. It does not yet claim the Worker runtime, Supabase persistence, MCP enforcement, UI migration, or task adapter are complete. Those are the implementation phases required to satisfy the acceptance criteria.
