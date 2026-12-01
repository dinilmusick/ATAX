# Canonical Graph I/O and Eval Foundations

## Purpose

Formalize the graph contract for the existing ATAX graph before implementation expands graph UI/runtime behavior.

## Canonical strategic hierarchy

The strategic work hierarchy is:

`Vision -> Goal -> Task`

**Vision contains Goals; Goals contain Tasks. There is no System -> Vision edge in the Vision Board, and there is no Target work-node layer between Vision and Goal.** Systems and Subsystems are a separate graph/domain and must not be inferred as parents of Vision Board nodes unless a future explicit integration contract defines that relationship.

This foundation must not introduce, preserve, or infer a System -> Vision or Vision -> Target -> Goal hierarchy. Any existing code/documentation that claims either is a strategic work-node relationship must be reconciled against the authoritative current graph implementation.

## Canonical node inputs

Vision, Goal, and Task nodes should converge on the same classes of graph input where applicable:

1. **Context** — external/raw context represented canonically by Sticky Note nodes and references to them. Context may contain text, links, code, documents, or other supported context.
2. **Capabilities** — executable capabilities available to the node.
3. **Capability workflows** — composed/chained capabilities available as higher-level operations.
4. **Typed input** — node-specific schema-defined parameters.

Nodes produce a **typed output** according to their declared output contract.

The implementation must preserve any node-specific distinctions already present in the repository rather than flattening them prematurely.

## Sticky Note context model

Sticky Note is a first-class graph context node, not merely an annotation.

A Sticky Note has a stable internal identity and a unique human-readable name within its graph scope. When context crosses a graph boundary, downstream nodes use a lightweight reference/proxy rather than duplicating the source content.

The intended composition is:

`Vision context -> Goal context -> Task context`

A Goal can consume a full Sticky Note available from the surrounding Vision graph through a lightweight local proxy/reference. A Task can similarly consume context available from its Goal through a local proxy/reference. Local Sticky Notes remain editable at their owning scope.

## Eval as a flow/control node

Eval is not a passive input to the evaluated node. It is a first-class flow/control node that gates typed output.

Canonical contract:

- **Source output input** — the typed output produced by the Vision, Goal, or Task being evaluated.
- **Expected result input** — the expected value/schema/acceptance target.
- **Evaluator logic** — executable evaluation logic, potentially a script/predicate.
- **Output** — the original typed source output, released only when evaluation passes.

Semantics:

`source.output -> Eval(source.output, expected, evaluator) -> gated output`

A passing evaluation releases the original source output to downstream graph nodes. A failing evaluation emits no accepted output, so downstream flow cannot consume a passing result.

There is no required separate boolean output. Pass/fail is represented by whether the typed source output is released.

Eval applies at all three work levels:

`Vision output -> Eval`
`Goal output -> Eval`
`Task output -> Eval`

Eval should complement, not bypass, the existing ATAX acceptance/evidence/independent-verification model. The implementation must determine how graph-level gating maps to durable completion and verification semantics.

## Typed connections and outputs

Typed outputs are first-class graph ports. Connections should be type-compatible.

A compatible output can be dragged to a compatible downstream input. Where an output represents a branching/control condition, the graph may create a flow/control node such as Eval or another supported flow node rather than introducing ad-hoc edge semantics.

The implementation must define compatibility rules and preserve them across persistence, API, and UI.

## Acceptance criteria for implementation

- Inspect the authoritative current Vision/Goal/Task graph implementation before changing schemas.
- Do not introduce a Target work-node layer.
- Reuse the existing Sticky Note/context implementation rather than creating a parallel context system.
- Reuse existing capability and capability-workflow mechanisms.
- Reconcile existing parameter contracts with typed input/output.
- Inspect and reconcile any existing Eval implementation rather than duplicating it.
- Eval gates downstream typed output on successful evaluation.
- Node completion remains tied to acceptance/verification semantics.
- Graph UI makes distinct input/output channels visible and connectable.
- Existing graph behavior and durable ledger contracts remain compatible.
- Tests cover valid/invalid typed connections, context references/proxies, capability/workflow inputs, Eval pass/fail gating, and completion only after successful acceptance.

This document is a foundation specification, not permission to bypass existing graph or ledger contracts. Implementation should proceed from the authoritative current repository state.


## Agent heartbeat as live workspace context

For an active Agent Task, the agent's persisted heartbeat/report message is the canonical live execution signal. The Task workspace should surface this as a dedicated **heartbeat Sticky Note** inside the Agent Task workspace.

Heartbeat Sticky Note contract:
- one stable note identity per Agent Task execution/workspace;
- note content is replaced/updated from the latest persisted heartbeat/report event;
- latest heartbeat timestamp is shown as metadata;
- the note is read-only from the workspace when it represents agent-owned reporting;
- historical heartbeat events remain in the durable execution/event ledger rather than being overwritten or lost;
- if heartbeat updates stop, the workspace must retain the last known heartbeat and timestamp so the final observed agent state remains visible;
- the note is a projection of canonical ledger state, not a second reporting channel.

