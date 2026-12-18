# ATAX 3.0 — Neura Intelligence Node Category and Workflow Adapters

## Overview

Neura is the **Intelligence** module category in ATAX 3.0 Techne Workflows. It maps only **actual, supported repository operations** to four distinct, typed, composable Workflow node kinds:

1. **`neura_brain_context`** — Working Brain selection (explicit or policy-matched), focal viewport inspection, bounded 64D semantic context hydration, and scoped Brain memory operations.
2. **`neura_model_rank`** — Intelligence Spec / multi-dimensional model ranking and selection. **Strictly read-only and distinct from LLM inference.**
3. **`neura_llm_inference`** — Bounded LLM inference execution supporting explicit provider/model choices, upstream `neura_model_rank` selections, or weighted policy rotation with automatic failover.
4. **`neura_intelligence`** — Composed Brain-plus-model Intelligence coupling bounded Brain context hydration, explicit or policy-ranked model selection, and prompt-isolated LLM inference (plus stock `delegated_prompt` delegation).

All Neura files live strictly in Neura-owned paths (`shared/neura/*`, `tools/atax-mcp/neura-workflow-adapters*`, `docs/architecture/neura-workflow-nodes.md`). Central Techne core runtime files and frontend files are **not** modified by this branch.

---

## Inventory of Actual Mapped Repository APIs

Zero speculative or invented APIs are introduced. Every Neura operation maps directly to existing repository services:

| Neura Node Kind | Operations | Real Repository Backing APIs |
| --- | --- | --- |
| `neura_brain_context` | `select_brain`, `get_context`, `viewport`, `search_memory`, `store_memory` | `tools/atax-mcp/brain-store.mjs` (`listWorkingBrains`, `getWorkingBrain`, `getWorkingBrainViewport`), `tools/atax-mcp/working-brain-scope.mjs` (`resolveExplicitWorkingBrain`), `tools/atax-mcp/context-service.mjs` (`retrieveContext`), `tools/atax-mcp/domain-space-tools.mjs` (`atax_domain_space_roam`, `atax_domain_space_memory_store`) |
| `neura_model_rank` | `rank_models`, `select_model`, `list_models`, `list_providers` | `tools/atax-mcp/intelligence-routing.mjs` (`normalizeIntelligenceRequirement`, `intelligenceFit`, `rankIntelligenceCandidates`), `tools/atax-mcp/inference-tools.mjs` (`AI_PROVIDER_ENDPOINTS`, `INFERENCE_PROVIDER_IDS`, `listInferenceProviders`, RPC `atax_intelligence_model_catalog_v2`) |
| `neura_llm_inference` | `infer` | `tools/atax-mcp/inference-tools.mjs` (`executeWeightedInference`, `atax_inference_execute`), `tools/atax-mcp/provider-accounts.mjs` (`isOwnerPrincipal`), `tools/atax-mcp/intelligence-routing.mjs` (`isLlmDeathError`) |
| `neura_intelligence` | `compose`, `delegated_prompt` | Composes `executeNeuraBrainContextNode` → `executeNeuraModelRankNode` → `executeNeuraLlmInferenceNode`, or delegates to `tools/atax-mcp/context-service.mjs` (`executeDelegatedPrompt` / `atax_context_prompt`) |

---

## Strict Separation: Model Ranking vs. LLM Inference

- `neura_model_rank` is strictly **read-only** (`atax:read`, `invokesInference: false`, `mutatesState: false`).
- Schema validation (`validateNeuraModelRankNode`) actively rejects inference execution fields (`prompt`, `system`, `temperature`, `maxTokens`, `executeInference`) with `NEURA_RANK_INFERENCE_BOUNDARY_VIOLATION`.
- Intelligence scores (`reasoning`, `planning`, `tool_use`, `context`, `execution`) and domain/capability filters are **routing suitability signals only**, never authorization grants.
- Downstream `neura_llm_inference` nodes can consume a `neura_model_rank` output via `selectionMode: "upstream_selection"`, preserving clear auditability between **why a model was chosen** and **what the model generated**.

---

## Selection Modes (Explicit vs. Policy / Rank-Based)

