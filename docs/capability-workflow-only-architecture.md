# Workflow-Only Architecture (ATAX 3.0 Techne Workflows)

Status: **Evolved in ATAX 3.0 (Techne Workflow-First Architecture; supersedes v2 "Capability Workflow" terminology)**

> **ATAX 3.0 Terminology & Architecture Update:** Techne owns ATAX's primary execution system, and the canonical executable artifact is now **Workflow** (replacing **Capability Workflow** in client-facing docs, prompts, and discovery metadata; legacy internal compatibility keys such as `entityKind: "capability_workflow"` are retained only per Techne Core's migration policy). Workflow graphs are heterogeneous across six module node categories (**Techne**, **Neura**, **Hydra**, **Ferna**, **Terra**, **Agora**), support non-recursive nested Workflow invocation (`sub_workflow` with transitive cycle detection at compose/save/publish and execution revalidation), and preserve `Goal -> Workflow Nodes -> Workflow Node Graph -> Graph Nodes` where Goal-scoped instances retain source Workflow/revision provenance while remaining independently editable without mutating reusable presets unless explicitly saved back. Capabilities are exposed exclusively as Techne-category `capability_endpoint` nodes and cannot be directly invoked as an alternate execution path. See [`docs/atax-3-mcp-workflow-first-contract.md`](./atax-3-mcp-workflow-first-contract.md) for the authoritative MCP client contract.

## Decision

ATAX has one executable work entity: **Capability Workflow**.

The separate Task concept is removed from the product model, application UI, graph model, MCP surface, APIs, persistence model, documentation, and agent-facing terminology. A Capability Workflow is used directly wherever executable work is needed.

A Goal graph composes work by placing **Capability Workflow nodes** in the graph. A node references the canonical workflow identity; it does not wrap, clone, or translate a second work entity.

## Non-negotiable invariants

1. A Capability Workflow is the sole source of executable work definition and execution state.
2. A Goal graph references Capability Workflows directly through capability_workflow nodes.
3. There is no independent Task entity, Task node, Task workspace, Task action list, Task execution engine, or parallel lifecycle.
4. Workflow nodes own all executable structure: capabilities, scripts, branches, inputs, outputs, dependencies, sticky notes, annotations, storage-volume references, and scoped resource grants.
5. Workflow runs, checkpoints, receipts, evidence, verification and lifecycle state belong to the Capability Workflow execution model.
6. Any task-facing card or panel is replaced by a Capability Workflow presentation. It must not retain separate state or API behavior.
7. MCP clients compose, inspect, validate, execute and reuse Capability Workflows directly. Goal graphs reference the same workflow IDs.
8. Creating work from a Goal graph creates or references a Capability Workflow directly; there is no conversion step between two executable models.
9. The old numbered Actions list is removed. Its meaningful content is migrated into native workflow nodes and edges, then the old list model and APIs are deleted.
10. Legacy names may appear only in explicit, one-way migration code or migration tests while existing data is converted. They must not remain in user-visible product terminology or canonical runtime interfaces. Remove migration-only compatibility after the data migration is certified.

## Canonical identity

The foundational runtime contract is shared/capability-workflow-identity-contract.mjs.

- Entity kind: capability_workflow
- Goal graph node type: capability_workflow
- Canonical identity: workflowId
- Optional pinned revision: revision
- Optional source location: goalNodeId

The workflow ID is the identity. A graph node is a reference to that workflow, not a second executable record.

## Workflow contents

The Capability Workflow definition owns:

- Capability invocation nodes and their typed inputs/outputs.
- Script, branch, evaluation and nested-workflow nodes.
- Edges, dependencies, data bindings and execution policies.
- Sticky notes, annotations, grouping and other graph-native planning material.
- Storage Volume nodes with volume identity, path scope and explicit read/write/delete grants.
- Resource mentions and scoped references to Brains, Visions, Goals, agents and other resources.
- Execution history, checkpoints, bounded receipts, evidence and verification.

## Goal graph composition

A Goal graph is an organizational and composition layer. It may contain multiple Capability Workflow nodes and connect them into a larger sequence or dependency graph.

Each node resolves to the same canonical Capability Workflow entity used by a direct MCP client. The Goal graph must not copy the workflow's executable definition into a second node-specific payload.

## Messaging and authorization integration

Messaging mentions resolve resources to explicit scoped grants:

- An agent mention identifies the recipient; it grants no ambient system-wide access.
- @ATAX requests the explicitly authorized ATAX capability surface for the current execution.
- A Brain mention grants only the permitted Brain context.
- A Storage Volume mention grants only the named volume and declared operations.
- Vision and Goal mentions provide only their permitted resource context.

Authorization is independent of mention parsing. A mention identifies a resource; policy determines whether the actor may read, write, execute, administer or delete it. Grants are run scoped, auditable, revocable and never expose provider credentials.

## Required migration and removal work

The implementation agent must inventory and refactor all layers, including:

1. Shared contracts: remove the task workflow kind and all parallel identity fields.
2. Graph model: replace Task graph nodes and internal projections with Capability Workflow nodes.
3. UI: remove TaskChecklistNode, TaskWorkspace, task-specific cards, tabs, labels, routes and actions lists; render the Capability Workflow editor/panel instead.
4. Workflow service: consolidate any legacy visual workflow runner into the canonical Capability Workflow service; no second execution engine.
5. API and MCP: remove task-specific routes, tools, schemas, parameters and adapters; expose workflow-native operations.
6. Persistence: migrate graph records, action/checklist rows, sticky notes, annotations, execution state and references to canonical workflow IDs. Add integrity constraints and indexes.
7. Goal graph: spawn/reference Capability Workflow nodes directly.
8. Agent skills and repository guidance: rewrite all active instructions to use Capability Workflows as the executable work unit.
9. Tests and fixtures: replace legacy expectations and add negative tests proving parallel identity/action-list models cannot reappear.
10. Documentation: update all user-facing and canonical architecture material.

Do not perform unsafe destructive data changes. The migration must be idempotent, preserve stable workflow IDs and evidence, report unmappable records, and include a verified rollback/restore strategy. Once migration is certified, delete legacy tables, routes, code, types, components and compatibility shims.

## Related platform work

This architecture is designed to compose with the existing canonical Capability Workflow engine and distributed execution contract. It must not create a competing scheduler, worker registry, capability invocation path or execution queue.

Storage Volumes are native workflow nodes, not a separate file-transfer side channel. Remote ATAX folders and object-storage buckets resolve through the same volume registry and provider-independent operations.

## Acceptance gates

- No Task terminology or separate work model remains in the shipped application UI, graph schema, MCP tool surface, API routes or active agent instructions.
- No numbered Actions list remains.
- Every Goal graph work node resolves directly to a canonical Capability Workflow ID.
- Direct MCP execution and Goal graph execution invoke the same workflow service and produce the same run/evidence model.
- Sticky notes and graph annotations remain attached to the workflow after creation, editing, reuse and execution.
- Storage Volume nodes work through the same workflow definition and enforce volume-scoped authorization.
- Legacy data migration is idempotent, evidence-preserving and independently verified.
- Regression tests fail if a second executable identity, action-list field, or parallel lifecycle is reintroduced.
- CI, migration tests, UI tests, MCP contract tests and end-to-end execution tests pass.

## PR implementation strategy

This PR establishes the identity contract, architecture decision and complete implementation inventory. The completing agent must implement the full migration and refactor across the repository; these foundations are not a claim that the application has already been fully converted.
