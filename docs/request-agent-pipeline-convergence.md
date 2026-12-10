# Request protocol and transient-agent pipeline convergence

**Status:** repository audit for PR #1939 (2026-12-10). This document records observed code paths and the smallest safe convergence target; it does not claim the pipelines are already unified.

## Executive finding

ATAX already has both sides of the intended model, but they are **not yet one end-to-end execution pipeline**.

1. External MCP clients enter through the MCP worker and currently perform first-contact hydration through `atax_domain_space_wake` and `atax_domain_space_context_pack`. The new `atax_request` envelope in PR #1939 wraps those primitives.
2. Internal inference workers use `server/ataxInferenceTrickle.ts`, `UnboundAgent` / `BoundAgent` in `tools/atax-mcp/intelligence-routing.mjs`, WorkSocket discovery, model intelligence profiles, and agent hydration/attachment RPCs.
3. A separate WorkSocket / WorkNode execution surface exposes discovery, decomposition, atomic claims, execution and commit.
4. The worker-fleet Work Trigger subsystem dispatches to registered external worker deployments. This is a deployment/compute dispatch mechanism, not the same thing as a model agent's WorkSocket selection.

The concepts are aligned (Brain/domain context → WorkSocket → intelligence fit → claim → execute → evidence/verify), but the entrypoints, selection algorithms, identity records and lifecycle transitions are spread across different paths.

## Verified repository evidence

- `AGENT_INSTRUCTIONS.md` states the stable policy: agents are externally created/transient; hydrate Working Brain and Supabase context; resolve work; execute externally; persist evidence and independently verify. It explicitly says `SPAWN=externalOnly`.
- `tools/atax-mcp/worker.mjs` describes the MCP adapter as stateless and having no resident agents. It registers the MCP modules and the PR #1939 request envelope.
- `tools/atax-mcp/domain-space-tools.mjs` implements semantic domain-space retrieval. `atax_domain_space_wake` resolves relevant graph nodes, capabilities, memories and rules from tags/query/anchors.
- `tools/atax-mcp/inference-tools.mjs` exposes `atax_work_socket_discover`, `atax_decomposition_validate/commit`, `atax_agent_hydrate` and `atax_agent_attach_best`. Discovery is explicitly read-only; it does not claim or authorize work.
- `tools/atax-mcp/intelligence-routing.mjs` implements intelligence requirement/profile normalization, domain-tag inheritance, deterministic candidate scoring, Vision → Goal → Task decomposition validation, and `UnboundAgent` / `BoundAgent`. `UnboundAgent.roamVisionsGraph` selects a compatible eligible socket; `bind` attaches the agent; `BoundAgent.performWork` delegates to an executor; `unbind` records completion and returns the agent to the unbound state.
- `server/ataxInferenceTrickle.ts` creates transient `UnboundAgent` instances, discovers WorkSockets, matches intelligence, binds, executes a bounded inference prompt, unbinds, and repeats. Its periodic path is the internal model-agent execution path.
- `tools/atax-mcp/node-orchestrator.mjs` contains the WorkNode graph, decomposition state, ready/blocked/expired-lease projection and atomic claim behavior. It supports Vision/Goal decomposition and Task execution.
- `docs/atax-work-triggers.md` describes registered worker deployments, heartbeat/eligibility, a durable trigger, a single-worker dispatcher and WorkSocket association. This is distinct from directly creating a resident agent.
- `docs/MCP_MODULE_ENDPOINTS.md` defines the external MCP work sequence: orient → discover → load relevant skills → resolve existing hierarchy → atomically claim → execute → commit evidence/verification.
- `tools/atax-mcp/module-tools.mjs` rejects `autoDecompose: true` at the MCP upsert boundary. This conflicts in appearance with the SQL WorkNode migration that supports automatic decomposition enqueueing. The boundary needs one clearly documented owner and policy; it must not be bypassed by a new request API.

## Current divergence / defects in the new request layer

PR #1939 currently gives `hydrate`, `work` and `inspect` essentially the same execution path: both wake Cortex and build a context pack. The `work` mode does **not** yet call `atax_work_socket_discover`, resolve the effective intelligence requirement/profile, distinguish decomposition sockets from execution sockets, or return a claim-ready work item. `continue` restores the request envelope but does not yet rehydrate the original mode's work graph or prior execution state.

