# ATAX Canonical Shared-Core Architecture & Remote Integration Guide

- **Package**: `@atax/shared-core`
- **Version**: `1.0.0`
- **Contract Version**: `atax-shared-core-v1`
- **Minimum Compatible Version**: `1.0.0`
- **Canonical Durable State Authority**: Supabase (via Main ATAX control plane)
- **Canonical Source Repository**: `dinilmusick/ATAX`
- **Supported Platforms**: Main ATAX (`main`), Android Remote (`android`), iOS Remote (`ios`), macOS Remote (`macos`), Linux Remote (`linux`)

---

## 1. Source Audit & Dependency Graph

An exhaustive audit of `shared/`, `tools/atax-mcp/`, and `server/` established a clean **three-tier architecture** with zero duplicated business logic across the 10 ATAX internal systems.

### Inverted Dependencies Eliminated During Audit

1. **Hydra Storage Gravity (`shared/elements/hydra/contract.mjs` -> `tools/atax-mcp/gravity-router.mjs`)**:
   - Previously, `shared/elements/hydra/contract.mjs` imported storage-gravity helpers back out of `tools/atax-mcp/gravity-router.mjs`, creating an inverted dependency from portable shared contracts into the server runtime.
   - **Resolution**: Extracted Section 9 (Storage Gravity Profile) into pure zero-dependency ESM at `shared/gravity-storage-router.mjs`. Both `shared/elements/hydra/contract.mjs` and `tools/atax-mcp/gravity-router.mjs` now import from `shared/gravity-storage-router.mjs`. `shared/gravity/` remains 100% provider- and module-independent (enforced by `tools/atax-mcp/gravity-engine.test.mjs`).
2. **Indra / Neura Intelligence Routing (`tools/atax-mcp/intelligence-routing.mjs`)**:
   - Previously, pure zero-dependency intelligence routing (`classifyIntelligenceOperation`, `scoreModelForIntelligence`, `resolveIntelligenceRouting`, `validateDecompositionEdge`) lived inside `tools/atax-mcp/`.
   - **Resolution**: Moved the canonical implementation to `shared/neura/intelligence-routing.mjs` (+ `.d.mts`). `tools/atax-mcp/intelligence-routing.mjs` is now a thin re-export shim so all existing Main ATAX imports resolve to the exact same function references.
3. **Architectural Guard**:
   - `shared/core/shared-core-parity.test.mjs` enforces that no portable module under `shared/` (excluding `shared/appium-automation/` which is a Tier 3 device adapter) imports from `tools/atax-mcp/`, `server/`, or `node:*` built-in modules.

### Three-Tier Module Ownership Matrix (All 10 Internal Systems)

| System | Tier 1: Portable Pure-ESM Core (`@atax/shared-core`) | Tier 2: Main ATAX Control Plane (`tools/atax-mcp/`, `server/`) | Durable State |
| :--- | :--- | :--- | :--- |
| **Gravity** | `shared/gravity/*`, `shared/gravity-policy.mjs`, `shared/gravity-storage-router.mjs` | `tools/atax-mcp/gravity-router.mjs`, `gravity-resource-sources.mjs`, `gravity-remote-compute-pool.mjs` | Supabase |
| **Indra** | `shared/neura/indra-contract.mjs`, `shared/neura/intelligence-routing.mjs` | `tools/atax-mcp/indra-service.mjs`, `indra-decision-providers.mjs` | Supabase |
| **Christos** | `shared/brain-definition.mjs`, `shared/working-brain-session-contract.mjs`, `shared/working-brain-agent-contract.mjs`, `shared/semantic-nlp-kernel.mjs`, `shared/vision-to-system.mjs` | `tools/atax-mcp/brain-store.mjs`, `working-brain-session-service.mjs`, `server/brainStateSync.ts`, `server/domainSpaceService.ts` | Supabase |
| **Neura** | `shared/neura/contract.mjs`, `shared/neura/indra-contract.mjs`, `shared/neura/intelligence-routing.mjs` | `tools/atax-mcp/neura-service.mjs`, `neura-model-catalogue-service.mjs`, `neura-inference.mjs`, `neura-routing-policy-service.mjs` | Supabase |
| **Techne** | `shared/techne-workflow-contract.mjs`, `shared/capability-workflow-contract.mjs`, `shared/capability-workflow-identity-contract.mjs`, `shared/distributed-workflow-contract.mjs`, `shared/capability-endpoints.mjs`, `shared/stock-capabilities.mjs`, `shared/provider-capability-registry.mjs`, `shared/remote-workflow-protocol.mjs`, `shared/remote-session-launch-contract.mjs`, `shared/work-socket-delegation-contract.mjs` | `tools/atax-mcp/capability-workflow-service.mjs`, `capability-workflow-store.mjs`, `distributed-workflow-dispatcher.mjs`, `mcp-tools.mjs` | Supabase |
| **Hydra** | `shared/elements/hydra/contract.mjs`, `workflow-node-adapter.mjs`, `inventory-intra-drive-contract.mjs`, `multi-lane-contract.mjs`, `shared/storage-volume-contract.mjs` | `tools/atax-mcp/elements/hydra-service.mjs`, `storage-volume-service.mjs` | Supabase |
| **Terra** | `shared/elements/terra/contract.mjs`, `workflow-node-adapter.mjs` | `tools/atax-mcp/elements/terra-service.mjs` | Supabase |
| **Ferna** | `shared/elements/ferna/contract.mjs`, `workflow-node-adapter.mjs` | `tools/atax-mcp/elements/ferna-service.mjs` | Supabase |
| **Agora** | `shared/elements/agora/contract.mjs`, `shared/mention-authorization-contract.mjs`, `shared/atax-remote-contracts.mjs`, `shared/core/api-contracts.mjs` | `tools/atax-mcp/local-worker-routes.mjs`, `remote-control-store.mjs`, `remote-messaging-llm.mjs` | Supabase |
| **ATAX Vault** | `shared/atax-remote-contracts.mjs`, `shared/core/api-contracts.mjs` (`VAULT_SOLE_PROVIDER_CONTRACT`, `validateVaultBrokerRequest`) | `tools/atax-mcp/provider-accounts.mjs`, `local-worker-routes.mjs` (`/api/remote/vault/broker`), `server/vaultService.ts` | Supabase (Vault) |

