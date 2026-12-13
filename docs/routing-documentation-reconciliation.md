# Routing Documentation Reconciliation

## Canonical target

- Public interaction modalities: Conversation, Planning, Work.
- Supabase is canonical durable state and skill authority.
- Repository skill files are versioned mirrors.
- WorkSocket lifecycle remains the execution authority.
- Working Brain selection is explicit and session-scoped.
- ATAX never spawns or schedules agents.

## Known conflicting sources found

| Source | Conflict | Required disposition |
|---|---|---|
| skills/work-modality-routing/SKILL.md | Declares WORK_RESPONSE plus seven legacy work types. | Update canonical Supabase skill and repository mirror; migrate useful concepts to metadata, activities or guidance. |
| skills/universal-task-router/SKILL.md | Separates conversation, direct-task and structured work-modality routes. | Reconcile with Conversation/Planning/Work; direct tasks are Work requests with a resolved target. |
| skills/agent-systems-engineering/SKILL.md | Uses conversation/work and a work-modality request that creates/plans work. | Align with the three-modality contract and side-effect boundaries. |
| skills/task-ledger/SKILL.md | Uses conversational/work request modes and registered work modalities. | Preserve ledger task metadata while removing contradictory public routing terminology. |
| docs/MULTI_BRAIN_SESSION_ARCHITECTURE.md and related runtime prose | Contains older internal-agent handoff/delegation language. | Preserve Brain isolation; remove claims that ATAX creates/schedules internal agents. |
| tools/atax-mcp/preemptive-guidance.mjs and worker.mjs | Existing initialization text describes assisted/internal ATAX background agents. | Align runtime instructions and intro documentation with external-only transient agents. |
| docs/chat-agent-workflow.md | Already declares itself non-authoritative and delegates detailed procedure to the Supabase skill. | Retain as a short pointer; do not create a competing procedure. |

## Safe migration order

1. Update canonical Supabase skills and authoritative modality catalogue; record versions.
2. Update repository mirrors from the published canonical skill content.
3. Update root agent orientation and runtime preemptive instructions.
4. Update specialist docs and tests; mark superseded documents or remove them only after reference search.
5. Search the full repository for old enum names, direct-task/work-modality wording, internal-agent spawning/handoff instructions and global Working Brain fallbacks.
6. Migrate API consumers and persisted values compatibly; never drop stored data without a migration and rollback plan.
7. Verify repository, Supabase skill content, MCP schemas and frontend behavior agree.

Do not update only the repository mirror while leaving Supabase canonical skill content unchanged. Do not delete a document until incoming references and unique constraints have been migrated.
