# Neura Rapid Workflow Regression Campaign — 2026-12-22

## Scope

Live regression of the rapid Techne Workflow execution path: Neura LLM inference and delegated-prompt capabilities, model diversity, model readiness and selection, typed context transfer, fan-out/fan-in, Brain context, validation and failure behavior.

This campaign does **not** use WorkSockets or Vision/Goal planning. It does not test Hydra. No paid-provider probes were enabled; discovery/readiness calls used `includePaid: false`. All created workflows were temporary.

Result: **18 workflow attempts across 15 scenario classes** (17 executed; one cyclic graph was rejected during composition).

## Executive result

The small-model path is demonstrably functional:

- Google AI Studio `gemini-2.5-flash-lite` passed a live prompt readiness probe.
- Neura Model Rank selected that exact verified-ready model.
- A downstream `neura_llm_inference` node consumed the upstream model-selection receipt and returned the exact expected output.
- The complete readiness → selection → inference path completed in one Techne Workflow.
- Google AI Studio `gemini-3.5-flash-lite` also passed a repeated prompt-fidelity check through both `delegated_prompt` and direct inference.
- Working Brain context retrieval followed by direct inference succeeded.

Two defects are directly reproduced and should block a production-ready multi-LLM delegation claim:

1. `neura_intelligence.delegated_prompt` drops incoming workflow context.
2. Techne fan-in silently overwrites earlier edge values when multiple edges target the same input field.

Additional high-priority concerns are readiness persistence across separate workflow runs and incomplete failure diagnostics.

## Live scenario matrix

