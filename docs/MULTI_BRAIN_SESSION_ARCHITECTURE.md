# Multi-Working-Brain MCP Session Architecture

## Routing model alignment — PR #1968

The public interaction model is exactly **Conversation, Planning and Work**. Resolve intent first; if the user only says to access ATAX or the intended action is unclear, ask which modality they want. Resolve and explicitly bind a Working Brain after modality selection and before context hydration. Semantic matching is used to present candidates and explain relevance, not to silently choose a Brain. Conversation is read-only with respect to planning graph nodes; Planning creates/updates planning structure but does not execute WorkSockets; Work uses the existing atomic WorkSocket lifecycle. A direct task is a Work request, not another modality.

The former EXECUTE, GENESIS, CONTRACT, MODIFY, MEMORY, SELF_IMPROVEMENT and INTEGRATE labels are retained only as descriptive intent/activity metadata where useful. They are not public modality choices or mutually exclusive classifications. Self-improvement and memory consolidation are cross-cutting tendencies, with occasional advisory Agent Guidance separate from deterministic action-aware documentation.


Status: foundation contract / implementation handoff  
Target: ATAX MCP Server and Brain UI  
Related foundation: PR #1939 (canonical `atax_request` / lineage), PR #1950 (action-aware Cortex push), PR #1949 (WorkSocket handoff)

## Problem statement

ATAX supports multiple named Working Brains in storage and the UI, but the MCP execution path still permits an active/default Working Brain to be selected implicitly and its mounted Long-Term Brains to be auto-composed. The live `Freelance Gig Automation` Working Brain was observed mounting Cloud Deployment Platforms, ULTRST Armada Ecosystem, KONE, and Primary Brain. This is cross-domain context contamination, not useful multi-brain isolation.

A Working Brain is a bounded, topic-specific temporary workspace. It is not a global cache for every agent, project, or persistent Brain.

## Required invariants

1. **One selected Working Brain per MCP client session.** On first application-level interaction, ATAX returns a compact menu of available Working Brains. The client must explicitly select one before any context-bearing or mutating operation can proceed. The server must not silently fall back to the global active Working Brain.
2. **Session binding is principal-scoped.** Persist the selected `working_brain_id` against the authenticated principal and the MCP session/client identity. Never trust a client-supplied Brain ID on every call as a substitute for the binding. A new session must select independently.
3. **Selection is not a mount operation.** Selecting a Working Brain selects its isolated workspace. It must not import every other Working Brain or automatically mount every Long-Term Brain.
4. **Explicitly bounded composition.** Enforce a hard maximum of 8 mounted Long-Term Brains per Working Brain (configurable downward, never upward beyond the hard cap). Reject an over-limit mount atomically; do not silently truncate or partially compose. Keep existing per-action context character budgets, with a hard cap of 12,000 characters for injected Cortex context. Return budget accounting and truncation metadata.
5. **Work is Brain-scoped.** Every Vision, Goal, Task and WorkSocket created from a selected session inherits the selected `working_brain_id`/Brain scope. Reads, claims, commits, and lineage continuation must remain inside that Brain unless an explicit cross-Brain operation is designed and authorized.
6. **Vision flows belong to one Brain.** A new plan creates a new Working Brain unless the client explicitly selects an existing relevant Brain. Sequential Vision relationships and their deadlines are recorded in that Brain's graph.
7. **Context injection has two independent sources.**
   - Selected Working Brain context: relevant local Visions/Goals/Tasks, notes, constraints and its deliberately mounted Long-Term Brains.
   - Action-matched persistent context: retrieve only high-relevance persistent memories/rules/Brains using semantic resonance for the action's tags and context budget.
   These sources remain separately attributed in the response. Semantic retrieval must not mutate the selected Working Brain's mounts.
8. **No global active-Brain leakage.** Request orchestration, action registration, context cache keys, WorkSocket discovery, and continuation must use the session-bound Brain. Cache identity includes principal, session/client, action, and selected Brain.
9. **No pending-work promotion.** Incomplete work is never a reason to promote a Temporary Brain to a Persistent Brain. Persistent Brains hold reusable, abstracted knowledge, principles, constraints, or workflows—not unfinished work or a task backlog.
10. **Explicit knowledge promotion remains possible.** An agent may curate reusable knowledge/workflow abstractions from a Temporary Brain into a Persistent Brain even after all work is complete. Promotion is a deliberate extraction operation, not an automatic lifecycle fallback.
11. **30-day episodic history remains separate.** Completed/discarded Temporary Brains may leave compact usage/history records for 30 days. History is not an active Brain and must not be injected as full context by default.