**Tier 3 (Platform Adapters — owned by each Remote repository)**:
- Native OS UI, secure credential/token storage (Android Keystore, Apple Keychain, Linux libsecret / AES-256-GCM), local process/device execution, native OS APIs, Appium automation drivers (`shared/appium-automation/`), and local MCP transport.
- Platform adapters MUST NOT re-implement Gravity routing, Indra classification, Christos Brain schemas, Neura model readiness, or Techne workflow validation.

---

## 2. Shared-Core Package & Control-Plane API Contracts

### Canonical Package Entrypoint (`shared/core/`)

| File | Responsibility |
| :--- | :--- |
| `shared/core/index.mjs` (+ `index.d.mts`) | Single entrypoint exporting all 10 namespaced internal systems (`gravity`, `indra`, `christos`, `neura`, `techne`, `hydra`, `terra`, `ferna`, `agora`, `vault`), plus version, errors, receipts, compatibility, local MCP, and API contracts. |
| `shared/core/version.mjs` | `SHARED_CORE_PACKAGE_NAME`, `SHARED_CORE_VERSION`, `SHARED_CORE_CONTRACT_VERSION`, `SHARED_CORE_MIN_COMPATIBLE_VERSION`, `SHARED_CORE_HEADERS`, `SHARED_CORE_MODULE_INVENTORY`, and deterministic `SHARED_CORE_CONTRACT_DIGEST`. |
| `shared/core/errors.mjs` | Canonical `SHARED_CORE_ERROR_CODES`, `createSharedCoreError()`, and `createOfflineUnavailabilityReport()` (clearly separating explicitly allowed offline/local operations from blocked control-plane operations). |
| `shared/core/receipts.mjs` | Canonical `createSharedCoreReceipt()` & `validateSharedCoreReceipt()` (`atax-receipt-v1`) covering `gravity`, `indra`, `christos`, `neura`, `techne`, `hydra`, `terra`, `ferna`, `agora`, `vault`, and `local_mcp`. |
| `shared/core/compatibility.mjs` | SemVer parser/comparator, `SHARED_CORE_COMPATIBILITY_POLICY`, and fail-closed `evaluateSharedCoreCompatibility()`. |
| `shared/core/local-mcp-contract.mjs` | Authenticated, scoped, auditable local MCP tool catalog & authorization evaluator (`evaluateLocalMcpToolCall()`). |
| `shared/core/api-contracts.mjs` | `buildSharedCoreManifest()`, `validateAgoraWorkerAccess()`, `validateVaultBrokerRequest()`, `VAULT_SOLE_PROVIDER_CONTRACT`, and `assertCanonicalDurableStateBoundary()`. |
| `shared/core/parity-harness.mjs` | Cross-platform parity suite (`runSharedCoreParitySuite()`) and golden vector bundle generator (`buildSharedCoreContractsBundle()`). |
| `shared/core/shared-core-parity.test.mjs` | Automated parity test suite and zero-inverted-dependency architectural guard. |

