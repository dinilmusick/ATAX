---
name: fmrl-cloud-dev
description: Retired as a general module/router. Software-development capabilities now live under Ferna-category Workflow nodes (Furnaces) with Gravity provider routing; the FMRL public-repository bridge is retained strictly as an explicitly user-approved, strongly fenced last-resort Furnace fallback.
---

# FMRL Retirement Notice — Ferna Furnaces + Gravity Routing (`fmrl-cloud-dev`)

**FMRL is retired as a general module and compute router.**

- **Software-development capabilities** (skills, scripts, repositories, CI/CD, Codespaces, and dev tooling) are consolidated under **Ferna-category Workflow nodes**, with **Furnaces** as stack-tailored development environments.
- **Provider routing** across compute, CI, AI inference, hosting, and storage is handled by the standalone shared **Gravity Engine** (`shared/gravity-policy.mjs` and `tools/atax-mcp/gravity-router.mjs`). Repository-host CI is **hard-excluded** from general Techne workflow compute.
- **Burrow lifecycle** is consolidated under **Terra**, including the persistent, Terra-managed **Techne Burrow** (`techne-workflow-runtime`) hosting the Techne Workflow application/runtime while preserving **Techne** as the canonical Workflow executor.
- **FMRL Public-Repository Bridge (Strongly Fenced Last-Resort Furnace Fallback Only)**:
  - Never selected automatically and never available outside a Ferna Furnace context.
  - Requires **explicit user approval** (`userApprovedFmrlFallback: true` / `explicitUserApproval: true`) **and** exhaustion of all eligible Gravity-routed primary CI providers (Buildkite Remote agents, CircleCI, Buildkite Cloud, GitLab CI, Direct GitHub Actions).
  - Strictly forbidden for `dinilmusick/ATAX`.
  - Preserves the **7-day (168h) AND 2,000-PR-run** minimum pool retention lock (`tools/atax-mcp/fmrl-pool.mjs`), the **3-day (72h / 4,320 min)** minimum Codespace deletion age (`tools/atax-mcp/github-codespaces-lifecycle.mjs`), weighted multi-account rotation, account isolation, and zero credential exposure.

## Deterministic Workload Prioritization Matrix (Hardened)

ATAX strictly separates workloads into two deterministic execution tracks:

1. **Standard CI / Build / Lint / Test (`workload_type: "ci_standard"`)**
   - For automated builds, linting, typechecks, unit/integration tests, and release checks that do **not** require an interactive local machine:
   - Priority order: **External CI across all accounts** (**CircleCI**, **GitLab**, **Azure DevOps**, **Bitbucket**) → **Direct GitHub Actions** (public and private repos across healthy accounts) → **Connected ATAX Local Worker / Cloud Sandbox** → **Disposable `FMRL-*` public CI bridge** (**strict last-ditch effort / lowest preference only**, because creating a public repo, cloning a private repo, running CI, and deleting it risks GitHub account suspension).
   - **Never** consumes GitHub Codespaces core-hours for standard CI.

2. **Local-Machine / CLI / Interactive Coding (`workload_type: "local_machine_cli"` or `requires_local_machine: true`)**
   - For tasks that genuinely require a real machine, shell/CLI commands, interactive repo editing, dependency installation, or local dev servers:
   - **Priority 1 — Connected Online ATAX Local Workers (`local_daemon`)**: Inspect via `atax_module_workers` → `atax_compute_local_workers_list` (or `atax_capability_fmrl_plan`) and execute via `atax_compute_local_job_submit`. **Zero GitHub Codespaces tokens consumed.**
   - **Priority 2 — GitHub Codespaces (`github_codespaces`) [Fallback Only]**: Provision via `atax_github_codespace_create` **only** when no eligible online local worker is connected, when connected local workers lack required OS/arch/capabilities, or when explicitly overridden (`allow_when_local_worker_online: true`).
   - `atax_github_codespace_create` deterministically enforces this preflight guard automatically and blocks unnecessary Codespace creation whenever an eligible online local worker is available.

## Distinct GitHub Execution Planes (Never Combine)

ATAX strictly separates GitHub into three independent execution planes:

