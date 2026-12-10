# Multi-Provider CI Allocation and Account-Aware Routing

ATAX distributes CI workloads across all eligible configured provider accounts and services rather than hardcoding a single account or repeatedly exhausting one credential.

## Workload-Aware Execution Priority (FMRL Hardened Policy)

ATAX deterministically separates standard CI from interactive local-machine / CLI tasks so GitHub Codespaces core-hours are conserved:

| Workload Class | Examples | Deterministic Priority Order | Codespaces Allowed? |
|---|---|---|---|
| **`ci_standard`** | Automated CI, lint, typecheck, build, unit/integration tests | 1. External CI (`circleci`, `azure_devops`, `gitlab`, `bitbucket`) → 2. `github_actions` (public repos) → 3. Connected online ATAX local worker (`local_daemon`, if CI unavailable) → 4. Disposable `FMRL-*` bridge (`github_fmrl`, last resort) | **Never** |
| **`local_machine_cli`** | Shell/CLI commands, interactive coding, local toolchains, dev servers | 1. **Connected online ATAX local worker** (`local_daemon` via `atax_compute_local_job_submit`) → 2. **GitHub Codespaces** (`github_codespaces` via `atax_github_codespace_create`, fallback only when no eligible online local worker is available) → 3. Cloud Shell / ephemeral container | **Fallback only** (preflight-guarded by `atax_github_codespace_create`) |

## Routing Order

`routeCicdExecution` and `allocateCiExecution` enforce strict tier ordering:

1. **Tier A (`A_LOCAL_RUNTIME`)**: Authorized, available, and sufficient local container runtime (unless `require_remote_evidence: true` or `force_fmrl: true`).
2. **Tier B (`B_EXTERNAL_CI`)**: Eligible external CI providers (`circleci`, `azure_devops`, `gitlab`, `bitbucket`).
3. **Tier C (`C_GITHUB_ACTIONS`)**: GitHub Actions directly for `public` repositories (or when `allow_direct_private_github_actions: true`).
4. **Tier D (`D_FMRL_LAST_RESORT`)**: Disposable `FMRL-*` pooled GitHub workspace as a last resort for `private` repositories.

If no eligible account satisfies the workload constraints, routing fails closed with `NONE_ELIGIBLE` / `NO_ELIGIBLE_CI_PROVIDER`.

## Provider Audit and Capability Matrix

| Provider | Execution Model | External Repo CI | Native Quota Unit | Status / Documented Capability Gaps |
|---|---|---|---|---|
| **Local Execution** | `local_agent_container` | Yes (local checkout) | `local` | Available when `localRuntimeAvailable && localRuntimeAuthorized && localRuntimeSufficient`. |
| **CircleCI** | `POST /api/v2/project/{slug}/pipeline` | GitHub, GitLab, Bitbucket | `credits` | Ready. Derives `gh/gl/bb` project slug from `repository` + `source_provider` when `projectSlug` is omitted. |
| **Azure DevOps** | `POST /_apis/pipelines/{id}/runs?api-version=7.1` | Azure Repos, GitHub, Bitbucket, external Git | `minutes` | Ready. Requires `billing_linked !== false` or `self_hosted_agents > 0` for MS-hosted CI eligibility. |
| **GitLab CI** | `POST /api/v4/projects/{id}/pipeline` | Premium/Ultimate only (pull mirror) | `compute_minutes` | Ready. Free tier (`400 min/mo`) supports native GitLab repos only (`gitlab_free_external_repo_ci_unsupported` for external repos). |
| **Bitbucket Pipelines** | `POST /2.0/repositories/{ws}/{slug}/pipelines/` | Native Bitbucket repos only | `build_minutes` | Ready for native repos. External repos rejected (`bitbucket_pipelines_requires_native_bitbucket_repo`). No workspace monthly balance REST endpoint; usage is aggregated from observed runs. |
| **GitHub Actions** | `workflow_dispatch` | Native GitHub repos | `minutes` | Ready for public repos (`C_GITHUB_ACTIONS`). Private repos route to Tier B or Tier D FMRL. |
| **Google Cloud Build** | Cloud Build / Cloud Shell | GitHub, GitLab, Bitbucket (requires project + APIs) | `hours_per_week` / `minutes` | **Capability gap**: `inspectRemoteCi` is implemented for Cloud Build, but remote Cloud Build dispatch is not yet implemented (`cloud_build_remote_dispatch_not_implemented_inspect_only`). |
| **FMRL Disposable Workspace** | `fmrl-pool.yml` via `fmrl-pool.mjs` | Private GitHub repos under `MCP_GITHUB_OWNER` | `minutes` | Ready (last resort). Reuses 48h pooled bridge with exact 40-char SHA, correlation `request_id`, and verified cleanup. |

Providers with zero configured accounts are reported in `buildCiAccountInventory().providers_status` with `available: false`, `status: 'unavailable_no_credentials'`, and `integration_ready: true`.

## Canonical Inventory & Identity Resolution (Agent 2)

- `resolveCiAccountIdentities` resolves configured CI accounts through Agent 2's identity resolver (`probeProviderAccount`), verifying upstream reachability and `verifiedIdentity`, while stripping raw tokens from returned inventory records.
- `buildCiAccountInventory` tracks `provider`, `canonical_identity`, `credential_alias`, `available`, `eligible`, `health`, `supported_operations`, `quotas`, and `execution_limits` for every account.

## Deterministic Allocation, Rate Limits, and Failover

- **Workload Spreading**: `computeCapabilityWeight` applies `spreadFactor = 1 / (1 + dispatchCount * 0.35 + activeCount * 0.5)` so multiple eligible accounts on the same provider or across providers share load deterministically rather than exhausting one account.
- **Rate Limits & Outages**: `executeCiWithFailover` classifies dispatch failures:
  - HTTP `429` sets `rate_limited` and cools down for `Retry-After` seconds (default 60s).
  - HTTP `401`/`403` sets `unhealthy` (`auth_failed`) and excludes the account.
  - HTTP `5xx` / network timeouts apply exponential backoff cooldown (`15s` -> `300s`) and mark `unhealthy` after 3 consecutive errors.
- **Failover**: When no `explicit_account` is pinned, `executeCiWithFailover` automatically fails over across `ranked_candidates`. When `explicit_account` is pinned, it honors the pin and fails closed without silently switching accounts.

## FMRL Security Boundary (Agent 3 Coordination)

- Private-repository CI never executes inside ATAX's own GitHub Actions (`*/ATAX` is blocked).
- `routeCicdExecution` and `atax_ci_run` explicitly separate `ci_execution_provider` (`'fmrl_disposable_workspace'`) from `fmrl_workspace_account` (`{ provider: 'github', alias, identity, account_id }`).
- `dispatchRemoteCi` and `inspectRemoteCi` integrate with `tools/atax-mcp/fmrl-pool.mjs` (`ensureGithubFmrlPool` / `configureGithubFmrlRun`), preserving correlation `request_id`, exact 40-character commit `ref`, and cleanup verification.

## Extensibility

Adding a new credential (e.g., `AZURE_DEVOPS_KEY_<ALIAS>`, `CIRCLECI_KEY_<ALIAS>`, `GITLAB_TOKEN_<ALIAS>`, `BITBUCKET_KEY_<ALIAS>`, or via Vault / `MCP_UNIFIED_ACCOUNTS_JSON`) automatically surfaces the account in `buildUnifiedAccounts`, `resolveCiAccountIdentities`, `buildCiAccountInventory`, and `allocateCiExecution` without hardcoded account-specific changes.
