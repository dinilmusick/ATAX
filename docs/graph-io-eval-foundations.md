# Canonical Graph I/O and Eval Foundations

## Purpose

Formalize the graph contract for the existing ATAX graph before implementation expands graph UI/runtime behavior.

## Canonical strategic hierarchy

The strategic work hierarchy is:

`Vision -> Goal -> Task`

**Vision contains Goals; Goals contain Tasks. There is no System -> Vision edge in the Vision Board, and there is no Target work-node layer between Vision and Goal.** Systems and Subsystems are a separate graph/domain and must not be inferred as parents of Vision Board nodes unless a future explicit integration contract defines that relationship.

This foundation must not introduce, preserve, or infer a System -> Vision or Vision -> Target -> Goal hierarchy. Any existing code/documentation that claims either is a strategic work-node relationship must be reconciled against the authoritative current graph implementation.

## Canonical node inputs and outputs

Vision, Goal, Agent Task, and Human Task nodes share a structured 3-input / 1-output port contract:

1. **Capabilities** (`in-cap:capabilities`, multi-in) — executable capabilities and capability workflows attached to the node.
2. **Context** (`in-ctx:context`, multi-in) — Sticky Notes (`out-ctx:context`), context references/proxies, or branching outputs converging into the node.
3. **Typed input** (`in-typed:<type>`, single-in) — node-specific schema-defined input parameter configured when creating the node (and editable in its inspector).

Nodes produce one **typed output** (`out-typed:<type>`, single-out) configured when creating the node. Silent backward-compatibility fallback handles (`in`/`out`) are retained only at zero opacity so legacy substrate links remain anchored.

## Sticky Note context model

Sticky Note is a first-class graph context node, not merely an annotation.

A Sticky Note has a stable internal identity, a unique human-readable name within its graph scope, and an explicit right-side context source handle (`out-ctx:context`) that connects cleanly to downstream Context inputs (`in-ctx:context`). When context crosses a graph boundary, downstream nodes use a lightweight reference/proxy rather than duplicating the source content.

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

## Typed connections, outputs, and drag-from-handle spawning

Typed outputs are first-class graph ports validated by `validateVisionsGraphConnection`. Connections must respect direction, port type compatibility, single-input cardinality on `in-typed:*`, multi-in cardinality on `in-cap:capabilities` and `in-ctx:context`, and typed-vs-context channel separation.

Dragging a wire from any handle onto empty canvas across all three graph views (Visions/Goals/Tasks, Systems/Subsystems, and Capability Workflows) opens a compatible-spawn context menu (`src/utils/graphSpawn.ts`) filtered by the origin handle's direction, channel, and type. Selecting an entry spawns the target node at the drop location already wired to the origin handle (opening the node creation dialog or capability/aspect picker when user configuration is needed).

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

Typed inputs are backed by **scoped variables**, not by a stray outer-canvas object variable menu entry.

Vision, Goal, and Task each own an encompassed variable scope (`visions:vision:<id>`, `visions:goal:<id>`, `visions:task:<id>`). Inside the owner node's details panel, a **Scoped Variables tile menu** displays existing variables alongside a **`+` Add Variable tile**. Clicking `+` opens a variable creation dialog to set the variable's **Name**, **Type** (`PortDataType`), and **Initial Value**.

Created definitions are stored with `operation: 'definition'` inside the owner's encompassed scope (`getEncompassedScopeKey`)—they never spawn onto the outer/root canvas—and become selectable inside that encompassed inner graph (and descendant Goal/Task scopes) via the canvas context menu and handle-drag compatible spawn menu as dedicated operations:

