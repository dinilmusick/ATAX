# FMRL Private Repository Workspace Lifecycle

FMRL (ephemeral public CI bridge) is the isolated execution boundary for private-repository CI in ATAX. ATAX itself (`dinilmusick/ATAX`) is strictly the control plane and never checks out, builds, or executes private target source code in its own GitHub Actions runners.

## 1. End-to-End Lifecycle

1. **Resolve private source & exact commit SHA**: Validate `owner/name` format, reject `dinilmusick/ATAX`, verify canonical source repository identity via GitHub REST API, and require an exact 40-character lowercase hexadecimal commit SHA (`^[0-9a-f]{40}$`).
2. **Provision or reuse an eligible FMRL public workspace**:
   - Resolve the target GitHub account (`--account` / `GH_KEY_<ALIAS>` / `CODING_REPO_TOKEN`) and verify its `/user` login.
   - Check for an existing compatible workspace under `(owner, account_alias, source_repository, purpose)` within the configured retention window.
   - If none is eligible (or if an eligible workspace is currently leased by a concurrent run), create a new public `FMRL-*` repository.
3. **Static bridge workflow only**: Commit only the static CI bridge workflow (`.github/workflows/atax-private-ci.yml` or `.github/workflows/fmrl-pool.yml`) and optional static writeback helpers (`fmrl_lock_writer.py`, `fmrl_artifact_writer.py`). Never commit private source files, target repository names, branch names, SHAs, or credentials.
4. **Encrypted runtime secrets**: Store `PRIVATE_REPO_TOKEN` (or `FMRL_PRIVATE_REPO_TOKEN`), `FMRL_TARGET_REPOSITORY`, `FMRL_TARGET_REF`, `FMRL_TARGET_EVENT`, `FMRL_TARGET_WORKFLOW`, `FMRL_EXECUTION_MODE`, and `FMRL_TARGET_BRANCH` as encrypted repository Actions secrets using a dedicated secret-writer credential (`FMRL_SECRETS_TOKEN` / sealed-box).
5. **Isolated runtime clone at exact SHA**: Inside the ephemeral GitHub-hosted runner, clone via `GIT_ASKPASS` (never embedding tokens in URLs), suppress all raw Git output to `/tmp/fmrl-clone-private.log`, fetch the exact SHA, detach `HEAD`, and assert `git rev-parse HEAD == $TARGET_REF`.
6. **Isolated CI execution & sanitized receipts**: Execute the requested mode (`direct`, `act`/`workflow`, `repair`, `artifact`, or `skill`) with raw stdout/stderr redirected to transient runner-only `/tmp/*.log` files. Emit only bounded, allowlisted diagnostic categories and safe error identifiers.
7. **Runner checkout cleanup**: Unconditionally (`if: always()`) remove `target` (`sudo rm -rf -- target`) and assert `test ! -e target` before the job exits.
8. **Lease release & retention enforcement**:
   - On success within the retention window (when reuse is enabled), release the exclusive run lease (`active_run_id = null`, `lifecycle_state = active`) for future compatible runs.
   - On failure, failed checkout cleanup, single-use (`retention_hours = 0`), or expiry, transition to `retiring`, delete the repository, and independently verify deletion.
9. **Expired, failed, and abandoned recovery**: Discover `FMRL-*` repositories across the account, classify expired retention windows, expired run leases (crashed runners), failed workspaces, and untracked `FMRL-*` repos as `expired` / `abandoned`, and delete them with independent 404 verification.
10. **Independent deletion verification**: Confirm deletion via authenticated readback **and** unauthenticated anonymous `GET /repos/{owner}/{name}` returning HTTP `404`. Never treat HTTP `403` or `429` rate-limiting as deletion proof unless an independent pre-authorized reader confirmed pre-deletion existence and subsequently receives HTTP `404`.

## 2. Retention & Reuse Policy

- **Default retention interval**: `48` hours from `created_at` (matching `atax_private.fmrl_pools` and `DEFAULT_RETENTION_HOURS = 48.0`).
- **Configurable**:
  - Python CLI / controller: `--retention-hours <0..720>` or `FMRL_RETENTION_HOURS` (`0` enforces immediate single-use deletion).
  - MCP Worker (`fmrl-pool.mjs`): `FMRL_POOL_TTL_HOURS` or `FMRL_RETENTION_HOURS` (`> 0` and `<= 720`).
  - `expires_at` is fixed from `created_at + retention_hours`; subsequent reuses update `last_used_at` without extending `expires_at`.
- **Strict compatibility requirements for reuse**:
  1. **Ownership**: Repository owner matches the verified `/user` login of the active account.
  2. **Account**: `account_alias` matches the selected credential alias.
  3. **Source isolation**: `source_repository` matches exactly — one source repository's workspace or secrets are **never** reused by another source repository.
  4. **Purpose**: Execution purpose (`ci`, `repair`, `artifact`, `skill`) matches.
  5. **Security configuration**: Public visibility (`private == false`), `secret_scope_isolated == true`, and live workflow file SHA-256 matches the expected static bridge workflow.
  6. **Lifecycle state**: `lifecycle_state == 'active'`, `active_run_id` is empty, and `now < expires_at`.

## 3. Concurrency & Multi-Account Readiness

- **Exclusive run leasing**: Reused workspaces are locked with an exclusive `active_run_id` and `lease_expires_at` (protected by `fcntl.flock` in `WorkspaceRegistry` and `pg_advisory_xact_lock` in `atax_fmrl_pool_lease_v1`). Concurrent requests never overwrite an in-flight workspace's secrets; they either provision a separate isolated `FMRL-*` workspace (`disposable_workspace.py`) or fail closed (`fmrl-pool.mjs` `busy` guard).
- **Multi-account support**: Both `disposable_workspace.py` (`--account <ALIAS>`, `GH_KEY_<ALIAS>`, `GH_TOKEN_<ALIAS>`, `CODING_REPO_TOKEN_<ALIAS>`) and `tools/atax-mcp/provider-accounts.mjs` (`resolveProviderAccount`) resolve credentials per account alias, verify `/user` identity, and isolate workspaces by `(account_alias, owner_login)`.
