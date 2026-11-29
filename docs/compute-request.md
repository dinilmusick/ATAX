# Agent Compute & Unified Capability Routing Contract

ATAX supports both **unified capability-driven compute routing** (`atax_compute_request` / `atax_ci_run` in MCP and `/api/settings/routing/*` in the Control Plane) and the GitHub-native ephemeral runner contract (`.github/workflows/agent-compute.yml`).

## Unified compute & CI routing contract

1. **Capabilities over provider buckets:** Callers request a canonical capability (`compute`, `ci_cd`, `functions`, `containers`, `vm`, `cloud_shell`, `deploy`, `inference`, `storage`, etc.) plus constraints (`runtime`, `needsShell`, `needsPersistentHome`, `needsIsolatedRunner`, `repositoryVisibility`, `tier`, `account`).
2. **Capacity gravity with native units:** Only eligible, enabled, and verified accounts compete (`ineligible => weight 0`). Remaining capacity is scored strictly in each provider's native quota unit (`credits`, `compute_minutes`, `hours_per_week`, `compute_seconds`, etc.). Unknown or stale usage never fabricates `1.0` remaining capacity.
3. **Google Cloud Shell contract:** When `cloud_shell` is requested (`needsShell: true`, interactive shell / small workspace persistence), the adapter enforces Cloud Shell's non-CI limits (`50 hours_per_week`, `5 GiB` persistent `$HOME`). Cloud Shell never fulfills `repository` or isolated `ci_cd` runner requests.
4. **Strict CI/CD order (`A -> B -> C -> D`):**
   - **A. `local_runtime`:** Agent's own container on the target repository.
   - **B. `external_ci`:** Eligible external CI accounts (`circleci`, `azure_devops`, `gitlab` honoring tier/external-repo gating, `bitbucket`).
   - **C. `github_actions`:** Permitted GitHub Actions on the target repository.
   - **D. `fmrl_last_resort`:** Disposable public `FMRL-*` bridge only when A/B/C are unavailable or ineligible, with mandatory teardown and independent HTTP `404` proof.

## GitHub-native `agent-compute.yml` workflow inputs

When invoking `.github/workflows/agent-compute.yml` directly on a permitted GitHub target:

| Field | Required | Meaning |
|---|---|---|
| `ref` | Yes | Branch, tag or commit containing the source file |
| `runtime` | Yes | `python`, `node`, `typescript`, `bash`, `go`, `rust`, `java`, `c`, `cpp`, `csharp`, `ruby`, `php`, `perl`, `r` or `powershell` |
| `source_file` | Yes | Repository-relative source file path |
| `arguments` | No | JSON array of string arguments; defaults to `[]` |
| `timeout_seconds` | No | Integer from 1 to 1,200; defaults to 300 |

### Workflow dispatch

Run `.github/workflows/agent-compute.yml` with the inputs above.

### Issue route

When workflow dispatch is unavailable to a GitHub-only connector, create an issue titled `[agent-compute] <goal-key> <runtime>` with a JSON body containing `ref`, `runtime`, `source_file`, `arguments`, and `timeout_seconds`. The issue route accepts only repository owners, members, and collaborators.

## Outputs & isolation

The workflow uploads `compute-result.json` and files under `results/` as run artifacts. Ephemeral CI/compute runners use read-only repository permissions where applicable, do not persist checkout credentials, and never pass checkout tokens to target test processes.
