# Hydra Automatic Provider Onboarding & Multi-Mirror Architecture

Status: implementation foundation / agent handoff
Target: `main`
Branch: `feat/hydra-provider-onboarding-multi-mirror`
Scope: Hydra / Hydrive only. Do not change Ferna or Terra compute routing except to preserve their existing provider-capability integration.

## Executive requirement

Hydra must treat connected provider accounts and their storage resources as topology inputs, not as manually-created shard records. When an eligible provider account or storage resource is connected, Hydra discovers its supported storage capabilities, classifies each resource, assigns it to the configured primary or mirror lane, provisions or updates the corresponding shard, validates the provider transport, and reconciles existing assets. Subsequent writes, edits, deletes, restores, and topology changes must be replicated automatically and independently verified.

This request intentionally expands the earlier fixed **one primary + one backup layout** assumption. The target model is **one primary drive plus N explicitly configured mirror drives/lanes**, where each lane can contain multiple compatible provider shards. Do not silently reinterpret Mirror 2 / Mirror 3 as more shards in Mirror 1: they are separately addressable logical mirror lanes with their own policy and health state.

## Verified current-main findings

The following are confirmed from the merged implementation and current source inspected while preparing this foundation:

1. PR #2005 is merged. It enforces a mandatory primary Hydrive and mandatory mirror behavior, introduces analogous shard links, adds Cloudflare R2 account metadata fields, and projects Cloudflare R2 credentials into runtime configuration.
2. PR #2014 is merged. It adds deterministic capacity-aware mirror placement, persisted migration/retry state, safe copy -> verify -> retire redistribution, and a last-verified-backup deletion guard.
3. PR #2014 explicitly documents a major live-provider gap: the live HTTP transport is implemented for GitHub only. Bucket (R2/B2/S3), database (Supabase/Neon/Turso), and physical-worker transports still use the generic in-memory adapter contract and need provider-specific live clients.
4. `server/elements/hydra/adapters.ts` currently exposes one `LiveGitHydraAdapter`; `createHydraAdapterRegistry` defaults bucket, database, and physical categories to `InMemoryHydraShardAdapter`.
5. `HydraService.discoverAccounts()` reads Vault's provider account snapshot and classifies accounts using `HYDRA_PROVIDER_CATALOG`, but this is discovery/display data: it does not provision shards or attach new accounts to a primary/mirror lane.
6. `HydraService.upsertShard()` still requires a caller to supply a role, category, provider, alias, and target namespace. Account connection therefore does not complete Hydra onboarding.
7. `ensureDrive()` currently creates/maintains the primary layout, one `mirror` layout, and a special `physical_mirror` layout. `HYDRA_LAYOUT_ROLES` is currently `primary | mirror | physical_mirror`. This cannot represent independently managed Mirror 2 and Mirror 3 lanes.
8. The provider catalogue already knows bucket providers including Backblaze B2, Cloudflare R2, Tigris, and database providers including Supabase DB and Neon. Catalogue presence is not evidence of a live adapter.
9. The existing deterministic mirror planner chooses a compatible shard within the currently modeled mirror pool. It does not implement account-to-lane routing or account-onboarding reconciliation.

Relevant merged PRs:
- https://github.com/dinilmusick/ATAX/pull/2005
- https://github.com/dinilmusick/ATAX/pull/2014

## Target topology model

### 1. Explicit lanes, not provider-name conditionals

Introduce durable, owner-scoped storage lanes:
- `primary`: canonical owner-controlled source placement.
- `mirror_1`, `mirror_2`, ...: independently configured backup lanes.

A lane is a logical protection destination, not a provider. Each lane contains one or more provider shards per storage category. Multiple shards in the same lane may be distributed using the existing deterministic placement algorithm. Separate lanes represent independent backup policies and failure domains.

Do not hardcode "Cloudflare means mirror 2" or "Tigris means mirror 3" in provider adapters. Resolve placement from persisted owner policy, provider capability, resource metadata, category, and explicit lane assignment. Provider defaults may suggest a lane, but a durable user-configurable routing policy is authoritative.

### 2. Initial policy examples to encode as editable defaults

These are examples from the requested topology, not universal provider rules:

| Storage category | Primary lane | Mirror 1 | Mirror 2 |
|---|---|---|---|
| Object storage | Backblaze B2 | Cloudflare R2 | Tigris |
| Database | Supabase DB | Neon | A separately configured independent database provider |
| Git | GitHub | GitLab | Additional independent Git provider/account when configured |
| Physical | Eligible primary worker | Independent worker/lane | Further independent worker/lane when configured |