Therefore the current `work` label overstates its behavior: today it is a hydrated request envelope, not the complete work-discovery entrypoint.

There is also a lifecycle mismatch to resolve carefully: internal `UnboundAgent` uses `atax_agent_attach_socket_v1` as agent-to-socket association, while WorkNode execution uses atomic claim tokens/leases. The code and migration contracts must prove that attachment cannot be mistaken for an exclusive execution claim. A caller must not execute merely because it was attached or intelligence-matched.

## Recommended convergence architecture

Do not build a second scheduler or a second WorkSocket graph. Extract/reuse one shared **agent work-resolution contract** with these stages:

1. **Identity/profile:** normalize caller/agent identity as audit attribution; resolve its intelligence dimensions, domain tags and capabilities. Identity is not authorization.
2. **Brain/domain hydration:** use the existing Working Brain selection, Cortex wake and context-pack path; preserve source/provenance and budgets.
3. **WorkSocket discovery:** call the canonical WorkSocket discovery/projection path. Include Vision and Goal decomposition sockets as well as Task execution sockets. Exclude blocked, completed, dependency-blocked and non-claimable items.
4. **Compatibility:** use the same `resolveEffectiveSocketRequirement` + `intelligenceFit` / `rankIntelligenceCandidates` semantics for both internal and external callers. Domain tags inherited from ancestors must be applied consistently.
5. **Work-kind dispatch:** Vision means decompose into Goals; Goal means decompose into Tasks; Task means execute. Use the existing decomposition validator/commit path for the first two; never treat a Task as a decomposition parent.
6. **Claim:** both agent classes must use the same atomic WorkSocket/WorkNode claim primitive and fencing lease before any mutation. Intelligence fit and agent attachment are selection/association, not a claim.
7. **Execution + closeout:** external MCP caller or internal inference executor performs the bounded work. Both write through the same result/evidence/verification lifecycle. Independent verification remains separate from execution.
8. **Re-entry:** after a completed/failed/expired unit, the agent returns to discovery with updated durable state. ATAX does not need to keep the model resident.

## Smallest safe implementation increment after this audit

- Make `atax_request(mode: "work")` a true read-only work-resolution entrypoint: compose existing hydration + canonical WorkSocket discovery + intelligence compatibility, and return ranked candidate sockets with work kind, blockers, acceptance/verification contract, provenance and claimability. Do not claim from this call.
- Make `hydrate` strictly context-only and `inspect` strictly diagnostic/context-only. Preserve explicit caller-selected mode.
- Return an explicit `claim_required: true` and exact existing claim operation for claimable candidates. A separate authorized atomic claim is required before execution.
- Add contract tests proving: (a) work mode invokes discovery while hydrate/inspect do not; (b) Vision/Goal candidates are decomposition work and Task candidates are execution work; (c) blocked or expired leases are not presented as claimable; (d) intelligence domain tags inherit consistently; (e) discovery never claims; (f) internal and external adapters produce the same normalized work-resolution projection.
- Only after this shared projection is tested should the internal inference loop be refactored to consume it. Do not rewrite the provider/worker dispatch system in this PR.

## Explicit non-goals / safety boundaries

- No new resident-agent process or agent scheduler.
- Do not confuse worker deployment dispatch (`atax_work_triggers`) with agent creation.
- Do not let `atax_agent_attach_best` authorize execution; a valid atomic claim and live fencing lease are mandatory.
- Do not bypass module scopes, principal/client isolation, capability checks or existing canonical RPC allowlists.
- Do not create a parallel WorkSocket ledger or duplicate request ledger.
- Keep Supabase as durable source of truth; no module-global or ephemeral fallback may be represented as production durability.

## Review note

The repository contains code that calls these entities “internal agents” and creates transient agent-instance records, while its current root operating contract says ATAX does not spawn agents. The precise reconciliation is: ATAX can orchestrate transient inference invocations / register and hydrate transient agent identities, and can dispatch work to registered worker deployments; it must not become a resident autonomous agent host or assume responsibility for external agent lifecycle. Confirm this policy with the owner before changing any spawn/dispatch semantics.
