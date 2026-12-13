# ATAX Agent Interaction Contract

Status: proposed canonical contract; implementation foundation in this PR.

## Three public modalities

1. **Conversation** — retrieve relevant memories/context and respond. Read-only with respect to the planning graph: no Vision, Goal, Task or Workflow creation/mutation.
2. **Planning** — collaborate with the user and persist intended outcomes as Visions, Goals, Tasks, dependencies, Workflows, acceptance criteria and verification requirements. Planning does not claim or execute WorkSockets.
3. **Work** — advance existing objectives through canonical WorkSocket discovery, atomic claim, bounded execution/decomposition, evidence submission, independent verification and finalization.

These are the only public interaction modalities. Legacy labels EXECUTE, GENESIS, CONTRACT, MODIFY, MEMORY, SELF_IMPROVEMENT and INTEGRATE are not public modalities. Preserve useful semantics as task metadata, operation types, target scope or guidance categories instead of maintaining a competing enum.

## Entry and resolution order

1. Perform mandatory canonical Supabase and skill hydration required by the stable agent entry contract.
2. Resolve intent. If the request is ambiguous, ask what the user wants to accomplish; never silently default to a modality or global active Brain.
3. Search semantically relevant Working Brains using prompt meaning/domain tags and associated Persistent Brain metadata. Present candidates and reasons.
4. Ask the user to select an existing Working Brain or create a topic-specific one. Bind selection to authenticated principal and MCP session.
5. Hydrate bounded context for that selected Brain plus relevant persistent matches with provenance.
6. Enforce the modality policy at the shared MCP dispatch boundary.

A user can move between modalities while retaining the session's explicit Brain binding. Re-evaluate intent for each request.

## Side-effect boundaries

| Operation | Conversation | Planning | Work |
|---|---:|---:|---:|
| Read memories/context | Yes | Yes | Yes |
| Create/update Visions and Goals | No | Yes | Only bounded repair/decomposition required by authorized work |
| Create/update Tasks and Workflows | No | Yes | Only bounded decomposition required by authorized work |
| Discover WorkSockets | No | No | Yes |
| Claim/execute WorkSockets | No | No | Yes |
| Submit evidence and verify | No | No | Yes |
| Save memory | Explicit request or advisory consolidation | Agreed planning decisions | Verified durable knowledge |

Model classification is not authorization. Enforce mutation and execution boundaries in server-side dispatch and canonical database operations.

## Cross-cutting tendencies

Self-improvement and memory consolidation are suggestions, not additional modalities. They must not silently change scope, abandon a claimed WorkSocket or authorize privileged actions. Self-improvement is ordinary Work with ATAX as the explicit target System.

ATAX does not spawn, schedule or host resident agents. All agents are externally created transient agents.

## Working Brain isolation

The Working Brain selection gate is mandatory for context-bearing operations. Binding must be durable and scoped to authenticated principal plus validated MCP session/client identity. A process-local Map is not production persistence. Missing binding returns structured options and a selection-required result; conflicting caller-supplied Brain IDs are rejected.

## Existing infrastructure

Keep the existing atax_request envelope, WorkSocket lifecycle, Supabase ledger, capability catalogue, semantic retrieval and Cortex action-aware context machinery. The router coordinates these primitives; it does not create a parallel work ledger or duplicate execution logic.

## Migration

Supabase is canonical for durable skills. Update the canonical Supabase skill and modality catalogue first or in the same controlled release, then update repository mirrors. A repository-only edit to a Supabase-sourced skill is drift, not reconciliation.