The actual assignment must be stored as policy and surfaced in the Hydra UI. A provider account may expose multiple capabilities; create one resource/shard per actual supported storage capability, not one generic shard for the whole account.

Provider-family independence must be validated at the correct failure-domain level. Two accounts from the same provider can diversify account-level risk but do not provide provider-outage independence.

### 3. Resource discovery is separate from credential discovery

A connected account is not necessarily a usable storage shard. For each account:
- Discover provider identity, account ID, capabilities, credential reference, and safe non-secret metadata from Vault.
- Discover actual storage resources (bucket, database/project, Git namespace, or worker volume) using provider APIs where permitted.
- If multiple candidate resources exist, require a user choice only where the resource cannot be safely or deterministically selected. Do not ask the user to manually create a Hydra shard.
- Never infer a bucket name, database, namespace, endpoint, quota, or write permission from an account alias.
- Do not persist raw credentials in Hydra tables, logs, workflow payloads, or UI state.

The account-added / account-updated / account-removed lifecycle must emit a durable reconciliation event or outbox record. Hydra consumes it idempotently. A periodic inventory reconciliation is a repair mechanism, not the only trigger.

## Required implementation work packages

### A. Schema and policy

1. Evolve the existing drive/layout/shard model to support N named mirror lanes without creating a parallel asset registry.
2. Add durable owner-scoped lane policy and provider/category routing rules, including priority, required replica coverage, enabled state, and failure-domain requirements.
3. Keep asset identity and replication records canonical. Add a lane identifier to desired/observed placement and replication records where required.
4. Preserve RLS, owner isolation, service-role boundaries, and zero credential columns.
5. Migrate the current single mirror and special physical mirror without data loss. Existing assets must retain their verified backup until new placements are independently verified.
6. Define behavior for lane removal, disablement, policy changes, capacity exhaustion, and provider-account revocation.

### B. Automatic account and resource onboarding

1. Add a provider-neutral `HydraAccountOnboardingService` invoked by Vault account lifecycle events.
2. Use a provider capability registry to map connected accounts to supported storage categories and adapter factories.
3. Resolve the target lane using persisted routing policy; validate category compatibility and provider independence before provisioning.
4. Discover and provision the actual bucket/database/repository/worker resource. Store only stable provider resource IDs, safe metadata, and Vault credential references.
5. Upsert the shard idempotently. Duplicate events must not create duplicate shards.
6. Probe credentials, read/write access, capacity, object-size limits, checksum semantics, and provider health before marking a shard eligible.
7. On account removal or credential revocation, mark the shard unavailable and safely evacuate its assets before any destructive cleanup.

### C. Real provider transports

Implement and register live adapters, not in-memory substitutes, for each provider/category that Hydra advertises as supported.

- **Object storage:** a shared S3-compatible transport where API semantics genuinely match, with provider-specific endpoint, signing, region/jurisdiction, multipart, checksum, and error handling. Cover Backblaze B2 S3 API, Cloudflare R2, and Tigris. Do not assume all providers have identical checksum/ETag semantics.
- **Databases:** a database-specific backup adapter. Supabase/Postgres and Neon/Postgres need consistent logical snapshots or a supported backup/export mechanism, schema/version metadata, encrypted transfer, restore validation, and a tested recovery path. Do not treat database rows as ordinary object blobs or copy live database internals unsafely. Add other database providers only when their backup/restore contracts are real and tested.
- **Git:** verify each advertised provider has a real transport. Do not count a generic adapter or historical metadata record as a live Git mirror.
- **Physical:** use the authenticated ATAX Remote volume transport with root containment, independent worker failure-domain checks, and online/offline handling.

The adapter registry must report provider/category support explicitly. Unsupported combinations must be shown as unsupported/unprotected, never silently routed to an in-memory adapter in production.

### D. Automatic replication and reconciliation

1. Every successful primary write must create the required mirror copies for every enabled policy lane.
2. Edits and restores must update each required lane; deletes must propagate tombstones and honor retention policy.
3. Verify each destination independently using bytes/size/checksum or provider-native equivalent before marking it protected.
4. Use idempotency keys, durable retries, leases, checkpoints, bounded work, and observable failure states.
5. On shard/account/lane addition, run a backfill/rebalance over all existing assets, copying and verifying before retiring old copies.
6. On capacity, health, credential, or provider changes, recompute desired placement and reconcile without losing the last verified copy.
7. Keep the existing copy -> independent verify -> durable state update -> safe retire ordering and last-verified-backup guard from PR #2014.
8. Distinguish protection per lane from aggregate protection. A healthy Mirror 1 must not hide a failed Mirror 2.

