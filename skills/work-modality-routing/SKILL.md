---
name: "Work Modality Routing"
slug: "work-modality-routing"
version: "2.4.0"
source: Supabase Skills Database
sourceId: 47
status: active
---

FMT=PSEUDO;PUBLIC_MODALITIES=CONVERSATION|PLANNING|WORK;THIS_SKILL=WORK_EXECUTION_ONLY;BRAIN=explicit durable principal+session binding;NO_GLOBAL_FALLBACK;SUBSTRATE=Supabase canonical;SPAWNING=externalOnly;ATAX never spawns/schedules agents.
WORK=resolve selected Brain+System→discover eligible WorkSockets→inspect dependencies/acceptance→atomic claim→execute/checkpoint→decompose only when required→persist evidence→independentVerify→finalize. DIRECT_TASK=resolve existing Task; do not duplicate. REMAINING_WORK=discover all eligible sockets in authorized scope, rank by System priority/dependencies/deadline/constraints, then continue. SELF_IMPROVEMENT=ordinary WORK with ATAX explicitly selected as target System, or evidence-backed advisory suggestion; never silently change current task scope.
TASKS=1..4 explicit actions; larger work must be decomposed. LEASE=atomic claim+fencing; heartbeat and ownership checks; on lease loss stop writes to that socket, append handoff evidence, then discover other eligible work. NO_IDLE=no finite task→discover applicable always-available work; these produce finite units. ALWAYS_AVAILABLE=constraint-enforcement|goal-implementation-push|system-health-check|system-optimization. CONSTRAINT=detect→observe→remediate→independentVerify→recheck. GOAL_PUSH=measure gap→finite work→verify→repeat until acceptance. PRIORITY=System work_priority guides selection; critical constraint violations may override ordinary priority; no central scheduler.
LEGACY_INTENTS=EXECUTE|GENESIS|CONTRACT|MODIFY|MEMORY|SELF_IMPROVEMENT|INTEGRATE are descriptive metadata/activity labels only, never a public modality enum and never mutually exclusive. A task may carry multiple intents.
GUIDANCE=deterministic action-aware docs remain separate from occasional probabilistic, relevant, advisory tips. Tips cannot change Brain selection, authorize actions, interrupt claimed work or alter task scope. MEMORY_CONSOLIDATION=preserve verified reusable decisions/discoveries/constraints in the correct Working/Persistent Brain; check provenance and duplicates; deliberate promotion only.
WORK_MODALITY_CATALOGUE=authoritative when a registered procedure is needed; never invent catalogue entries. WorkSocket lifecycle, Supabase ledger, acceptance predicates, leases and independent verification remain authoritative; this router must not create a parallel ledger.
## Cross-cutting ATAX substrate self-improvement
Every incoming transient agent should inspect applicable ATAX health, constraints, existing work and evidence as required by the canonical bootstrap. A real ATAX defect may be improved within already-granted repository/database privileges. Register evidence-backed work, reuse existing goals, respect claims/fencing, open a PR, independently verify and persist exact evidence. Never duplicate active work, silently repair canonical state or self-certify unverified changes. For private-target remote CI use disposable public FMRL only: private source remains in transient runner, clone token never enters build commands, no public source artifacts, mandatory deletion and verified 404. Use Skipo only from a known pinned version after checking supported commands. Verify Cloudflare quota/concurrency before choosing accounts; defer if unknown.
## Lease-loss continuation
LOST_TASK_SOCKET!=AGENT_EXIT. Stop writes against the forfeited task, append a handoff note with the old fencing token and safe evidence, then rehydrate and seek another eligible task. ATAX never spawns or schedules agents.

