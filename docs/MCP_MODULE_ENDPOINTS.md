# ATAX Tab-Aligned MCP Module Surface & Agent Onboarding Contract

## Architecture

The authenticated dashboard and remote MCP gateway share `shared/atax-module-registry.mjs`. The registry exposes **seven** stable public module tools aligned 1-to-1 with the first-class UI tabs in `src/App.tsx` (Systems are managed directly inside the Brains/Visions graph):

- Brains (`visions`) → `atax_module_visions`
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

1. Orient via `atax_module_visions` (`atax_domain_space_context_pack`, `hydration_stage: "orientation"`).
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

## MCP WorkSocket Agent Handoff & Runnable Model Discovery

Four scoped operations extend the existing 7-module surface without adding a new module or exposing un-fenced raw spawn/sweep endpoints:

- **`atax_intelligence_models_available`** (`atax_module_intelligence`, `atax:read`): cross-references configured active inference accounts, live `atax_inference_capacity` remaining safe quota, and `atax_intelligence_model_catalog_v2`, returning a compact ranked list of runnable `(providerId, modelId, accountAlias)` triplets optionally scored against a target WorkSocket's effective intelligence requirement.
- **`atax_work_socket_agent_handoff`** (`atax_module_worksockets`, `atax:write`): resolves an existing WorkSocket or atomically upserts an `inlineSocket`, validates an explicit or auto best-fit runnable model, persists durable handoff/trigger records via `atax_work_socket_handoff_enqueue_v1`, schedules immediate background execution via Cloudflare `ctx.waitUntil(...)` (`executionMode: "immediate_background"`), and returns a non-blocking receipt immediately. Internal agents always acquire an atomic claim lease (`claimWorkSocketAtomically`) before executing and commit with `verification_status: "pending_independent_verification"` and `self_verification_allowed: false`.
- **`atax_work_socket_agent_status`** (`atax_module_worksockets`, `atax:read`): aggregates handoff state (`atax_work_socket_handoffs`), queued/completed triggers (`atax_work_triggers`), attached agents (`atax_agent_instances`), subtree child socket counts by status, and independent verification progress.
- **`atax_work_socket_periodic_attend`** (`atax_module_worksockets`, `atax:write`): supports `dry_run` preview, `enqueue_triggers`, and `immediate_waituntil` bounded subtree attendance (`maxAgents <= 5`, `maxCyclesPerAgent <= 10`) so decomposed child goals and tasks continue progressing across background cycles and cron ticks.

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


## Agent Work Continuity (foundation)

The existing `atax_module_worksockets` module is the intended home for three additive operations; the seven top-level module tools remain unchanged:

- `atax_work_socket_agent_journal_append` (`atax:write`): append an immutable, principal-scoped progress/handoff event with completed, remaining, findings, blockers, usage and next action.
- `atax_work_socket_agent_journal_get` (`atax:read`): read a bounded, deterministically ordered journal page before continuing a WorkSocket.
- `atax_work_socket_agent_budget_checkpoint` (`atax:write`): persist a per-agent-run/per-WorkSocket context budget observation and warning/exhaustion state.

These are foundation definitions and are not yet registered in the live worker dispatch. The completing implementation must add them through the existing module prefix/scope registry, canonical RPC allowlist and service adapter. They do not spawn agents; they provide durable state and a handoff packet for an external agent host.
