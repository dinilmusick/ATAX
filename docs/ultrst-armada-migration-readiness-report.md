# ULTRST Armada Repository Migration-Readiness Report

**Date:** 2026-12-06  
**Branch:** `feat/ultrst-armada-repository-migration`  
**Status:** Preparation Complete — Execution Blocked on Agent 5 ATAX M-Series Capability

## 1. Verified Account Identities

All three GitHub accounts were independently probed via `atax_account_probe` (`provider: "github"`):

| Role | Credential Alias | Verified GitHub Login | Probe Status |
| --- | --- | --- | --- |
| Source / Core | `DINILMUSICK` | `@dinilmusick` | HTTP 200 (`authVerified: true`) |
| Consumer Application Destination | `DEXTRO1N1LAEVO` | `@dextro1n1laevo` | HTTP 200 (`authVerified: true`) |
| Meditation-Series Destination | `AUDIOSAMPLES_DINILMUSICK` | `@dinilmeditates` | HTTP 200 (`authVerified: true`) |

Note: `AUDIOSAMPLES_DINILMUSICK` resolves to `@dinilmeditates`; identity resolution explicitly uses verified probe logins rather than assuming the credential alias equals the GitHub username.

## 2. Exact Agent 5 Dependency Blocker

Actual repository transfers and full owner-account enumeration cannot execute yet because Agent 5's ATAX M-series GitHub operations are in open, unmerged [PR #1887](https://github.com/dinilmusick/ATAX/pull/1887) (`feat/github-repository-management`) and are not yet merged to `dinilmusick/ATAX@main` or deployed to the live ATAX MCP server:

- `atax_github_repositories_list`: needed to enumerate all `@dinilmusick` repositories and retrieve immutable numeric GitHub `repository_id` values.
- `atax_github_repository_transfer` & `atax_github_repository_transfer_verify`: needed to transfer repositories and verify destination ownership via ATAX M-series without bypassing ATAX.

Per execution constraints, no direct GitHub REST workaround was used and no transfers were executed.

## 3. Repository Inventory & Classification Summary

45 repositories were verified via ATAX's canonical Supabase substrate (`system_github_repositories`, `systems`) and live `atax_github_repository_inspect` calls (`docs/ultrst-armada-migration-manifest.json`):

### Approved for Transfer to `@dextro1n1laevo` (3 verified)
- `dinilmusick/Aiko` (`private`, `main`) — blocked on Agent 5 (`repository_id` + transfer capability).
- `dinilmusick/Srkl-Engine` (`private`, `main`) — blocked on Agent 5.
- `dinilmusick/Brwlr` (`private`, `main`) — blocked on Agent 5.

### Approved for Transfer to `@dinilmeditates` (1 verified)
- `dinilmusick/MDT-Compression-is-Intelligence` (`private`, `main`) — blocked on Agent 5.

### Explicitly Excluded — Keep in `@dinilmusick` (33 verified)
- **Core libraries (exact KRNL/FRNL spelling):** `GutTS`, `GutCPP`, `GutRS`, `GutC`, `GutWP`, `KrnlTS`, `KrnlCPP`, `KrnlRS`, `KrnlC`, `KrnlWP`, `FrnlTS`, `FrnlCPP`, `FrnlRS`, `FrnlC`, `FrnlWP`, `Kloks`, `KloksCPP`, `KloksRS`, `KloksC`, `KloksWP`, `Floks`, `FloksCPP`, `FloksRS`, `FloksC`, `FloksWP`.
- **Scaffolds & frameworks:** `Skipo`, `SkipoCPP`, `SkipoRS`, `SkipoC`, `SkipoWP`, `Skiplet`.
- **Control plane / workspace:** `ATAX`, `ULTRST-Armada`.
- **TMPO commercial/template repositories:** excluded by rule (none present in the 39 substrate-backed entries; will be excluded if discovered by Agent 5 `list_owner_repositories`).

### Ambiguous — Held for Owner Confirmation (8 verified)
Not transferred because they are neither named core exclusions nor explicitly allowlisted consumer/meditation targets:
- `dinilmusick/Kone` (`private`, `main`)
- `dinilmusick/Kal` (`private`, `main`)
- `dinilmusick/Depm-Engine` (`private`, `main`)
- `dinilmusick/Loky-Engine` (`private`, `main`)
- `dinilmusick/Hubrys-Engine` (`private`, `main`)
- `dinilmusick/Luth` (`private`, `main`)
- `dinilmusick/Embr` (`private`, `main`)
- `dinilmusick/Frnes` (`private`, `main`)

### Unverified Handoff Candidates Pending Full Owner Inventory
Examples named in the handoff (`Vivo First Do`, `KLEN`, additional `MDT-*` or `TMPO-*` repositories) were not present in ATAX's `system_github_repositories` table and were not guessed. They must be discovered via Agent 5's `list_owner_repositories` before inclusion.

## 4. Dependency & Owner-Reference Analysis

- **`dinilmusick/Brwlr` (`package.json`)**: declares `"krnlts": "git+https://github.com/dinilmusick/KrnlTS.git"`. `dinilmusick/KrnlTS` is `public`, so resolution continues to work, but `@dinilmusick/gutts`, `@ultrst-armada/floks`, and `@ultrst-armada/kloks` npm registry access should be verified in `@dextro1n1laevo` CI.
- **`dinilmusick/Srkl-Engine` (`.github/workflows/live-cloudflare-oidc-smoke.yml`)**: references `https://srkl-engine.todadjp.workers.dev`; Cloudflare Pages/Workers GitHub integrations should be re-verified after transfer.
- **`dinilmusick/Aiko` & `dinilmusick/Srkl-Engine` (`package.json`)**: depend on `@dinilmusick/gutts` and `@ultrst-armada/*` packages.
- **`dinilmusick/MDT-Compression-is-Intelligence` (`README.md`)**: references `dinilmusick/Skiplet` (`public`, stays in `@dinilmusick`).
- **`dinilmusick/ULTRST-Armada` (`README.md`)**: tracks `apps/Aiko/` and `apps/SRKL/` subtrees; subtree sync remotes will need updating after transfer.
- **ATAX Supabase (`system_github_repositories`)**: stores `dinilmusick/<repo>` projections that should be reconciled to `<dest>/<repo>` post-transfer.

## 5. Verification & Next Steps

1. Merge Agent 5's ATAX M-series `list_owner_repositories` and `transfer_repository_ownership` PR.
2. Run `list_owner_repositories` for `DINILMUSICK` to populate `repository_id` and discover any unlisted `Vivo First Do`, `KLEN`, `MDT-*`, or `TMPO-*` repositories.
3. Confirm disposition of the 8 ambiguous repositories (`Kone`, `Kal`, `Depm-Engine`, `Loky-Engine`, `Hubrys-Engine`, `Luth`, `Embr`, `Frnes`).
4. Execute `runMigrationOrchestration` from `tools/atax-mcp/ultrst-armada-migration.mjs` to transfer approved repositories, independently verify destination ownership, and record structured receipts.