| # | Scenario | Workflow / run | Result |
|---:|---|---|---|
| 1 | Provider/model registry and discovery nodes | `w_yMJ2GDoCu9Wm` / `r_qEeMSM_-X5zH` | Passed: provider listing, model listing and live discovery all executed. |
| 2 | Provider-scoped Cloudflare catalogue discovery | `w_9a0iQyq2OwHf` / `r_RCWAmVIYiD8N` | Discovery found 81 models / 78 chat-capable across configured Cloudflare accounts. The separate `list_models` output still began with Hugging Face entries despite `providerId: cloudflare`; investigate filter semantics. |
| 3 | Explicit small-model inference and provider diversity | `w_An3r_4GUqRAI` / `r_bSmvtSBEdKO_` | Google `gemini-3.5-flash-lite` returned the expected marker. Cloudflare `@cf/thinkingmachines/inkling-2-small` failed with provider error 5035: unavailable on the Workers Free plan. One failed independent node did not prevent the other node from executing; workflow status was failed. |
| 4 | Delegated small-model and model diversity | `w_CR4jfFQWQB5O` / `r_ot8IYJmy-zva` | Google `gemini-2.5-flash-lite` returned the expected marker. A first `gemini-3.5-flash-lite` attempt returned a generic assistant greeting; later repeat testing passed, so this is not currently classified as a deterministic defect. |
| 5 | Rank, select and readiness operations | `w_mGY0odXZOhEo` / `r_xrkMU9PuHIKF` | `rank_models` returned no selected model because candidates were untested. `select_model` correctly rejected an unverified candidate. `verify_readiness` completed. |
| 6 | Typed context nonce into delegated prompt | `w_AvRXpURnJq9f` / `r_TNa8ryy2j6dN` | **Failed: confirmed delegated-context defect.** Edge transferred `ATAX_CONTEXT_NONCE_K7P4V9` into consumer input.context, but the delegated model answered `CONTEXT_MISSING`. |
| 7 | Fan-out and fan-in with two worker outputs | `w_Kj7p2udm-KAA` / `r_XpjhA-Q9EovA` | **Failed: confirmed fan-in data loss.** Both worker edges were marked transferred, but aggregator input contained Worker B only; its response said Worker A was missing. |
| 8 | Missing Working Brain negative case | `w_dNndBzHzsv9U` / `r_lkbfnhM8vO99` | Expected guard passed: delegated prompt rejected missing explicit Working Brain selection. |
| 9 | Empty prompt negative case | `w_VnsQ1HCkfvxs` / `r_bfxE9argTSIQ` | Expected guard passed: `NEURA_NODE_INVALID` before provider invocation. |
| 10 | Unknown model identifier | `w_rTGzbg0tsosK` / `r_0qpUWJH1QSnr` | Provider returned HTTP 404 as expected. Debug diagnostics did not populate provider, model, alias or HTTP status fields; investigate error-envelope propagation. |
| 11 | Strict JSON response | `w_LNQnqtbdlpw4` / `r_kpYyrHgIqPDF` | Passed: valid JSON returned without Markdown fences. |
| 12 | Targeted Google Flash-Lite readiness | `w_7jCuNl0pCm-6` / `r_89YRcugUqWtt` | Probe verified `google/gemini-2.5-flash-lite` ready with HTTP 200. Report showed `updatedRows: 0`, `accountSnapshotsUpdated: 1`; investigate model-level persistence. |
| 13 | Selection in a separate run after readiness | `w_ZLxjLEBGKvdQ` / `r_Xb1uZpIqN_9X` | Selection saw 50 untested candidates and rejected the model. This demonstrates readiness did not become visible to a later independent run through the model catalogue. |
| 14 | Cyclic graph validation | Compose attempt; rejected before workflow creation | Expected guard passed: composition rejected a dependency cycle. No inference was executed. |
| 15 | Working Brain context → direct inference | `w_9yNy4TAJz75x` / `r__pvXpxo_ltkd` | Passed: bounded Brain context was transferred and used by direct inference. |
| 16 | Readiness report → explicit model selection in one graph | `w_epcJohU3wlc6` / `r_47CbfjzKSgrx` | Passed: readiness report edge made the exact verified-ready Flash-Lite candidate selectable. |
| 17 | Readiness → selection → small-model inference | `w_DoWKBlJr9exl` / `r_1wrXWn_hDS-G` | Passed end-to-end. Selected `gemini-2.5-flash-lite` via upstream selection and returned `READY_SELECTED_SMALL_MODEL_OK`. |
| 18 | Delegated vs direct prompt fidelity on Gemini 3.5 Flash-Lite | `w__E5PCj6kUpHX` / `r_WOHxl_Ggf0kj` | Passed: both `delegated_prompt` and direct inference returned `PROMPT_FIDELITY_35_OK`. |

## Confirmed defects

### N1 — delegated_prompt does not consume incoming workflow context

**Evidence:** scenario 6, workflow `w_AvRXpURnJq9f`, run `r_TNa8ryy2j6dN`.

The Techne edge trace contains the exact upstream nonce and the consumer node input contains it under `context`. The consumer's LLM nevertheless returns `CONTEXT_MISSING`.

Repository inspection confirms the likely root cause: the `delegated_prompt` branch in `executeNeuraIntelligenceNode` calls `executeDelegatedPrompt` with the prompt, Brain ID, provider/model and other options, but does not normalize or pass `ctx.input.context`, `contextInputs`, `brainContext`, or other cross-module inputs. The context-consuming logic exists later in the `compose` branch, after the delegated-prompt branch has already returned.

**Required fix:** give delegated prompt the same bounded, typed, redacted upstream-context contract as direct inference/composed intelligence. Preserve prompt-injection boundaries by separating retrieved/upstream context from untrusted task prompt. Add a deterministic unit test using a unique upstream nonce.

### N2 — multiple edges targeting one field are last-write-wins

**Evidence:** scenario 7, workflow `w_Kj7p2udm-KAA`, run `r_XpjhA-Q9EovA`.

Both worker-to-aggregator edges report `transferred`, but the aggregator input only contains Worker B. The final response explicitly says Worker A is missing.

