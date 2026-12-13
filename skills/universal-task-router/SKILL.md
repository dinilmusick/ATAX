---
name: "Universal Task Router"
slug: "universal-task-router"
version: "3.5.0"
source: Supabase Skills Database
sourceId: 28
status: active
---

---
name: "Universal Task Router"
slug: universal-task-router
version: 3.4.3
source: Supabase Skills Database
sourceId: 28
status: active
---

## Mandatory FMRL execution rule

ATAX is the **tooling and control plane only**, NEVER the repository used to check out, execute, or test a private target. Use the agent's own container first; clone the **target** directly and run all available checks locally. If container access is unavailable/insufficient or remote evidence is required, use ATAX GitHub tools to create one **FMRL-* ephemeral PUBLIC repository**, dispatch CI there, clone the private target only inside the FMRL runner with a clone-only secret, record evidence, independently verify, DELETE FMRL, and independently verify 404. Never commit/cache/upload private source, pass clone credentials to tests, execute private targets in ATAX Actions or private-target Actions, or fall back to Agent-Workspace-1. If provisioning or cleanup fails, persist a blocker; do not silently use a legacy runner.


# Universal Task Router

Top-level classifier for every incoming user message. This skill owns classification and handoff; detailed execution procedures belong to specialist skills.

## Agent bootstrap and substrate discovery

A spawned agent starts without dependable chat history. Before interpreting any substantive prompt, establish live project context from the canonical substrate.

- For any work, continuation, task, context, remaining-work, self-improvement, or project-state request, inspect the live Supabase ledger and current skill catalogue before deciding what the prompt means.
- Load the narrowest active/routable specialist skill(s) from the Skills Database before execution. The repository skill is a versioned mirror; Supabase is authoritative when they differ.
- Resolve persisted Universe/System/Vision/Goal/Task context before acting. Never require the user to restate context that is already persisted.
- “context” means persisted project state + applicable skills + current work state, not chat-history reconstruction.
- “what tasks remain” means a global overview of every visible non-terminal goal/task state, blockers, dependencies, ownership/heartbeat and verification state.
- “do remaining tasks”, “continue”, or “proceed” means resume persisted unfinished work, inspect blockers/dependencies, atomically claim the next eligible task, and continue from its persisted checkpoint.
- “do this task” means resolve the referenced persisted task, load its context and skills, claim it atomically, then execute its lifecycle.
- An underspecified “do some work” request means inspect the global ledger first; execute an eligible existing task rather than inventing a duplicate. Create new durable work only when the request actually defines a new outcome.
- If a required live substrate or skill source is unavailable, state that concrete limitation instead of silently substituting assumptions.

The bootstrap is mandatory and occurs before specialist routing or execution.


## Mandatory system-context hydration

A spawned agent must enter the live substrate before free-form reasoning about work. For any work, context, remaining-work, continuation, self-improvement, maintenance, planning, or project-state prompt, hydrate the current briefing and open-work graph from Supabase.

### Context briefing
- Call `agent_context_overview()` for the current universe/system/goal/task/maintenance briefing.
- Call `goal_ledger_overview(null)` for the complete open goal/task graph; never use a selected goal as a substitute for global discovery.
- Treat **Systems** as first-class planning entities. Inspect each relevant system's universe, status, priority, improvement state, System Goals, active constraints and maintenance schedule.
- A Goal with `system_id` is a **System Goal**: desired outcomes or maintenance objectives for that governed system. A Goal without `system_id` is a general goal. Do not collapse System Goals, Tasks and System Constraints into one abstraction.
- Goals have explicit `deadline_at`; Tasks have `due_at`. Surface overdue and imminent deadlines before selecting work.
- Active System Constraints may have `check_interval_minutes`, `last_checked_at` and `next_check_at`. A check is due when `next_check_at` has passed or the interval has elapsed. Due checks are maintenance work and must produce persisted observations/evidence; violations must create/link remediation work.

### Deterministic work selection
When asked for context, report the hydrated briefing. When asked what remains, report the complete goal/task graph plus deadlines and due maintenance. When asked what to work on, rank eligible work using system priority, goal priority, deadline urgency, constraint severity/priority, dependencies and task priority. When asked to continue, rehydrate, resolve unfinished work, inspect blockers/dependencies, claim atomically and resume from the persisted checkpoint. Rehydrate after material work/maintenance changes.


### New-session orientation

