# Indra — Neura unified intelligence foundation

## Decision

Neura contains two complementary subsystems:
- Christos: crystallized intelligence — persistent Brains, memory, knowledge and context.
- Indra: fluid intelligence — the unified active intelligence service.

Indra is the single service entry point for decision operations, generation, scoring, selection, completion, evaluation and agent integration. There must not be separate subsystem-specific assistance algorithms when an Indra capability is appropriate.

## Routing ownership

- Indra owns intelligence operation semantics and policy.
- Gravity owns provider/compute routing and execution (availability, quota, capacity, health and failover).
- Indra is a Neura-specific profile over unified Gravity, not a second router.

The first deterministic Indra routing stage classifies a registered operation as:
1. decision: structured selection, ranking, scoring, evaluation, workflow composition/debug assistance, and Brain selection.
2. generation: token-producing generation, completion, rewriting, summarization and code/content generation.

Decision and generation are separate execution classes. Failover must remain within the same class. A Decisions API outage must not silently turn a decision request into an arbitrary text-generation call; generation must not be routed to a decision-only provider.

Generation then uses the existing Intelligence Spec model eligibility/ranking pipeline. Decision operations use the decision-provider catalogue and provider-specific structured-decision adapters. Both branches delegate actual provider routing to Gravity.

## Provider strategy

- Gemini Decisions is the first structured-decision provider.
- The provider abstraction must permit additional decision providers without changing consumers. Candidate providers must be confirmed against the actual provider catalogue and product API support.
- Existing Neura inference providers remain the generation providers.
- Provider credentials are resolved exclusively through ATAX Vault. No keys in source, configs, tests, prompts or workflow payloads.
- Provider capability, account reachability and operation compatibility must be checked before selection. Do not assume the normal Gemini inference API key automatically grants Decisions API access; verify actual credential/product entitlement.

## Initial consumers

1. Techne workflow endpoint: optional intention-driven composition using available node catalogue, saved workflows and eligible history workflows. Manual graph composition remains fully supported. Clarification is returned when required inputs are missing. Decisions provider selection is advisory/compositional, not execution authority.
2. Techne workflow debugging: structured evaluation/scoring of nodes and graph paths, with findings linked to existing debug evidence.
3. Christos/Brain operations: assist Working Brain selection or creation by selecting among available persistent Brains; explicit selection and authorization rules remain enforced.
4. Future Neura/Gravity consumers may use Indra without embedding new decision algorithms in those modules.

## Nested workflow node contract

Reusable saved Workflows and eligible historical workflow snapshots should be first-class callable graph nodes. Invocation must:
- preserve immutable source workflow ID and revision/snapshot provenance;
- map typed inputs/outputs explicitly;
- support saved workflows and history snapshots;
- reject direct self-invocation and transitive cycles (A -> B -> A);
- re-check cycles at compose, validate, save/publish and execution time;
- enforce bounded nesting depth, node/time/resource budgets, cancellation and failure propagation;
- never mutate a reusable preset when executing or editing an instance unless explicitly saved back.

## MCP surface

Do not add a separate public MCP endpoint for each Indra capability. Extend the existing workflow endpoint with a documented optional assistant/Indra mode and retain manual composition. Reuse existing Neura/Brain operation surfaces for Brain assistance. Keep provider-specific implementation behind internal Indra interfaces.

## Scope of this PR

This PR establishes the Indra contract and routing foundation, integrates the first Decisions provider behind the provider abstraction, and wires the first Techne and Brain consumers. Detailed provider adapters, endpoint integration, nested-workflow runtime implementation, comprehensive failure handling and end-to-end tests are implementation tasks for the assigned follow-on agent. Do not merge without owner approval.

## Required verification

- deterministic decision/generation classification; unknown operations fail closed;
- Gravity receives the correct Indra profile for both classes;
- generation continues to use the existing Intelligence Spec/readiness gate;
- decision and generation failover cannot cross classes;
- provider outage, missing entitlement, invalid credentials, timeout, rate-limit and malformed structured response diagnostics are observable and redacted;
- no credentials are embedded in source or payloads;
- manual workflow composition is unchanged;
- Decisions-assisted workflow composition returns a validated graph or clarification request;
- nested saved/history workflow invocation supports provenance and rejects direct/transitive recursion;
- Working Brain remains explicitly bound/authorized; no implicit global default;
- relevant unit/integration tests, typecheck, full tests and Worker/browser builds pass.