### Main ATAX Control-Plane Integration (`tools/atax-mcp/local-worker-routes.mjs`)

Main ATAX exposes canonical shared-core endpoints and version headers on `/api/remote/*` (with `/api/local-workers/*` preserved as a legacy alias):

- **Response Headers (every `/api/remote/*` response)**:
  - `X-ATAX-Shared-Core-Version`: `1.0.0`
  - `X-ATAX-Shared-Core-Contract`: `atax-shared-core-v1`
  - `X-ATAX-Core-Contract-Digest`: deterministic digest of contract schema & version
- **`GET /api/remote/core/manifest`**:
  - Returns the full canonical `buildSharedCoreManifest()` payload (package/contract version, `minCompatibleVersion`, `contractDigest`, supported platforms, endpoint map, receipt schema version, local MCP contract, Vault sole-provider contract, compatibility/upgrade/rollback policy, and 10-system module inventory). Contains zero secrets; safe for bootstrap discovery before or after device pairing.
- **`POST /api/remote/core/compatibility`**:
  - Accepts `{ clientVersion, clientContractVersion?, platform }` (or `X-ATAX-Client-Version`, `X-ATAX-Shared-Core-Contract`, `X-ATAX-Remote-Platform` headers).
  - Returns HTTP `200` (`status: "compatible"` or `"upgrade_recommended"`) when compatible, HTTP `426` (`SHARED_CORE_INCOMPATIBLE_VERSION`) on breaking major version or contract mismatch, or HTTP `400` (`SHARED_CORE_CONTRACT_VIOLATION`) on unsupported platform.

---

## 3. Versioned Distribution Mechanism (Private Repositories, No Public npm, No Codespaces)

Because the four ATAX Remote repositories (`dinilsmobileapps/atax-remote-android`, `dinilsmobileapps/atax-remote-ios`, `dinilsdesktopapps/atax-remote-macos`, `dinilsdesktopapps/atax-remote-linux`) span heterogeneous runtimes (Kotlin/Android, Swift/Apple, Electron/Node/Rust/GTK on desktop) and private repository boundaries, `@atax/shared-core` does **not** assume a public npm package and never embeds credentials or requires GitHub Codespaces.

### Release Artifact Build (`npm run build:shared-core`)

`scripts/build-shared-core-release.mjs` validates `runSharedCoreParitySuite()` (failing the build if any parity vector fails or any secret pattern appears) and produces three immutable, versioned artifacts under `dist/shared-core/`:

1. **`atax-shared-core-v<VERSION>.tgz`**: Self-contained zero-dependency pure-ESM package containing `shared/core/` and all Tier 1 `shared/` canonical modules. Consumed directly by Node.js, Electron, Cloudflare Workers, or embedded JS engines (Hermes/JSC/QuickJS).
2. **`atax-shared-core-contracts-v<VERSION>.json`**: Machine-readable contract bundle containing the canonical manifest, error codes, receipt schema, local MCP contract, Vault sole-provider contract, compatibility policy, and **9 deterministic golden parity test vectors** (inputs + expected outputs) for native Kotlin/Swift CI validation without needing a JS build chain.
3. **`atax-shared-core-v<VERSION>.sha256`**: Cryptographic SHA-256 checksums for both artifacts.

### Release Propagation Flow

1. Main ATAX merges changes on `dinilmusick/ATAX`, runs CI (`npm run lint`, `npm test`, `npm run test:shared-core`, `npm run build:shared-core`, `npm run build`), deploys Main ATAX control plane, and publishes immutable GitHub Release tag `shared-core-v<VERSION>` attaching the `.tgz`, `.json`, and `.sha256` files.
2. Each Remote repository pins an exact `SHARED_CORE_VERSION` and `SHARED_CORE_SHA256` in its build configuration and fetches the release artifact in CI using its own scoped `GITHUB_TOKEN` (never committed to git, never shared across orgs).
3. At runtime, each Remote calls `GET /api/remote/core/manifest` and `POST /api/remote/core/compatibility` on startup/reconnect and verifies version/digest compatibility before executing shared operations.

---

## 4. Canonical Durable State & Security Review

### Supabase Canonical Durable-State Invariant