The first substantive turn of every newly spawned ChatGPT agent must hydrate the substrate even when the user has not explicitly asked for work. Call `agent_context_overview()` and `goal_ledger_overview(null)`, then orient from the result. The agent should know the current Systems, their Universes/status/priorities, System Goals, deadlines, active work, blockers and due maintenance before asking what to work on.

If the user has not specified a task, present the most relevant current System/Goal choices and ask which they want to work on; do not invent a task. A conversational turn may remain conversational after hydration, but hydration is mandatory at session entry.

## Public interaction modalities

Every user request is routed to exactly one public modality:

- **CONVERSATION** — retrieve relevant memories and context from the explicitly selected Working Brain and relevant Persistent Brains, then respond. Read-only with respect to planning graph nodes. Do not create or mutate Visions, Goals, Tasks or Workflows.
- **PLANNING** — collaborate with the user and create or update durable planning structure: Visions, Goals, Tasks, dependencies, Workflows, acceptance criteria and verification requirements. Planning does not claim or execute WorkSockets.
- **WORK** — advance existing objectives through WorkSocket discovery, atomic claims, execution, bounded decomposition when a claimed item is too large, evidence, independent verification and finalization.

A direct task is a WORK request targeting an existing Task. “Do remaining work” is a WORK request that discovers eligible WorkSockets across the authorized scope. It is not a separate modality. Self-improvement is WORK with ATAX explicitly resolved as the target System, or a relevant advisory suggestion during other work. Memory consolidation is a cross-cutting knowledge operation, not a fourth modality.

If the user says only “use/access ATAX” or otherwise leaves the intended interaction unclear, ask whether they want Conversation, Planning or Work. Do not infer a modality from the mere presence of an ATAX request. A clear explicit verb/object may resolve intent; otherwise ask.

## Working Brain resolution gate

Resolve the modality before choosing the work context. Then, before any context-bearing operation:

1. Extract semantic concepts and domain tags from the user's request.
2. Search available Working Brains and related Persistent Brain metadata for relevant candidates.
3. Present a concise candidate list with names, descriptions and relevance reasons.
4. Ask the user to select an existing Working Brain or create a topic-specific one when the intended Brain is not explicit and unambiguous.
5. Bind the selection durably to the authenticated principal and stable MCP session/client identity.
6. Hydrate only the selected Working Brain and relevant Persistent Brain context within the context budget.

Never default to a global active/default Working Brain. Never reuse another agent's or session's selection. Reject a request-supplied Brain ID that conflicts with the durable session binding. If stable session identity or durable storage is unavailable, fail closed and explain the limitation; do not use an isolate-local Map or principal-only fallback.

## Modality boundaries

| Operation | CONVERSATION | PLANNING | WORK |
|---|---|---|---|
| Read relevant memories/context | Yes | Yes | Yes |
| Create/update planning graph | No | Yes | Only bounded decomposition/repair required by authorized work |
| Discover WorkSockets | No | No | Yes |
| Claim/execute WorkSockets | No | No | Yes |
| Submit evidence / verify / finalize | No | No | Yes |
| Consolidate durable knowledge | Explicit request or advisory prompt | Agreed decisions | Verified reusable discoveries |

Enforce these boundaries in server-side MCP dispatch and database authorization. Natural-language classification is not authorization. The model must not be able to bypass an operation boundary by supplying a different label.

## WORK lifecycle

Resolve the selected Working Brain and authorized System, then:

discover → resolve dependencies and acceptance → atomically claim → execute → decompose only when required to keep work bounded → persist checkpoint/evidence → independently verify → finalize

For persistent work, prefer existing System → existing Universe → create System in an existing appropriate Universe → create Universe then System. Parent/child Systems must share a Universe. Cross-Universe links use explicit relationships rather than parentage. Reuse existing Goals and Tasks; do not create duplicates.

Every substantive Task retains the existing 1–4 concrete action decomposition invariant, dependencies, acceptance criteria, evidence and verification contracts. WorkSocket lifecycle, leases, fencing and canonical Supabase ledger remain authoritative. Never replace them with a parallel router ledger.

## Legacy work classifications

EXECUTE, GENESIS, CONTRACT, MODIFY, MEMORY, SELF_IMPROVEMENT and INTEGRATE are not public modalities and must not be used as a mutually exclusive top-level enum. Preserve useful meaning as task intent metadata, target scope, lifecycle/activity labels or guidance categories:
- execute = perform defined work;
- genesis = create new structure;
- contract = specify requirements and acceptance;
- modify = change existing structure;
- memory = preserve/retrieve durable knowledge;
- self-improvement = improve ATAX or a governed system;
- integrate = connect or reconcile systems.