- **Brain Selection (`neura_brain_context`, `neura_intelligence`)**:
  - `selectionMode: "explicit"`: Requires an explicit `workingBrainId` (rejects generic `"working"` alias, enforcing ATAX's no-global-active-fallback invariant).
  - `selectionMode: "policy"`: Deterministically scores available Working Brains by `domainTags` and `query` keyword overlap, returning the top-ranked Brain and candidate score breakdown.
- **Model Selection (`neura_model_rank`, `neura_llm_inference`, `neura_intelligence`)**:
  - `selectionMode: "explicit"`: Targets a caller-specified `providerId`, `modelId`/`model`, and optional `alias` (still computing `intelligenceFit` when an `intelligenceSpec` is provided).
  - `selectionMode: "policy"`: Ranks eligible catalog candidates via `rankIntelligenceCandidates` (defaulting to free-tier providers unless `includePaid: true`).
  - `selectionMode: "upstream_selection"` (inference): Binds directly to a `neura_model_selection` emitted by an upstream `neura_model_rank` node.

---

## Cross-Module Typed Composability

Neura is **not** hardwired to Ferna. `normalizeCrossModuleContextInput` and `NEURA_NODE_PORT_COMPATIBILITY` accept and normalize typed outputs from every ATAX 3.0 module category:

- **Techne**: `workflow_input`, `capability_output`, `script_output`, `eval_output`
- **Hydra**: `hydra_asset`, `hydra_repo`, `hydra_folder`, `hydra_file`, `hydra_script`, `hydra_document`
- **Ferna**: `furnace_output`, `furnace_artifact`, `repo_ref`
- **Terra**: `terra_deployment`, `app_url`
- **Agora**: `agora_message`, `agora_event`, `agora_thread`, `agora_channel`
- **Neura**: `neura_brain_context`, `neura_model_selection`, `neura_model_ranking`, `neura_inference_result`, `neura_intelligence_result`

All Neura outputs emit standardized `category: "neura"`, `nodeKind`, `outputType`, and `observability` fields for downstream consumption by any module. `validateNeuraPortCompatibility` also guards against invalid pairings (e.g., wiring a `neura_model_rank` receipt directly into a `terra_burrow` deployment).

---

## Permissions, Bounded I/O, Security & Failure Semantics

### Permissions Matrix

| Node Kind | Operation | Required Scope | Owner Principal Required | Invokes Inference | Mutates State |
| --- | --- | --- | --- | --- | --- |
| `neura_brain_context` | `select_brain`, `get_context`, `viewport`, `search_memory` | `atax:read` | No | No | No |
| `neura_brain_context` | `store_memory` | `atax:write` | No | No | Yes |
| `neura_model_rank` | `rank_models`, `select_model`, `list_models`, `list_providers` | `atax:read` | No | No | No |
| `neura_llm_inference` | `infer` | `atax:write` | **Yes** | **Yes** | No |
| `neura_intelligence` | `compose`, `delegated_prompt` | `atax:write` | **Yes** | **Yes** | No |

### Bounded Context, Output & Security Controls

- **Context bounds**: `maxContextChars` bounded to `1,000..60,000` (`1,000..24,000` for composed intelligence).
- **Prompt & output bounds**: `prompt <= 32,000` chars (`<= 12,000` composed), `system <= 8,192` chars, `maxTokens` `1..8,192` (`64..2,048` composed), `maxOutputChars <= 32,000`.
- **Credential isolation**: Validation rejects raw embedded credentials (`NEURA_SECRET_DETECTED`); outputs and cross-module context bundles pass through `redactSecretFields`.
- **Prompt-injection boundary**: When context is coupled with a prompt, untrusted user input is isolated inside `<untrusted_user_prompt>` separate from `<retrieved_atax_context>` / `<cross_module_context>`, with `residentAgentSpawned: false`.

### Structured Failure Codes (`NEURA_ERROR_CODES`)

- `NEURA_NODE_INVALID`: Invalid node schema, operation, selection mode, or out-of-range numeric bound.
- `NEURA_RANK_INFERENCE_BOUNDARY_VIOLATION`: Attempt to pass inference fields (`prompt`, `system`, `temperature`, `maxTokens`, `executeInference`) to `neura_model_rank`.
- `NEURA_SECRET_DETECTED`: Raw secret/token/key detected in node configuration.
- `NEURA_PERMISSION_DENIED`: Missing `atax:read`/`atax:write` scope or non-owner principal attempting live inference.
- `NEURA_BRAIN_SCOPE_REQUIRED` / `NEURA_BRAIN_NOT_FOUND`: Missing explicit Working Brain ID or unknown Brain ID.
- `NEURA_NO_ELIGIBLE_MODEL`: No healthy/available catalog model satisfied the Intelligence Spec or upstream selection was missing.
- `NEURA_INFERENCE_UNAVAILABLE`: Provider quota/rate-limit/auth exhaustion (classified via `isLlmDeathError`).
- `NEURA_INFERENCE_FAILED`: Non-quota provider or delegated execution error.

### Observability Envelope

Every Neura node returns an immutable `observability` object:

```json
{
  "category": "neura",
  "nodeId": "step_intel",
  "nodeKind": "neura_intelligence",
  "operation": "compose",
  "durationMs": 42,
  "selectionMode": "policy",
  "selectionSource": "intelligence_spec_ranker",
  "invokesInference": true,
  "redacted": false,
  "truncated": false,
  "tokenUsage": { "inputTokens": 310, "outputTokens": 128 },
  "failoverChain": ["groq:PRIMARY"],
  "stageTimings": { "brainContextMs": 5, "modelRankMs": 2, "inferenceMs": 35 },
  "traceId": "trace_123"
}
```

---

## Techne Core Integration Request (For Final Reconciler)

Per ATAX 3.0 parallel-agent guardrails, this branch does **not** edit Techne core (`shared/capability-workflow-contract.mjs` or `tools/atax-mcp/capability-workflow-service.mjs`). To wire Neura into the central Techne Workflow engine during final reconciliation:

1. **`shared/capability-workflow-contract.mjs`**:
   - Import `NEURA_WORKFLOW_NODE_KINDS`, `NEURA_NODE_PORT_COMPATIBILITY`, `validateNeuraNode`, and `validateNeuraPortCompatibility` from `./neura/contract.mjs`.
   - Spread `...NEURA_WORKFLOW_NODE_KINDS` into `WORKFLOW_NODE_KINDS` and `...NEURA_NODE_PORT_COMPATIBILITY` into `WORKFLOW_MODULE_PORT_COMPATIBILITY`.
   - Delegate validation of `isNeuraNodeKind(node.kind)` to `validateNeuraNode(node)` and port checks to `validateNeuraPortCompatibility(sourceNode, targetNode)`.
2. **`tools/atax-mcp/capability-workflow-service.mjs`**:
   - Instantiate `const neuraRegistry = createNeuraWorkflowNodeRegistry({ invokeTool });` from `./neura-workflow-adapters.mjs`.
   - In the node execution dispatcher, route `isNeuraNodeKind(kind)` to `neuraRegistry.executeNode(node, { input: nodeInput, principal, env, db, fetcher, traceId: run.id })`.
