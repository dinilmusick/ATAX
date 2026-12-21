# Neura Live Provider and Model Readiness — Foundation

**Status:** Foundation / implementation handoff  
**Date:** 2026-12-21  
**Target:** ATAX 3.0 / Techne Workflow / Neura  
**Branch:** `feat/neura-live-model-readiness-foundation`

## 1. Objective

Make live inference availability a hard prerequisite for Neura model scoring and routing.

Neura must distinguish three facts that must never be conflated:

1. **Provider account/key reachability:** a configured provider account can authenticate and reach its provider.
2. **Model catalogue availability:** the provider currently exposes a model through that account.
3. **Actual inference readiness:** that exact account + model pair can accept a small prompt and return a non-empty, valid completion.

A provider health endpoint, successful model-list HTTP response, configured key, static model registry row, or default-model declaration is not proof of inference readiness.

The canonical readiness unit is the pair:

`providerId + accountAlias + runtimeModelId`

A model can be ready through one account and unavailable through another. Preserve that distinction.

## 2. Existing implementation discovered on main

The repository already contains a live prompt-based readiness implementation:

- Public MCP tool: `atax_inference_models_test`
- Implementation: `tools/atax-mcp/model-readiness.mjs`
- Main entry point: `runModelReadinessTest()`
- Probe prompt builder: `buildReadinessPrompt()`
- Reply verifier: `verifyReadinessReply()`
- Readiness extraction/filtering: `extractModelReadiness()`, `filterVerifiedReadyModels()`
- Account-level failure suppression: `loadNotWorkingInferenceAccounts()`

The current runner:
- requires owner authorization;
- enumerates configured inference provider accounts;
- loads model candidates from the existing catalogue, with a provider default-model fallback;
- sends a real prompt using `callInferenceProvider()`;
- records model-level readiness, latency, response excerpt, failed aliases, HTTP status and errors;
- records account-level working/not-working state;
- persists readiness to model metadata and account capability-usage state.

This existing implementation is the starting point. Do not create a parallel readiness subsystem or duplicate its persistence model.

### Current integration gaps to resolve

1. `runModelReadinessTest()` is exposed as `atax_inference_models_test`, but it is not a Neura workflow-node operation. The completing agent must determine the canonical Techne integration and make the readiness operation discoverable and callable through the intended workflow surface without bypassing Techne.
2. The current runner primarily probes rows from the ATAX model catalogue and falls back to a provider default model. It does not yet establish a complete, per-account live model catalogue for every provider adapter.
3. `listInferenceModels()` in `tools/atax-mcp/provider-adapters.mjs` only has explicit catalogue parsing for Google, Together, OpenRouter and Hugging Face; other providers use a manifest health-probe URL or return no model catalogue. Provider-specific catalogue support and limitations need to be made explicit.
4. Neura's `list_models` and ranking paths in `tools/atax-mcp/neura-workflow-adapters.mjs` read the model catalogue directly. The ranking path does not make fresh successful prompt-based readiness a mandatory eligibility gate.
5. Current model readiness is persisted, but freshness/expiry policy and a consistent distinction between untested, stale, ready, unavailable, authentication-failed, rate-limited, quota-exhausted and provider-error states need to be formalized.
6. Existing inference failures are not consistently structured enough for Techne workflow debug to identify provider, account alias, model, stage, retryability and HTTP status without exposing credentials.

## 3. Canonical two-stage readiness pipeline

Implement and preserve this order.

### Stage A — Provider/account discovery and live model catalogue

For every configured provider account (provider + alias):

1. Resolve the account through the existing provider-account configuration and authorization layer.
2. Test provider authentication/reachability using a provider-specific catalogue endpoint where available.
3. Fetch the live model catalogue for that account, not merely the global/static ATAX catalogue.
4. Normalize provider responses into canonical model records.
5. Classify model modality/capabilities and exclude non-chat models from chat-completion probing while retaining their catalogue metadata if useful.
6. Record unsupported catalogue discovery explicitly. Never fabricate a model list from a provider default.
7. Preserve account-specific model visibility: different keys on the same provider may expose different models or permissions.

Canonical normalized discovery record (illustrative):

```ts
type LiveProviderModel = {
  providerId: string;
  accountAlias: string;       // public alias only; never credential material
  runtimeModelId: string;
  displayName: string;
  capabilities: string[];
  modalities?: string[];
  source: "live_provider_catalogue" | "documented_default";
  discoveredAt: string;
  catalogueStatus: "available" | "unsupported" | "auth_failed" | "provider_error";
  httpStatus?: number | null;
  errorCode?: string | null;
  errorMessage?: string | null; // sanitized
};
```

A documented default model may be used as a separately labelled fallback probe only when the provider has no catalogue API. It must not be represented as a provider-discovered model.

### Stage B — Actual prompt-based inference verification

For each discovered chat-capable provider/account/model pair:

1. Send a small, deterministic, bounded prompt such as: `Reply with exactly: ATAX MODEL READY`.
2. Use the normal provider adapter and the same request path used by production inference.
3. Enforce a short timeout, low token ceiling and bounded concurrency.
4. Require a successful HTTP/provider result and a non-empty completion. Validate the expected response, allowing harmless provider formatting while rejecting empty or unrelated output.
5. Record latency, timestamp, provider, account alias, runtime model ID, response validation, status and sanitized failure details.
6. Never mark a model ready solely because the provider's health or catalogue endpoint responded.
7. Never expose API keys, bearer tokens, raw authorization headers, or credential-bearing URLs in outputs, logs, workflow checkpoints or debug payloads.

Canonical readiness states:

- `ready`: real prompt completed and response passed validation.
- `untested`: no prompt test has been performed.
- `stale`: last successful/failed test is older than configured freshness TTL.
- `unavailable`: the model/account pair was tested and did not produce a valid completion.
- `auth_failed`: provider rejected credentials (401/403).
- `rate_limited`: provider returned a rate/quota limit (429 or equivalent).
- `quota_exhausted`: provider reports exhausted credits/quota (including 402 where applicable).
- `timeout`: probe exceeded its deadline.
- `provider_error`: other provider/network/response failures.

Do not collapse all failures into `unavailable`. Keep a stable machine-readable code and retryability classification.

## 4. Canonical MCP and Workflow contract

Retain `atax_inference_models_test` as the canonical live readiness operation unless repository inspection demonstrates a stronger existing canonical endpoint.

The endpoint must support:
- all configured providers/accounts;
- provider filter;
- account alias filter;
- model filter;
- maximum models per provider/account;
- bounded concurrency and timeout;
- dry-run/discovery-only mode (no inference calls and no readiness mutation);
- refresh-only-stale and retest-failed modes;
- explicit paid-provider opt-in where a probe can incur charges;
- structured per-account and per-model results.

Expose the same operation through Techne/Neura in a discoverable way. Avoid a second provider/key store and avoid a separate inference implementation. The workflow node must call the same canonical readiness service as the public MCP endpoint.

Example result contract:

```ts
type ReadinessReport = {
  ok: boolean;
  testedAt: string;
  summary: {
    configuredAccounts: number;
    reachableAccounts: number;
    failedAccounts: number;
    discoveredModels: number;
    testedModelAccountPairs: number;
    readyModelAccountPairs: number;
    failedModelAccountPairs: number;
    skippedModels: number;
  };
  accounts: Array<{
    providerId: string;
    accountAlias: string;
    status: string;
    catalogueStatus: string;
    discoveredModelCount: number;
    testedModelCount: number;
    readyModelCount: number;
    failure?: ProviderFailure;
  }>;
  models: Array<{
    providerId: string;
    accountAlias: string;
    runtimeModelId: string;
    status: string;
    latencyMs?: number | null;
    testedAt?: string | null;
    failure?: ProviderFailure;
  }>;
};
```

`ok: true` means the readiness operation completed and produced an honest report; it does not mean every provider/model succeeded. Partial failures must remain visible.

## 5. Mandatory ordering before Intelligence Spec scoring

Model selection must consume the live verified catalogue, not infer availability from static model metadata.

Canonical pipeline:

```text
Configured provider accounts
          |
          v
Provider/account authentication + reachability
          |
          v
Live per-account model catalogue
          |
          v
Chat-capability filtering
          |
          v
Prompt-based model/account readiness probes
          |
          v
Fresh verified-ready model/account pairs
          |
          v
Intelligence Spec normalization
          |
          v
Multidimensional intelligence scoring
          |
          v
Eligible candidate ranking and selection
          |
          v
Inference with observable failover
```

Rules:

- Readiness is a hard availability gate; Intelligence Spec is a suitability/ranking gate.
- A high intelligence score must never make an untested, stale, failed or quota-exhausted model eligible.
- Score only models with a fresh `ready` result for at least one currently usable account alias.
- If one model is ready through multiple aliases, retain the working alias set and route only through a currently ready alias.
- If no fresh verified model exists, return `NEURA_NO_VERIFIED_MODEL` (or a documented compatible error) with counts and actionable diagnostic details. Do not silently fall back to an unverified default.
- Explicit provider/model selection must also pass readiness unless the caller uses a clearly privileged diagnostic override. Any override must be explicit, auditable and unavailable to ordinary policy routing.
- Model capability/profile scoring must not be confused with live availability. Keep the two values separately observable.

## 6. Workflow debugging and inference errors

Every Neura inference attempt must emit a structured, redacted diagnostic envelope into the node result/error and Techne execution trace.

Required fields:

```ts
type ProviderFailure = {
  code: string;
  stage: "account_auth" | "catalogue_discovery" | "readiness_probe" | "inference";
  providerId: string;
  accountAlias: string;
  modelId?: string;
  httpStatus?: number | null;
  retryable: boolean;
  rateLimited?: boolean;
  quotaExhausted?: boolean;
  timeout?: boolean;
  message: string;            // sanitized
  testedAt?: string;
  traceId?: string | null;
};
```