Repository inspection identifies the relevant behavior in `buildNodeInput` in `tools/atax-mcp/capability-workflow-service.mjs`: each edge assigns `merged[edge.targetField] = extracted`. A second edge targeting the same field silently replaces the first.

**Required fix:** define explicit multi-source semantics. Either aggregate repeated mappings deterministically into a bounded array/context collection, or reject ambiguous duplicate scalar mappings during validation and provide an explicit merge/aggregate node or mapping contract. Never report both edges as transferred while silently discarding one value. Add an end-to-end fan-in regression test.

## High-priority issues to investigate

### N3 — readiness result is not visible to a later independent workflow

The targeted readiness node returned one verified-ready model, but its persistence summary reported `updatedRows: 0`. A separate subsequent selection workflow saw the candidate as untested and rejected it. In contrast, scenarios 16 and 17 passed when the readiness report was explicitly transferred into the selection node within the same workflow.

This indicates that request-scoped readiness propagation works, but the expected durable model-readiness persistence/readback path is not demonstrated. Trace the Worker environment's Supabase REST configuration, model row identity, persistence fallback, catalogue RPC and readiness metadata mapping. Do not report persistence as successful when no model row was updated unless the operation explicitly documents request-scoped-only behavior.

### N4 — provider failure diagnostics are incomplete

Scenario 10 returned a useful HTTP 404 message for an unknown Google model, but the workflow debug `neuraDiagnostics` fields for selected provider, alias, model ID and HTTP status were null. Propagate sanitized structured failure data into the node error and workflow debug envelope.

### N5 — model listing provider filter needs a defined contract

Scenario 2 supplied `providerId: cloudflare` to `list_models`, but the returned catalogue preview contained Hugging Face entries. Determine whether `list_models` should accept provider/account filters. If supported, apply them and test them; if not, reject or document unsupported filters instead of silently ignoring them.

### N6 — catalogue visibility is not account-plan entitlement

Cloudflare's live catalogue listed `@cf/thinkingmachines/inkling-2-small`, but actual inference returned provider error 5035 stating the model is unavailable on the configured Workers Free plan. Preserve the distinction between catalogue-visible and account-entitled/verified-ready. Readiness must be the authoritative selection gate and should expose the account-specific reason.

## Confirmed passing behavior

- A real smaller model (`gemini-2.5-flash-lite`) works through direct inference and delegated prompt.
- A full readiness → explicit selection → upstream model selection → inference chain works inside one workflow.
- Different model IDs can be explicitly selected and executed; provider account failover is visible in traces.
- Brain context → direct inference works.
- Two-node sequential inference and ordinary typed edge transfer work.
- Strict JSON output works.
- Missing Brain and empty prompt guards work.
- Cycle rejection works at composition time.
- Paid providers were skipped because `includePaid: false`.

## PR implementation scope

Use the existing Neura and Techne implementation; do not create a parallel provider registry, model registry, readiness store, inference adapter or workflow engine.

1. Fix delegated-prompt context normalization/injection.
2. Fix fan-in mapping semantics and debug receipts.
3. Repair readiness persistence/readback across separate workflow runs, or explicitly redesign and document the readiness scope if durable persistence is not intended.
4. Preserve structured provider failure diagnostics through the workflow error/debug path.
5. Define and implement model-list filtering semantics and account-entitlement reporting.
6. Add deterministic unit/integration tests for the above, including mixed success/failure, multiple aliases, multiple models, edge fan-in, prompt isolation, stale readiness, unsupported/entitlement-denied models and secret redaction.
7. Repeat controlled live tests: small-model delegated execution, multiple model/provider selection, readiness → selection → inference, three-LLM planner/implementer/reviewer, context nonce, and two-worker fan-in.
8. Keep the rapid path independent of WorkSockets and Vision/Goal planning.

## Relevant files inspected

