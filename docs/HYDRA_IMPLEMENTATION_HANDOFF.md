# Hydra implementation handoff

This PR establishes the Hydra/ Hydrive contract. The next agent owns implementation, debugging, test coverage, and completion. Keep this PR open; do not merge until the implementation agent has finished and the full acceptance suite passes.

## Required first steps

1. Read `AGENTS.md`, `AGENT_INSTRUCTIONS.md`, `CURRENT_IMPLEMENTATION.md`, `README.md`, and `docs/HYDRA_ARCHITECTURE.md`.
2. Hydrate the canonical ATAX Supabase context and applicable skills before interpreting or changing durable state. The ATAX MCP Working Brain selection currently may need repair; do not bypass canonical state or invent system/task identifiers.
3. Inspect the live repository and all existing Storage Volume, Repository Backup, Backblaze, provider manifest, account/Vault, worker filesystem, compute-tab, and navigation implementations. Trace routes, migrations, RLS, and existing API contracts end-to-end.
4. Reconcile Hydra with existing storage primitives. Avoid duplicate provider credentials, account records, storage adapters, or backup engines.

## Implementation work

### A. Domain model and persistence
- Define Hydra configuration, the single Hydrive, primary/mirror layouts, shards, logical folders/assets, placement metadata, replication operations, tombstones, and sync runs.
- Use canonical Supabase migrations and strict RLS/owner authorization. Do not store credentials in Hydra tables. Reference existing account/Vault records.
- Model categories as exactly `git`, `bucket`, and `physical`; provider is a separate field.
- Enforce one primary + one mirror for v1; allow multiple shards per category/provider/account.
- Persist normalized provider identity and worker identity for independent-failure-domain validation.

### B. Policy engine
- Enforce provider-family disjointness across every primary/mirror shard pair, regardless of account alias or account count. For physical shards enforce distinct worker IDs.
- Enforce equal effective usable capacity, recalculated from healthy writable shards and actual quota/volume measurements. Keep per-category capacity/headroom and report category-level shortages.
- Implement explainable deterministic classification and placement. Unknown/sensitive content must not silently route to cloud.
- Preserve logical asset IDs and paths while mapping folders to Git repos, bucket prefixes, and worker directories.
- Make mirror writes idempotent and verify size/checksum before marking protected. Persist partial failures for retry.

### C. Provider adapters
- Reuse Storage Volume adapters where possible for object and physical storage; reuse repository provider logic where appropriate for Git. Implement and test GitHub, GitLab, Bitbucket; Backblaze B2 and Cloudflare R2; physical directory operations on enrolled workers.
- Verify each provider's real API limits and quota semantics. Do not assume unlimited Git storage or treat API rate limits as byte capacity.
- Physical operations must be rooted in an explicitly authorized directory; prevent path traversal and symlink escape. Do not expose arbitrary filesystem access to the browser or agent.

### D. Sync, scheduling, and recovery
- Manual sync plus scheduled sync with a configurable cadence (daily default; three times/day preset).
- Durable leases, checkpoints, retries/backoff, idempotency keys, object-level results, and no overlapping jobs per Hydrive.
- Protect writes with dual-write verification; clearly represent primary-only/degraded writes.
- Implement tombstone/retention-safe deletes and verified restore.
- A provider outage or worker offline event must not erase data or claim the mirror is healthy.

### E. Dashboard
- Add Hydra tab next to Compute Environments.
- Show one primary Hydrive tile and one mirror tile; details allow adding/removing accounts/shards and inspecting actual capacity.
- Show provider independence, equal-capacity status, per-category headroom, sync status, and actionable alerts.
- Do not show fabricated capacity values. Unknown quota must remain explicitly unknown/unverified.

## Verification requirements

- Add unit tests for classification, provider identity normalization, disjointness, capacity equality, category headroom, deterministic placement, path safety, and policy rejection.
- Add integration tests for every adapter and Supabase RLS/owner access.
- Add end-to-end tests for create/configure, add multiple accounts/shards, upload/read/list, mirror verification, manual sync, scheduled sync, retry/resume, restore, tombstone/delete, quota exhaustion, provider outage, offline worker, and partial-write failure.
- Run repository test/lint/build commands and targeted suites. Report exact commands and outcomes. Fix regressions; do not weaken existing tests.
- Independently inspect the resulting diff and database policies. Verify no secrets appear in schema/API/UI/logs.
- Verify the UI with browser evidence where supported. Verify scheduled work does not create overlapping sync runs.
- Update the architecture document only when implementation reveals a necessary contract correction; explain any deviation and preserve the user's two core invariants.

## Core invariants that must never be relaxed

1. **The mirror never uses a provider already used by the primary.** Different accounts on the same provider do not count as independent. Physical mirrors must use a different worker.
2. **Primary and mirror have equal usable capacity.** Unknown or stale capacity is not treated as healthy parity.
3. Hydra starts with one primary layout and one mirror layout. No partitions or multi-mirror implementation in this release.
4. Private/offline assets must not silently fall back to cloud storage.
5. ATAX remains the control plane; agents are external, and remote workers perform physical filesystem I/O.

## Completion / handoff

- Keep the PR open and do not merge.
- Commit implementation changes to this branch or a clearly linked follow-up PR if parallel work requires it.
- Resolve every failing test and security finding; document any genuinely blocked provider/API capability.
- Finish with a concise report: changed files, migration IDs, supported provider matrix, test commands/results, browser evidence, remaining blockers, and verified PR URL.