- **Get (`operation: 'get'`)** — read-only right-hand output node (`get:<type>`) that supplies the variable's current value to compatible inputs.
- **Set (`operation: 'set'`)** — left-hand input setter node (`set:<type>`) that updates the variable when wired from a compatible typed output.
- **Parent Typed I/O Ports (`portBinding: 'input' | 'output'`)** — inside any Vision, Goal, or Task's encompassed graph, the parent node's configured **Typed Input** is dynamically populated in the `Node I/O Ports` spawn menu as a **Get Input** node (`portBinding: 'input'`, Get-only), and the parent node's configured **Typed Output** is dynamically populated as a **Set Output** node (`portBinding: 'output'`, Set-only), allowing Task outputs to feed parent Goal outputs and Goal outputs to feed parent Vision outputs.
- **Field Break (`fieldBreakNode`, `break_output` / `break_input`)** — dragging from a Getter output handle (`get:<type>`) offers **Break Output Into Fields...** (`in-whole:<type>` -> 1+ `field-out.<fieldId>:<fieldType>` handles) so separate child nodes can consume individual fields; inversely, dragging from a Setter input handle (`set:<type>`) offers **Break Input Into Fields...** (1+ `field-in.<fieldId>:<fieldType>` handles -> `out-whole:<type>`) so multiple child nodes can write separate fields into a single parent output or variable.

Example: Defining `XYZ` inside a Vision's details panel Scoped Variables tile menu stores `XYZ` in `visions:vision:<visionId>` so `XYZ (Get)` and `XYZ (Set)` can be spawned inside that Vision's inner graph and descendant Goal/Task graphs without polluting `visions:root`.

Object Nodes therefore provide the graph's variable interface:

- **Definition** — stored on the owner's encompassed scope (`name`, declared `valueType`, and initial/current `value`).
- **Get** — typed read from the variable or parent Typed Input (`get:<type>`).
- **Set** — typed write to the variable or parent Typed Output (`set:<type>`).
- **Scope** — Vision, Goal, or Task encompassed ownership.
- **Persistence** — current value is durable with the owning scope.
- **Compatibility** — Set accepts only compatible typed outputs; Get can feed only compatible typed inputs.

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

- **Projection & Port Validation Engine**: `src/utils/executionProjection.ts` (`deriveTaskActivityState`, `propagateActivityStates`, `projectTaskExecution`, `arePortTypesCompatible`, `validateVisionsGraphConnection`, `evaluateEvalNode`).
- **Handle-Drag Spawn & Field Break Engine**: `src/utils/graphSpawn.ts` (`getCompatibleSpawnOptions`, `buildSpawnEdgeParams`, `parseWorkflowAspectHandle`) and `src/utils/graphFields.ts` (`buildParentPortVariables`, `inferFieldsFromJsonValue`, `extractFieldPreviewValue`, `assembleFieldsToJson`) powering drag-from-handle spawn menus and field splitting/assembling in `VisionsGoalsGraphView.tsx`, `SystemsGraphView.tsx`, and `WorkflowsView.tsx`.
- **Server Projection & Endpoint**: `server/supabaseSubstrate.ts` (`getVisionsGoalsGraph`, `getTaskWorkspace`, `getWorkSockets`), `GET /api/substrate/tasks/:taskId/workspace` in `server.ts`, and `worker-dashboard.ts`.
- **Separated Task Nodes & Workspaces**: Goal/Task spawn menus expose distinct **Add Agent Task** (cobalt dog-ear ticket SVG chassis) and **Add Human Task** (amber chamfered dossier SVG chassis) entries; double-clicking an Agent Task opens `src/components/TaskWorkspace.tsx`, while double-clicking a Human Task opens `src/components/HumanTaskWorkspace.tsx`.
- **Graph Nodes & Persistence**: `src/components/ObjectEvalNodes.tsx` (distinct `Get`, `Set`, `Definition`, `FieldBreakFlowNode`, and `EvalFlowNode`), `src/components/GraphAnnotationNodes.tsx` (named Sticky Notes with `out-ctx:context` source handle, lightweight downstream proxies, active context glow, and read-only Heartbeat note), and `tools/atax-mcp/visual-store.mjs`.