- `tools/atax-mcp/neura-workflow-adapters.mjs`
- `tools/atax-mcp/capability-workflow-service.mjs`
- `tools/atax-mcp/model-readiness.mjs`
- `tools/atax-mcp/intelligence-routing.mjs`
- `tools/atax-mcp/neura-rapid-workflow-delegation.test.mjs`
- `docs/architecture/neura-workflow-nodes.md`
- `docs/neura/NEURA_LIVE_PROVIDER_AND_MODEL_READINESS_FOUNDATION.md`

## Verification boundary

These are live ATAX MCP tests and repository-source inspections. The new PR's local Node test suite has not yet been executed in this session. The completing agent must run the focused tests and the repository test command in an authorized agent runtime, then repeat the live acceptance campaign after fixes.


---

## Post-Fix Resolution, Extended Verification & Live Acceptance Addendum (2026-12-22)

### Root Causes Fixed (Bugs N1–N6)

1. **Bug N1 (`delegated_prompt` drops upstream workflow context)** — Fixed in `tools/atax-mcp/neura-workflow-adapters.mjs` and `tools/atax-mcp/context-service.mjs`.
   - `executeNeuraIntelligenceNode` (`delegated_prompt`) now collects and normalizes incoming `contextInputs`, `context`, `brainContext`, and `input` via `normalizeCrossModuleContextInput` and forwards `upstream_context` into `executeDelegatedPrompt`.
   - `executeDelegatedPrompt` embeds bounded, secret-redacted `upstream_workflow_context` inside `<retrieved_atax_context>` (preserving the `<untrusted_user_prompt>` prompt-injection boundary and reserving budget so verbose Brain context cannot truncate upstream workflow context).
2. **Bug N2 (Fan-in silently overwrites upstream payloads)** — Fixed in `tools/atax-mcp/capability-workflow-service.mjs` and `shared/capability-workflow-contract.mjs`.
   - Exported `FAN_IN_COLLECTION_TARGET_FIELDS` (`context`, `contextInputs`, `inputs`, `input`, `items`, `sources`, `results`, `outputs`, `messages`, `evidence`, `artifacts`, `workerOutputs`, `fanIn`).
   - `validateWorkflowDefinition` now rejects ambiguous duplicate edges targeting the same scalar field unless the field is a collection target or explicitly opts in via `mergeStrategy: "array"` or `fanInMode: "collect"`.
   - `buildNodeInput` deterministically aggregates multi-edge fan-in payloads into a bounded array (max 64) of `{ sourceNodeId, edgeId, sourceField, value }` objects in edge-declaration order, accurately surfaced in `atax_workflow_debug`.
3. **Bug N3 (Readiness persistence across independent workflows)** — Fixed in `tools/atax-mcp/model-readiness.mjs`.
   - Root cause: Cloudflare Worker `loadMcpRuntimeConfig` intentionally excludes `ATAX_SUPABASE_URL` / `ATAX_SUPABASE_SECRET_KEY`, causing `getSupabaseRestConfig(env)` to return `null` while `db.rpc` succeeded for account snapshots (`accountSnapshotsUpdated: 1`, `updatedRows: 0`, yet `persistence.ok` falsely returned `true`).
   - Added canonical RPC fallback using existing allowlisted RPCs `atax_intelligence_model_catalog_v2` (read) and `atax_intelligence_model_catalog_live_sync_v2` with `probed_providers_in: []` (write).
   - Added explicit `persistence.durable`, `persistence.scope` (`durable_supabase` vs `request_only`), and `persistence.channel` (`supabase_rest` | `supabase_rpc` | `none`), and ensured `persistence.ok` is `false` when catalog rows fail to persist.
4. **Bug N4 (Incomplete failure diagnostics)** — Fixed in `tools/atax-mcp/inference-tools.mjs`, `tools/atax-mcp/neura-workflow-adapters.mjs`, and `tools/atax-mcp/capability-workflow-service.mjs`.
   - `callInferenceProvider` now attaches `providerId`, `alias`, `model`, `httpStatus`, and `providerErrorCode` (including Cloudflare `data.errors[0].code`) to provider errors; `executeWeightedInference` attaches `failoverChain` to exhausted `lastError`.
   - Node execution catch blocks preserve redacted `failure`, `errorCode`, `errorDetails`, and `failoverChain` on the node trace, and `debugWorkflowRun` populates `neuraDiagnostics` (`selectedProvider`, `accountAlias`, `modelId`, `httpStatus`, `errorCode`, `failureStage`, `retryable`, `failoverChain`, `failure`) even when `outPayload` is `null`.
