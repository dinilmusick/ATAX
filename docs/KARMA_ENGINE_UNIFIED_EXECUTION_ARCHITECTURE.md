# Karma Engine — Unified Workload Execution Contract

Status: Foundational architecture contract and implementation handoff.
Scope: ATAX compute execution unification across the existing shared Gravity resource pool.
This document defines the canonical direction and acceptance contract. It does not claim that every provider adapter or production call path has already been migrated.

## 1. Purpose

Karma is the single provider-independent execution interface for ATAX workloads.

A caller supplies a workload and receives a normalized execution result. The caller does not need to know whether the workload ran on an ATAX Remote machine, a cloud sandbox, a non-repository CI runner, a provider-native runtime, or another eligible execution environment.

The boundary is:

- Gravity answers: **where should this workload run?**
- Karma answers: **how do we deliver, execute, observe, and return the result?**
- The selected provider adapter performs provider-specific transport and lifecycle operations.
- The provider performs the actual computation.

Karma must not become a second resource selector. It consumes Gravity's decision and must not maintain its own provider catalogue, account inventory, quota model, scoring, or fallback policy.

## 2. Canonical API

All ATAX modules and workflow nodes should converge on one public execution contract. The initial API shape is:

```ts
interface KarmaEngine {
  execute(request: KarmaExecutionRequest): Promise<KarmaExecutionReceipt>;
  get(executionId: string): Promise<KarmaExecutionReceipt>;
  logs(executionId: string, options?: KarmaLogOptions): Promise<KarmaLogPage>;
  cancel(executionId: string, reason?: string): Promise<KarmaExecutionReceipt>;
  collect(executionId: string): Promise<KarmaExecutionResult>;
}
```

The minimal caller path is:

```ts
const result = await karma.execute({
  workload: {
    kind: "code",
    source: { inline: sourceCode },
    runtime: "node",
    entrypoint: "index.mjs",
    args: ["--check"]
  },
  requirements: {
    architecture: ["x64", "arm64"],
    network: "outbound",
    persistence: "ephemeral"
  },
  policy: {
    profile: "techne.transient-code"
  }
});
```

This is a proposed contract example, not an existing deployed API.

### Request model

The request must support:

- A workload descriptor: code, script, command, build/test job, or a packaged artifact.
- Source input: bounded inline source or immutable artifact/repository references.
- Runtime and entrypoint requirements, arguments, working directory, and resource constraints.
- Environment values and secret references. Raw credentials must never be embedded in persisted requests, logs, or receipts.
- Execution policy/profile, timeout/deadline, retry policy, idempotency key, and cancellation behavior.
- Optional hard target constraints when the caller has a legitimate explicit target requirement. Otherwise Gravity selects the target.

The contract must distinguish code execution from deployment operations. A deployment request can use Karma's execution lifecycle, but it must preserve the provider's deployment semantics and persistent-resource identity rather than pretending a deploy is an ephemeral shell command.

### Result model

Every execution returns a normalized receipt with, where applicable:

- execution ID, status, timestamps, and correlation to workflow/run/node IDs;
- selected provider, opaque account/resource identifiers, and Gravity decision provenance;
- exit code, bounded stdout/stderr or log references, structured outputs, and errors;
- artifact references and checksums;
- resource usage, attempt count, and verification metadata.

Statuses must be explicit and provider-neutral: accepted, queued, preparing, running, succeeded, failed, cancelled, timed_out, or unavailable. Provider-specific states remain available as redacted diagnostic metadata.

## 3. Execution lifecycle

The common lifecycle is:

1. Validate and normalize the workload request.
2. Resolve the appropriate consumer profile and immutable requirements.
3. Ask Gravity to discover, filter, score, and select an eligible resource.
4. Resolve credentials only inside the selected adapter through the existing ATAX Vault/account broker.
5. Stage source and input artifacts using bounded payloads or secure artifact references.
6. Prepare the target runtime and submit the workload.
7. Persist the provider execution identity and normalized receipt.
8. Expose status and bounded logs through the common Karma API.
9. Collect outputs and artifacts, verify ownership/checksums/schema/size, and normalize the final result.
10. Release reservations and record usage. On retryable failure, return to Gravity for a fresh placement decision rather than blindly retrying the failed resource.