The debug view must show:
- candidate provider/account/model;
- readiness timestamp and freshness;
- selected model and why it passed/failed availability;
- Intelligence Spec score and eligibility separately;
- each attempted provider/model in the failover chain;
- provider HTTP status and normalized error code;
- retry/failover decision and final outcome;
- total duration and per-stage duration.

Never include secrets or raw provider response bodies that could contain sensitive data. Preserve safe bounded response excerpts only for successful readiness probes.

## 7. Failure and edge-case matrix

The completing implementation and tests must cover at least:

- no configured inference keys;
- malformed provider-account JSON or duplicate aliases;
- disabled account;
- unauthorized owner or missing scope;
- provider catalogue endpoint unsupported;
- provider catalogue endpoint reachable but returns malformed/empty catalogue;
- model visible in catalogue but completion endpoint rejects it;
- wrong model identifier / provider-specific model namespace mismatch;
- 401/403 invalid or revoked key;
- 402 billing/credits failure;
- 429 rate limit and Retry-After;
- provider quota exhausted;
- network DNS/TLS/connection reset;
- timeout and cancellation;
- HTTP 200 with empty response;
- HTTP 200 with malformed JSON or unexpected completion shape;
- non-chat model accidentally present in catalogue;
- model available on one account alias but unavailable on another;
- multiple accounts for one provider with mixed readiness;
- partial provider outage while other providers succeed;
- all models fail;
- stale readiness record;
- concurrent readiness refreshes and stale-write races;
- model catalogue changes after a prior successful test;
- inference fails after a successful probe;
- failover exhaustion;
- paid provider probe attempted without explicit opt-in;
- secret redaction in errors, logs, checkpoints and debug payloads;
- persistence unavailable or partial persistence failure;
- a provider returns a valid completion that does not match the probe response expectation.

## 8. Intelligence scoring hardening

After the verified model set is established, harden the existing multidimensional ranker rather than creating a second scoring algorithm.

The existing dimensions are:
- reasoning;
- planning;
- tool use;
- context;
- execution.

Requirements:
- score only fresh verified-ready candidates;
- retain hard per-dimension minimums, domain tags and required capability checks;
- keep normalized weighted fit separate from availability and quota;
- deterministic tie-breaking;
- expose dimension-level score contributions, missing requirements and exclusion reasons;
- exclude unhealthy aliases and exhausted quotas;
- revalidate availability immediately before inference;
- do not let deadline urgency or provider weight outrank failed readiness;
- version the scoring contract and preserve backward-compatible result fields where needed.

## 9. Acceptance gates for the completing agent

1. Identify the existing live readiness function and all call sites; reuse it.
2. Confirm the public MCP endpoint and add/repair Techne/Neura discoverability.
3. Implement complete live per-account model discovery where supported and explicit unsupported states elsewhere.
4. Run actual prompt probes against the discovered model/account pairs.
5. Persist model/account readiness with freshness and structured failure states.
6. Make Neura model listing expose readiness state and make rank/select require fresh verified availability.
7. Add structured diagnostics to Neura node results, Techne debug and failover traces.
8. Add deterministic unit tests for provider catalogue normalization, prompt verification, status classification, freshness, scoring gates and secret redaction.
9. Add integration tests with mocked provider responses for every failure class above.
10. Run controlled live probes with explicit provider/paid-provider scope; report actual results separately from mocked tests.
11. Verify a workflow can run readiness → rank → inference and that an unavailable model cannot be selected.
12. Verify all failures return actionable MCP errors and that no secret material is exposed.

## 10. Scope and safety

This PR is intentionally a foundation for a completing agent. It establishes the canonical architecture, current implementation inventory, invariants and acceptance tests. It does not claim that the complete provider discovery, readiness refresh, routing integration or exhaustive test matrix is implemented.

- Keep this PR independent of the open Hydra PR #2043.
- Do not merge this PR.
- Do not change provider credentials or secrets.
- Do not trigger broad paid-provider probes without explicit opt-in.
- Do not add a parallel model registry, provider account store, readiness database or scoring engine.
- Preserve the existing provider adapters, `model-readiness.mjs`, `intelligence-routing.mjs`, Neura workflow adapters and Supabase canonical persistence where they are sound.
- The completing agent must inspect the current main branch and this PR's base before editing; do not assume this document's inventory remains exhaustive if main advances.

## 11. Relevant existing source files

- `tools/atax-mcp/model-readiness.mjs`
- `tools/atax-mcp/inference-tools.mjs`
- `tools/atax-mcp/provider-adapters.mjs`
- `tools/atax-mcp/provider-manifests.mjs`
- `tools/atax-mcp/neura-workflow-adapters.mjs`
- `tools/atax-mcp/intelligence-routing.mjs`
- `shared/neura/contract.mjs`
- `tools/atax-mcp/inference-tools.test.mjs`
- `tools/atax-mcp/intelligence-routing.test.mjs`