5. **Finding N5 (`list_models` filter semantics)** — Fixed in `tools/atax-mcp/neura-workflow-adapters.mjs`.
   - `list_models` now enforces `providerId` / `providerIds` and `alias` / `accountAlias` filters (including account-specific readiness when combined with `onlyVerifiedReady: true`) and reports `filtersApplied`.
6. **Finding N6 (Catalogue visibility vs account entitlement)** — Fixed in `tools/atax-mcp/model-readiness.mjs` and `tools/atax-mcp/inference-tools.mjs`.
   - Added `'entitlement_denied'` to `READINESS_STATUSES`; `classifyProviderFailure` classifies Cloudflare error `5035` / Workers Free plan restrictions as `readinessStatus: 'entitlement_denied'`, `code: 'ENTITLEMENT_DENIED'`, `entitlementDenied: true`, `retryable: false`, `providerErrorCode: 5035`.

### Local Automated Verification (Branch `test/neura-rapid-workflow-regression-foundation`)

- `NODE_OPTIONS=--experimental-global-webcrypto node --test tools/atax-mcp/neura-rapid-workflow-delegation.test.mjs`: **18/18 passed** (0 failed).
- `NODE_OPTIONS=--experimental-global-webcrypto node --test tools/atax-mcp/*.test.mjs`: **803/803 passed** across all 94 MCP test files (0 failed).

### Controlled Live Acceptance Workflows (`includePaid: false`)

Note: Live workflows executed against the deployed Cloudflare Worker (serving `main` prior to merging PR #2051); post-fix N1–N6 behavior is verified in the local branch suite above and will take effect in production once PR #2051 is merged and deployed.

- **Probe → Policy Model Rank → Small-Model Coder → Second-Model Reviewer (`w_fR6H45RGiyb3` / `r_nNtuCFE1R2R7`)**:
  - `probe_google` (`google:R1`, `verify_readiness`): 50 models discovered, 30 chat-capable, 4 verified ready (`gemini-3-flash-preview`, `gemini-3.1-flash-lite-preview`, `gemini-3.5-flash-lite`, `gemini-flash-lite-latest`).
  - `select_small_model` (`neura_model_rank`, `selectionMode: "policy"`): selected `google/gemini-3-flash-preview` on `google:R1` (`routingScore: 100.02`, `suitabilityFit: 1`).
  - `coder_small_model` (`neura_llm_inference`, `selectionMode: "upstream_selection"`): executed on `google:R1` / `gemini-3-flash-preview` (HTTP 200).
  - `reviewer_second_model` (`google:R2` / `gemini-2.5-flash-lite`, HTTP 200): inspected actual upstream output across edge `e_coder_reviewer`.
- **Multi-Provider + Multi-Model + Multi-Alias Delegated Coding & Dual Review (`w_89mKb96JLZbz` / `r_6U60rCOda-bU`)**:
  - `coder_google_r1` (`google:R1` / `gemini-2.5-flash-lite`, HTTP 200, 1498ms): generated pure JS `parsePositiveInt(value, fallback = 1)` as JSON.
  - Fan-out to `reviewer_google_r2` (`google:R2` / `gemini-3.5-flash-lite`, HTTP 200, 4542ms, verdict `APPROVED`) and `reviewer_groq_default` (`groq:SUNILGOVINDA` / `openai/gpt-oss-120b`, HTTP 200, 837ms), both inspecting the actual transferred `parsePositiveInt` implementation via `atax_workflow_debug`.
