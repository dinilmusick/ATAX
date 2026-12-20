# Gravity Shared Compute Integration Hardening

## Status and intent

This document defines the implementation contract for completing the shared Gravity-routed compute substrate across Ferna, Terra, and Hydra.

The intended architecture is **one shared pool of provider accounts and execution resources**, routed by the standalone Gravity engine. Ferna and Terra do not own separate compute pools. They submit workloads with different requirements and consume the same resource catalogue and account inventory.

- **Ferna** owns software-development workflows and Furnace lifecycle.
- **Terra** owns deployment and Burrow lifecycle.
- **Gravity** is the authoritative resource discovery, eligibility, selection, and fallback engine.
- **Hydra** owns storage placement, replication, integrity, and recovery, using Gravity's storage routing profile.
- **Techne** orchestrates workflows; it must not become a competing provider allocator.

This PR establishes the contract and acceptance plan. The implementation agent must trace and complete production call paths, add tests, and update this document with verified outcomes. A routing policy declaration or mocked selection test is not evidence of production integration.

## 1. Shared resource model

Gravity must resolve all configured provider accounts and resource instances from the canonical account/credential and resource-discovery sources. Do not introduce a second account registry or duplicate provider credentials in Ferna or Terra.

Each discovered resource must expose, where supported: provider and account identity (opaque identifiers; never expose credentials); resource kind and capabilities; region, architecture, runtime, and supported workload types; available capacity, concurrency, quota, and usage; health and last successful probe; cost signals where available; lifecycle capabilities (ephemeral, persistent, deploy, build, execute); restrictions and explicit exclusions.

Provider registration is not proof of account connectivity or capacity. Missing, stale, unhealthy, unauthenticated, or quota-exhausted resources must be marked ineligible with an observable reason. Discovery/probe failures must fail closed for that resource without hiding other eligible resources.

Multiple accounts for one provider are separate candidates. Selection and fallback must not pin all workloads to the first account or repeatedly exhaust one account while healthy alternatives remain.

## 2. One Gravity routing contract

Ferna and Terra must call the same standalone Gravity engine and shared routing contract. Domain-specific profiles express workload requirements; they must not reimplement provider scoring or maintain independent allocators.

Required routing stages:

1. Normalize a workload request and assign a stable execution/request ID.
2. Discover eligible resources and account instances.
3. Apply hard constraints and exclusions before scoring.
4. Evaluate compatibility, health, capacity, quota, concurrency, region, cost, latency, and policy preferences.
5. Select and reserve/claim a resource atomically where supported.
6. Dispatch through the provider adapter.
7. Persist the selected provider/account/resource, decision rationale, timestamps, and execution state.
8. Release capacity/reservations and record actual usage.
9. On retryable failure, re-evaluate through Gravity; do not blindly retry the same failed resource.
10. Return a structured result with provenance and actionable failure details.

Use stable typed contracts and explicit profile IDs. Keep routing deterministic for equivalent inputs where policy allows. Add decision traces that explain eligible candidates, exclusions, scores, selection, and fallback without exposing secrets.

## 3. Ferna: Furnace and development workloads

Ferna is responsible for creating and operating stack-tailored Furnaces. A Furnace is a development environment, not a provider router.

All actual Furnace provisioning and execution operations must obtain a Gravity decision and dispatch through the selected provider adapter. This includes, as applicable: provision, inspect, start, stop, and destroy Furnace; repository checkout and synchronization; command/script execution; build, test, lint, and packaging; development sandbox sessions and artifacts.

The current direct ATAX Remote/Supabase job path may remain as a provider adapter, but it must not bypass Gravity selection. A direct worker-first or first-eligible-shard selection is not acceptable as the general dispatch policy.

Ferna stock capabilities and user-defined software-development capabilities (skills, scripts, repositories, and tools) must remain represented as Ferna workflow nodes. They submit work to the Furnace through the normal Techne workflow path.

## 4. Terra: Burrow and deployment workloads

Terra owns Burrow lifecycle and deployment semantics. It consumes the same Gravity resource catalogue and account inventory as Ferna, using Terra-specific workload profiles.