### E. Scheduler, eventing, and operational health

- Account lifecycle events should enqueue bounded Hydra reconciliation work; do not perform long provider scans inside a Cloudflare request.
- Use the existing durable compute/offload substrate for long-running sync/rebalance work; do not introduce resident or scheduled agents.
- Scheduled sync must be driven by durable due-time state, acquire leases, resume checkpoints, and update next-run time only after a completed/handled run.
- Health must include last successful verification per lane, next due time, stale schedule detection, adapter transport status, pending retries, unprotected assets, and capacity gaps.
- Repeated event delivery and worker restarts must be safe.

### F. UI and workflows

- Show Primary and each Mirror lane as separate tiles with category shards, account/resource identity, capacity, failure-domain diversity, last verified time, pending work, and protection status.
- Show provider accounts that are connected but not yet usable as storage shards, with a clear reason (missing bucket, missing permission, unsupported adapter, no capacity, or lane policy not configured).
- Reuse the existing Hydra workflow operations and existing `hydra_drive` workflow node. Do not add provider-specific workflow node types.
- Expose safe operations for previewing onboarding, reconciling accounts, running backfill/rebalance, and inspecting per-lane protection. Destructive shard/account removal must retain the last-verified-copy guard.

## Test and acceptance matrix

1. Connect a new Backblaze B2 account with a configured bucket: Hydra discovers it, assigns it to Primary by policy, probes it, and provisions one primary bucket shard without manual shard creation.
2. Connect the existing Blueprint Ninja Studios Cloudflare account with R2 credentials and a selected/discovered bucket: Hydra assigns it to the configured mirror lane, provisions it, and backfills existing bucket assets.
3. Connect a Tigris account: Hydra assigns it to its configured separate mirror lane, not to the Cloudflare lane, and verifies its live transport.
4. Connect Supabase DB as primary and Neon as a database mirror: test consistent snapshot, restore into an isolated target, schema/data checksum strategy, and independent recovery. Add a third DB lane only after an actual provider and backup contract are configured.
5. Repeat account events and inventory scans: no duplicate lanes, shards, assets, or replication records.
6. Write, edit, restore, and tombstone an asset in every supported category; verify each required lane independently.
7. Add a new compatible shard to an existing lane: deterministic redistribution/backfill occurs; old copies remain until replacement verification succeeds.
8. Disable/revoke/remove a provider account: protection degrades visibly, retries/evacuation run, and the last verified copy is never removed.
9. Simulate offline provider, invalid credentials, insufficient capacity, checksum mismatch, timeout, partial write, interrupted rebalance, and duplicate events.
10. Verify per-lane health and scheduler timestamps against persisted records and actual provider objects.
11. Run focused tests, full affected test suites, typecheck, production build, migration/RLS checks, and provider integration tests against disposable resources.
12. Prove there is no production path that silently falls back to `InMemoryHydraShardAdapter`.

## Important design constraints / unresolved decisions

- This model is a deliberate change from the merged PR #2014 single-associated-backup-layout invariant. Implementation must update that invariant consistently across schema, service, contracts, UI, workflows, and tests; do not bolt a second/third mirror onto only the UI.
- Define whether each configured mirror lane is mandatory for every asset or whether policy can specify a required subset / replica count. Default should be explicit and visible; no asset may be called fully protected while a required lane is missing.
- A database backup is a consistent recovery artifact, not just a live database-to-database write. Define the snapshot, encryption, retention, schema compatibility, and restore protocol before claiming Supabase -> Neon replication.
- Account metadata may contain credentials or sensitive identifiers. All discovery, logging, diagnostics, and UI output must redact secrets.
- Provider catalogue capability flags must reflect verified live transport support, not aspirational support.
- Do not merge this PR. The owner will coordinate it with other work and merge everything together.

## Agent execution order

1. Audit the current `main` implementation and all merged Hydra PRs; reconcile this document against the actual schema and code before editing.
2. Implement the lane/policy schema and migration with RLS and safe backfill.
3. Implement account-event onboarding and idempotent resource discovery.
4. Implement real provider adapters and registry capability enforcement.
5. Implement per-lane write/edit/delete/restore replication, backfill, rebalance, retry, and scheduler semantics.
6. Implement UI/workflow visibility and operational diagnostics.
7. Run independent end-to-end tests against disposable real provider resources; report every unsupported provider/category honestly.
8. Leave the PR open and unmerged. Provide changed-file inventory, migration status, test commands/results, known gaps, and a follow-up handoff if any work remains.