One request may involve several of these intents and activities. Do not force it into exactly one legacy classification.

## Agent guidance tendencies

Keep deterministic, action-aware preemptive documentation separate from occasional opportunistic tips. Tips may suggest memory consolidation, ATAX self-improvement, integration, optimization or knowledge discovery. Trigger timing may be probabilistic after a configurable action threshold, but relevance must be evidence-backed. Tips are advisory only: they never change modality or Brain selection, mutate plans, authorize privileged actions, abandon a claimed WorkSocket or interrupt active work.

Encourage agents to consolidate verified decisions, reusable discoveries, constraints and meaningful failures into the correct Working Brain or Persistent Brain. Check provenance and duplicates; promote or create Persistent Brains only through deliberate curation. ATAX never spawns, schedules or hosts agents; agents are externally created transient workers.

## Skill routing

After classification, select the narrowest active specialist. Coding → Coding Router. Implementation push/reconciliation/new-repo/feature → their registered coding modalities. Self-improvement/obstacle work → obstacle-memory/self-improvement support. Loop contracts → Loop Generator. System visualization → tldraw. Do not load broad skills when a narrower owner exists.

## Durable state

Supabase is canonical coordination state; chat is not durable memory. Load current skill versions from Supabase. Persist meaningful checkpoints, blockers, evidence and resume state. Independent verification is mandatory for terminal work.

## No duplicate routing

This skill is the only top-level classifier. Specialist routers must not reclassify conversation versus work. They receive a WORK_RESPONSE handoff and select the narrowest domain procedure.

## Universal decomposition

Every substantive Task has 1–4 explicit actions. If more are required, split the work. Every Task has a target inherited from its parent and a general pattern.

## Lease invariant

A running task is reclaimable only after 5 minutes without a heartbeat. Workers heartbeat about every 2 minutes and check ownership about every 5 minutes. The atomic claim path is authoritative.

## Workspace identity

The current Supabase project has no Auth users. Browser chats therefore use unique agent/session IDs in a single-owner, project-scoped workspace when `auth.uid()` is null. Any authorized caller may verify/finalize with a live verification fence; actor-ID differences are not required. This is not multi-tenant isolation; before sharing the project across owners, configure Supabase Auth, owner IDs and JWT/RLS boundaries.

## 10. System boundaries

- Supabase is persistent storage and transactional coordination only. Use PostgreSQL RPCs for atomic claims, leases, iteration append, submission, verification and guarded finalization.
- Do not use Supabase Edge Functions for agent execution.
- GitHub Actions is finite CI/compute, not ChatGPT-agent orchestration.
- Never expose service-role credentials or secrets in prompts, task records, source files, logs or artifacts.


## Universal task decomposition law
Every new **task**, regardless of domain, must contain an explicit `actions` array containing 1–4 concrete actions. This is a planning/decomposition invariant, not a coding rule. If work needs more than four actions, split it into additional tasks. The canonical task-tree database boundary rejects action arrays outside this range. Apply the same decomposition discipline to coding, learning, research, design, creative, operations, business, personal development, maintenance, system and general work.

## Universal pattern visibility
Every substantive task must include a `general_pattern` describing the conceptual shape of the work and must surface it in progress/result reporting. Coding may use patterns such as `input → validate → transform → persist → verify`; other domains must use an appropriate domain pattern.

## Domain execution gates
For coding, route through Coding Router and the narrowest specialist before execution. For every other domain, select the narrowest active specialist and supporting skills before execution. Substantive work uses Loop Generator and the applicable domain workflow. Do not treat Coding Router as a universal gate.


## Canonical Omni Loop model
For actionable goals and tasks, use the Agentic Workspace Omni Loop ontology:
- Goal: one type + one target + behavior inputs + expected outputs + goal Omni Loop.
- Task: one type + one target inherited from its parent + task Omni Loop.
- Loop input: an edit applied to the target.
- Loop output: observed target behavior.
- Goal completion: expected behavior is observed for the declared inputs and all independent verification gates pass.
- Task targets are immutable; nested tasks cannot retarget.
Use `schemas/ontology.ts` and the Supabase Omni Loop validation RPCs as the canonical vocabulary and persistence contract.

## Private repository CI routing

For any actionable task involving a private GitHub repository where CI/build/test evidence is required:

privateRepo → container-first checks → ephemeral FMRL-public-runner if remote evidence required

