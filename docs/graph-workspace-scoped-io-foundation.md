# Graph Workspace + Scoped I/O Foundation

## Purpose
Top-level implementation contract for the remaining Vision Board graph/workspace work. This PR intentionally provides scaffolding and acceptance boundaries; the completing agent must implement the concrete runtime, UI, and durable-state behavior.

## Canonical hierarchy
Vision → Goal → Task
Systems and Subsystems are a separate graph/domain. Do not introduce System → Vision.

## Task workspace
Agent Task and Human Task are separate node variants in Goal/Task spawn menus and on the canvas (cobalt dog-ear ticket vs amber chamfered dossier), opening through actor-dedicated workspace modals (`TaskWorkspace` for Agent Tasks and `HumanTaskWorkspace` for Human Tasks) while projecting the same canonical domains: context, capabilities, typed inputs/outputs, scoped variables, acceptance/evaluation, evidence, execution state, and execution log.

## Execution projection
Project only canonical durable state: task execution state, claim/lease, heartbeat/report state, execution step, task events, evidence, and verification. Do not create a second reporting/event store.

### Heartbeat
Agent Task heartbeat Sticky Note displays only the latest persisted heartbeat/report text. If none exists, display no heartbeat text. Never substitute current_step, synthetic prose, or generated fallback.

### Activity
- idle → neutral gray
- human active → low-saturation pastel blue + subtle running animation
- agent active → low-saturation pastel green + subtle running animation
- both active → low-saturation pastel purple + subtle running animation
- blocked/error → red
Activity propagates Task → Goal → Vision for visualization only. Parent nodes never acquire execution claims for this purpose.

### Active context/capability
Actual persisted execution events drive subtle active-use treatment on context and capability nodes. No synthetic activity.

## Capability/environment boundary
Browser is a capability, not a separate subsystem.
- Human Task → human browser capability → task-scoped interactive environment/session
- Agent Task → browser automation capability → task-scoped Playwright/Browser Run environment/session
Never share browser state between task types. Never fabricate a browser session identifier when no real session exists.

## Scoped variables
Vision, Goal, and Task each own an encompassed variable scope (`visions:vision:<id>`, `visions:goal:<id>`, `visions:task:<id>`). Variables are created via the Scoped Variables tile menu (`+` tile + Type/Name/Value dialog) inside the owner node's details panel rather than via a stray outer-canvas menu entry.
Definitions (`operation: 'definition'`) persist in the owner's encompassed scope and surface inside that inner graph (and descendant Goal/Task scopes) as dedicated Get (`get:<type>`) and Set (`set:<type>`) nodes.
Additionally, inside any node's encompassed graph, the enclosing parent node's configured **Typed Input** is dynamically surfaced in `Node I/O Ports` as a Get-only port variable (`portBinding: 'input'`) and its **Typed Output** is surfaced as a Set-only port variable (`portBinding: 'output'`), enabling child Tasks to feed Goal outputs and child Goals to feed Vision outputs.
Set accepts only compatible typed outputs. Get emits the declared type.
Scope ownership is explicit. Descendants do not gain implicit write access to ancestor variables without connecting to a parent variable's Set operation.

## Typed I/O & Field Breaking
Vision, Goal, Agent Task, and Human Task nodes always expose three structured inputs (`Capabilities`, `Context`, and single configured `Typed Input`) and one configured `Typed Output`. Compatible connections—including wires dragged from handles onto empty canvas to spawn connected nodes via `getCompatibleSpawnOptions`—are validated by `validateVisionsGraphConnection` and persisted across reload and UI rendering; incompatible connections are rejected.
Dragging from a Getter node's output handle spawns a `break_output` Field Break node (`in-whole` -> 1+ `field-out` handles) to extract single or multiple fields for different child nodes; inversely, dragging from a Setter node's input handle spawns a `break_input` Field Break node (1+ `field-in` handles -> `out-whole`) so multiple child nodes can write separate fields into one parent output or variable.

## Eval
Eval is a first-class flow/control node: source typed output + expected result + evaluator → Eval → gated typed output on pass; downstream flow is blocked on fail.
Eval must integrate with durable acceptance/evidence/verification semantics rather than acting as a purely visual boolean.

## Execution log
The workspace log is a projection of existing durable task events. It may display context reads, capability invocation, environment/browser actions, state transitions, heartbeat/report events, evidence, and verification. No event may be invented solely to animate the UI.

## Implementation scope
1. Inspect current implementation and schema before changing contracts.
2. Implement Vision/Goal/Task scoped-variable creation and persistence.
3. Complete typed Get/Set wiring.
4. Correct heartbeat projection.
5. Remove synthetic browser-session identity.
6. Complete active-context/capability projection.
7. Complete durable execution-log projection.
8. Complete activity propagation/animation.
9. Finish Eval integration.
10. Add tests and independent verification.
11. Update authoritative documentation without creating duplicate implementation plans.

## Non-negotiables
- Supabase is canonical durable state.
- Vision → Goal → Task is the only current Vision Board hierarchy.
- Systems/Subsystems remain separate.
- No shared human/agent browser session.
- No duplicate event/reporting store.
- No localStorage-only durable execution state.
- No synthetic heartbeat.
- No fabricated browser session.
- No parent execution claims solely for visualization.
- Implement, test, independently verify, and leave the PR merge-ready.