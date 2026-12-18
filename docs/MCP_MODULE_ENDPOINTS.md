# ATAX MCP Surface & Agent Onboarding Contract

> **ATAX 3.0 Consolidated Surface & Techne Workflow-First Execution:** The live MCP gateway (`tools/atax-mcp/consolidated-tools.mjs`) exposes five consolidated public endpoints (`atax_core`, `atax_brains`, `atax_work_socket`, `atax_capabilities`, `atax_deployment_proxy`) with **Techne Workflows** as the primary execution interface. Capabilities execute exclusively as Techne-category `capability_endpoint` nodes inside Workflows (`atax_capabilities_discover -> atax_workflow_compose -> atax_workflow_validate -> atax_workflow_execute -> atax_workflow_inspect`); direct capability invocation (`atax_capability_endpoint_invoke`, `atax_code_execution_run`) is disabled. See [`docs/atax-3-mcp-workflow-first-contract.md`](./atax-3-mcp-workflow-first-contract.md) for the full ATAX 3.0 MCP client contract, heterogeneous module node categories, nested Workflow cycle prevention, and Goal-scoped Workflow Node instances.

## Tab-Aligned Module Registry Architecture

The authenticated dashboard and remote MCP gateway share `shared/atax-module-registry.mjs`. The registry exposes **seven** stable public module tools aligned 1-to-1 with the first-class UI tabs in `src/App.tsx` (Systems are managed directly inside the Brains/Visions graph):

- Brains (`visions`) → `atax_module_brains`
- Compute Environments & Work Sockets (`worksockets`) → `atax_module_worksockets`
- Active ATAX Deployments (`deployments`) → `atax_module_workers`
- Intelligence Score Router (`intelligence`) → `atax_module_intelligence`
- Capabilities (`skills`) → `atax_module_skills`
- Workflows (`workflows`) → `atax_module_workflows`
- Settings & Accounts (`settings`) → `atax_module_settings`

Adding internal operations does not increase the 7-tool public MCP surface. Supabase remains the sole canonical durable state.

## Module Tool Contract

Each module tool accepts:

- `operation: "operations.list"` — returns the module's registered operations and schemas, filtered by the caller's scopes.
- `operation: "state.get"` — fetches the module's authorized canonical state sources and returns a deterministic content `revision` (`rev-<sha256-16>`) whenever at least one backing source is available.
- `operation: "<registered tool name>"` with optional `input` — validates scopes and arguments and dispatches to the canonical implementation.

Every delegated operation enforces its own scope and schema validation. Read access to a module tool never grants write access to its operations.

## Authoritative WorkSocket Discovery & Graph Consistency

- `atax_work_socket_discover` invokes canonical allowlisted RPC `atax_work_socket_discover_v1` and reconciles with `atax_work_node_query_graph_v1` through the shared `discoverWorkSocketsProjection` and `isWorkSocketClaimable` helpers in `tools/atax-mcp/node-orchestrator.mjs`.
- `metrics.readySocketsCount` and the returned `readySockets` array always agree (including expired `in_progress` leases and excluding blocked/dependency-constrained sockets).
- Supports filtering by `socketType`, `systemKey`/`system`, `priority`, `status`, `readyOnly`, `domain`/`context`, `minimumIntelligence`, `deadlineBefore`, `includeClaims` (with `claimToken` redacted unless caller owns the claim or holds `atax:admin`), and pagination (`limit`, `offset`, `hasMore`, `nextOffset`).

## Semantic Retrieval & Progressive Context Hydration

`atax_domain_space_context_pack` extends ATAX's existing NLP kernel (`shared/semantic-nlp-kernel.mjs`) and high-D domain space (`tools/atax-mcp/domain-space-tools.mjs`) with:

- **Structured Query Understanding (`analyzeSemanticQuery`)**: extracts main subject, intended action, systems, domains, named entities, technical concepts, dependencies, time sensitivity, constraints, and implied context requirements.
- **Bounded Query Expansion (`expandSemanticQuery`)**: derives up to 12 domain/thesaurus terms while weighting original exact terms and exact system matches higher.
- **Relationship-Aware Graph Retrieval**: traverses Vision → Goal → Task hierarchies, `customEdges`, and scope-inherited `rule_set` sticky notes (`visions:root` global invariants and ancestor scopes).
- **Brain-Aware Selection**: ranks Brains strictly by domain, concept, and graph overlap with transparent rationale (no subject-matter quality judgments).
- **14-Category Context Completeness & Provenance**: reports explicit status (`found`, `verified`, `unverified`, `historical`, `inferred`, `not_found`, `inaccessible`) across all 14 context categories.
- **Progressive Hydration & Budget Compression**: supports `hydration_stage` (`orientation`, `task_hydration`, `execution_hydration`, `refresh`) and `max_budget_chars` compression that preserves rules, blockers, and exact matches first.

## Workflow Execution Guidance

`atax_workflow_list` and `atax_workflow_get` return structured `executionGuidance` derived from the persisted workflow graph, exposing `readinessStatus`, `readinessWarnings` (e.g., `draft` status or unwired 0-edge graphs), `trigger`, `preconditions`, `requiredContext`, `relevantBrains`, `executionSteps`, `capabilities`, `inputsAndOutputs`, `failureHandling`, `acceptanceCriteria`, `verificationRequirements`, and `persistenceRequirements`.

## Canonical External-Agent Execution Contract (12-Step Loop)