- Supabase (accessed strictly through the Main ATAX control plane) is the sole authoritative durable store for Brains, Working Brain sessions, Intelligence configurations, Capability registrations, Techne Workflows, Execution receipts, Agora message channels, and ATAX Vault records.
- Remotes MUST NOT create local shadow Brain or Workflow databases or bidirectional sync replicas (`assertCanonicalDurableStateBoundary()` rejects `local_sqlite_shadow`, `remote_replica`, etc.).
- When offline, Remotes MUST report unavailability via `createOfflineUnavailabilityReport()` — allowing only explicitly supported local/offline work (e.g., `local_device_inspection`, `cached_read_only_ui`, `local_os_automation_explicitly_permitted`) while clearly flagging blocked control-plane operations (`christos_brain_mutation`, `techne_workflow_execution`, `vault_credential_lease`, `agora_message_send`, `indra_cloud_inference`, `gravity_remote_routing`).

### Security Boundaries

1. **ATAX Vault Sole-Provider Authority**:
   - All provider credentials live exclusively in ATAX Vault (`VAULT_SOLE_PROVIDER_CONTRACT`).
   - Remote local accounts store device-scoped references (`vaultBinding`) and local OS keychain session tokens only — never a second provider credential store.
   - `validateVaultBrokerRequest()` enforces authenticated principal + worker scope, provider/alias validation, explicit action allowlist, and blocks forbidden secret env keys (`isForbiddenAppEnvKey()`).
2. **Agora Principal + Worker Isolation**:
   - `validateAgoraWorkerAccess()` enforces server-side principal matching, worker-to-worker isolation (a Remote bound to `workerA` receives `403 SHARED_CORE_AGORA_WORKER_ISOLATION_VIOLATION` if it requests `workerB`), and explicit group membership checks.
3. **Local MCP Authentication, Scoping & Audit**:
   - `evaluateLocalMcpToolCall()` requires a valid local session token (rejecting unauthenticated calls), explicit narrow scopes (rejecting wildcard `*`), matching target worker ID (blocking cross-worker escalation), and declared tool allowlisting (`LOCAL_MCP_ALLOWED_SHARED_TOOLS` + registered local device tools).
   - Every allow and deny decision emits a structured `atax-receipt-v1` audit receipt (`domain: 'local_mcp'`).

---

## 5. Compatibility, Upgrade & Rollback Policy

- **SemVer Contract Rules**:
  - **MAJOR (`X.0.0`)**: Breaking contract or schema change. Control plane fails closed with HTTP `426` (`SHARED_CORE_INCOMPATIBLE_VERSION`) — Remotes never silently run stale internal logic.
  - **MINOR (`1.X.0`)**: Backward-compatible additive changes. Control plane returns HTTP `200` with `status: "upgrade_recommended"` when client minor lags server minor. Minimum support window: **2 minor versions**; minimum deprecation notice: **30 days**.
  - **PATCH (`1.0.X`)**: Bug fixes and parity hardening; fully compatible within same MAJOR.
- **Upgrade Order**:
  1. Deploy Main ATAX control plane with additive Supabase schema migrations.
  2. Tag and publish `shared-core-v<VERSION>` artifacts + checksums.
  3. Update Remote version/SHA-256 pin and verify green parity CI gate (`runSharedCoreParitySuite` or golden contracts JSON verification).
  4. Roll out Remote application release.
- **Rollback Policy**:
  - Control-plane Supabase migrations MUST remain additive across at least one minor release so a rolled-back Worker or Remote remains readable without destructive down-migrations.
  - Any Remote can roll back immediately by reverting its pinned `SHARED_CORE_VERSION` + `SHARED_CORE_SHA256` to the previous immutable release tag (no local database migration required).
  - Control-plane rollback reverts the Worker/server deployment first; Remotes automatically re-negotiate via `/api/remote/core/manifest` and `/api/remote/core/compatibility`.

---

## 6. Integration Instructions for Remote Repositories

### Common Requirements (All 4 Remotes)

1. Pin `SHARED_CORE_VERSION=1.0.0` and verify SHA-256 against `atax-shared-core-v1.0.0.sha256` during build/CI.
2. Send `X-ATAX-Client-Version`, `X-ATAX-Shared-Core-Contract: atax-shared-core-v1`, and `X-ATAX-Remote-Platform` (`android` | `ios` | `macos` | `linux`) on requests to Main ATAX.
3. Call `GET /api/remote/core/manifest` and `POST /api/remote/core/compatibility` on startup and reconnect; surface an explicit upgrade prompt on HTTP `426`.
4. Consume Main ATAX control-plane endpoints for Christos, Neura, Indra, Gravity, Techne, Hydra, Terra, Ferna, Agora, and Vault — never fork or re-implement domain logic locally.
5. Run the shared parity suite in CI and report pass/fail status before any Remote release is declared complete.