Long-running work is asynchronous. The initial execute call may return an accepted receipt; it must not depend on the original MCP Worker request remaining alive.

## 4. One compute pool, capability-qualified adapters

All modules consume the same canonical Gravity resource catalogue and provider-account inventory. A provider is eligible only when its real adapter and connected account advertise the requested capability. Registration alone is not proof of execution support.

Karma adapters should implement a common internal lifecycle, with optional operations explicitly declared:

- `capabilities`: workload kinds, runtimes, platforms, limits, persistence and supported operations;
- `prepare`: validate target and stage inputs;
- `submit`: start the workload and return provider execution identity;
- `get`: normalize current state;
- `logs`: retrieve bounded/paginated output;
- `collect`: retrieve and verify outputs/artifacts;
- `cancel`: request and reconcile cancellation;
- `release`: release leases/reservations and finalize usage where supported.

A provider that cannot implement an operation must advertise that limitation. Karma must not fabricate parity between providers.

### Initial adapter families

| Adapter family | Existing ATAX surface to consolidate | Execution semantics |
|---|---|---|
| ATAX Remote native compute | Local worker tools, worker registry, remote workflow protocol and dispatch | Native machine command/script execution, including macOS, Linux and supported Android operations |
| Cloud sandbox/container | Daytona, E2B and other verified sandbox adapters | Ephemeral isolated runtime, code execution, build/test and artifact collection |
| Non-repository CI | CircleCI, Semaphore, Buildkite, AppVeyor and verified equivalents | External CI job execution for generic build/test/batch workloads |
| Repository-hosted CI | GitHub Actions, GitLab CI, Bitbucket Pipelines, Gitea Actions | Only that repository's own build/test/release lifecycle; never generic Techne compute |
| Provider-native edge/serverless | Cloudflare and other verified edge/serverless adapters | Provider-specific deployment or bounded runtime operations supported by the platform |
| Persistent hosting/compute | Vercel, Cloudflare, Railway, Fly, Render and other verified hosting adapters | Deploy, inspect, restart, scale and manage persistent application/runtime resources |

The table is an adapter inventory target, not a claim that all listed providers currently support every operation.

### Hard policy boundaries

- GitHub Codespaces is categorically excluded. Do not add it as a Karma adapter, Gravity candidate, fallback, or compute resource.
- Repository-hosted CI is not general-purpose compute. It is eligible only for jobs scoped to the owning repository's build/test/release lifecycle.
- Supabase is the durable state/event substrate, not the general compute fleet. Supabase Edge Functions are limited to exceptional lightweight operations and must not host heavy execution, decomposition, orchestration, or long-running jobs.
- FMRL remains a separately governed, explicitly approved last-resort path. It is not a default Karma adapter or automatic fallback.
- ATAX Remote native processing is a first-class execution target, not a special bypass. It must be selected through Gravity and invoked through Karma like every other provider family.

## 5. Consolidate existing pathways; do not create a competing stack

The implementation must inventory and reuse the current components, including:

- Gravity engine, resource sources, provider manifests, shared provider accounts, quota/health/usage signals and decision provenance;
- `shared/distributed-workflow-contract.mjs` and `tools/atax-mcp/distributed-workflow-dispatcher.mjs`;
- `tools/atax-mcp/capability-artifact-dispatcher.mjs` and its non-repository CI/Remote dispatch paths;
- ATAX Remote worker/job stores, worker protocol, local worker tools and remote workflow adapters;
- existing provider-native deployment and runtime adapters used by Terra/Ferna;
- existing Techne workflow receipts, durable checkpoints, dispatch records and event-driven consumers.

Do not create a second provider registry, account registry, credential store, resource pool, workflow engine, durable dispatch table, global scheduler, or competing queue. Introduce a Karma facade/contract that composes and progressively migrates these existing mechanisms.

