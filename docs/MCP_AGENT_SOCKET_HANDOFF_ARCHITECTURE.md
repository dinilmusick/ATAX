# MCP Agent WorkSocket Handoff Architecture

> **Superseded by PR #1968.** ATAX does not spawn, schedule or host agents. This document describes a retired internal-agent handoff design and is retained only as historical migration reference. Do not implement or expose the handoff flow. The supported execution path is an externally created transient agent using the canonical WorkSocket claim/evidence/verification lifecycle.


> **Status:** Foundation PR scaffold (`feat/mcp-agent-socket-handoff`).  
> This document defines the architecture, contracts, invariants, and integration seams for allowing external ATAX MCP clients to inspect runnable models, hand off a WorkSocket (`vision`, `goal`, `task`, `system`, `subsystem`) to an ATAX-spawned internal background agent, execute immediately via Cloudflare `ctx.waitUntil(...)`, decompose top-level nodes into child WorkSockets, and continue attending remaining subtree work via ATAX's periodic mechanism.

---

## 1. Problem Statement & Core User Workflow

External MCP clients (IDE / CLI / orchestrator agents collaborating directly with the user) spend significant context and turns executing low-level tasks manually instead of staying at the planning layer with the user.

Desired end-to-end flow:

1. **Discover Runnable Models:** The MCP client inspects which `(provider_id, model_id, account_alias)` tuples are actually runnable right now—filtered by live configured accounts, remaining inference quota (`atax_inference_capacity`), confidence/enablement flags, and intelligence fit against a target WorkSocket.
2. **Create or Select Top-Level WorkSockets:** The MCP client collaborates with the user to define high-level `vision`, `goal`, `task`, `system`, or `subsystem` sockets.
3. **Hand Off Socket to an ATAX Agent:** The MCP client calls `atax_work_socket_agent_handoff` to hand execution/decomposition of a WorkSocket to an ATAX internal agent (using either auto best-fit model selection or an explicit runnable model).
4. **Immediate Non-Blocking Execution + Periodic Continuation:**
   - The MCP response returns immediately with a structured receipt (`handoffId`, `claimStatus`, `selectedModel`, `dispatchState`, `triggerId`).
   - Actual agent execution starts immediately in the background via `ctx.waitUntil(...)` (`executionMode: 'immediate_background'`).
   - If the handed-off socket is a `vision` or `goal`, the internal agent can return structured JSON decomposition output creating child `goal`s or `task`s atomically alongside its commit.
   - Spawned work and newly decomposed child sockets are queued (`atax_work_triggers`) and continuously attended across `scheduled()` cron ticks and periodic attendance calls (`atax_work_socket_periodic_attend`).
5. **Observe & Steer:** The MCP client checks progress via `atax_work_socket_agent_status` while remaining interactive with the user for strategic planning.

---

## 2. Current Gaps Identified on `main`

1. **No Runnable-Only Model Discovery Tool:**
   - `atax_intelligence_models` in `tools/atax-mcp/inference-tools.mjs` queries the full `atax_intelligence_model_catalog_v2` payload (~522 KB), including uncalibrated (`confidence: 0`) models and providers with zero configured accounts.
   - `atax_inference_providers` lists configured provider aliases (`availableInferenceAccounts`), but does not cross-reference `atax_intelligence_models` + `atax_inference_capacity` + `rankIntelligenceCandidates` for a socket.
2. **Excluded / Missing Delegation Surface:**
   - `shared/atax-module-registry.mjs` places `atax_agents_spawn` and `atax_admin_sweep` in `ATAX_EXCLUDED_MCP_TOOLS`, and `tools/atax-mcp/module-tools.mjs` rejects `autoDecompose: true` on `atax_upsert_node`.
   - Note: Existing tests (`tools/atax-mcp/module-tools.test.mjs`, `tools/atax-mcp/dual-modality.test.mjs`, `tools/atax-mcp/worker.test.mjs`) assert the 7-module surface and exclusion of raw `atax_agents_spawn` / `atax_admin_sweep`. Therefore, the new MCP delegation tools live safely inside existing modules (`atax_intelligence_*` -> `atax_module_intelligence`; `atax_work_socket_*` -> `atax_module_worksockets`) with atomic fencing rather than exposing un-fenced raw spawn/sweep endpoints.
3. **`ExecutionContext` (`ctx`) Dropped in MCP Worker Handler:**
   - `worker-dashboard.ts` invokes `mcpHandler(request, mcpEnv, ctx)`, forwarding Cloudflare's `ExecutionContext`.
   - `tools/atax-mcp/worker.mjs` (`createHandler`) returns `async (req, bootstrapEnv = {}) => ...`, dropping the 3rd `ctx` argument, preventing MCP tools from calling `ctx.waitUntil(...)`.
