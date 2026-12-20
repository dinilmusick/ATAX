# Techne as the Single ATAX MCP Interface

**Status:** Architecture contract and implementation handoff  
**Target:** ATAX 3.0  
**Canonical executor:** Techne Workflow runtime  
**Canonical executable artifact:** Workflow

## Decision

ATAX will expose one public MCP tool for all ATAX operations: `atax_workflow`.

This is a consolidation of the MCP tool surface and execution architecture. It is not merely a wrapper around the existing module tools. The canonical Techne runtime must own workflow composition, validation, dataflow, execution, checkpoints, cancellation, budgets, authorization, provenance, and results.

The existing HTTP MCP transport is already served at the single `/mcp` route. The remaining duplication is in the public MCP tool catalogue: the current consolidated surface exposes `atax_core`, `atax_brains`, `atax_work_socket`, `atax_capabilities`, and `atax_deployment_proxy`. This contract removes that five-tool façade in favour of one discoverable tool, `atax_workflow`.

## Non-negotiable invariant

> Every executable ATAX capability is represented by a typed Techne Workflow node and is invoked through the canonical Techne Workflow executor. No external MCP client can invoke a module execution API or capability endpoint as an alternate path.

A new module may add node kinds, schemas, and adapters. It may not add a new public MCP execution tool.

## Public MCP contract

The sole public MCP tool is `atax_workflow`. Its stable envelope is:

```json
{
  "operation": "operations.list | discover | compose | validate | execute | inspect | edit | rerun | resume | cancel | checkpoint | history | save",
  "input": {}
}
```

The operation catalogue and operation schemas must be generated from the canonical runtime registry and filtered by the caller's authorization scopes. Do not hardcode module-specific node catalogues into the tool schema.

### Required lifecycle operations

- `operations.list`: return the operations available to this principal.
- `discover`: discover registered node categories, node kinds, operations, typed ports, policies, and schema revisions.
- `compose`: create a temporary or saved Workflow from typed nodes and edges.
- `validate`: validate node schemas, port compatibility, authorization, graph cycles, nested Workflow cycles, resource limits, and policy.
- `execute`: execute server-side with node-to-node dataflow; clients must not relay intermediate payloads.
- `inspect`: inspect Workflow definition, revision, status, and bounded run history.
- `edit`: revise a Workflow while preserving prior run snapshots.
- `rerun` / `resume`: start a new run or continue an interrupted run without re-executing completed nodes.
- `cancel`: cancel the run and propagate cancellation to nested and remote work.
- `checkpoint`: retrieve authorized, bounded, redacted checkpoint data.
- `history`: list and search temporary and saved Workflows.
- `save`: promote a validated Workflow to durable reusable storage.

The exact operation naming may retain compatible internal aliases during migration, but the public catalogue must expose one canonical vocabulary.

## Module integration

All module capabilities are registered as typed node adapters in the Techne registry:

- **Neura:** Working/Persistent Brain context and lifecycle, memory, Vision and Goal operations, intelligence specifications, model ranking/selection, inference, and composed intelligence.
- **Ferna:** Furnace lifecycle, build, repository attachment, scripts, development compute, and verification.
- **Hydra:** Hydrive, storage volumes, repositories, assets, files, and backup/synchronization.
- **Terra:** Burrow lifecycle, deployment, health, restart, pause/resume, and application operations.
- **Agora:** messaging and collaboration, with account routing, authorization, idempotency, and confirmation for external side effects.
- **Techne:** capability discovery, Workflow composition and lifecycle, nested Workflows, branches, scripts, and other native execution nodes.
- **Work continuity:** WorkSocket discovery, claim, evidence, handoff, and commit must be represented as typed Techne nodes or executor-managed lifecycle operations. They must not remain a parallel public execution plane.

Existing internal services and module implementation functions may remain. They become private adapter targets, not independent client-facing execution paths.

## MCP protocol boundary

The single-tool rule applies to the public MCP tool catalogue and all executable ATAX operations. It does not require authentication, OAuth discovery, health checks, transport negotiation, or other protocol infrastructure to become Workflow nodes. MCP resources and prompts may remain only when they are non-executable, read-only protocol surfaces and do not provide an alternate execution route.