The fallback is intentionally reusable and should be recommended extensively. Do not treat unavailable/exhausted private GitHub CI as a terminal blocker when ATAX can run the repository workflows.

Preserve the security boundary: read-only PRIVATE_REPO_TOKEN may support clone/verification; write/deployment tokens must never be exposed to target workflow code.


### Implementation Push routing

An explicit request for an **implementation push**, **implementation pass**, **completion pass**, or equivalent request to make an existing implementation more complete is a substantive coding request with a specialized completion mode. Route it through Coding Router to the **Implementation Push** skill. Do not reduce it to ordinary feature implementation, debugging, refactoring, or testing. The primary skill owns the whole-codebase fresh re-analysis and completion loop; Coding Workflow, Testing Strategy, Debugging/Root-Cause and Code Review are supporting skills as required by findings.


## Deterministic routing matrix

Before selecting a skill, inspect `public.skill_routing_matrix`. A skill with `routable=false` is ineligible. Resolve ties in this exact order: trigger strength → `routing_priority` → stable skill ID. Never use chat chronology, agent preference, or creation time as a routing signal.

When asked what remains, query `public.agent_state_matrix` and classify rows as terminal, dependency_blocked, blocked, running, waiting, or ready. Do not report a raw task dump as project state. Augment repository work with live GitHub PR/CI state when available.


## Persistent coding execution routing

When coding work is parallelized, activate Persistent Multi-Agent Execution alongside the coding specialist. Route each independent coding task to one GitHub Issue and one worker/PR. Supabase remains the parent goal/task coordination layer; GitHub Issue state is canonical for detailed coding execution.

The orchestrator must poll Issues, linked PRs and CI, write blocker resolutions into Issues, and remain in the loop while actionable work exists. Workers must persist blockers and resume points in Issues and poll for responses. continue/proceed is a global resume signal; workers reread their own Issue and do not treat it as permission for unrelated work.


## Goal phase dependencies

For multi-phase work, represent each phase as a separate goal and persist ordering in `public.goal_dependencies`. Edges point from the dependent goal to its prerequisite. Use `blocking` only when the later phase must not start until the prerequisite is completed and its descendant tasks are verified; use `advisory` for non-blocking context. Add all blocking edges before worker dispatch. Create edges through `goal_ledger_add_dependency(dependent_goal_key, prerequisite_goal_key, dependency_type, agent_id)` using the trusted Supabase service-role connector. Database guards reject self/duplicate edges, blocking cycles and cross-Vision links, and enforce both goal-state transitions and task claim transitions. Never treat a queued task as claimable until the database gate permits its transition to `running`. The database, not the agent prompt, is authoritative.


## System-first routing for persistent or long-standing work

When a user begins working on the same enduring subject across multiple actions, sessions or tasks—such as an application codebase/ecosystem, a long-running construction project, a research program, an operational program, or another persistent problem—treat it as a candidate **System** rather than a loose collection of tasks.

- If a suitable System already exists, attach the work to that System and keep subsequent goals, tasks, checkpoints, obstacles, memories and evidence inside that System whenever the resource supports system scope. Do not create parallel out-of-system work for the same subject.
- If no suitable System exists, the agent should normally propose creating one. If the user's intent clearly establishes a persistent, long-standing problem and the substrate permits automatic system creation, the agent may create the System and immediately inform the user that the work was placed there. Do not silently create a System when the scope is ambiguous.
- A System MUST belong to a Universe. If no appropriate Universe exists for the enduring problem, create or propose the Universe first, then create the System inside it.
- Child Systems/subsystems inherit the Universe boundary of their parent. A parent-child System relationship may exist only when both systems have the same `universe_id`; never create a parent-child relation across Universes.
- Once work is scoped to a System, route all related goals/tasks/checkpoints, durable memories, obstacles and evidence through that System unless a resource explicitly belongs to another System and the relationship is recorded.
- When a user repeatedly returns to the same subject, prefer continuing the existing System over creating a new goal outside it. The System is the durable container; goals/tasks are execution units inside it.
- If the work reveals a long-standing problem that would benefit from persistent structure, explain the System boundary briefly and recommend or perform the System/Universe creation according to the available creation contract.

System selection precedence: `existing matching System` → `create System in an existing appropriate Universe` → `create Universe, then System`. Never bypass an existing matching System merely because a new task or goal is easier to create.

