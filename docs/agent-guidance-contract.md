# ATAX Agent Guidance Contract

Status: proposed foundation; runtime integration and durable state remain follow-up work.

## Separate guidance channels

- **Contextual documentation:** existing action-aware preemptive documentation and Cortex prompts. Deterministic and relevant to the current operation.
- **Opportunistic tips:** occasional chance-triggered suggestions about useful work beyond the immediate operation.

Do not replace contextual documentation with random tips or merge their semantics.

## Opportunistic tips

- Start eligibility after approximately five or six successful actions; the foundation default is configurable at five.
- Probability is configurable; the provisional default is 10% and must be tuned using observed utility/noise.
- Randomness controls delivery timing, never relevance. Only return candidates supported by current context/evidence.
- Enforce cooldown and deduplicate repeated suggestions.
- Return category, message, reason, related System/Brain, suggested action and evidence references.
- Tips are advisory: they never execute work, mutate plans, change Brain selection or interrupt a claimed WorkSocket.

Initial categories: memory consolidation, self-improvement, integration opportunity, optimization and knowledge discovery.

## Memory consolidation

Encourage agents to preserve verified decisions, constraints, reusable discoveries and meaningful failures. Check provenance and duplicates, select the correct Working/Persistent Brain, use existing canonical memory operations, and verify the saved record. Do not store every observation or promote pending work.

## Self-improvement

When evidence reveals an ATAX defect, suggest the affected ATAX System/repository, observed behavior, evidence and bounded improvement opportunity. Pursue it when explicitly requested or authorized by existing substrate policy. Preserve the current task's scope and claim.

## Runtime state

Action counts, last-tip action count, deduplication and cooldown must be durable and session-scoped or safely reconstructed. Never use a global in-memory counter shared by MCP clients; a stateless Worker cannot rely on process memory across requests.
