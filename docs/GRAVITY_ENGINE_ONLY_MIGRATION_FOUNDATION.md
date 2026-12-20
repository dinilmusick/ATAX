# Gravity Engine-Only Production Migration Foundation

**Status:** implementation foundation and migration contract. This document does not claim that production call sites have already migrated.

## Objective

Make the standalone provider-independent Gravity Engine the sole routing decision authority for ATAX compute, CI-backed development execution, hosting/deployment, AI inference, intelligence-resource selection, and durable storage.

The intended production flow is:

`domain request → canonical domain profile → resource discovery → eligibility and hard exclusions → health/quota/cost/latency scoring → selected resource/account → provider adapter dispatch → execution evidence → health feedback`

A profile is not integrated merely because it is declared or attached as metadata. Production code must obtain a real Gravity decision and dispatch the resource selected by that decision.

## Canonical entrypoint

Use `shared/gravity/atax-runtime.mjs` and `createAtaxGravityRuntime()` for production routing. It wraps `createAtaxGravityEngine()`, verifies all five ATAX profiles are registered, binds domain names to canonical engine domains/profile IDs, and exposes only `route()` and `executeWithFallback()`. There is deliberately no legacy-selector fallback.

Production initialization must supply real provider/account `ResourceSource` adapters. Inline candidate arrays are for controlled tests or explicitly bounded internal cases, not a substitute for dynamic account/resource discovery. Sources emit normalized resource descriptors and current capability, health, quota, capacity, cost and latency evidence where available. Credentials are resolved only after Gravity selects a resource, inside the provider adapter.

## Canonical domain bindings

| ATAX domain | Gravity domain | Profile |
|---|---|---|
| Ferna Furnace | compute | `ferna.furnace.v1` |
| Terra Burrow | hosting | `terra.burrow.v1` |
| Neura AI inference | ai_inference | `neura.inference.v1` |
| Neura intelligence | intelligence | `neura.intelligence.v1` |
| Hydra storage | storage | `hydra.storage.v1` |

## Legacy paths to remove during cutover

These are migration targets, not acceptable parallel production authorities:

- `routeComputeExecution()` and its private account-selection/fallback implementation in `tools/atax-mcp/gravity-router.mjs`.
- `routeCicdExecution()` and independent CI tier allocators where they choose a provider/account. Repository-specific workflow invocation remains an adapter operation; provider eligibility and selection come from the Ferna Gravity profile.
- `selectWeightedAccount()`, `rankWeightedAccounts()`, and the separate production rotation loop in `tools/atax-mcp/weighted-rotation.mjs` / `tools/atax-mcp/inference-tools.mjs`.
- Parallel account allocators/rotators such as `ci-allocator.mjs` and `account-rotator.mjs` when they independently choose a provider/account rather than executing the selected Gravity resource.
- Any direct first-account, provider-preference-only, hard-coded fallback, or module-local provider selection in Ferna, Terra, Neura, Hydra, server services, MCP tools, scheduled jobs, and handoff runners.

Do not delete a function while production callers still depend on it. Migrate callers and remove the legacy implementation in the same atomic PR or in dependent commits that leave no deployable intermediate state with broken imports. Prohibit new legacy-selector call sites immediately and add a static guard/test that fails if they reappear.

## Required production integrations

### Ferna and CI

- Every Furnace provision, resume, execute, resize, inspect and teardown operation must resolve provider/resource selection through the Ferna profile.
- CI is an execution adapter, not a separate provider-selection authority. Repository identity, private-repository permissions, workflow identity, artifact requirements and repository-scoped authorization must be enforced before dispatch.
- Repo-host CI must never become general Techne compute. FMRL/public-repository bridge remains disabled by default and eligible only as explicitly approved, fenced last-resort Furnace fallback.

### Terra

- Every Burrow provision, deploy, update, scale, resume, health-check and teardown operation must use the Terra profile to select the actual deployment/runtime resource.
- Do not treat a Ferna compute decision as a Terra hosting decision. Shared providers are eligible only when discovered adapter capabilities satisfy the specific domain request.

### Neura AI inference and intelligence

- Replace the weighted-rotation selector with Gravity resource discovery and the Neura inference profile.
- Preserve account-level distribution, per-account quota and usage, provider health, cooldown/circuit-breaker behavior, model compatibility, cost and latency scoring, and bounded failover. Rotation is a Gravity selection outcome, not a second router.
- A 401/403, 429, timeout or provider 5xx must update the selected resource's health/quota evidence appropriately. Failover uses Gravity-ranked eligible candidates and never bypasses hard exclusions or account ownership.
- Keep model intelligence scoring/thresholds separate from provider availability: model suitability does not grant provider authorization or imply account health.

### Hydra

- Route provider/shard selection through the Hydra profile and retain storage-specific placement invariants.
- Preserve last-known-good replica metadata until replacement write, checksum verification, independent verification and durable metadata commit all succeed.
- Keep provider failure domains independent; enforce private/local-only placement, verified capacity, SHA-256 checks and tested restore paths.

## Cross-cutting requirements

- One canonical provider/account inventory and one discovery contract. A registered provider is not automatically available; only discovered, authorized resources with verified capability evidence are eligible.
- Stable resource IDs distinguish provider accounts and deployments. Never put secret values or secret-bearing metadata into descriptors, decisions, logs or audit records.
- Persist decision provenance: domain/profile/version, request/workflow ID, candidate evidence timestamps, selected resource ID, exclusions, score breakdown, fallback stage, adapter operation and outcome.
- Re-evaluate through Gravity after retryable execution failures. Do not keep a stale candidate list as an independent retry router.
- Missing adapters, missing capability evidence, stale critical quota, authorization failure and profile mismatch fail closed with typed blocked/no-eligible results.
- Keep FMRL, repo-host CI, ephemeral compute, storage and inference boundaries as hard exclusions in the relevant profiles.
- Credential expiry/rotation metadata and alerts are a separate lifecycle capability; do not confuse them with provider quota reset or short-lived OAuth token expiry.

## Acceptance gates for the implementation PR

1. Repository-wide call-site audit proves no production path calls legacy provider/account selectors.
2. A repository-wide static guard prevents reintroduction of legacy selector APIs.
3. Unit tests cover all five profile bindings, unknown/mismatched profile rejection, hard exclusions, missing/invalid resources, stale evidence and fail-closed behavior.
4. Production-path integration tests prove the exact resource selected by Gravity is the resource dispatched by the provider adapter.
5. AI inference tests prove cross-provider and multi-account weighted selection, quota-aware rotation, 429 cooldown, provider outage failover and no independent rotation loop.
6. Ferna and Terra lifecycle tests prove each provider-changing operation is Gravity-routed and repo-host CI is not used for general compute.
7. Hydra tests prove safe mirror replacement, independent provider selection, checksum/restore verification and preservation of last-known-good metadata on every failure point.
8. Failure-injection tests cover provider timeouts, auth errors, rate limits, partial dispatch, stale inventory, adapter errors and retry exhaustion.
9. Build, typecheck, lint and relevant test suites pass; report exact commands and results.
10. Live-provider checks, if performed, are reported separately from mocked integration tests.

## Scope boundary

This foundation adds the shared runtime boundary and a precise migration contract. It does not claim that existing production call sites have been migrated, and it must not be merged as proof of end-to-end hardening. The follow-up implementation must wire all production callers, delete superseded selectors and satisfy the acceptance gates above.
