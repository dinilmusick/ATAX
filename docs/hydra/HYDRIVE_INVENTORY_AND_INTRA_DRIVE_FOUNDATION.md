# Hydrive Inventory, Sync Hardening, and Intra-Drive Backup Foundation

> Implementation handoff scaffold. This document defines the required contracts and acceptance gates; the completing agent must inspect the current implementation and deliver the code, migrations, workflows, and tests. Do not merge this PR.

## 1. Outcomes

Hydrive must maintain a truthful, continuously reconciled representation of provider resources and protect them through two deliberately different redundancy planes:

1. **Inter-drive replication**: primary-drive assets are replicated to the associated backup drive using compatible shard classes. Same-class replication across providers is allowed and expected (GitHub → GitLab; Backblaze B2 bucket → Cloudflare R2 bucket).
2. **Intra-drive backup**: selected important assets receive an additional copy inside the same drive, but only on a *different shard class*. Same-class copies are forbidden (GitHub → GitHub is not an intra-drive backup; bucket → bucket is not; database → database is not). Examples: GitHub repository → bucket folder; database table/snapshot → GitHub repository. This is additive to inter-drive replication, never a replacement.

The existing primary/backup-drive topology and autonomous backup-side placement remain authoritative. Do not create a new Hydrive workflow node; extend the existing Hydra/Hydrive capability and workflow surfaces.

## 2. Account-wide Backblaze discovery and reconciliation

Backblaze credentials represent an account, not a single bucket.

- On account connection, enumerate **all buckets visible to that account** through the account-level API, with pagination and stable provider IDs.
- Persist each bucket as an independently addressable resource/shard under the connected account. Preserve bucket name, provider bucket ID, region/type, access/capability metadata, and account identity. Do not collapse an account into one synthetic bucket.
- Reconcile on initial connection and periodically thereafter. Detect newly created buckets, renamed buckets where provider identity allows correlation, deleted/inaccessible buckets, permission changes, and account credential rotation.
- Import existing bucket contents into the Hydra inventory: enumerate object keys and versions where supported, represent folder-like prefixes and objects, and persist cursors/checkpoints so scans are incremental and restartable.
- A Hydrive-managed bucket may be provisioned as a destination when the account has no usable bucket. Use a deterministic, collision-safe name and verify creation before recording it. If buckets already exist, discover and represent them; do not silently assume the placeholder bucket is the entire account or overwrite/rename user buckets. Whether to additionally provision a dedicated managed bucket must follow the existing product policy and be explicit in UI/state.
- Never delete provider buckets or objects as part of reconciliation. Tombstone missing resources only after repeatable confirmation and retain enough metadata to distinguish deletion from transient API/auth/listing failures.
- Account onboarding must be idempotent, durable, observable, and triggered automatically when a Backblaze account is connected. It must also be callable as a safe manual reconciliation operation.

## 3. Canonical resource and folder model

Represent provider contents as logical assets independent of their physical provider locations.

- Stable logical identity must survive relocation, replication, provider outages, and mirror redistribution.
- A GitHub repository is a container/folder-like asset. A bucket prefix is a folder. A bucket object is a file. A database table or export unit is represented as a folder-like asset with files/manifests beneath it.
- Preserve source identity, source locator, version/revision, content hash, size, metadata, and lineage. Do not flatten away hierarchy.
- Use explicit parent-child relationships and deterministic destination path mapping. Escape/normalize provider-specific path characters safely; prevent collisions and traversal.
- Inventory must distinguish logical assets from physical placements/copies. A logical asset can have primary, inter-drive, and intra-drive placements without being counted as multiple user assets.

## 4. Intra-drive backup policy

Add an explicit eligibility policy to logical assets (or a first-class policy record if that better fits the existing schema).

- **Default eligible**: GitHub repositories, including repositories discovered during account onboarding. Eligibility must be configurable/disableable with an auditable policy reason.
- **Opt-in eligible**: user-selected bucket folders and individual files, and other supported resource types where a cross-class destination exists.
- **Not eligible by default**: every other asset unless the user explicitly opts in or product policy says otherwise.
- A selected asset is backed up to a shard in the *same drive* whose shard class differs from the source class. The compatibility registry must reason about normalized shard classes/capabilities, not hard-coded provider names.
- Initial mappings include GitHub repository → bucket folder; database table/snapshot → GitHub repository. Bucket folder/file → a suitable non-bucket shard (for example a Git repository) when supported. Extend only where adapters can faithfully preserve data and restore semantics.
- Intra-drive placements must be labelled and queryable separately from inter-drive mirror placements. Never satisfy an intra-drive requirement with an inter-drive copy or vice versa.
- Destination structure is deterministic: repository content is placed under a stable repository-specific folder/prefix in the destination bucket; bucket folder/file content is represented under a stable folder/repository path in a Git destination; database exports are represented as a folder hierarchy inside a repository. Include manifests describing source identity, snapshot/revision, hashes, timestamps, and restore instructions.
- Avoid loops: generated backup assets/placements must not themselves become new eligible source assets by default. Track lineage and exclude backup descendants from recursive backup discovery unless explicitly supported.
- If no compatible different-class shard exists, keep the policy pending with a clear actionable status; never silently fall back to same-class copying.

## 5. Keep the two backup planes distinct

