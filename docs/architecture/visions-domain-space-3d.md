# Visions Domain Space — Architecture & Implementation Contract

## Status
Implementation handoff specification for the first ATAX domain-space vertical. Scope the first working integration to the Visions graph while defining reusable contracts for the wider substrate.

## Objective
Introduce one canonical, tag-derived 3D semantic domain space for ATAX entities, beginning with Visions. Keep semantic location separate from graph hierarchy and interface compatibility.

This is not a manually arranged 3D graph. Entity coordinates derive from normalized domain representations. The graph remains a graph: existing Vision → Goal → Task nesting, parent/child relationships, edges, and group elements must be preserved. Spatial proximity must never create hierarchy.

## Non-negotiable invariants
1. **Hierarchy is canonical and lossless.** Do not flatten, reparent, or infer hierarchy from spatial proximity. Preserve parent IDs, React Flow parent/extent semantics, decomposition data, and persisted graph nesting.
2. **Spatial position is derived.** Users and agents do not drag entities to establish semantic placement. Manual viewport navigation is allowed; manual node placement is not the source of truth for domain coordinates.
3. **One global semantic space.** Visions, goals, tasks, capabilities, capability workflows, context, memories, AI models, providers, and provider accounts are eligible for the shared domain-tag contract. The first UI/data vertical is Visions.
4. **Three concepts stay distinct:** semantic domain coordinates, input/output interface similarity, and graph parent-child structure.
5. **Existing visual identity remains intact.** Preserve ATAX themes, node archetypes, icons, handle styling, typography, selection, context menus, and existing graph interactions.
6. **No destructive grouping.** Grouping never merges or deletes source visions. A group is an additional graph element with explicit membership.
7. **Deterministic and versioned.** Same canonical domain representation plus projection version must produce stable coordinates. Persist algorithm/version metadata.
8. **Incremental and performant.** One entity/tag update must not recompute or rerender the entire world.

## Canonical domain-tag contract
Define a reusable domain-tag representation independent of model registry fields. At minimum support:
- canonical tag identifier/slug, display label, optional description and aliases;
- normalized form;
- source/provenance (explicit, context-derived, system-inferred, or equivalent);
- confidence for inferred tags;
- optional parent/related-tag relationships;
- timestamps and schema/version metadata.

Domain tags must be attachable to every eligible entity class listed above. Do not make the AI model registry the owner of the taxonomy. Existing model domain_tags remain compatible and must be adapted/migrated without losing values.

Context-derived tags must be traceable to the context source and extraction revision. Extraction must be idempotent, bounded, and safe to rerun. Explicit user/operator tags must never be silently overwritten by inferred tags.

## Semantic coordinates
Create a versioned projection contract mapping a richer tag representation into normalized 3D coordinates (x, y, z).

Requirements:
- Preserve the full tag set and semantic representation; 3D coordinates are a navigational projection, not canonical meaning.
- Do not hardcode three fixed domains as X/Y/Z.
- Similar domain representations should map to nearby regions.
- Mapping must be deterministic for a fixed projection version and input.
- Define behavior for empty tags, unseen tags, aliases, and taxonomy changes.
- Avoid global coordinate churn when one entity is added. If corpus-wide fitting is needed, provide a versioned rebuild/migration path and prove normal incremental writes remain bounded.
- Keep projection and distance calculations in pure, independently tested modules.

Do not commit to an embedding vendor or projection algorithm without comparing accuracy, stability, runtime, and migration cost. Hide the choice behind an interface.

## Similarity model
For vision pair A/B, calculate independent normalized scores:
- inputSimilarity(A, B): typed input handle schema similarity, using the existing primitive-type vector/distance work where appropriate;
- outputSimilarity(A, B): typed output handle schema similarity;
- domainSimilarity(A, B): canonical domain-tag representation similarity.

Expose a configurable weighted aggregate:
visionSimilarity = wInput × inputSimilarity + wOutput × outputSimilarity + wDomain × domainSimilarity

Weights must be validated, normalized or explicitly documented, and versioned with the score. Missing/empty dimensions need defined behavior; never silently treat missing information as a perfect match. Keep component scores observable so the UI can explain why two visions are related.

Interface compatibility and semantic proximity are different questions. Two visions with identical input/output schemas but unrelated domains may be interface-compatible without being semantically close.

## Visions graph behavior

### Spatial placement
- Map each vision to domain-space coordinates.
- Render the Visions graph in an interactive 3D environment or 3D spatial layer appropriate to the existing graph architecture.
- Preserve all hierarchy and graph semantics. Spatial proximity must never create parent-child edges.
- Maintain current theme tokens and node rendering; do not introduce a parallel theme system.
- Support selecting a vision and inspecting domain tags, coordinates/projection version, and similarity breakdown.
- Keep existing 2D behavior available as a fallback during rollout if the 3D renderer cannot yet support an existing interaction.