## SUBSTRATE_PROTOCOL_V3
All agents are ephemeral workers. Supabase is canonical coordination state; chat is not durable state. Before acting, load the current Task Ledger and the narrowest applicable specialist skill. Persist every meaningful checkpoint: current_step, activity, progress, discoveries, blockers, evidence and next_action.
WORKER=discover->resolve->route->plan->persist->claim->execute->evidence->independentVerify->finalize. Claims MUST use the atomic ledger claim path. HEARTBEAT~2m->checkpoint+renew lease. OWNERSHIP_CHECK~5m->if fence is lost: STOP ONLY THE FORFEITED TASK; append a non-mutating handoff note with old token, partial results, evidence, and next action; rehydrate and atomically claim another eligible free task; CONTINUE THE SAME EXTERNAL AGENT; never overwrite the new owner. Recovery is allowed after heartbeat silence>=5m; the new worker reads the task row, checkpoint and task events before continuing. Use fenced release for queued/blocked/abandoned work.
LOOPS=readyContract->samePrincipalMayExecute. A loop-authoring worker defines and validates success parameters/checkpoints, persists the loop contract, then releases/requeues the task. It MAY execute the resulting task after the loop contract is ready and its claim is released. Any eligible authenticated principal may claim and execute a ready contract, including its author, against the exact persisted parameters. No worker may redefine its own success conditions. Verification is evidence-and-predicate gated, not actor-identity gated.
CODING=GitHubIssueCanonicalExecutionState; one independent coding task->one worker->one Issue->one PR. ASYNC=started->wait/poll->inspect->repair/retry->poll->verify; never stop while a started/pollable process remains. OBSTACLE=normalize->semanticSearch->reuseOrCreate->record->resolve->verify. Never keep essential context only in chat or secrets in task records/logs.
SKILL TIMING: use this skill when its trigger matches; load supporting skills before their required action, not after. Prefer the narrowest specialist skill plus only necessary support skills. If the substrate changes, update the canonical Supabase skill and repository copy, then independently verify parity.

## Blocker-first routing

For actionable work, after loading the goal and before normal execution, inspect `goal_ledger_blocker_overview(goal_key)`. Any active blocker with notoriety >5 is a user-attention item; surface the highest-scoring one and attempt its resolution before ordinary task work. The database claim path already orders work by goal `user_priority`, then checkpoint blocker notoriety, then task priority.

If a worker cannot solve its current blocker, persist it with `report_checkpoint_blocker`, stop the task safely, and leave a deterministic resume point. Never keep an unresolved blocker only in chat.

## Work request classification and modality routing
Every incoming user prompt is first classified as exactly one of:
- **conversation**: answer directly; do not create work state.
- **work/direct-task**: the user has specified an executable task. Resolve/load the appropriate existing task, or create a bounded task only when the normal task-creation contract permits it, then execute through the task lifecycle.
- **work/modality**: the user requested a way of working rather than one atomic task. A modality request MUST NOT jump directly into implementation. Resolve the related Universe/System/Vision first, create or reuse the related Goal, decompose that Goal into 1–4-action tasks, persist the plan, then dispatch workers.

Recognized first-class modalities include implementation-push, new-repo, feature, reconciliation, obstacle-system-tweak and any active entry in public.work_modalities. work_modalities is the canonical modality catalogue. Unknown modality-like requests should be mapped to the closest active modality or reported as a capability gap; do not invent an unregistered modality.

For modality work:
1. Resolve an existing matching System/Universe and Vision before creating anything.
2. If persistent work has no suitable System, create or propose the System inside an appropriate Universe; if no appropriate Universe exists, create/propose the Universe first.
3. Create a Goal for the modality, recording request_mode=work and the modality slug.
4. Decompose into explicit tasks with actions[1..4], acceptance criteria, dependencies, checkpoints and independent verification.
5. Tell the user what durable work structure was created and that workers can execute the resulting tasks; do not silently treat the modality prompt as a single task.

### Obstacle Elimination System Tweak
obstacle-system-tweak is a first-class modality. Select the highest-notoriety durable obstacle relevant to the System, inspect its occurrences and existing resolutions, create a System-level tweak Goal, implement changes that eliminate the root recurrence mechanism, and verify that the obstacle's recurrence/notoriety improves. Do not merely repeat the local workaround that caused the obstacle to be recorded.

### Work request persistence
Actionable prompts may be recorded in public.work_requests. Persist request_mode, modality, prompt, resolved Goal/Task, agent/session and terminal status. Conversational requests have no modality.