All actual deployment and eligible runtime operations must route through Gravity, including, as applicable: create/provision Burrow; deploy/redeploy an application or repository; configure runtime and environment; inspect health and deployment status; scale, restart, stop, and destroy; attach persistent storage and deployment artifacts.

Gravity must distinguish ephemeral build/sandbox resources from persistent application hosting. For a persistent Burrow, prefer resources that explicitly support the required lifecycle, availability, networking, persistence, and runtime model. A provider must not be selected merely because it can execute a short-lived container.

## 5. Shared providers, different workload policies

Ferna and Terra may both use the same provider/account, but each request must be evaluated against its own requirements. Examples:

- Daytona/E2B/container sandboxes: development or eligible sandboxed runtime according to provider capability.
- SnapDeploy and comparable container platforms: build/test or persistent deployment only where supported.
- Cloudflare/Vercel and other hosting providers: persistent hosting and edge/runtime workloads; build operations only where explicitly appropriate.
- Railway and comparable platforms: development, build, or deployment only when the resource supports the requested lifecycle.
- ATAX Remote: eligible local/remote development or runtime execution through its provider adapter.
- CI/CD providers: repository-scoped build, test, packaging, and deployment jobs when explicitly appropriate.

The catalogue must be driven by real provider adapters and account capabilities, not by a static assertion that every provider supports every workload. Do not invent provider capabilities.

## 6. CI/CD and GitHub safety boundary

Repository CI/CD is a workload destination, not the general-purpose execution substrate for Techne workflows.

- CI/CD may be selected for repository-specific build, test, lint, packaging, release, and deployment jobs.
- General Techne orchestration and unrelated workflow execution must not be routed into repository CI.
- GitHub-hosted CI must not be used as a generic compute fallback.
- The historical public-repository bridge (creating a public repository and cloning a private repository into it) is a last-resort compatibility path only.
- That bridge must be disabled by default, require explicit user-facing approval for the exact proposed operation, disclose repository/data exposure and provider/account, and use narrowly scoped credentials.
- Preserve and test existing expiration, cleanup, retention, and account-distribution safeguards. Do not weaken them or silently rotate through accounts to evade provider limits.
- If approval is unavailable, denied, expired, or ambiguous, fail closed and offer a safe alternative.

Legacy FMRL compatibility code may remain only as a thin adapter for the explicitly approved bridge or a documented migration path. It must not make independent compute-routing decisions.

## 7. Hydra: preserve verified recovery points

Hydra remains responsible for storage correctness and recovery. Gravity may choose eligible storage resources, but it must not weaken Hydra's primary/mirror policy, independent-provider requirements, integrity checks, or last-known-good protections.

Critical invariant: **Never discard or overwrite the metadata reference to an existing verified replica until a replacement replica has been written, independently verified, and durably committed.**

For asset updates and mirror replacement:

1. Snapshot the complete previous verified replica metadata.
2. Write the new primary and candidate replica without mutating the old verified reference.
3. Verify object existence, byte size, and SHA-256 (or the repository's stronger canonical integrity contract).
4. Durably commit the replacement replica metadata.
5. Only then retire the old replica reference/object according to retention policy.
6. If any step fails, preserve the old verified replica and mark the new write degraded/pending.

Do not null mirrorObjectKey, mirrorVerifiedAt, or equivalent fields on a failed replacement if they refer to the last verified copy. Preserve the complete replica record, including provider/account, shard, object key, checksum, size, verification time, and status.

Add regression tests for failed replacement, concurrent writes, stale metadata, partial commits, provider outage, and restore from the preserved prior replica. Restore must independently verify the recovered bytes.

Expose protection state clearly: primary-only, primary plus verified mirror, additional physical replica, degraded, pending, or unrecoverable. Never report a backup as verified merely because a write was attempted.

## 8. Observability, recovery, and security

Every workload must have a traceable lifecycle across Techne, Ferna/Terra, Gravity, provider adapter, and persisted result. Include request/workflow/execution IDs; profile and normalized requirements; candidate inventory and exclusion reasons; selected provider/account/resource (non-secret identifiers); dispatch and provider operation IDs; state transitions and timestamps; retry/fallback history; usage/cost data when available; final artifact/result references.

Enforce idempotency for provisioning and dispatch. Define timeout, cancellation, lease expiry, orphan cleanup, and uncertain-outcome behavior. Never automatically repeat a non-idempotent provider write after an ambiguous response without first reconciling provider state.

Credentials remain in the canonical secret/account system and must never appear in logs, traces, workflow outputs, or PR fixtures.

## 9. Required test matrix

Add unit, contract, integration, and failure-injection tests. Tests must distinguish mocked routing from real provider adapter execution.

### Gravity
- multiple accounts for the same provider;
- unavailable credentials, stale probes, provider outage;
- quota and concurrency exhaustion;
- incompatible runtime/architecture/region;
- hard exclusions and CI/CD boundary;
- deterministic selection and fallback;
- reservation/claim races and idempotency;
- partial discovery failure without suppressing healthy providers.

### Ferna
- real service call invokes Gravity;
- Furnace provisioning and command execution dispatch to selected provider;
- remote-worker execution is a Gravity-selected adapter, not a bypass;
- repository build/test uses eligible CI only for repository-scoped work;
- provider failure triggers re-evaluation and preserves execution identity;
- artifacts and execution evidence are persisted.

### Terra
- real service call invokes Gravity for deployment;
- persistent Burrow rejects ephemeral-only resources;
- provider-specific deploy/health/lifecycle adapters are exercised;
- redeploy, restart, scale, cancellation, and cleanup are covered;
- provider failure triggers safe fallback or explicit failure without duplicate deployment.

### Hydra
- primary and independent mirror policy;
- replacement failure preserves previous verified replica;
- checksum/size mismatch is rejected;
- interrupted metadata commit cannot lose last-known-good reference;
- restore from previous replica succeeds after replacement failure;
- provider/account outage and capacity exhaustion are observable.

### End-to-end
Demonstrate a repository workflow that builds through an eligible development/CI resource, deploys through a suitable persistent hosting resource, records provenance, and verifies Hydra recovery. Include at least one provider outage/fallback scenario. Where live provider credentials are unavailable, mark the test as blocked/not run; do not substitute a mock and claim live verification.

## 10. Acceptance criteria

This work is complete only when:

- Ferna and Terra invoke the same Gravity engine in their production execution paths.
- Both use the same dynamically discovered provider-account inventory.
- Workload-specific profiles select only compatible resources.
- Real provider adapters dispatch the selected operations.
- No legacy independent allocator remains in a normal execution path.
- Repository CI is restricted to appropriate repository workloads.
- The public-repository bridge remains explicitly approved, fenced, auditable, and last-resort.
- Hydra preserves the last verified replica through failed replacement and partial-write scenarios.
- Backup restore is tested and checksum-verified.
- Unit, contract, integration, and failure-injection suites pass.
- Live provider tests are reported separately from mocked tests.
- Documentation and observability expose actual routing decisions and degraded states.

## 11. Implementation-agent instructions

Start from the latest main and inspect the current implementation; do not assume this document's observations are still accurate. Trace actual call sites and update the plan when the repository has changed. Reuse existing contracts and adapters where correct. Avoid parallel routing engines, duplicate account registries, speculative provider support, broad unrelated refactors, and weakening security/retention safeguards.

Implement the smallest coherent changes that satisfy the acceptance criteria. Run targeted tests first, then the full relevant suites. Report exact commands, results, skipped tests, provider credentials unavailable, and remaining risks. Do not claim live end-to-end success without a real provider execution and verified result.


## Provider account catalog organization

The provider-account create and edit selectors must share one canonical category map from `src/libraries/providerCatalog.ts`. The UI groups are:

- **Repo & CI:** GitHub, GitLab, Bitbucket, and Gitea.
- **CI:** CircleCI, Azure DevOps, AppVeyor, Semaphore, and Buildkite.
- **Cloud Compute:** cloud runtimes and execution providers, including Cloudflare, Vercel, Daytona, E2B, SnapDeploy, Modal, Blaxel, Fly, Railway, Render, Northflank, Koyeb, Google Cloud, and Oracle Cloud.
- **Storage:** Backblaze B2 and Tigris.
- **Databases:** Neon and Turso.
- **Backend Platforms:** Supabase and Firebase.
- **AI & Inference:** inference-only providers.
- **Platform Integrations:** Google, Gmail, and Meta.

The catalog must fail visibly during development if a registered provider has no explicit category. Do not silently put unknown providers into a generic infrastructure bucket. Both account creation and account editing must use the same group builder. Adding a provider requires adding it to the canonical manifest, its category, authentication/identity probe and capability-specific adapter; a UI-only entry is not a working integration.


## Provider credential expiration and rotation alerts

Credential expiry is part of the provider-account lifecycle and applies to both newly added and already configured accounts.

### Data model and ownership

- Store an optional `expires_at` timestamp against the credential record in the canonical private credential vault (prefer `atax_private.provider_credentials`, not an unvalidated UI-only metadata field). Existing credentials remain valid and have a null expiry until an owner sets one.
- Expose a safe `expiresAt` field in authorized provider-account summaries. Never expose credential material or secret-bearing metadata.
- Use an explicit UTC timestamp internally. The UI may accept a calendar date in the user's local timezone, but must normalize it consistently and display the effective date/time and timezone.
- Expiry is distinct from last verification, OAuth access-token refresh expiry, credential rotation time, account disablement, and FMRL/workspace TTL. Do not conflate these lifecycle clocks.
- Expiry can be set, changed, or cleared for an existing account without replacing or re-submitting its secret. It must be possible to set expiry during account creation as well.
- Changes must be owner-authorized, scoped to the exact provider/account alias and credential version, audited, and concurrency-safe. Updating an expiry date must not rotate, reveal, or rewrite the secret.

### UI and MCP surface

- Account tiles show a clear expiry state: no date configured, expiring soon, expired, or current. Show the date and a path to edit it.
- The account create/edit flow supports setting or clearing expiry. Existing account tiles must provide an expiry-only edit operation that does not require a new credential.
- Expose equivalent read and write operations through the ATAX MCP capability/workflow interface so an agent can list expiry state and set, update, or clear it for an existing account. Use the same backend service and authorization rules as the UI; do not create a second expiry store or bypass the Vault.
- MCP responses return only account identity, expiry state, and safe audit/result fields—never secret values.

### Alerting and rotation lifecycle

- Generate advance alerts at configurable lead times. Initial defaults: 30, 14, 7, and 1 day before expiry, plus an expired alert. Avoid duplicate alerts for the same account, credential version, expiry timestamp, and threshold.
- Alerts identify the provider and account alias, expiry date, urgency, and the action to rotate/update the credential. Never include the credential itself.
- Deliver alerts through the existing ATAX notification surface and expose the same pending/overdue state to the account tiles and MCP interface. Use a durable scheduled/periodic evaluation mechanism already supported by ATAX; do not add an in-process timer or assume a resident agent.
- Recompute or invalidate pending alerts when an expiry is changed or cleared, a credential is rotated/revoked, or the account is deleted. Keep an audit trail of alert creation and acknowledgement/dismissal.
- Expiration is advisory by default: do not automatically disable an account, revoke a provider key, or interrupt running workloads solely because the configured date has passed. Provider-specific hard expiry or revocation is a separate verified state. Surface expired credentials as urgent and require explicit owner action unless an independently verified provider response establishes that the credential is invalid.

### Acceptance and tests

- Migration safely adds nullable expiry support without breaking existing accounts or changing existing secret material.
- Existing accounts can receive, change, and clear expiry through both UI and MCP without credential re-entry.
- New account creation can set expiry in the same flow.
- Alerts fire once at each configured threshold, remain durable across Worker restarts, and do not duplicate under concurrent evaluation.
- Changing expiry, rotating credentials, revoking credentials, and deleting accounts correctly reconcile outstanding alerts.
- Tests cover UTC/local-date boundaries, leap days, DST transitions, null expiry, already-expired dates, concurrent updates, stale credential versions, authorization failures, and secret redaction.


## Repository audit snapshot (2026-12-20)

This section records what was verified in the current branch and must not be read as acceptance evidence for production routing.

### Existing foundations found

- A standalone provider-independent Gravity Engine exists under `shared/gravity/` with a profile registry and routing domains for compute, AI inference, intelligence, hosting, and storage.
- `shared/gravity-policy.mjs` declares domain profiles for Ferna Furnace, Terra Burrow, Neura AI inference, Neura intelligence, and Hydra storage, including hard exclusions and fallback policy metadata.
- Hydra's production service imports and calls `routeStorageOperation` and `routeStoragePlacement` from `tools/atax-mcp/gravity-router.mjs`; this is a concrete production integration, though the legacy storage selector should still be assessed against the canonical engine contract and Hydra integrity invariants.
- Ferna and Terra expose Gravity policy/profile metadata in their shared element contracts and workflow adapters.
- Existing AI inference has weighted account rotation and provider failover in `executeWeightedInference`.

### Critical gaps verified

- `executeWeightedInference` in `tools/atax-mcp/inference-tools.mjs` builds inference candidates and chooses them using `selectWeightedAccount` and `rankWeightedAccounts` from `weighted-rotation.mjs`. It does not invoke `createAtaxGravityEngine`, `routeComputeExecution`, or a Gravity inference decision. The Neura inference profile is declared and registered in `shared/gravity-policy.mjs`, but this is not proof that production inference uses it.
- `createAtaxGravityEngine` is defined in `shared/gravity-policy.mjs`; repository search found its use in Gravity reconciliation tests, not a production request path. The current compute production call sites found in `server/supabaseVault.ts` and `tools/atax-mcp/unified-tools.mjs` call `routeComputeExecution`, whose implementation directly uses `selectBestAccountForCapability` and its own fallback selection. It stamps a Gravity profile ID on the result but does not dispatch through the standalone engine's profile registry.
- Ferna and Terra profile declarations and workflow adapters are not sufficient proof that every provisioning, execution, deployment, runtime lifecycle, and fallback operation obtains and obeys a real Gravity decision. Each production service call path and provider adapter still needs tracing and integration tests.
- Provider profile preferences include provider identifiers that differ from some canonical account/provider manifest identifiers. These mappings and adapters must be reconciled explicitly; a preference string alone does not create a routable resource.
- The current PR changes only provider catalog UI grouping and documentation. It does not modify Gravity engine dispatch, provider discovery, AI inference selection, Ferna/Terra production dispatch, Hydra storage routing, or credential expiry implementation.

### Required next implementation work

1. Make the standalone Gravity engine and its profile registry the actual decision authority for compute, hosting, AI inference, and storage. Keep workload-specific profiles but remove parallel selectors from production paths.
2. Migrate AI inference account selection and rotation into the Neura inference Gravity profile. Preserve model compatibility, provider/account health, usage and quota freshness, cost/latency scoring, 429 cooldowns, weighted distribution, account isolation, and safe failover. Persist decision provenance and distinguish provider-level from account-level failures.
3. Trace every Ferna Furnace and Terra Burrow lifecycle operation from public service entrypoint to adapter dispatch. Require a Gravity decision before each provider operation; prohibit direct-worker or first-account bypasses except explicit, documented local-only constraints represented in the profile.
4. Reconcile provider IDs, capability contracts, discovered resources, and adapter registrations across the canonical provider manifest and each domain profile. Missing adapters or unverified capabilities must be ineligible, not merely preferred.
5. Verify Hydra storage placement and operations use the same canonical Gravity engine contract without weakening Hydra's last-known-good replica, checksum, independent-provider, or restore protections.
6. Add production-path integration and failure-injection tests proving the engine was invoked, the correct profile was used, the selected provider/account was the one dispatched, and fallback re-ran the Gravity decision. Tests using mocked resources must be labelled as mocked; live provider verification must be reported separately.
7. Implement the previously specified credential-expiry data model, UI/MCP operations, durable alerts, and lifecycle reconciliation; these are currently specification only.

**Audit conclusion:** The repository has meaningful Gravity foundations and several domain policies, but the requested end-to-end hardening is not complete. In particular, AI inference rotation is not yet Gravity-routed in production. Do not merge or describe this PR as completing shared Gravity hardening until the production paths and acceptance tests above are implemented and verified.