The current architecture documentation already establishes one shared Gravity pool and a durable event-driven workflow lifecycle. Karma must implement the workload execution boundary within that architecture, not replace it.

## 6. Module integration

- Techne submits each ready execution unit through Karma; Techne retains graph semantics, dependency resolution and workflow state.
- Ferna submits development, repository, build, test, packaging and interactive workspace workloads through Karma.
- Terra submits build/deploy/runtime lifecycle operations through Karma while retaining Burrow and persistent-hosting semantics.
- Hydra may submit bounded transfer, hashing, sync and reconciliation jobs through Karma; Hydra retains storage placement and replication authority.
- Other modules use the same API for executable workloads rather than calling provider-specific execution tools directly.

No module may independently select a provider or maintain a private compute pool.

## 7. Security, reliability and observability

- Provider credentials are resolved server-side through Vault and are never returned to callers or persisted in plaintext.
- Workload inputs, environment, logs and artifacts are subject to owner/tenant authorization and redaction.
- Use stable idempotency keys, leases, fencing tokens and bounded retries to prevent duplicate side effects.
- Persist dispatch intent and execution identity before acknowledging asynchronous acceptance.
- Treat event notifications as wake-up hints; durable records remain the source of truth.
- Validate result ownership, correlation, size, schema and artifact checksums before committing outputs.
- Cancellation is best-effort until the provider confirms terminal state; report the actual state.
- Record Gravity decision provenance, provider adapter version, attempts, timings, usage and actionable failure reasons without leaking secrets.

## 8. Migration sequence

1. Inventory every compute provider, account source, manifest, adapter, direct execution call site, queue, dispatch table and result path. Classify each as native execution, sandbox, CI, edge/serverless, or persistent hosting.
2. Define and test the versioned Karma request, receipt, result and adapter contracts in shared code.
3. Build a Karma facade over existing dispatchers and Remote/CI/provider adapters; do not duplicate their durable stores.
4. Route ATAX Remote native jobs through Gravity then Karma, removing worker-first/first-idle bypasses from general execution.
5. Route non-repository CI and sandbox execution through the same facade, preserving their provider-specific lifecycle and limitations.
6. Route repository CI only for repository-scoped jobs; preserve the hard exclusions above.
7. Integrate Terra persistent hosting/deployment operations without collapsing them into ephemeral command execution.
8. Migrate Techne, Ferna, Terra and eligible Hydra call sites to the common API; retain compatibility shims only during a bounded migration window.
9. Add end-to-end tests for each adapter family, failure/retry/fallback, cancellation, logs, artifacts, secret redaction, authorization and duplicate-delivery safety.
10. Remove superseded direct provider execution entry points once parity is independently verified.

## 9. Acceptance criteria

- One documented and versioned Karma API is the workload-facing execution surface for ATAX modules.
- All eligible compute resources come from the single shared Gravity pool; there is no parallel provider selector or account inventory.
- Every adapter is capability-qualified and tested against the operations it advertises.
- Native ATAX Remote compute, cloud sandbox, non-repository CI, repository-scoped CI, provider-native runtime and persistent hosting have explicit adapter paths behind Karma.
- Gravity selects the provider; Karma does not rescore or override that decision.
- Inputs are staged safely, execution is observable, and results/artifacts are normalized and verified.
- Async execution survives MCP Worker/request restarts through durable records and receipts.
- Retries re-enter Gravity; cancellation and partial failure are reconciled accurately.
- Codespaces is absent; repository CI scope, Supabase lightweight-only policy and FMRL approval restrictions are enforced.
- Existing Techne/Ferna/Terra/Hydra behavior remains covered by regression and end-to-end tests.
- Documentation and tests distinguish verified production integrations from planned adapters. No adapter is called complete based solely on a manifest or mocked routing test.

## 10. Implementation handoff

This PR establishes the architecture foundation. The implementation work should proceed in small, reviewable changes: shared contract and conformance tests first, then adapter consolidation, then module call-site migration. Each stage must include repository tests and evidence from real provider execution where credentials and eligible resources are available. Do not claim full provider parity until each advertised operation has passed its corresponding verification.