4. **Untargeted Roam Loop & Missing Decomposition Parser:**
   - `server/ataxInferenceTrickle.ts` (`spawnAndRoamAgents`) roams blindly across all configured providers/models with no targeting parameters (`socketType`, `socketId`, `rootSocketId`, `modelId`, `providerId`, `accountAlias`).
   - `executeAtaxWorkTrigger` calls `resolveAgentWork` with default `limit: 20` (a targeted socket ranked beyond index 20 will be skipped), does not scope subsequent cycles to a subtree (`rootSocketId`), and commits `vision`/`goal` LLM text with `childNodes: []` rather than parsing structured JSON child decomposition (`childNodes` + `decompositionFlow`).
5. **Control-Plane RPC Boundary:**
   - `tools/atax-mcp/data-api-ledger.mjs` keeps trigger RPCs (`atax_work_trigger_create_v1`, `atax_work_trigger_claim_balanced_v1`, etc.) in `INSTANCE_CONTROL_PLANE_RPCS` only.
   - Handoff enqueueing and immediate dispatch from `/mcp` must either use an injected server control-plane hook on `mcpEnv` (e.g., `mcpEnv.__handoffDispatch` / `mcpEnv.__spawnAndRoamAgents` wired in `worker-dashboard.ts`) or dedicated strictly scoped handoff RPCs allowlisted cleanly in `CANONICAL_RPC_ALLOWLIST`.

---

## 3. Target Architecture & Data Flow

```
External MCP Client
  |
  |-- (1) atax_intelligence_models_available
  |       Filters configured providers x live quota x enabled catalog x optional socket fit
  |
  |-- (2) atax_work_socket_agent_handoff
  |       |-- Resolves or creates target WorkSocket (existing socket or inlineSocket)
  |       |-- Resolves explicit or best-fit runnable model
  |       |-- Records/enqueues trigger + handoff metadata (handoffId, rootSocketId)
  |       |-- Schedules ctx.waitUntil(executeTargetedAgentHandoff(...)) when executionMode = 'immediate_background'
  |       '-- Returns non-blocking HandoffReceipt immediately
  |
  v
Cloudflare Background Execution / Cron (`worker-dashboard.ts` + `server/agentHandoffRunner.ts`)
  |
  |-- Immediate (`ctx.waitUntil`) & `/internal/atax/work-trigger` & `scheduled()`
  |-- Claims target WorkSocket atomically via `claimWorkSocketAtomically` (must receive `claimToken`)
  |-- Executes inference with selected `(providerId, modelId, accountAlias)` & quota observation
  |-- If socketType in ('vision', 'goal'): parses structured JSON `{ summary, childNodes, decompositionFlow }`
  |-- Validates child types (`vision -> goal`, `goal -> task`) via `validateDecompositionFlow`
  |-- Commits outcome + `childNodes` + `decompositionFlow` atomically via `commitWorkSocketOutcome`
  |-- Marks `verification_status: 'pending_independent_verification'`, `self_verification_allowed: false`
  '-- Enqueues periodic triggers for remaining subtree work (`rootSocketId`) when `periodicAttendance.cascadeChildren` is enabled
```

---

## 4. Module & File Integration Map

### New Foundation Files (Created in Foundation PR)
| File | Layer | Responsibility |
| --- | --- | --- |
| `docs/MCP_AGENT_SOCKET_HANDOFF_ARCHITECTURE.md` | Docs | System architecture, invariants, and wiring guide |
| `shared/agent-socket-handoff-contract.mjs` | Shared Contract | Pure ESM schemas, version constants, option normalizers, decomposition JSON parser, receipt envelope builder |
| `tools/atax-mcp/agent-handoff-tools.mjs` | MCP Tool Definitions | 4 public MCP tools (`atax_intelligence_models_available`, `atax_work_socket_agent_handoff`, `atax_work_socket_agent_status`, `atax_work_socket_periodic_attend`) |
| `tools/atax-mcp/agent-handoff-service.mjs` | MCP Service Layer | Service contracts & `TODO(handoff)` orchestration seams for model filtering, handoff validation/dispatch, status aggregation, and periodic attendance |
| `server/agentHandoffRunner.ts` | Worker / Trigger Runner | Strictly typed background execution contracts (`executeTargetedAgentHandoff`, `parseStructuredDecompositionResponse`, `enqueueChildSocketsForPeriodicAttendance`, `runPeriodicAttendanceCycle`) |
| `supabase/migrations/20261211000100_mcp_agent_socket_handoff.sql` | Database Migration | Idempotent `atax_work_triggers` handoff metadata columns + indexes + commented SQL RPC blueprints (`atax_work_socket_handoff_enqueue_v1`, `atax_work_socket_handoff_status_v1`) |
| `tools/atax-mcp/agent-handoff.test.mjs` | MCP Tests | Contract unit tests + `test.todo` specs for tool & service behavior |
| `server/agentHandoffRunner.test.ts` | Server Runner Tests | `test.todo` specs for targeted dispatch, decomposition, subtree scoping, and fencing |

