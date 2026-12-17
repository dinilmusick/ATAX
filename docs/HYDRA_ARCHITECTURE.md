# Hydra / Hydrive Architecture Contract

Status: foundation contract for implementation
Scope: ATAX-owned storage composition, classification, and independent mirroring.
Non-goal: Hydra does not replace ATAX's existing Storage Volume workflow, Repository Backup engine, provider account/Vault model, or Remote worker fleet.

## 1. Product model

- **Hydra** is the ATAX subsystem and UI tab for managing durable storage.
- **Hydrive** is the single logical drive managed by a Hydra instance. It has a primary layout and one independently-provider-backed mirror layout in the first release. The UI presents the primary and mirror as separate tiles.
- **Shard** is one configured storage destination within a layout.
- A shard has a **category**, **provider**, **account**, and provider-specific target. The three categories are:
  - `git`: Git repository storage (GitHub, GitLab, Bitbucket and compatible Git hosts). This category is for small files, documents, text assets, and repository-shaped content—not only source code.
  - `bucket`: object/blob storage (Backblaze B2, Cloudflare R2, S3-compatible services, and compatible object stores). This category is for large binary/media assets and general object storage.
  - `physical`: a directory/path on a specific enrolled ATAX Remote worker. This category can store any asset and is preferred for assets explicitly classified as highly private/offline/local-only.
- A Hydrive can compose multiple shards, including multiple accounts or targets under one provider. Shards are capacity and placement resources, not user-visible partitions. Do not introduce partitions in the first release.

## 2. Topology

Hydra owns one Hydrive configuration. That configuration has:
1. one primary layout;
2. one required mirror layout.

The model must not accidentally turn every shard into an independent Hydrive. A layout is a set of shards that collectively provide the logical drive's storage capacity and placement destinations.

Future additional mirrors may be supported by extending the mirror collection, but the initial product contract is exactly one primary and one mirror. Do not build multi-mirror scheduling now.

## 3. Non-negotiable invariants

### H1 — Provider independence

No mirror shard may use a provider already used by any primary shard, regardless of account alias, account count, bucket, repository, or worker path.

Examples:
- primary GitHub -> mirror GitLab or Bitbucket, never another GitHub account;
- primary Backblaze B2 -> mirror Cloudflare R2 or another independent object-store provider, never another Backblaze account;
- primary worker A -> mirror a different enrolled worker, never another directory on worker A.

Enforce provider-family exclusion in the domain/service layer and revalidate it immediately before sync. UI validation is advisory only. Compare normalized provider identities, not display names or account aliases. For physical shards, the failure domain is the worker identity, so a mirror must be on a different worker. If the same physical infrastructure/failure domain cannot be established, surface the limitation rather than claiming independence.

### H2 — Equal usable capacity

The primary and mirror must advertise equal **usable logical capacity**. Compute capacity from enabled, healthy, writable shards and provider quota/limits; do not sum raw advertised quota when some capacity is reserved, unavailable, read-only, or shared.

Capacity must be re-evaluated when accounts, quotas, shard targets, worker health, or provider limits change. If either side falls below the other, show a capacity-parity violation and block new writes that cannot be mirrored safely. Do not silently report the Hydrive as fully protected.

Track per-category capacity and placement headroom as well as aggregate capacity. Aggregate parity alone does not guarantee that a Git-classified asset has an eligible mirror destination.

### H3 — No credential leakage

Persist provider account references/aliases and target metadata only. Credentials stay in ATAX's existing server-side Vault/account system. Never place tokens, keys, passwords, or raw credential payloads in shard descriptors, browser state, logs, errors, mirror manifests, or agent-visible context.

### H4 — Safe write acknowledgement

A write is not reported as protected until the primary object and its mirror object have both been written and independently verified (size and cryptographic checksum where supported). Maintain a durable operation/replication record so interrupted writes can resume idempotently. If primary succeeds and mirror fails, report a degraded/unprotected write, retain retry state, and alert; never present it as a successful protected write.

### H5 — Safe deletion and recovery

Deletion must be a separately authorized operation with a recoverable tombstone/retention window. A primary delete must not immediately erase the only known-good mirror copy. Replicate tombstones only after policy/retention checks. Restore must verify object identity/checksum before declaring success.

### H6 — Sync is resumable and observable

Support manual on-demand sync and scheduled sync (initial cadence configurable; default can be daily). Three-times-daily is a reasonable preset, not a hard-coded interval. Sync jobs need leases/locking, checkpoints, retry/backoff, per-object outcomes, last-success timestamps, and a clear degraded state. Do not run overlapping sync jobs for the same Hydrive.

## 4. Placement policy

Classify every incoming asset before selecting a shard. Classification should be explicit and explainable, with caller-provided type/sensitivity taking precedence over heuristic detection.

