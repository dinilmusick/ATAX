# ATAX Gravity Engine (`gravity.v1`)

The **Gravity Engine** is a standalone, provider-independent resource routing engine in `shared/gravity/`. It evaluates candidate resources across five canonical domains — **compute**, **AI inference**, **intelligence**, **hosting**, and **storage** — using profile-specific scoring weights, pluggable resource discovery, hard exclusions, eligibility checks, multi-dimensional quotas, cost estimation, health/circuit tracking, and guarded fallback policies.

> **Scope note:** This engine is intentionally decoupled from Ferna, Terra, Hydra, Neura, and external provider SDKs. Downstream modules consume it by registering domain-specific `ResourceSource` adapters and optional `RoutingProfile` extensions in separate integration PRs.

## Module Layout

| File | Responsibility |
|---|---|
| `shared/gravity/contract.mjs` | Stable `gravity.v1` contract constants, enums, exclusion codes, secret-hygiene guards, and strict validators/normalizers. |
| `shared/gravity/discovery.mjs` | `createResourceDiscoveryRegistry` — parallel fault-isolated discovery across pluggable `ResourceSource` adapters, priority/freshness deduplication, invalid-descriptor quarantine, and optional TTL cache. |
| `shared/gravity/policies.mjs` | Inviolable hard exclusions, pinning, `createHealthTracker` (429/401/5xx circuit breaker & cooldowns), multi-dimensional quota evaluator, cost estimator, and base eligibility/spreading. |
| `shared/gravity/profiles.mjs` | Canonical built-in profiles (`compute.default`, `ai_inference.default`, `intelligence.default`, `hosting.default`, `storage.default`) and extensible `createProfileRegistry`. |
| `shared/gravity/engine.mjs` | `createGravityEngine` — deterministic `route(request)` and runtime failover `executeWithFallback(request, executor)`. |
| `shared/gravity/index.mjs` / `index.d.mts` | Public ESM entrypoint and TypeScript declarations. |
| `tools/atax-mcp/gravity-engine.test.mjs` | Independent unit, contract, failover, determinism, and zero-coupling tests. |

## Stable Routing Contract (`gravity.v1`)

### Domains
- `compute` — platform, architecture, CPU/RAM/disk/GPU specs, ephemeral vs persistent, concurrency, scarcity tiers.
- `ai_inference` — context window, modalities, streaming, tool calling, structured output, token throughput, RPM/TPM quotas, per-token cost.
- `intelligence` — `minimumIntelligence` with `tolerance`, multi-dimensional capability floors (`minDimensions`), domain tag affinity, quality-weighted selection.
- `hosting` — runtime (`edge`, `node`, `container`, `static`, `wasm`), TLS, custom domain, WebSocket, uptime SLA, cold-start & request latency.
- `storage` — storage kind (`git`, `object`, `bucket`, `database`, `block`, `physical`), available capacity, durability nines, encryption at rest, replication factor.

### Hard Exclusions Invariant
Hard exclusions are evaluated across three layers (`global` → `profile` → `request`) alongside explicit pinning (`request.pin`). **No fallback policy can ever bypass a hard exclusion or an explicit pin.** Setting `bypassHardExclusions: true` is rejected by contract validation.

Supported hard boundaries:
- Deny lists: `excludedResourceIds`, `excludedProviders`, `excludedAccounts`, `excludedRegions`, `excludedTags`, `excludedCapabilities`, `excludedTiers`
- Allow lists: `allowedProviders`, `allowedAccounts`, `allowedRegions`, `allowedTiers`
- Compliance/isolation: `requiredDataResidency`, `forbiddenPrivacyBoundaries`
- Custom rules: declarative matchers (`{ id, field, op, value }`) and predicate functions (`{ id, predicate }`)
- Hard runtime/resource gates: domain mismatch, disabled resources, missing required capabilities, domain-spec floors, `unhealthy` / `circuit_open` / active `rate_limited` health, exhausted quota/concurrency, and hard budget caps (`maxEstimatedCost`, `requireFreeTier`).

### Deterministic Scoring & Tie-Breaking
Eligible candidates receive a normalized `gravityScore` in `[0, 1]` computed from the active profile's weighted components (`health`, `quota`, `cost`, `tier`, `quality`, `latency`, `preference`, `spread`). Ranking uses a strict total order independent of input permutation:

`gravityScore DESC → priority DESC → tierRank ASC → healthRank ASC → estimatedCost ASC → resource.id ASC`

### Fallback Policies
When the primary eligible pool is empty, the engine evaluates configured strategies in order while preserving all hard exclusions and pins:
- `fail_closed` — return `no_eligible_resource` immediately.
- `relax_soft_constraints` — relax soft quota reserve ratio, non-strict latency SLA, and soft preferences.
- `degraded_allowed` — permit `degraded` (and optionally `unknown`) health states.
- `cross_tier` — relax soft tier/provider preferences within hard tier/budget boundaries.
- `ordered_ranked` — select the highest-ranked non-hard-excluded candidate.

During runtime execution (`executeWithFallback`), retryable failures (`429`, `408`, `5xx`, transient network errors) update `HealthTracker` and fail over up to `maxAttempts`. Non-retryable failures (`400`, `401`, `403`) and pinned targets fail closed immediately.

## Consuming the Gravity Engine (Future Integration Pattern)

Downstream ATAX modules (Ferna, Terra, Hydra, Neura) integrate without modifying Gravity Engine core:

```js
import { createGravityEngine, GRAVITY_DOMAINS } from './shared/gravity/index.mjs';

const engine = createGravityEngine({
  sources: [
    {
      id: 'my-module-adapter',
      domains: [GRAVITY_DOMAINS.COMPUTE],
      discover: async () => [/* normalized ResourceDescriptors */],
    },
  ],
});

const decision = await engine.route({
  domain: GRAVITY_DOMAINS.COMPUTE,
  requirements: { platform: 'linux', capabilities: ['docker'] },
});
```