ATAX **never spawns or schedules agents**. External systems (such as ChatGPT or operator-invoked agents) own agent creation and scheduling and execute against ATAX through this contract:

1. Orient via `atax_module_brains` (`atax_domain_space_context_pack`, `hydration_stage: "orientation"`).
2. Inspect available work via `atax_module_worksockets` (`atax_work_socket_discover` / `atax_query_graph`).
3. If no finite ledger WorkSocket is ready, select continuous improvement or system-health work from active Visions/Goals and open knowledge gaps.
4. Hydrate task context (`hydration_stage: "task_hydration"`) including applicable `rule_set` constraints, memories, dependencies, and capabilities.
5. Claim an eligible WorkSocket atomically (`atax_claim_socket`) before mutating state.
6. Inspect relevant workflow execution guidance (`atax_workflow_get`) and skills (`atax_skills_search`).
7. Perform execution-stage hydration (`hydration_stage: "execution_hydration"`) and verify preconditions.
8. Execute work strictly within authorized scopes and applicable `rule_set` invariants.
9. Verify outputs against acceptance criteria and automated tests.
10. Persist learned facts, architecture decisions, or failure diagnostics via `atax_domain_space_memory_store`.
11. Commit WorkSocket results and verification evidence via `atax_commit_socket` (or release claim cleanly on unrecoverable blocker).
12. Refresh context (`hydration_stage: "refresh"`) before picking up subsequent work.

## Runnable Model Discovery and Retired Internal Handoff

- **`atax_intelligence_models_available`** (`atax_module_intelligence`, `atax:read`) remains available. It cross-references configured inference accounts, live remaining quota and the model catalogue, returning runnable provider/model/account candidates.
- `atax_work_socket_agent_handoff`, `atax_work_socket_agent_status`, and `atax_work_socket_periodic_attend` are active public MCP operations under `atax_module_worksockets` for handing off open WorkSockets in Working Brains to ATAX-spawned agents using available AI inference provider quota.
- ATAX does not create, spawn, schedule, host or periodically attend agents. External systems create transient agents; those agents discover, claim and execute WorkSockets through the canonical ledger lifecycle.

## Public Interaction and Brain Selection

The only public interaction modalities are Conversation, Planning and Work. Conversation retrieves relevant context without graph mutations. Planning creates or updates planning nodes without executing WorkSockets. Work advances existing objectives through atomic WorkSocket claims, execution, evidence and independent verification. A direct task is Work targeting an existing Task, not another modality.

Resolve intent before Brain selection. If a user only says “use ATAX” or otherwise leaves the desired action unclear, ask which modality they want. Then use semantic matching to present relevant Working Brain candidates and ask the user to select an existing Brain or create a topic-specific one. Bind that selection durably to the authenticated principal and stable MCP session/client identity. Never inherit a global active/default Brain or another agent's selection.

## Security Invariants

- Public MCP discovery defaults to the **seven** module tools.
- `atax_agents_spawn` and `atax_admin_sweep` are excluded from the public MCP surface.
- `atax_upsert_node` rejects `autoDecompose: true` (forced to `false`).
- Unknown module operations fail closed; all RPCs pass through `CANONICAL_RPC_ALLOWLIST`; secrets and foreign `claimToken` values are redacted.

## Verification

```bash
npm test
npm run lint
npm run build
```

## WorkSocket Hierarchical Delegation, Append-Only Checkpoints & Context-Budget Continuation

Six scoped operations under `atax_module_worksockets` implement the canonical external-only WorkSocket delegation and context-budget contract (`docs/work-socket-delegation-and-context-budget.md`):

- `atax_work_socket_delegation_inspect` (`atax:read`)
- `atax_work_socket_delegation_budget_check` (`atax:read`)
- `atax_work_socket_delegation_checkpoint` (`atax:write`)
- `atax_work_socket_delegation_handoff` (`atax:write`)
- `atax_work_socket_delegation_continuation` (`atax:read`)
- `atax_work_socket_former_lease_handoff` (`atax:write`)

## Agent Work Continuity

Three additive operations under `atax_module_worksockets` provide durable append-only progress journals and per-run budget checkpoints:

- `atax_work_socket_agent_journal_append` (`atax:write`)
- `atax_work_socket_agent_journal_get` (`atax:read`)
- `atax_work_socket_agent_budget_checkpoint` (`atax:write`)

## Delegated Execution Control Plane & Worker Telemetry

ATAX acts as a delegation control plane separating authorization/grant lifecycle from direct client-to-provider data-plane execution:

- `atax_module_settings`:
  - `atax_direct_capabilities_list` — Discover provider operations, preferred execution mode (`direct_delegated`, `direct_signed_operation`, `mediated`), provider-enforced boundaries, max TTLs, and mediation reasons.
  - `atax_direct_grant_issue` — Authorize and issue short-lived provider-native grants (Mode A/B) or return structured `mediated` routing decisions (Mode C); persists only secret-free metadata to Supabase.
  - `atax_direct_grant_renew` — Extend an active renewable grant within capability TTL limits.
  - `atax_direct_grant_revoke` — Explicitly revoke an active grant and record a redacted audit event.
  - `atax_direct_grant_audit` — Inspect durable grant metadata and secret-redacted audit history.
- `atax_module_workers`:
  - `atax_worker_telemetry_summary` — Inspect Cloudflare Worker latency percentiles (`p50`/`p95`/`p99`), subrequest counts, execution-mode distribution, and classified HTTP 503 root causes.
