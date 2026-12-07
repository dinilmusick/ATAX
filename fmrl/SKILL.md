---
name: fmrl-cloud-dev
description: Zero-local-machine multi-cloud development capability using quota-rotated CI (CircleCI, GitLab, Azure DevOps, Bitbucket, GitHub FMRL), preview deploys (Cloudflare, Vercel, Fly.io, Render), Cloud Shell & headless Chromium debugging, and rotated AI repair.
---

# FMRL Cloud Development Capability (`fmrl-cloud-dev`)

Build, test, deploy previews, debug in headless Chromium / Cloud Shell, and repair applications **entirely in the cloud with zero local machine required**, automatically rotating across all configured provider accounts by remaining quota headroom.

## Execution Planes & Rotation Order

1. **Plane 1 — CI & Automated Test (`ci_cd`)**
   - Strictly routes external CI first (**CircleCI**, **GitLab**, **Azure DevOps**, **Bitbucket**) → **GitHub Actions** (public repos) → **Disposable `FMRL-*` public bridge** (last resort for private repos, with mandatory HTTP 404 teardown verification).
   - Call `atax_module_skills` → `atax_capability_fmrl_plan` to inspect the live rotated CI account and failover chain, then dispatch via `atax_module_settings` → `atax_ci_run`.

2. **Plane 2 — Preview Build & Deploy (`deploy`)**
   - Rotates across **Cloudflare Pages/Workers**, **Vercel**, **Fly.io**, and **Render** based on remaining daily/monthly quota headroom and health.
   - Pins owned production resources via resource-to-account affinity; rotates ephemeral previews across the highest-headroom account.

3. **Plane 3 — Cloud Shell & Remote Browser Debugging (`cloud_shell` / `compute`)**
   - Routes interactive shell debugging to **Google Cloud Shell** (`google_cloud`) and automated UI/console/network verification to **Cloudflare Browser Rendering** (`atax_browser_render`) or Playwright (`atax_browser_test_dispatch`) across rotated Cloudflare/GitHub accounts.

4. **Plane 4 — AI Repair & Verification (`inference`)**
   - Rotates across all configured **Google AI Studio**, **Groq**, **Cerebras**, and **Hugging Face** accounts with automatic mid-call `429`/`503` failover and passive rate-limit header harvesting.

## Standard Zero-Local-Machine Workflow

1. **Wake Second Brain**: Call `atax_module_visions` → `atax_domain_space_wake` with the target repo/task to load guardrails, recent failure diagnostics, and relevant capabilities.
2. **Plan Multi-Cloud Workspace**: Call `atax_module_skills` → `atax_capability_fmrl_plan` with `{ repository, branch, ref, visibility }` to select quota-rotated accounts across all 4 planes.
3. **Edit & Commit Remotely**: Create a branch via `atax_github_branch_create` and apply edits via `atax_github_file_patch` / `atax_github_file_put`.
4. **Run CI & Preview Deploy**: Dispatch CI via `atax_ci_run` (or `atax_fmrl_create_run_dispose` + `atax_fmrl_get_status` for private repos), deploy preview via `atax_cloudflare_pages_deploy` / Vercel, and inspect rendered DOM/errors via `atax_browser_render`.
5. **Record Learnings / Failures**: Log any auth/quota/provider failures via `atax_domain_space_record_failure` so future sessions skip broken routes immediately.