### 6.1 Android Remote (`dinilsmobileapps/atax-remote-android`)

- **Consumption**:
  - Fetch `atax-shared-core-contracts-v1.0.0.json` (+ `.sha256`) via Gradle task during build/CI; verify SHA-256 before compiling.
  - Generate/validate Kotlin data classes for error envelopes, `atax-receipt-v1`, local MCP tool schemas, and endpoint constants directly from the pinned contracts JSON.
  - If embedding offline JS evaluation (optional), bundle `atax-shared-core-v1.0.0.tgz` inside Hermes/QuickJS; otherwise delegate Gravity/Indra/Techne execution to Main ATAX HTTPS APIs.
- **Platform Adapter Scope**:
  - Android UI (Jetpack Compose), Android Keystore for device session tokens (never provider secrets), Foreground Service / WorkManager, Accessibility / Appium bridge, and local authenticated MCP server over loopback/Unix socket.
- **CI Parity Gate**:
  - Run a JVM/JUnit test verifying all 9 golden parity vectors in `atax-shared-core-contracts-v1.0.0.json` plus live or mocked `/api/remote/core/manifest` and `/api/remote/core/compatibility` negotiation (`platform: "android"`).

### 6.2 iOS Remote (`dinilsmobileapps/atax-remote-ios`)

- **Consumption**:
  - Pin `atax-shared-core-contracts-v1.0.0.json` (+ `.sha256`) in Swift Package / Xcode build phase; verify SHA-256 on every build.
  - Decode canonical error codes, receipts, local MCP allowlists, and API routes into `Codable` Swift types directly from the pinned contracts bundle.
  - For deterministic local contract checks, either evaluate `atax-shared-core-v1.0.0.tgz` in Apple's built-in `JavaScriptCore` (`JSContext`) or validate against Main ATAX HTTPS endpoints.
- **Platform Adapter Scope**:
  - SwiftUI interface, iOS Keychain (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`) for device pairing/session credentials, BackgroundTasks, Shortcuts/AppIntents, and local authenticated MCP transport.
- **CI Parity Gate**:
  - Run `XCTest` verifying SHA-256 integrity, all 9 golden parity vectors (via `JSContext` or Swift contract assertions), and `/api/remote/core/compatibility` handling (`200` and `426` fail-closed) with `platform: "ios"`.

### 6.3 macOS Remote (`dinilsdesktopapps/atax-remote-macos`)

- **Consumption**:
  - **Node/Electron/JS runtime**: Install `atax-shared-core-v1.0.0.tgz` directly (verified against `.sha256`) and import from `@atax/shared-core` (`gravity`, `indra`, `christos`, `neura`, `techne`, `hydra`, `terra`, `ferna`, `agora`, `vault`, `evaluateSharedCoreCompatibility`, `evaluateLocalMcpToolCall`).
  - **Native Swift runtime**: Consume `atax-shared-core-contracts-v1.0.0.json` (+ optional `JSContext` execution of the `.tgz` ESM bundle).
- **Platform Adapter Scope**:
  - macOS UI/menu bar shell, macOS Keychain for device session tokens, local process/shell/workspace execution, macOS Accessibility/Appium automation, and loopback authenticated local MCP server (`127.0.0.1` with bearer token + audit receipts).
- **CI Parity Gate**:
  - Execute `node --test` against `@atax/shared-core/parity-harness` (`runSharedCoreParitySuite()`) and verify compatibility negotiation with `platform: "macos"`.

### 6.4 Linux Remote (`dinilsdesktopapps/atax-remote-linux`)

- **Consumption**:
  - **Node/Electron/CLI daemon**: Install `atax-shared-core-v1.0.0.tgz` directly (verified against `.sha256`) and import canonical modules from `@atax/shared-core`.
  - **Native Rust/C++/GTK shell**: Pin `atax-shared-core-contracts-v1.0.0.json` (+ `.sha256`) and route control-plane operations through Main ATAX HTTPS APIs or the bundled Node shared-core sidecar.
- **Platform Adapter Scope**:
  - Linux desktop/systemd daemon shell, `libsecret` / encrypted file fallback for device session tokens (never provider secrets), local process/container execution, X11/Wayland/Appium drivers, and authenticated loopback/Unix-socket local MCP server.
- **CI Parity Gate**:
  - Run `runSharedCoreParitySuite()` in Linux CI (Node 22), verify `.sha256` checksums, and validate `/api/remote/core/compatibility` with `platform: "linux"`.
