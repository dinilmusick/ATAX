# Hydrive Universal Backup Hardening & Autonomous Mirror Distribution

Status: implementation handoff scaffold
Target: `main`
Branch: `feat/hydra-autonomous-mirror-distribution`

## Purpose

Harden the existing Hydrive backup path and implement deterministic, automatic distribution of backup assets across all compatible shards in the single associated backup layout.

The owner controls primary-drive organization. Hydrive controls backup-drive placement. Adding compatible mirror shards must automatically trigger a safe placement reconciliation for both existing and future assets.

This document records the implementation contract and the known code paths. It is not a claim that the implementation is complete.

## Product invariants

1. **One primary drive and one associated backup drive.** The backup drive is one logical mirror layout containing multiple shards. Do not introduce another drive, a parallel asset registry, partitions, or another mirror tier as part of this work.
2. **Universal deterministic backup.** Every supported primary asset must have a verified backup copy in a compatible shard in the associated backup layout. This applies to every supported shard category and provider adapter, not only Git repositories.
3. **Primary organization remains owner-controlled.** Do not reorganize primary repositories, accounts, buckets, folders, or shard assignments to make backup placement easier. Do not add same-layout primary cloning as a substitute for mirror protection.
4. **Backup organization is automatic.** The owner must not have to reproduce the primary layout in the backup layout. Hydrive discovers the eligible mirror shard pool for each asset/category and assigns backup locations automatically.
5. **Distribution, not blanket fan-out.** The default policy is complete backup coverage distributed across compatible mirror shards, not an automatic full copy of every asset to every mirror account. Do not copy an asset into additional primary shards. Any configurable replica count beyond the required backup copy needs an explicit product decision; do not assume it.
6. **Provider diversity.** Multiple mirror shards may belong to the same provider family (for example, several GitLab accounts or several Backblaze accounts) so the backup layout can diversify across independent accounts/resources. Preserve the existing primary-versus-mirror provider-independence invariant unless the owner explicitly changes it. Validate actual failure-domain identity where available; account aliases alone are not proof of independence.
7. **Compatibility is capability-based.** Select only enabled, healthy, writable mirror shards whose category/adapter can store the asset and whose verified remaining capacity/limits permit it. Do not silently claim protection for unsupported provider/category combinations.
8. **Safe protection state.** An asset is protected only after the primary write and its assigned mirror copy have independently passed existence, size, and checksum verification. Partial success remains visibly degraded and durably retryable.
9. **Deterministic reconciliation.** The same topology and asset state must produce the same placement. Reconciliation after a topology change must be idempotent, resumable, auditable, and safe while the old verified copy remains available.
10. **No credential duplication.** Reuse the existing Vault/account references and adapters. Never persist or expose raw provider credentials in shard metadata, manifests, logs, errors, workflow payloads, or UI state.
11. **Existing workflow integration remains canonical.** Reuse the existing Hydrive-category `hydra_drive` workflow nodes and existing asset search/read operations. Do not create new workflow node types or provider-specific workflow nodes.

## Required behavior

### A. Initial topology and ongoing writes

- Reconcile all primary shards against the set of compatible mirror shards of the same storage category.
- A primary shard may be protected by a compatible mirror-shard pool; do not assume a permanent one-to-one primary-to-mirror pairing.
- For each asset, choose a deterministic mirror destination from the eligible pool using a documented policy that accounts for capacity, health, writability, provider/account failure domains, provider limits, and stable identity.
- Store the selected mirror location(s) durably with the asset/replication record. Preserve one logical asset identity and one unified asset-search result.
- Replicate writes, updates, restores, and tombstones through the same generic category adapter contract. Ensure all currently supported categories are handled: `git`, `bucket`, `database`, and `physical` where the adapter and security policy permit.
- Do not mark an asset protected merely because a mirror shard was selected or a write request returned success; verify the stored bytes independently.

### B. Adding, removing, or changing mirror shards

When a compatible mirror shard is added, becomes unavailable, is removed, or changes capacity:

1. Recompute the eligible mirror pool and desired placement deterministically.
2. Identify assets that are unprotected, misplaced, or need migration.
3. Copy to and verify the new destination before retiring the previous verified copy.
4. Persist progress/checkpoints and retry state so interrupted redistribution can resume.
5. Retain the previous good backup until the replacement is verified and policy permits retirement.
6. Reconcile every existing asset, not only future writes.
7. Report capacity/category gaps and failed moves as explicit degraded protection; never silently drop coverage.

A newly added shard must be used by the placement policy when appropriate. The implementation must not leave all existing assets pinned forever to the first mirror account.

### C. Deletion, restore, and self-healing

- Preserve the existing recoverable tombstone/retention model; do not immediately delete the last known-good mirror copy.
- Restore and self-healing must search all recorded verified replicas, validate checksums and sizes, and update the durable location manifest after recovery.
- Removing or rebalancing a shard must not erase the only intact copy.
- A replica that cannot be verified must not count toward protection.

### D. Capacity and failure domains

- Reuse the existing primary/mirror capacity parity and per-category capacity reporting.
- Placement must respect usable capacity, not just raw quota. Unknown capacity must remain unknown and must not be fabricated as available.
- A mirror pool with insufficient compatible capacity is a protection gap, even if aggregate capacity elsewhere is large.
- Multiple accounts from one mirror provider can diversify account-level failure domains, but they do not provide provider-level outage independence. Surface this distinction in health/reporting without blocking the user's intended multi-account mirror layout.