### Existing Files to Wire When Filling Foundations
1. **`tools/atax-mcp/worker.mjs`**
   - Update `createHandler` signature to `async (req, bootstrapEnv = {}, executionCtx = undefined) => ...`.
   - Thread `executionCtx` (`waitUntil`) into `routeRpc` -> `runCall` -> tool handler context without exposing raw secrets.
   - Register `agentHandoffTools` into `TOOLS` (unless overridden).
   - Ensure `MODULE_TOOLS` (`atax_module_intelligence`, `atax_module_worksockets`) expose the 4 new tools cleanly via existing prefixes (`atax_intelligence_`, `atax_work_socket_`).
2. **`tools/atax-mcp/inference-tools.mjs`**
   - Expose reusable helpers (`availableInferenceAccounts`, `configuredInferenceAccounts`, `executeWeightedInference`) or compose `agentHandoffTools` cleanly while staying within module responsibilities.
3. **`worker-dashboard.ts`**
   - Inject control-plane execution hooks into `mcpEnv` inside `/mcp` (e.g., `__handoffDispatch`, `__handoffPeriodicAttend`, wrapping `executeTargetedAgentHandoff` and `runPeriodicAttendanceCycle` with `openControlPlaneLedger`).
   - Update `scheduled()` to continue attending pending targeted/handoff triggers alongside `spawnAndRoamAgents`.
   - Update `/internal/atax/work-trigger` to route targeted handoff triggers (`work_socket_handoff` / triggers with `payload.handoffId` or `work_socket_id`) through `executeTargetedAgentHandoff`.
4. **`server/ataxInferenceTrickle.ts`**
   - Refactor/extend `executeAtaxWorkTrigger` and `spawnAndRoamAgents` to honor targeting (`socketType`, `socketId`, `rootSocketId`, `providerId`, `modelId`, `accountAlias`), bypass `limit: 20` truncation for explicit socket targets, parse structured decomposition for `vision`/`goal` sockets, and enqueue follow-up periodic triggers when `cascadeChildren` is enabled.
5. **`server/mcp-declarations.d.ts`**
   - Add TypeScript module/export declarations only if `server/*.ts` directly imports new `.mjs` named exports.
6. **`tools/atax-mcp/data-api-ledger.mjs`**
   - Keep `atax_work_trigger_*` in `INSTANCE_CONTROL_PLANE_RPCS` unless read-only handoff status RPCs are intentionally promoted into `CANONICAL_RPC_ALLOWLIST` with caller scoping.
7. **Docs (`docs/MCP_MODULE_ENDPOINTS.md`)**
   - Document the 4 new tool operations under `atax_module_intelligence` and `atax_module_worksockets` once implemented.

---

## 5. Non-Negotiable Invariants

1. **7-Module Surface Invariant:** `shared/atax-module-registry.mjs` must keep `ATAX_MODULES.length === 7`. All 4 new tools automatically route by prefix (`atax_intelligence_models_available` -> `atax_module_intelligence`; `atax_work_socket_agent_handoff`, `atax_work_socket_agent_status`, `atax_work_socket_periodic_attend` -> `atax_module_worksockets`).
2. **Claim-Before-Execute Atomic Fencing:** Model selection, attachment (`atax_agent_attach_socket_v1`), or trigger creation **never** authorizes work mutation. Every execution **must** acquire a lease via `claimWorkSocketAtomically` (`claimToken`) and pass it to `commitWorkSocketOutcome`.
3. **No Self-Verification:** Internal agents spawned by handoff must commit with `verification_status: 'pending_independent_verification'` and `self_verification_allowed: false`.
4. **Cloudflare Workers Free-Plan Discipline:**
   - Do not block the `/mcp` HTTP response waiting for external LLM inference when `executionMode === 'immediate_background'`; schedule background work in `ctx.waitUntil(...)` with strict cycle/agent bounds (`maxAgents`, `maxCyclesPerAgent`).
   - Bound Supabase queries and LLM fallback chains per execution cycle to stay well inside subrequest and CPU limits.
5. **Decomposition Type Safety:** Use `validateDecompositionFlow` (`vision` -> `goal`, `goal` -> `task`) before committing child sockets; fall back safely to structured leaf summary (`childNodes: []`) if an agent produces non-JSON prose.