This makes the agent's latest self-report continuously visible inside the same workspace while preserving the durable event history needed to diagnose agent death or interruption. The workspace must not synthesize heartbeat text when no persisted heartbeat exists.


## Scoped Variables and Object Nodes

Typed inputs are backed by **scoped variables**, not by a generic standalone object-data layer.

Vision, Goal, and Task each have their own variable scope. The node details panel provides a small tile menu for creating an Object Node in that node's scope. The Object Node is a simple named value definition: the user defines whatever typed value the variable represents. It is not itself a new strategic work-node level.

Each scoped Object Node exposes two operations within its owning scope:

- **Get** — read the current value of the named variable.
- **Set** — write the variable when a compatible typed output is connected to the setter.

Example: Vision -> Object XYZ -> Vision scope variable XYZ (Get / Set).

A Goal can produce a compatible typed output and connect it to the Vision-scoped XYZ.Set operation. That writes the value into the Vision's scoped variable. The same variable can then be read through XYZ.Get by compatible graph inputs in the Vision scope and by descendants that are explicitly wired to consume it.

The same model applies recursively to Goal-scoped and Task-scoped variables. Scope determines ownership and persistence; graph connections determine which values flow between scopes. A descendant does not gain implicit write access merely because it is nested. It must expose a compatible typed output and connect it to the parent variable's Set operation.

Object Nodes therefore provide the graph's variable interface:

- **Definition** — name, declared type/schema, and current value.
- **Get** — typed read from the variable.
- **Set** — typed write to the variable.
- **Scope** — Vision, Goal, or Task ownership.
- **Persistence** — current value is durable with the owning scope.
- **Compatibility** — Set accepts only compatible typed outputs; Get can feed only compatible typed inputs.

This establishes an actual scoped data-flow model: Tasks and Goals can exchange typed values with enclosing scopes through explicit connections, while each scope retains ownership of its variables. Eval can consume a variable through Get or use a compatible value produced by an Object Node as its typed input/expected result.

The UI must make the scope and variable name obvious and must distinguish Get from Set visually. It should not require users to create duplicate object nodes merely to read and write the same variable.

## Capability-based environment access

Browser access is a **capability**, not a separate workspace/environment abstraction. The same capability model used to access external execution environments and provider-backed environments (for example Fly.io environments or Google Cloud Shell) also governs browser access.

The canonical model is:

`Task -> capability -> environment/session`

A browser is an environment made available through a browser capability. The capability may provide an interactive browser for a Human Task or Playwright/Cloudflare Browser Run automation for an Agent Task. These are separate task-scoped capability instances and sessions; they must not share browser state, cookies, storage, or session identity.

The distinction is capability ownership, not a second browser hierarchy:

- **Human Task** -> human browser capability -> human-scoped interactive browser environment/session.
- **Agent Task** -> browser automation capability -> agent-scoped Playwright/Cloudflare Browser Run environment/session.

Other environment access follows the same pattern: a capability can provision or expose an execution environment, and the resulting environment/session belongs to that capability invocation and Task scope. Browser access must therefore be represented, routed, persisted, and visualized using the existing capability/execution model rather than as a special workspace subsystem.

Workspace UI may surface the active browser capability, environment/session state, and execution events, but this is a projection of the Task's canonical execution ledger. It does not create a shared browser session or a second reporting channel.

## Implemented Runtime & UI Surface

- **Projection Engine**: `src/utils/executionProjection.ts` (`deriveTaskActivityState`, `propagateActivityStates`, `projectTaskExecution`, `arePortTypesCompatible`, `evaluateEvalNode`).
- **Server Projection & Endpoint**: `server/supabaseSubstrate.ts` (`getVisionsGoalsGraph`, `getTaskWorkspace`, `getWorkSockets`), `GET /api/substrate/tasks/:taskId/workspace` in `server.ts`, and `worker-dashboard.ts`.
- **Unified Task Workspace**: `src/components/TaskWorkspace.tsx` renders both Human Tasks and Agent Tasks using the same canonical workspace shape (context, capabilities & isolated browser/runtime sessions, capability workflows, typed I/O, scoped variables, acceptance/Eval, evidence, execution state, `task_events` log, and Agent heartbeat Sticky Note).
- **Graph Nodes & Persistence**: `src/components/ObjectEvalNodes.tsx` (`ObjectVariableNode`, `EvalFlowNode`), `src/components/GraphAnnotationNodes.tsx` (named Sticky Notes, lightweight downstream proxies, active context glow, and read-only Heartbeat note), and `tools/atax-mcp/visual-store.mjs`.