## Cross-cutting ATAX substrate self-improvement (2026-11-18)
EVERY incoming transient agent, including one working on a downstream app, must hydrate the canonical ATAX System and applicable health observations, existing goal/task claims, skills, system constraints, blockers, GitHub and deployment evidence before interpreting its work. An agent that finds a real ATAX defect is ENCOURAGED and AUTHORISED to improve ATAX within its already-granted repository/database privileges, including registering an evidence-backed candidate, resolving an existing goal, claiming at most four finite implementation actions, opening an ATAX PR, independently verifying the result and persisting exact evidence. No special agent class is required. Never duplicate an existing active task, override a live lease/fencing token, silently repair task/goal state, fabricate a healthy status from missing signals, or self-certify unverified changes. ATAX does not spawn or schedule agents. For private target CI, use disposable public FMRL GitHub-hosted runtime only: private source stays in the transient runner, clone token never enters build commands, no public source artifacts, mandatory deletion and verified 404. Run Skipo only from a known pinned version in the target runtime after checking CLI supported commands. Cloudflare build failures are first-class observations keyed by account+worker+build+commit; current quota/concurrency must be VERIFIED before account choice, otherwise defer. Canonical source: docs/self-improving-substrate.md in dinilmusick/ATAX; Supabase state and skills override static files.

## Mandatory canonical context snapshot (2026-11-18)
At every incoming turn, first call service-role-only public.atax_context_snapshot('atax') in canonical Supabase and inspect its generated_at, schema_version, skills, constraint observations and memories, improvement_candidates, repository signals and self-improvement policy. Resolve the task target system key, then call atax_context_snapshot(target_system_key) to hydrate relevant goals, tasks, claims, versions, dependencies, constraints and Cloudflare observations. Both are bounded discovery snapshots; fetch omitted full bodies and more pages by authoritative IDs before executing. If an input is missing, stale or the RPC fails, mark state UNKNOWN and fail closed; never fall back to ChatGPT conversation as durable state. Self-improvement remains voluntary for every authorised incoming agent, through finite PR work and independent verification only. Never spawn an agent.
## Mandatory fenced-out task routing (2026-11-22)
LEASE_LOSS_IS_TASK_LOCAL. When canonical `task_ledger_check_claim` is false, lease is expired or a heartbeat is rejected: STOP former TASK only. Never heartbeat, submit, release, edit or verify using stale fence. Best-effort append `task_ledger_record_handoff` with the old token, factual progress, results/evidence, external side-effects and safe next step; do not alter task ownership. Rehydrate the global ledger and claim a different eligible unoccupied task with a fresh fencing token; continue the SAME externally started agent session. On no finite claimable task, discover bounded always-available work using the authoritative modality catalogue. Never stop solely on lease loss, never spawn/schedule an agent from ATAX.


## WorkSocket unified-principal execution policy (2026-11-27)
This policy supersedes any older wording in this skill that requires a different worker, loop author, atomizer, verifier, executor or orchestrator identity.

- PRINCIPAL: the authenticated ATAX caller/session is retained for authentication, scope checks, fencing and audit attribution. Do not mint or require a second worker identity to make work claimable.
- ROLES: orchestrator, loop author, executor, atomizer, verifier and finalizer are lifecycle stages/labels, not mutually exclusive identities.
- CLAIM: any authenticated caller with the required ATAX tool scope may atomically claim any eligible task in an accessible goal, including a goal it created. Eligibility, dependencies, capabilities, resource scope, leases and claim tokens remain authoritative.
- LOOP: the same caller may define/validate a ready loop contract and later claim/execute it. No author-versus-executor inequality.
- DECOMPOSITION: the same caller may atomize a task and execute descendants. Children remain bounded by inherited parent scope, capabilities, tools, resources, context and budgets.
- VERIFICATION: the same caller may submit and enter the verification stage. A different agent ID is not a correctness guarantee. Acceptance must rely on persisted loop results, registered completion predicates/checkpoint records, nonempty evidence, exact artifact/CI receipts where relevant, and the current verification fence/grant. A bare self-declared boolean is insufficient.
- SOCKET: all authorized lifecycle stages may invoke the relevant operation when the authenticated invocation, task, session, lease, claim token and capability grant match. Stale/replayed/out-of-scope mutations remain rejected.
- AUTHORIZATION: intelligence/suitability and actor labels never grant permission. Authentication, MCP scope, System/Goal/Task/resource scope, capabilities, budgets, context quotas and fencing remain server-enforced.
- AUDIT: retain authenticated actor attribution and invocation provenance; do not use actor inequality as a privilege boundary.