## Implementation notes

shared/neura/indra-contract.mjs is the pure, deterministic contract foundation. It intentionally returns a routing plan rather than selecting a provider itself. Gravity remains responsible for provider selection and execution. The follow-on implementation must reconcile operation names and Gravity profile identifiers with the live registries before wiring production execution.


## Production Implementation & Verification (PR #2085)

### Implemented Modules
- **Unified Contract (`shared/neura/indra-contract.mjs`)**: Operation taxonomy (`INDRA_VERSION`, `INDRA_OPERATION_CLASS`, `INDRA_PROVIDER_ROLES`, `INDRA_ERROR_CODES`), secret redaction (`redactIndraSecrets`), decision-provider adapter contract validation, structured decision output validation, cross-class compatibility guards, and unified response/error envelopes.
- **Decision Provider Registry & Gemini Decisions Adapter (`tools/atax-mcp/indra-decision-providers.mjs`)**: Extensible decision-provider adapter registry with `createGeminiDecisionsProviderAdapter`, Vault-only credential resolution, independent Decisions API entitlement verification (`inspectGeminiDecisionsEntitlement` — never assumes a normal Gemini inference key grants Decisions API access), HTTP error classification (401/403/404/408/429/5xx, timeout, malformed JSON), and secret redaction.
- **Unified Indra Service (`tools/atax-mcp/indra-service.mjs`)**: Single internal intelligence service supporting decision, selection, ranking, scoring, evaluation, composition, completion, generation, and agent selection, plus shared Techne workflow composition/debugging and Christos Working Brain assistance.
- **Gravity Routing Profiles (`shared/gravity-policy.mjs`, `shared/gravity-policy.d.ts`, `shared/gravity/atax-runtime.mjs`)**: Registered `neura.indra.decision.v1` and `neura.indra.generation.v1` profiles over the canonical Gravity Engine with hard cross-class exclusion rules (`indraDecisionOnlyRule`, `indraGenerationOnlyRule`) and zero domain/provider coupling in `shared/gravity/`.
- **Techne Workflow Integration (`shared/techne-workflow-contract.mjs`, `tools/atax-mcp/capability-workflow-service.mjs`, `tools/atax-mcp/workflow-entrypoint.mjs`)**: Optional Indra-assisted workflow composition on the existing `compose` operation (with clarification flow, deterministic validation, and `autoExecuted: false`), immutable historical workflow snapshot invocation (`run:<runId>`) with direct and transitive cycle rejection across compose/validate/save/execute, and optional Indra debugging analysis grounded in deterministic checkpoint evidence on `atax_workflow_debug`.
- **Christos Working Brain Assistance (`tools/atax-mcp/workflow-entrypoint.mjs`, `tools/atax-mcp/indra-service.mjs`)**: Optional Indra assistance on `atax_working_brain_load` to recommend selecting an existing authorized Working Brain or creating a new Working Brain with persistent Brain mount selection, preserving explicit session binding, authorization checks, and focal-viewport retrieval.

### Mocked vs. Live Verification
- **Verified via Automated Unit & Integration Tests (Mocked Providers)**: All Indra contract, provider class isolation, entitlement gating, HTTP 401/403/429/503/timeout/malformed-JSON handling, secret redaction, same-class failover, Gravity profile exclusion, Techne composition/nested historical snapshots/cycle rejection/debugging, and Christos Brain selection/creation/authorization flows are verified in `shared/neura/indra-contract.test.mjs`, `tools/atax-mcp/gravity-reconciliation-e2e.test.mjs`, `tools/atax-mcp/gravity-only-migration.test.mjs`, and `tools/atax-mcp/indra-unified-intelligence.test.mjs`.
- **Live Gemini Decisions API Verification**: Not executed against live Gemini Decisions endpoints in CI/test runs because a Decisions-entitled Google credential is not provisioned in the test Vault environment; live calls remain gated behind explicit Vault entitlement verification and fail closed with `INDRA_MISSING_ENTITLEMENT` when unentitled.