### Automatic grouping
- Reuse the existing Group element / GroupBoxNode concept; do not invent a competing group primitive.
- Evaluate pairwise or indexed neighborhood similarity with configurable thresholds.
- Require at least two qualifying visions.
- Create/update group membership idempotently; avoid duplicate groups on repeated refreshes.
- Preserve original vision nodes, IDs, parent-child nesting, and existing edges.
- Define overlap behavior when a vision qualifies for multiple groups.
- Use hysteresis or equivalent enter/exit thresholds to prevent group churn.
- Keep group membership distinct from hierarchy and spatial clusters.

### Capability autocomplete
When a new vision has an empty capabilities handle:
1. Resolve its domain representation.
2. Retrieve candidate capabilities using domain similarity.
3. Rank and return suggestions with explainable evidence.
4. Do not auto-attach a capability without the existing explicit user/agent action contract.
5. Keep suggestions bounded and indexed; do not scan every capability on each render.

## Search and retrieval contract
Provide a server-side lookup path accepting canonical tag IDs/slugs and/or text query, resolving the query into domain space and returning nearby entities with:
- entity type and stable ID;
- title/summary;
- canonical domain tags and provenance;
- semantic distance/similarity;
- entity-specific reference/link;
- hierarchy path where applicable.

The initial endpoint/UI must support Visions exploration. Shape the contract so memories, goals, tasks, and capabilities can be included without a second incompatible search system. Do not fabricate memory storage or make chat history a durable memory source.

## Performance requirements
- Measure the current Visions graph baseline before changing render architecture.
- Prefer GPU-backed rendering, batching/instancing, culling, and level-of-detail for large node counts where supported.
- Use spatial indexing for nearest-neighbor lookup and grouping candidate generation.
- Memoize stable node render data and update only affected entities/neighborhoods.
- Avoid per-node animation loops, unbounded pairwise comparisons, and full graph reconstruction on each update.
- Keep interactions responsive during layout/index updates; use workers or server-side jobs for expensive calculations where appropriate.
- Add a representative synthetic dataset benchmark and record node count, edge count, frame/render performance, and query latency.
- Do not add a heavy rendering dependency without documenting bundle/runtime cost and why existing dependencies cannot meet the requirement.

## Suggested implementation sequence
1. Inspect and baseline current Visions graph data flow, persisted visual state, grouping implementation, hierarchy normalization, theme integration, and primitive-vector PR dependency.
2. Design taxonomy/tag storage and generic entity-tag association; migrate/backfill existing model tags; review provenance and RLS/security.
3. Implement pure normalization, domain similarity, stable 3D projection interface, input/output schema similarity adapters, weighted vision similarity, and deterministic tests.
4. Add bounded tag/domain lookup and nearest-entity query with indexes and authorization.
5. Integrate tags/coordinates into Visions; add capability autocomplete suggestions and score explanations.
6. Implement the fastest viable 3D renderer while preserving theme and graph interactions; prove hierarchy/nesting fidelity.
7. Integrate existing GroupBoxNode persistence with idempotent threshold/hysteresis logic.
8. Run migrations, tests, lint, build, RLS/advisors where relevant, performance benchmarks, and manual graph interaction checks.

## Acceptance criteria
- [ ] Existing Vision → Goal → Task nesting and parent-child relationships are preserved through load, render, save, reload, and 3D navigation.
- [ ] Existing group elements remain functional; auto-groups reuse the same representation and are idempotent.
- [ ] Domain tags can be represented for all intended entity classes, with Visions as the first integrated vertical.
- [ ] Existing AI model domain tags remain available after migration/adaptation.
- [ ] Context-derived tags retain provenance and do not overwrite explicit tags.
- [ ] Domain coordinates are deterministic for a fixed projection version and do not require manual node movement.
- [ ] Input, output, and domain similarity scores are independently testable and inspectable.
- [ ] Capability autocomplete uses domain similarity and never silently attaches a capability.
- [ ] Tag/text lookup returns relevant nearby Visions and is shaped for future entity types.
- [ ] Similarity-threshold grouping preserves original nodes and graph nesting, handles overlaps, and avoids duplicate/churning groups.
- [ ] Existing themes, node archetypes, handles, selection, menus, and core graph interactions continue to work.
- [ ] Large-graph benchmarks demonstrate bounded incremental updates and responsive rendering; record measured results.
- [ ] Database access, RLS, API authorization, migration behavior, and tests are independently verified.

## Scope boundaries for first rollout
In scope: reusable domain-tag/domain-space contracts; Visions graph integration; input/output/domain similarity; Visions capability suggestions; Visions auto-grouping; tag/domain lookup; performant 3D presentation.

Not in scope: full memory product UX, all provider/account UI integrations, automatic capability attachment, replacing ATAX hierarchy, removing the 2D fallback before parity is proven, or introducing an unrelated grouping system.

## Dependency note
The existing feat/3d-primitive-type-vector-distance branch contains the preceding primitive-type vector/distance work and is not assumed merged into main. This feature branch is stacked on that branch so the new PR can consume the work without duplicating it. After the dependency PR lands, rebase/retarget and verify the final diff against main.