The server must keep one canonical `/mcp` transport route. Do not confuse this transport URL with the number of tools exposed through `tools/list`.

## Migration requirements

1. Inventory every tool returned by the current `tools/list` surface, including consolidated, module, workflow-only, and legacy configurations.
2. Classify each tool as (a) executable capability, (b) Workflow lifecycle/control operation, or (c) protocol/infrastructure/read-only metadata.
3. Map every executable capability to a typed Techne node adapter with input/output schemas, authorization, idempotency/confirmation semantics, budgets, observability, cancellation, and evidence requirements.
4. Integrate all existing module adapters into the default Techne runtime. A module adapter file existing in the repository is not proof of registration or reachability.
5. Introduce `atax_workflow` as the only public MCP tool and make its operation catalogue the canonical discovery surface.
6. Migrate MCP clients, client prompts, skills, documentation, and tests to the one-tool contract.
7. Remove the five-tool consolidated façade, module façade, legacy tool surface, and direct execution aliases only after all callers and compatibility paths are migrated and tested. Do not retain a hidden fallback that can execute around Techne.
8. Keep internal APIs private to the worker/runtime and adapter layer. Avoid an implementation that simply forwards arbitrary operations to the old public endpoints.
9. Preserve authenticated principal and MCP-session Working Brain binding. Session selection and context hydration must be supported through the canonical interface without global/default Brain fallback.
10. Do not merge or deploy this change until the full verification matrix passes.

## Acceptance criteria

### Public surface
- Default `tools/list` returns exactly one executable ATAX tool: `atax_workflow`.
- The same public tool contract is used in all deployment configurations; no environment flag exposes module or legacy execution tools.
- No old module façade or direct execution tool is callable by an external MCP client.
- Unknown or unauthorized operations fail closed with structured errors.

### Runtime
- Every registered executable capability has a discoverable typed node kind and adapter.
- Every module adapter is registered in the actual default Techne runtime, not only in a test helper or isolated registry.
- Workflow execution is server-side; typed outputs flow directly to downstream node inputs.
- Authorization, budgets, timeout, cancellation, checkpoints, idempotency, redaction, provenance, and evidence are enforced consistently.
- Nested Workflows preserve source/revision provenance and reject direct or transitive cycles.

### Regression and end-to-end
- Existing Brain/session selection and lazy context retrieval work through the canonical public interface.
- Neura, Ferna, Hydra, Terra, Agora, and native Techne operations are exercised as Workflow nodes.
- A multi-module Workflow proves dataflow across at least Neura → Ferna → Terra and Hydra → Techne, with Agora side effects covered by confirmation tests.
- WorkSocket/continuity operations do not bypass the executor.
- Authentication, session isolation, resource and prompt behavior, health checks, and deployment proxy behavior are explicitly tested under the revised protocol boundary.
- Tests prove old tool names are absent from `tools/list` and cannot be called directly.
- Full test suite and CI checks pass; live MCP smoke tests confirm one tool and successful execution.

## Implementation sequencing

1. **Contract and inventory:** establish the canonical public tool contract, tool classification, and migration matrix.
2. **Executor integration:** register all module adapters and map all executable operations to typed Techne nodes.
3. **Single-tool MCP façade:** route discovery and Workflow lifecycle operations through `atax_workflow`; preserve authorization and session context.
4. **Client migration and removal:** update client-facing guidance and remove old public façades/aliases after coverage is proven.
5. **Verification:** run unit, integration, contract, security, and live MCP tests; publish evidence and a precise list of any intentionally retained protocol-only surfaces.

## Explicit non-goals

- Do not collapse internal modules into one monolithic service or function.
- Do not create a generic arbitrary-code or arbitrary-endpoint passthrough.
- Do not remove internal domain services merely because their public execution tools are removed.
- Do not introduce resident agents or an ATAX-owned agent scheduler. External agents remain responsible for their own lifecycle.
- Do not break authentication, MCP session isolation, or lazy context retrieval to achieve a smaller tool catalogue.

## Handoff expectation

The implementation agent must treat this document as the acceptance contract, inspect the live repository and all open PRs before editing, avoid overlapping ownership, deliver code and tests in a separate implementation PR if this contract PR is documentation-only, and independently verify every acceptance criterion. A clean documentation PR is not evidence that the single-tool runtime has been implemented.
