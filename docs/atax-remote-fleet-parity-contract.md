# ATAX Remote Fleet Parity & Recursive FMRL v2.1 Contract

## Overview

This contract defines the canonical parity requirements across all four **ATAX Remote** applications (`atax-remote-macos`, `atax-remote-linux`, `atax-remote-android`, `atax-remote-ios`) and the **Recursive FMRL v2.1** bounded delegation protocol (`tools/atax-mcp/fmrl-recursive-envelope.mjs`).

Every ATAX Remote app MUST implement three synchronized parity pillars matching main **ATAX** (`dinilmusick/ATAX`):

1. **Capabilities & Capability Workflows Sync + Execution**
2. **Local Native Account Vault** covering all 37 canonical ATAX services
3. **Shared Theme Packs** matching main ATAX (`aurelkeep`, `hexcraft`, and remote `atax-theme-packs` bucket packs)

---

## 1. Recursive FMRL v2.1 Bounded Delegation

Implemented in `tools/atax-mcp/fmrl-recursive-envelope.mjs`:

- **Protocol**: `fmrl-recursive-v2.1`
- **Depth limits**: Default `maxDepth = 3`, hard ceiling `FMRL_HARD_MAX_DEPTH = 4` (fail-closed when `depth >= maxDepth`).
- **Cycle protection**: Every child delegation appends its target key to `cycleGuard`; repeated target keys are rejected fail-closed.
- **Budget & scarcity inheritance**: Child envelopes inherit bounded `budgetRemaining` and never escalate `scarcityTierCap` above their parent tier (`plane_0_preflight` -> `tier_1_ci` -> `tier_2_sandbox` -> `tier_3_codespaces` -> `tier_4_local_worker`).
- **Receipt rollup**: Leaf and intermediate receipts aggregate deterministically into the root run receipt.

---

## 2. Pillar 1 — Capabilities & Capability Workflows Sync + Execution

Every ATAX Remote app MUST:

- **Sync Catalog**: Fetch and cache Stock + Custom Capabilities (`atax_capabilities_discover`) and Saved/Task Capability Workflows (`atax_workflow_history_list`, `atax_workflow_list`) from the paired ATAX control plane using authenticated bearer/passkey transport.
- **Inspect & Validate**: Display capability metadata, endpoint input schemas, workflow node/edge graphs (`{ source, target }`), tags, and readiness state.
- **Execute Workflows**: Trigger server-side workflow execution (`atax_workflow_execute` / `atax_workflow_rerun`) with structured top-level `$inputs`, explicit confirmation gating for write/side-effect steps, and bounded execution receipt rendering (`workflowId`, `runId`, `status`, step durations, `finalOutputSummary`).
- **Offline Resilience**: Retain the last synced catalog snapshot locally (non-secret metadata only) and reconcile automatically on reconnect.

---

## 3. Pillar 2 — Per-App Account Vault (All 37 Main ATAX Services)

Every ATAX Remote app MUST provide its own local **Account Vault** backed by the host OS's native secure storage — never plaintext JSON, `UserDefaults`, `SharedPreferences`, or environment dumps:

| Platform | Native Secure Storage Backend |
| :--- | :--- |
| **macOS** (`atax-remote-macos`) | macOS Keychain Services (`Security.framework`, `kSecClassGenericPassword`, `kSecAttrAccessibleWhenUnlockedThisDeviceOnly`) |
| **Linux / CLI** (`atax-remote-linux`) | `libsecret` / Freedesktop Secret Service (`secret-tool`), with AES-256-GCM PBKDF2-encrypted `0600` local vault fallback (`~/.atax-remote/vault.enc`) |
| **Android** (`atax-remote-android`) | Android Keystore (`AES-256-GCM`) + encrypted local store (`EncryptedSharedPreferences` / Keystore-wrapped AEAD) |
| **iOS** (`atax-remote-ios`) | iOS Keychain Services (`Security.framework`, `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`) |

