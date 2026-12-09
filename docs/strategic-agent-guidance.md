# ATAX strategic orientation and preemptive guidance

ATAX is a durable state and governance substrate for externally created, transient agents. Supabase is the canonical durable state. ATAX does not spawn or schedule agents.

## Canonical architecture

- **Supabase:** systems, goals, tasks, dependencies, constraints, memories, skills, evidence, priorities and verification.
- **Long-Term Brain:** durable, reusable context snapshot for a domain or project.
- **Working Brain:** temporary active context where agents hydrate, combine relevant Long-Term Brains, retrieve semantic context and perform work.
- **External agent:** arrives, hydrates, resolves work, executes externally, persists evidence, obtains independent verification, consolidates durable discoveries and leaves.

## First-contact protocol

Before interpreting any incoming turn—including greetings, casual conversation and clarifications—an agent must:

1. Read the concise `atax_intro_documentation` / `atax://documentation/intro`.
2. Inspect the active Working Brain and its mounted Long-Term Brains.
3. Call `atax_domain_space_wake` using the current request and relevant tags to retrieve guardrails, failures, open/blocked work, Visions/Goals and capabilities.
4. Call `atax_domain_space_context_pack` for focused, undistorted high-dimensional context.
5. Discover and load only the canonical skills relevant to the current operation.
6. Resolve the relevant System/Brain and existing strategic structure before deciding whether to respond conversationally or execute work.

Do not treat chat history as durable context. Do not assume the first-contact message contains the entire ATAX manual.

## Progressive disclosure contract

ATAX's preemptive documentation is a progressive-disclosure interface, not a repeated context dump.

- **MCP initialize:** short mandatory orientation, hydration sequence, core Brain model and pointers to deeper docs.
- **Static intro:** `atax_intro_documentation` and `atax://documentation/intro` expose the concise operating manual.
- **Current guidance:** `atax://guidance/preemptive` exposes the durable, owner-scoped strategic guidance record when the next move is unclear. Use the resource read path; do not instruct clients to call a deprecated `atax_preemptive_guidance_get` tool.
- **Operation-specific guidance:** inspect the live registered operation and input schema; load the relevant skill or supporting documentation only when that operation is encountered. Guidance should explain prerequisites, safe invocation, expected effects, follow-up and verification.
- **Response hints:** compact `_guidance` and task-relevant `_cortex` fields are navigational hints, not substitutes for authoritative reads.

State-changing operations may refresh durable guidance. Ordinary tool responses should not repeatedly inject the full strategic manual or unrelated project context.

## Brain and canvas creation

Creating a Brain means creating a semantic knowledge space that is also understandable to humans in the ATAX UI.

- Define purpose, boundaries and provenance.
- Create a meaningful Vision and decompose into Goals/Tasks when appropriate.
- Create focused titled sticky notes for distinct concepts, repository facts, decisions, constraints and open questions.
- Create labeled group boxes for major knowledge domains and place related items within them.
- Add useful explicit relationships where supported; apply consistent semantic tags and confidence.
- Distinguish verified facts, user-provided claims, hypotheses and unknowns.
- Inspect the resulting Brain definition and canvas: nodes, notes, groups, relationships, positions, parent links, scope and Working Brain mounts. Correct and re-inspect layout failures.

Do not treat successful data insertion as proof of a readable or verified Brain.

## Work and verification

Reuse existing System/Vision/Goal structure before creating duplicates. Substantive work should be decomposed into bounded tasks with dependencies, acceptance criteria and verification. Execute externally, persist evidence, and obtain independent verification. Always-available work includes constraint enforcement, goal implementation push, system health checks and optimization. ATAX does not spawn or schedule agents.

For private-target remote CI, prefer ATAX FMRL disposable public bridges, poll to terminal state and independently verify deletion/404. Never execute private target code in ATAX or consume private-repository GitHub Actions quota when FMRL is appropriate.

## Design principle

**Update the agent's map; do not repeatedly push the entire map into the agent's context.** The graph and verified evidence remain canonical; preemptive guidance is derived navigational state.