| Asset class | Primary category | Rules |
| --- | --- | --- |
| Source repositories, code projects, documents, text, small files | `git` | Store as repository-backed folders/objects; preserve paths and metadata. A user-created document folder maps to a repository namespace. |
| Large media and binary assets | `bucket` | Store in object storage; a user-created media folder maps to a bucket prefix. |
| Highly private, offline/local-only assets | `physical` | Store on a specifically selected worker and directory. Never silently fall back to a cloud provider. |
| Unknown or ambiguous | no automatic placement | Ask for classification or apply an explicitly configured safe policy; never guess that sensitive data is safe for cloud storage. |

A physical shard is technically capable of storing any asset, but it is not the default fallback for all writes. The sensitivity/offline policy decides when it is selected.

For each class, select among eligible shards using available capacity, health, account status, provider limits, and deterministic balancing. The same logical object must be mirrored to a shard in the same category where possible, but the mirror provider must satisfy H1. If no eligible mirror shard exists, reject/defer the protected write and show the exact missing category/provider capacity.

## 5. Folders and asset identity

Hydrive folders are logical namespaces independent of backend layout:
- document/code folders map to Git repository namespaces;
- media folders map to bucket prefixes;
- private folders map to physical worker directories.

Preserve one stable logical asset ID and relative path across primary and mirror. Backend repository names, bucket names, object keys, worker IDs, and physical paths are mappings—not the logical identity. Avoid leaking private physical paths to ordinary UI/agent responses unless authorized.

## 6. Existing ATAX architecture to reuse

The repository already contains:
- Storage Volume workflow contracts/providers in `shared/storage-volume-contract.mjs`;
- Storage Volume UI in `src/components/StorageSpacesPanel.tsx`;
- repository backup/mirroring logic in `tools/atax-mcp/backup-service.mjs` and `RepositoryBackupPanel.tsx`;
- Backblaze backup helpers in `tools/atax-mcp/backblaze-backup-tools.mjs`;
- provider manifests, provider account onboarding, credential Vault, and ATAX Remote worker registration.

Hydra must compose and extend these capabilities rather than create a competing credential system or a second unrelated storage adapter stack. In particular, repository backup policies are currently repository-centric and Storage Volumes are workflow-oriented; neither alone is the full Hydrive abstraction.

Before implementation, trace the actual route/control-plane handlers, schema/migrations, account/Vault lookup, provider manifest capabilities, worker filesystem operations, and existing tests. Preserve existing APIs unless a migration plan explicitly replaces them.

## 7. UI contract

Add a **Hydra** tab alongside Compute Environments. Its overview presents:
- one prominent Primary Hydrive tile;
- one Mirror tile beneath/alongside it;
- protection state, usable capacity, used/available space, shard count, provider independence status, last successful sync, and outstanding replication work;
- clear warnings for provider overlap, category gaps, capacity mismatch, offline workers, exhausted quotas, and stale sync.

Opening either tile exposes its shards/accounts and lets the owner add multiple accounts/shards. Capacity is calculated dynamically from verified provider quota/limits and physical worker volume capacity. Never display an unknown capacity as zero; represent it as unknown/unverified.

## 8. Provider onboarding and initial supported providers

Initial provider adapters should reuse ATAX's provider/account model:
- Git: GitHub, GitLab, Bitbucket;
- Bucket: Backblaze B2, Cloudflare R2, S3-compatible providers;
- Physical: enrolled ATAX Remote workers with an explicitly authorized directory root.

The design is provider-extensible. Do not claim a provider is supported until its capabilities, limits, credentials, health checks, read/write/list/delete semantics, and integration tests are implemented.

## 9. Initial acceptance criteria

1. A Hydra instance has one Hydrive with one primary and one mirror layout; no partitions are introduced.
2. Multiple shards/accounts per category are supported.
3. Primary and mirror provider-family sets are disjoint; physical worker identities are disjoint.
4. Effective usable capacity is equal on both layouts, with per-category headroom visible.
5. Placement routes Git/document/small assets, bucket/media assets, and explicitly private/offline assets according to the policy above.
6. Folder namespaces remain stable while mapping to Git repositories, bucket prefixes, or physical paths.
7. A write is protected only after both copies are verified; partial failure is visible and resumable.
8. Manual and scheduled sync are idempotent, checkpointed, non-overlapping, and observable.
9. Credentials remain in the existing server-side Vault; no secret appears in API/UI/log output.
10. UI shows primary and mirror tiles and explains capacity/provider/category deficiencies.
11. Existing Storage Volume and Repository Backup behavior remains regression-tested.
12. Restore, delete/tombstone, quota exhaustion, worker offline, provider outage, checksum mismatch, and interrupted sync have tests.

## 10. Explicitly deferred

- More than one mirror.
- User-configurable partitions.
- Arbitrary provider plug-in marketplace.
- Automatic cloud fallback for explicitly private/offline assets.
- Cross-provider sync implementation without verified provider adapters.