| Concern | Inter-drive replication | Intra-drive backup |
|---|---|---|
| Drive relationship | Primary → associated backup drive | Within the same drive |
| Shard compatibility | Same normalized class may be allowed across provider/failure domains | Source and destination classes must differ |
| Example | GitHub → GitLab; B2 → R2 | GitHub → B2; database → GitHub |
| Scope | Universal coverage of primary-shard contents, with autonomous mirror placement | Default GitHub repos plus explicitly selected important assets |
| Purpose | Drive-level disaster recovery and provider/account diversification | Heterogeneous redundancy against a shard-class failure |
| Status | Independent placement, sync, and verification state | Independent placement, sync, and verification state |

A successful copy in one plane must never mark the other plane healthy.

## 6. Sync, scheduler, and integrity hardening

Resolve the gaps identified in the production audit:

- Inventory discovery must enumerate provider resources and feed the logical asset catalogue; sync must not scan only the existing Hydra asset table and mistake that for complete coverage.
- Connect provider-account lifecycle events to onboarding/reconciliation. Backfill already-connected accounts and all existing resources.
- Wire the configured daily schedule to a real durable scheduler/ATAX workflow execution path. A database setting or unreferenced HTTP route is not a scheduler. Avoid long request-bound Cloudflare work; use resumable bounded batches/checkpoints.
- Reconcile account/bucket/repository inventories incrementally with pagination, rate-limit handling, cursor expiry recovery, retry/backoff, and concurrency controls.
- Replication must be idempotent and resumable. Persist per-resource outcomes and error details. Copy → independently verify checksum/metadata/readability → persist verified placement. Never retire the last verified copy before another verified copy exists.
- Track coverage by account, shard, bucket, repository, object/folder, and backup plane. A healthy top-level drive cannot conceal unverified or uncovered resources.
- Re-probe adapter support, credentials, capacity, and permissions for existing shard records. Unknown is not healthy.
- Account suspension, auth failure, missing scope, quota, capacity exhaustion, transient provider errors, and true deletion must have distinct states.
- Preserve user data. No destructive cleanup or bucket/object deletion in onboarding, rebalancing, migration, or repair.

## 7. Required implementation sequence

1. Inspect PR #2041/#2042 and all current Hydra schema, provider adapters, Vault account lifecycle, inventory, onboarding, sync scheduler, UI, and existing workflow nodes. Reuse existing structures; do not fork a parallel subsystem.
2. Define/extend normalized shard classes and adapter capabilities; define logical assets, physical placements, folder hierarchy, intra-drive eligibility/policy, and lineage.
3. Implement account-wide Backblaze bucket discovery plus initial and incremental object inventory; reconcile all connected accounts.
4. Implement idempotent backfill from provider inventories into logical assets and placements.
5. Implement cross-class intra-drive destination planning, deterministic folder mapping, manifests, and restore metadata.
6. Wire the actual scheduler and resumable inventory/replication workflows.
7. Surface inventory coverage, both backup planes, policy/eligibility, and per-resource failures in the existing Hydra UI and APIs.
8. Add migrations, tests, and operator-safe rollout/backfill tooling.

## 8. Acceptance gates

- Connecting a Backblaze account discovers every bucket visible to that account, not just the Hydrive placeholder. Existing buckets and their objects appear as separate, navigable assets.
- An account with no bucket follows the documented managed-bucket provisioning policy; repeated onboarding creates no duplicates.
- Adding a bucket later is automatically discovered and represented. Bucket rename/deletion/auth failure are not conflated.
- All accessible GitHub repositories and bucket resources are represented in the logical inventory; inventory totals reconcile against provider pagination totals.
- GitHub repositories are intra-drive eligible by default and produce verified copies in a bucket-class shard when one exists. No GitHub-to-GitHub intra-drive placement is possible.
- An opted-in database table/export can be backed up into a Git repository folder with a manifest and a tested restore path. No database-to-database intra-drive placement is possible.
- Opted-in bucket folders/files can be backed up to a supported non-bucket class without losing hierarchy.
- Inter-drive replication continues to support same-class cross-provider copies and is reported independently from intra-drive copies.
- New account/bucket/resource discovery, copy, checksum verification, retry, restore, and subsequent change propagation pass end-to-end tests using disposable fixtures and provider test resources.
- Scheduler execution is demonstrably automatic and durable; prove at least two due cycles and restart/resume behavior. Do not claim scheduling based solely on configuration.
- Simulated adapter tests are clearly distinguished from live provider tests. No production data is mutated during tests without explicit authorization.
- Coverage and health are derived from actual inventory and verified placements, with uncovered assets and failures visible.
- All existing Hydra/Hydrive workflow node identities are reused; no duplicate node category or endpoint surface is introduced.

## 9. Safety and handoff constraints

- Do not merge this PR.
- Do not delete, rename, overwrite, or move existing user buckets, objects, repositories, or database data.
- Do not perform a bulk production backfill or write production backup objects without explicit user authorization. Build safe dry-run/preview and bounded execution controls first.
- Do not expose provider credentials or secrets in logs, workflow payloads, manifests, or UI.
- Before implementation, report the current state of PR #2014 and any overlapping branches/PRs; reuse or supersede deliberately rather than duplicating work.
- Keep changes focused on the Hydra/Hydrive system and update the Working Brain with durable decisions/evidence.
- Final handoff must include changed files, migrations, tests run, unimplemented gaps, operational rollout plan, and evidence for every acceptance gate.