### Supported Credential Types (Parity with `server/credentialVaultService.ts`)
- `password`
- `oauth`
- `api_key`
- `service_account`
- `provider_custom`

### Security Invariants
- **Write-only readback**: Listing or inspecting vault entries returns metadata only (`credentialRef` as `cred_<uuid>`, `provider`, `alias`, `credentialType`, `status`, `allowedScopes`, `version`, `updatedAt`). Raw secrets are NEVER returned in list/UI payloads or logs.
- **Strict alias validation**: `^[A-Z][A-Z0-9_]{0,47}$` and provider ID `^[a-z][a-z0-9_-]{1,63}$`.
- **Auditable scoped delivery**: Secret resolution requires explicit scope verification and records a redacted local audit entry (`created`, `updated`, `rotated`, `revoked`, `deleted`, `scoped_delivery`, `delivery_denied`).
- **Environment isolation**: Vault secrets are NEVER inherited by hosted child app processes (enforcing `FORBIDDEN_APP_ENV_EXACT` and `FORBIDDEN_APP_ENV_PREFIXES`).

### Canonical 37 ATAX Services Supported in Every Remote Account Vault
1. **VCS & CI/CD**: `github`, `gitlab`, `circleci`, `azure_devops`, `bitbucket`
2. **Cloud, Hosting & Serverless**: `cloudflare`, `vercel`, `render`, `local_daemon`, `google_cloud`, `fly`, `northflank`, `railway`, `koyeb`, `oracle_cloud`, `firebase`
3. **Databases & Object Storage**: `neon`, `supabase`, `turso`, `backblaze_b2`, `tigris`
4. **Cloud Sandboxes & Compute**: `modal`, `blaxel`, `daytona`, `e2b`, `snapdeploy`
5. **Communications & Social**: `gmail`, `meta`
6. **AI Inference**: `google`, `groq`, `cerebras`, `together`, `nvidia`, `openrouter`, `huggingface`, `anthropic`, `openai`

---

## 4. Pillar 3 — Shared Theme Packs Parity

Every ATAX Remote app MUST support the exact same Theme Packs as main ATAX (`src/theme/ATAXTheme.tsx`, `docs/THEME_PACKS.md`):

### Bundled Built-In Theme Packs
1. **`aurelkeep`** — *Fortress Serif & Sans* (`Cinzel` / `Plus Jakarta Sans` / `JetBrains Mono`)
   - Dark tokens: `canvas #161210`, `canvasPanel #1D1814`, `canvasPanelStrong #26201B`, `text #DCE4EC`, `textMuted #A1ACB6`, `nodeBorder #695C4E`, `nodeBorderSelected #C4AE84`, `accent #B8A074`, `edge #9E8863`, `edgeSelected #CDB992`, `radius 3px`
2. **`hexcraft`** — *Elemental Geometric & Plex* (`Space Grotesk` / `IBM Plex Sans` / `IBM Plex Mono`)
   - Dark tokens: `canvas #141210`, `canvasPanel #1C1916`, `canvasPanelStrong #26211B`, `text #DBE3EA`, `textMuted #9EA8B1`, `nodeBorder #655A4D`, `nodeBorderSelected #C6A87E`, `accent #BA9472`, `edge #A98566`, `edgeSelected #CEAE8D`, `radius 2px`

### Remote Theme Pack Sync
- Discover remote theme packs via `GET /api/settings/themes` (backed by private Supabase Storage bucket `atax-theme-packs`, layout `theme-packs/<theme-id>/<light|dark>/<nodes|icons|ui|fonts>/...`).
- Proxy assets strictly through `GET /api/theme-assets/*` (never requiring Supabase credentials on remote clients).
- Support both `dark` and `light` modes, pastel saturation clamping (`MAX_THEME_SATURATION = 34`), and deterministic fallback to bundled `aurelkeep` / `hexcraft` tokens when offline.