## Current implementation findings from `main`

The next agent must re-read the current branch before coding; these findings are a starting map, not a substitute for verification.

- `shared/elements/hydra/contract.mjs` exports `computeDeterministicAnalogousLinks` and `resolveLinkedMirrorShard`. The current link planner deterministically selects one mirror shard for each primary shard, while the persisted `hydra_shard_links` table can represent multiple primary/mirror link rows.
- `supabase/migrations/20261218150000_hydra_analogous_shard_links_and_auto_backup.sql` creates the current shard-link table and enforces mandatory deterministic replication and analogous category links.
- `server/elements/hydra/service.ts` persists a single convenience `mirrorShardId` on the asset plus a `metadata.hydraReplicas` list. `writeAsset` currently writes to its selected mirror and then fans out to every other eligible mirror shard, as well as up to two additional primary shards. That is not the desired default distribution policy: remove unintended primary-side cloning and replace blanket mirror fan-out with deterministic asset placement, while preserving required recoverability.
- `healAsset`, `readAsset`, `restoreAsset`, `deleteAsset`, and `runSync` must be reviewed together. Updating only `writeAsset` would leave inconsistent replica semantics.
- `server/elements/hydra/adapters.ts` defines the generic category adapter interface. Extend the interface only if required for provider-native clone/list/copy semantics; keep provider-specific details below the Hydrive service layer.
- `server/elements/hydra/hydra.test.ts` contains the current H1-H6 coverage, shard-link tests, and a multi-head test that currently expects fan-out to all mirror heads plus extra primary heads. Update those expectations to the intended placement contract rather than preserving unwanted behavior.
- Existing `hydra_drive` workflow operations already include overview/read/write/list/search/delete/restore/sync. Reuse them and verify that search/read outputs remain provider-agnostic and can feed downstream workflow nodes.

## Implementation work packages

1. **Audit and model reconciliation**
   - Re-read the live schema, migrations, adapter registry, provider manifests, service methods, and tests.
   - Define the durable representation of an asset's assigned mirror location(s), desired placement, observed verified replicas, and in-progress migrations. Prefer evolving existing `hydra_assets`, `hydra_replications`, and `hydra_shard_links` structures over introducing a parallel registry.
   - Decide whether shard links represent eligibility/pools or concrete assignments; keep asset placement distinct from shard compatibility.
   - Define a deterministic, capacity-aware, low-churn placement algorithm and document its tie-breakers. Do not invent a replication count beyond the required complete backup copy.

2. **Implement automatic distribution and lifecycle reconciliation**
   - Use one generic placement/reconciliation path for all supported categories.
   - Trigger reconciliation on shard topology/capacity/health changes and on asset writes/updates.
   - Safely backfill and redistribute existing assets when compatible mirror shards are added.
   - Remove the unintended extra-primary fan-out and replace blanket all-mirror fan-out with the approved placement policy.
   - Preserve retries, idempotency, leases/checkpoints, tombstone retention, restore, and self-healing.

3. **Verify workflows, providers, and operations**
   - Confirm all existing Hydrive workflow nodes still search/read/write through the logical asset model without provider-specific knowledge.
   - Verify generic behavior for Git, bucket, database, and physical categories only where real adapters are implemented; mark unsupported combinations unprotected/degraded.
   - Test multi-account same-provider mirror pools, primary/mirror provider independence, quota exhaustion, offline shards, provider errors, and mirror topology changes.

4. **Independent verification and handoff**
   - Run focused Hydra tests, all affected repository tests, TypeScript checks, and relevant migration/schema validation.
   - Add regression tests for write, update, delete/tombstone, restore, sync, backfill, redistribution, interrupted migration, idempotent reruns, checksum mismatch, and asset-search continuity.
   - Independently inspect persisted placement/replication records and verify bytes on the selected destinations. Do not rely only on mocked return values.
   - Report exact commands, pass/fail counts, known unsupported adapters, and any unresolved protection gaps.

## Acceptance criteria

- With one compatible GitLab mirror shard, every eligible Git asset is backed up there.
- When additional compatible GitLab shards are added, existing and new Git assets are deterministically distributed across the eligible pool without requiring owner-side organization.
- Equivalent behavior works for bucket assets when additional compatible Backblaze (or other supported bucket) mirror shards are added.
- The same generic contract is tested for every supported category/adapter, not just Git and bucket.
- Primary asset placement is unchanged by mirror-side balancing; no extra primary clones are created.
- Every asset has complete verified backup coverage or an explicit degraded/unprotected state with durable retry information.
- Rebalancing never deletes the last verified copy before the replacement is independently verified.
- Re-running reconciliation with unchanged inputs causes no unnecessary movement or duplicate records.
- Existing Hydrive workflow node types and logical asset search/retrieval continue to work.
- No secrets leak, no new parallel asset registry is introduced, and no extra drive/mirror tier is created.

## Explicit non-goals

- Reorganizing primary-drive assets or accounts.
- Creating another Hydrive, another mirror drive, partitions, or a parallel asset registry.
- Copying every asset to every mirror shard by default.
- Replicating assets into additional primary shards.
- Creating new Hydrive workflow node types.
- Claiming support for providers/categories without a working adapter and integration test.
- Merging this PR as part of the scaffold handoff.
