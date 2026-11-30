# Canonical Graph I/O and Eval Foundations

## Purpose

Formalize the graph contract for Vision, Target, Goal, and Task nodes before implementation expands the existing graph UI/runtime.

## Canonical node inputs

Strategic/executable nodes expose these input classes:

1. **Context** — loosely structured external context, represented canonically by Sticky Note nodes and references to them. Context may contain text, links, code, documents, or other supported context.
2. **Capabilities** — individual executable capabilities available to the node.
3. **Capability workflows** — composed/chained capabilities available as higher-level operations.
4. **Typed input** — node-specific schema-defined parameters.

Nodes produce a **typed output** according to their declared output contract.

## Sticky Note context model

Sticky Note is a first-class graph context node, not merely an annotation.

A Sticky Note has a stable internal identity and a unique human-readable name within its graph scope. When context crosses a graph boundary, downstream nodes use a lightweight reference/proxy rather than duplicating the source content.

The same model applies recursively:

System/Vision/Target/Goal/Task graphs may define and consume scoped Sticky Notes according to the graph's context contract.

## Eval as a flow/control node

Eval is not a passive input to the evaluated node. It is a first-class flow/control node that gates typed output.

Canonical contract:

- **Task/Goal/Vision output input** — the typed output being evaluated.
- **Expected result input** — the expected value/schema/acceptance target.
- **Evaluator logic** — executable evaluation logic, potentially a script/predicate.
- **Output** — the original typed output, released only when evaluation passes.

Semantics:

`source.output -> Eval(source.output, expected, evaluator) -> gated output`

A passing evaluation releases the source output to downstream graph nodes. A failing evaluation emits no accepted output and therefore cannot satisfy the node's completion/acceptance boundary.

Eval should support the existing ATAX acceptance/verification model rather than replacing independent verification. The implementation must reconcile this graph-level gate with the canonical ledger's acceptance criteria, evidence, and verification records.

## Strategic hierarchy

The existing ATAX hierarchy includes:

`System -> Vision -> Target -> Goal -> Task`

The new I/O contract must preserve **Target** as a first-class node. Do not collapse the hierarchy to Vision -> Goal -> Task.

## Execution boundary

ATAX remains the control plane and durable ledger. Agent execution remains external/transient. Graph I/O declares what a node receives and produces; it does not turn the ATAX repository into an execution workspace.

## Acceptance criteria for implementation

- Existing Vision/Target/Goal/Task schemas are inspected before schema changes.
- Existing Sticky Note implementation is reused rather than duplicated.
- Existing capability and capability-workflow mechanisms are reused.
- Existing task parameter contracts are reconciled with typed input/output.
- Existing Eval implementation is inspected and migrated/reconciled rather than duplicated.
- Eval gates downstream graph flow on successful evaluation.
- Node completion remains tied to acceptance/verification semantics.
- Graph UI makes the distinct input/output channels visible and connectable.
- Existing graph behavior and durable ledger contracts remain compatible.
- Tests cover valid/invalid typed connections, context references, capability/workflow inputs, Eval pass/fail gating, and completion only after successful acceptance.

This document is a foundation specification, not permission to bypass the existing graph or ledger contracts. Implementation should proceed from the current repository state and preserve authoritative existing behavior unless the inspected implementation proves it must change.