## MCP connection / first-call protocol

MCP initialization itself does not provide an interactive question/answer UI. The current Worker accepts `Mcp-Session-Id` and `X-Atax-Client-Id` headers. Prefer a supplied transport session ID. For authenticated OAuth MCP clients that omit both headers (notably stateless Gemini transports), derive a deterministic opaque fallback from the verified JWT subject plus its verified `client_id`/`azp` claim; persist the binding under the existing owner-subject + session-ID key. Never use a process-global active Brain or accept an unauthenticated caller-selected identity. This fallback is scoped to one OAuth principal/client pair, not to an individual chat conversation: clients requiring concurrent independent conversations must supply distinct stable session headers. Keep the verified OAuth JWT `sub` distinct from the canonical ATAX database owner subject: `principal.id` remains the verified OAuth subject used for authentication and pinned-owner checks, while session RPCs use the trusted `MCP_OWNER_SUBJECT` loaded from canonical server settings. The Worker may attach that canonical owner subject only after the OAuth `sub` matches the pinned `MCP_ATAX_OWNER_JWT_SUBJECT` (or after the configured shared-token path authenticates); never accept a client-supplied owner value or broaden the SQL owner guard. Implement a mandatory application-level bootstrap gate:

- `atax_session_brain_options`: list the caller's available Working Brains (id, name, description, status, deadline summary, mounted-Brain count) plus a `create_new` option. This response is compact and does not hydrate the Brain.
- `atax_session_brain_select`: bind one existing Working Brain to the current authenticated MCP session; optionally create a new named Brain as part of the selection flow.
- Until selection succeeds, every non-meta ATAX operation returns a structured `brain_selection_required` response containing the menu/next call. Do not run context hydration, graph queries, work discovery, or mutations first.
- A reconnect/new session must reselect. A continuation request may restore a prior selection only after verifying the same principal and a valid session/continuation token; never infer selection from a global singleton.
- Keep the seven existing module entrypoints. Route the new operations through the existing module registry (likely the visions/work-socket modules) rather than expanding the public MCP tool surface.

## Brain-scoped planning and work

- Add `working_brain_id` to the canonical WorkNode/WorkSocket lineage and all relevant queries, claims, commits, and request continuation.
- Resolve the Brain from the authenticated session first. If a supplied Brain ID conflicts with the session binding, reject with `working_brain_session_mismatch`.
- Creating a new plan should create a new named Temporary Brain, then create the root Vision and its descendants in that Brain's graph scope.
- Existing plan continuation must explicitly select the Brain that owns the Vision flow.
- Do not use one global Working Brain as a shared workspace for unrelated agent sessions. Agents are externally created transient workers; ATAX never spawns or schedules internal agents. Every MCP session must receive its own explicit durable Brain binding and must never inherit another session's selection.

## Deadline model

A Temporary Brain's deadline is derived from the **longest sequential Vision path** in its graph, not the sum of every branch:

`deadline_at = brain_started_at + critical_path_duration`

- Each Vision contributes its estimated duration.
- For a sequential chain A → B → C, sum A + B + C.
- For parallel branches, use the longest weighted path (critical path), not the sum of parallel durations.
- The graph must be acyclic for deadline calculation. Missing/invalid durations are reported as unknown; do not invent estimates.
- Recompute when Vision topology or duration estimates change. Preserve the calculation inputs and computed deadline as inspectable metadata.
- Existing Vision-level deadlines remain authoritative for their own nodes. Brain deadline is an aggregate urgency boundary, not a replacement for node deadlines.

### Deadline and completion lifecycle

- As the Brain deadline approaches, increase priority of its unfinished Vision/Goal/Task WorkSockets so agents finish the work. This is a work-priority signal, not a promotion suggestion.
- When all Vision flows and associated WorkSockets are complete, notify the owning client/user and enter a configurable short completion-retention/grace period.
- After grace, remove the Temporary Brain from active working contexts; retain only the compact 30-day episodic history.
- If the deadline is reached while work remains incomplete, mark the Brain overdue and prioritize its remaining work. **Do not auto-promote it, auto-archive it as persistent knowledge, or discard its pending work.** Continue surfacing the overdue work until it is explicitly completed or otherwise resolved.
- Long-Term Brain promotion is available only through an explicit curation action that extracts reusable abstractions and excludes pending WorkNodes/WorkSockets.

## Context injection contract

Every context-bearing action should return a bounded `_cortex` envelope with:

- `session`: selected Brain ID and session binding revision (no secrets).
- `working_brain`: local, selected-Brain context only.
- `persistent_matches`: semantically ranked persistent memories/rules/Brain excerpts with source IDs, tags, relevance, and match reason.
- `budget`: requested/used/max characters, item counts, omitted counts, and truncation status.
- `provenance`: which source contributed each item.

Never merge the persistent matches into the Working Brain's mount list. The client can see both sources, but their provenance and lifecycles remain distinct. Retrieval must use a bounded batched query/RPC for top-k matches across eligible Persistent Brains; do not issue one database/subrequest round-trip per Brain. Enforce both item-count and serialized-byte ceilings in addition to the character budget, and report omitted counts.

## Proposed source layout

- `shared/working-brain-session-contract.mjs`: pure constants, input normalization, menu/selection validators, budget enforcement, and critical-path deadline calculation.
- `shared/working-brain-session-contract.d.mts`: public types.
- `tools/atax-mcp/working-brain-session-service.mjs`: session bootstrap/binding, selected-Brain resolution, guard errors, and lifecycle orchestration seams (follow-up implementation).
- `tools/atax-mcp/working-brain-session-tools.mjs`: schemas for `atax_session_brain_options`, `atax_session_brain_select`, and explicit curation/promotion operation.
- `tools/atax-mcp/working-brain-session.test.mjs`: isolation, cross-principal/session, required-selection, limits, budget, deadlines, and lifecycle tests.
- Supabase migration: add session binding and Brain lifecycle/deadline metadata only after inspecting the existing canonical Working Brain persistence schema; enforce principal ownership/RLS and indexes. Do not create a parallel Brain table.

## Integration map for the completing agent

1. Inspect current implementations in `visual-tools.mjs`, `visual-store.mjs`, `context-tools.mjs`, `context-service.mjs`, `request-orchestration.mjs`, `agent-work-resolution.mjs`, `worker.mjs`, `shared/atax-module-registry.mjs`, and the existing Working Brain tests.
2. Remove implicit global active-Brain fallback from MCP request resolution. Keep UI's human-facing active Brain state separate from each MCP session's selected Brain.
3. Add the mandatory bootstrap/selection guard at the shared dispatch boundary so no module accidentally bypasses it. Meta operations remain available to present the menu.
4. Bind `atax_request`, `atax_request_commit`, action-context registration/retrieval, WorkSocket discovery/claim/commit, and internal trigger lineage to the selected Brain.
5. Change auto-mount behavior for Temporary Brains: default to no unrelated auto-mounts. Only explicit curated mounts or tightly bounded semantic suggestions may be offered; suggestions require explicit selection before mounting.
6. Implement action-specific semantic retrieval without altering mounts. Reuse existing semantic resonance/ranking and action-aware Cortex machinery; do not build a second retrieval algorithm.
7. Implement lifecycle recomputation and deadline-priority propagation. Reuse existing Vision deadline urgency and WorkSocket priority mechanisms where possible.
8. Add migration/RLS only after inspecting existing tables/functions. Do not weaken RLS or expose service-role operations to clients.
9. Add compatibility tests for existing clients and the seven-module surface. Preserve PR #1939 canonical request lineage and PR #1950 action-aware Cortex behavior.
10. Verify focused tests, full suite, TypeScript, Worker build, and live Supabase migration/read/write/RLS behavior. Keep any pre-existing CI failures clearly separated from regressions.

## Acceptance criteria

- A new MCP session cannot run any context-bearing operation before selecting a Working Brain.
- Two clients under the same principal can select different Brains without cross-contamination.
- A client cannot read, mutate, claim, or commit another session's Brain by supplying an alternate ID.
- New plan creation can create a dedicated Temporary Brain; existing plans stay in their owning Brain.
- Temporary Brain mounts never exceed 8, injected Cortex context never exceeds 12,000 characters, and persistent semantic retrieval uses bounded batched reads rather than N+1 per-Brain subrequests.
- Persistent semantic matches are action-relevant, provenance-attributed, bounded, and do not alter mounts.
- WorkNodes/WorkSockets are scoped to the selected Brain through discovery, claim, commit, and continuation.
- Brain deadline uses the longest sequential Vision path; parallel branches do not get summed.
- Approaching/overdue Brain deadlines prioritize unfinished work; they never recommend promotion as a way to store pending work.
- Completed Temporary Brains notify, pass through a grace period, then leave active context while retaining 30-day compact history.
- Explicit curation can promote reusable abstractions after or during the work lifecycle without carrying pending work into Persistent Brains.
- Existing seven MCP modules and canonical request protocol remain backward-compatible where safe; unsafe implicit-global behavior is replaced with an actionable selection-required response.