- **`github_actions`** — Automated CI, linting, testing, and release workflows (`atax_ci_run`, `atax_github_workflow_dispatch`).
- **`github_codespaces`** — Fallback Linux development computers for interactive repository editing, dependency installation, builds, debugging, local dev servers, and port forwarding (`atax_github_codespace_*`) when no eligible online ATAX local worker is available. Personal Free allowance: **120 core-hours/month** (~60 active hours on a 2-core machine), **15 GB-month storage**, **30-minute default idle timeout**, separate from GitHub Actions. Remote command/file execution runs over the SSH execution bridge (`CODESPACES_EXEC_BRIDGE_URL`) or `gh codespace ssh` because the Codespaces REST API manages lifecycle only.
- **`github_fmrl`** — Last-resort disposable public `FMRL-*` CI bridge for private repositories (`atax_fmrl_create_run_dispose`, `atax_fmrl_get_status`), never an interactive development workspace.

## Disposable Codespace Lifecycle & Mandatory Cleanup (Fallback Path)

1. Confirm no eligible online ATAX local worker can handle the task (or pass `allow_when_local_worker_online: true` if explicitly required).
2. Claim task → `atax_github_codespace_create` → wait for `Available`.
3. Connect via SSH execution bridge (`atax_github_codespace_exec`) or `gh codespace ssh` to edit files, install dependencies, build/lint/test, and debug.
4. Commit/push/open PR, run CI via existing CI allocator, deploy preview, and persist execution evidence in Supabase.
5. **Stop after work — NEVER delete immediately.** Call `atax_github_codespace_stop` when finished. ATAX enforces a **minimum 3-day (72-hour) retention age** before any Codespace can be deleted (`atax_github_codespace_delete` and `atax_github_codespace_reconcile` automatically block deletion for Codespaces younger than 3 days) to prevent GitHub account create-and-delete flags.

## Execution Planes & Rotation Order

1. **Plane 1 — CI & Automated Test (`ci_cd`)**
   - Strictly routes external CI first (**CircleCI**, **GitLab**, **Azure DevOps**, **Bitbucket**) → **GitHub Actions** (public repos) → **Disposable `FMRL-*` public bridge** (last resort for private repos, with mandatory HTTP 404 teardown verification).
   - Call `atax_module_skills` → `atax_capability_fmrl_plan` to inspect the live rotated CI account, local-worker availability, and failover chain, then dispatch via `atax_module_settings` → `atax_ci_run`.

2. **Plane 2 — Preview Build & Deploy (`deploy`)**
   - Rotates across **Cloudflare Pages/Workers**, **Vercel**, **Fly.io**, and **Render** based on remaining daily/monthly quota headroom and health.
   - Pins owned production resources via resource-to-account affinity; rotates ephemeral previews across the highest-headroom account.

3. **Plane 3 — Local Machine / CLI / Cloud Shell & Remote Browser Debugging (`local_daemon` → `github_codespaces` / `cloud_shell` / `compute`)**
   - Routes local-machine and CLI tasks to **connected online ATAX local workers** (`atax_compute_local_job_submit`) FIRST, falling back to **GitHub Codespaces** or **Google Cloud Shell** (`google_cloud`) only when no eligible local worker is online.
   - Routes automated UI/console/network verification to **Cloudflare Browser Rendering** (`atax_browser_render`) or Playwright (`atax_browser_test_dispatch`) across rotated Cloudflare/GitHub accounts.

4. **Plane 4 — AI Repair & Verification (`inference`)**
   - Rotates across all configured **Google AI Studio**, **Groq**, **Cerebras**, and **Hugging Face** accounts with automatic mid-call `429`/`503` failover and passive rate-limit header harvesting.

## Standard FMRL Workflow

1. **Wake Second Brain**: Call `atax_module_brains` → `atax_domain_space_wake` with the target repo/task to load guardrails, recent failure diagnostics, and relevant capabilities.
2. **Plan Workload-Aware Workspace**: Call `atax_module_skills` → `atax_capability_fmrl_plan` with `{ repository, branch, ref, visibility, workload_type }` to inspect connected online local workers and select quota-rotated accounts across all planes.
3. **Execute on the Optimal Plane**:
   - Standard file edits/commits: `atax_github_branch_create` + `atax_github_file_patch` / `atax_github_file_put_gitdata`.
   - Local-machine / CLI commands: `atax_compute_local_job_submit` on the selected online local worker (falling back to `atax_github_codespace_create` only when no eligible local worker is online).
   - Standard CI/build/test: `atax_ci_run` (or `atax_fmrl_create_run_dispose` + `atax_fmrl_get_status` for private repos), deploy preview via `atax_cloudflare_pages_deploy` / Vercel, and inspect rendered DOM/errors via `atax_browser_render`.
4. **Record Learnings / Failures**: Log any auth/quota/provider failures via `atax_domain_space_record_failure` so future sessions skip broken routes immediately.
