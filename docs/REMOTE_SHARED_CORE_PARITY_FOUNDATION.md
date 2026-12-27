# ATAX Remote shared-core parity foundation

Status: **Main ATAX shared-core foundation implemented (`@atax/shared-core` v`1.0.0` / `atax-shared-core-v1`).** See [`docs/REMOTE_SHARED_CORE_ARCHITECTURE.md`](./REMOTE_SHARED_CORE_ARCHITECTURE.md) for the complete 10-system dependency audit, three-tier boundary, private versioned distribution mechanism, security review, compatibility/upgrade/rollback policy, and step-by-step integration instructions for Android, iOS, macOS, and Linux Remotes.

## Objective

Make the main ATAX application and every ATAX Remote client consume the same canonical ATAX internal implementations. Remote applications are different product shells and execution hosts, not independent ATAX systems.

## Canonical implementations to reuse

The implementation audit must identify and reuse the existing main-app implementations of:

- Gravity: compute/provider discovery, capacity/quota-aware selection, execution routing and provider policy (`shared/gravity/*`, `shared/gravity-policy.mjs`, `shared/gravity-storage-router.mjs`).
- Indra: intelligence classification, decision routing, model/provider selection and routing policy (`shared/neura/indra-contract.mjs`, `shared/neura/intelligence-routing.mjs`).
- Christos: crystallized intelligence and canonical brain/intelligence representations (`shared/brain-definition.mjs`, `shared/working-brain-session-contract.mjs`, `shared/working-brain-agent-contract.mjs`, `shared/semantic-nlp-kernel.mjs`, `shared/vision-to-system.mjs`).
- Neura: Working Brain lifecycle/context, brain catalogue, intelligence specifications, model readiness/ranking and inference integration (`shared/neura/contract.mjs`, `shared/neura/indra-contract.mjs`, `shared/neura/intelligence-routing.mjs`).
- Techne: capability catalogue, workflow graph/schema, validation, reusable workflow resolution, cycle prevention, event-driven admission/decomposition, execution receipts and workflow history (`shared/techne-workflow-contract.mjs`, `shared/capability-workflow-contract.mjs`, `shared/distributed-workflow-contract.mjs`, `shared/capability-endpoints.mjs`, `shared/stock-capabilities.mjs`, `shared/provider-capability-registry.mjs`).
- Hydra, Terra and Ferna: their existing storage, deployment/environment and execution integrations (`shared/elements/hydra/*`, `shared/elements/terra/*`, `shared/elements/ferna/*`, `shared/storage-volume-contract.mjs`).
- Agora and ATAX Vault: canonical messaging and provider-account/credential brokering contracts (`shared/elements/agora/contract.mjs`, `shared/atax-remote-contracts.mjs`, `shared/core/api-contracts.mjs`).
- Shared authorization, Supabase data access, API schemas, event contracts, telemetry and error models used by the above (`shared/core/*`).

Names above are product-level boundaries. All canonical module ownership is preserved under `shared/` and re-exported through `@atax/shared-core` (`shared/core/index.mjs`) with zero parallel implementations.

## Non-negotiable architecture

1. One authoritative implementation per internal module. Main ATAX and Remote apps must import/consume it or call the same canonical service/API. No platform-specific forks, copied source trees or behaviorally divergent rewrites.
2. Supabase and the existing ATAX backend remain the canonical durable state for brains, intelligence configuration, capability registrations and saved workflows. Do not create per-Remote brain/workflow databases or synchronization replicas.
3. Shared internal code is exposed behind the stable `@atax/shared-core` (`shared/core/`) package and `/api/remote/core/*` service boundary. Versioned private release artifacts (`atax-shared-core-v1.0.0.tgz`, `atax-shared-core-contracts-v1.0.0.json`, and `.sha256` checksums) are built via `npm run build:shared-core` for private Remote repositories without public npm assumptions, credential leakage, or GitHub Codespaces.
4. Platform adapters are permitted only for OS-specific UI, secure local storage, local process/device execution, native APIs, Appium integration and local MCP transport. They must implement shared contracts rather than duplicate domain logic.
5. Version shared packages/contracts explicitly (`1.0.0` / `atax-shared-core-v1`). Compatibility negotiation (`GET /api/remote/core/manifest` and `POST /api/remote/core/compatibility`) enforces minimum supported versions and fails closed with HTTP `426` (`SHARED_CORE_INCOMPATIBLE_VERSION`) rather than silently loading stale internal implementations.
6. Every Remote can optionally expose an authenticated local MCP server to local MCP clients governed by `shared/core/local-mcp-contract.mjs`. Its tools must be discoverable, scoped, auditable (emitting `atax-receipt-v1` receipts) and limited to the user's authorized shared operations plus that device's local capabilities.
7. Provider credentials remain in ATAX Vault (`VAULT_SOLE_PROVIDER_CONTRACT`). Remote local accounts are device-scoped references/configuration, not a second credential authority.
8. Agora must enforce principal + worker/device scoping server-side (`validateAgoraWorkerAccess`). A Remote may read/send its own authorized messages, not enumerate other workers' message streams.

## Main ATAX work

- Audit current module locations, import graph, build targets, runtime assumptions and Supabase service boundaries.
- Establish the canonical shared-core package/service boundary (`shared/core/`) with zero inverted dependencies (`shared/gravity-storage-router.mjs`, `shared/neura/intelligence-routing.mjs`).
- Make the main app consume the extracted boundary first (`tools/atax-mcp/gravity-router.mjs`, `tools/atax-mcp/intelligence-routing.mjs`, `tools/atax-mcp/local-worker-routes.mjs`), proving there is still only one implementation.
- Build versioned private shared-core release artifacts (`scripts/build-shared-core-release.mjs`) consumable by private Remote repositories without leaking secrets or requiring Codespaces.
- Add contract and parity tests for Gravity, Indra, Christos, Neura, Techne, Capability Registry, Vault and Agora (`shared/core/shared-core-parity.test.mjs`, `tools/atax-mcp/shared-core-routes.test.mjs`).
- Add compatibility/version checks and a parity test harness (`shared/core/parity-harness.mjs`) usable by all Remote CI pipelines.
- Document ownership, distribution, security review, rollback policy, and 4-platform Remote integration in `docs/REMOTE_SHARED_CORE_ARCHITECTURE.md`.

## Required parity tests

- Same input + same policy/configuration produces equivalent Gravity routing decisions.
- Same intention/context/model catalogue produces equivalent Indra/Neura routing and readiness results.
- Brain IDs and brain mutations created in main ATAX are visible to all Remotes through canonical backend state; no copy/sync delay beyond normal backend consistency.
- Same workflow definition validates identically and uses the same cycle prevention, reuse, admission and execution semantics.
- Shared capability IDs, schemas, typed ports and error contracts match.
- Vault account authorization and Agora worker isolation are enforced server-side.
- A local MCP client can discover and invoke permitted local/shared tools on each Remote, with authentication and audit receipts.
- A Remote without network access reports shared-service unavailability clearly while allowing only explicitly supported local/offline work.

## Acceptance criteria

- [x] Canonical module inventory and dependency map reviewed (`docs/REMOTE_SHARED_CORE_ARCHITECTURE.md`, `SHARED_CORE_MODULE_INVENTORY`).
- [x] Main ATAX consumes the shared boundary; no duplicate canonical source remains (`shared/gravity-storage-router.mjs`, `shared/neura/intelligence-routing.mjs`, `tools/atax-mcp/local-worker-routes.mjs`).
- [x] Android, iOS, Linux and macOS integration contract documented and versioned (`@atax/shared-core` v`1.0.0`, `atax-shared-core-v1`, `docs/REMOTE_SHARED_CORE_ARCHITECTURE.md`).
- [x] All parity tests run in main CI and can be consumed by Remote CI (`npm run test:shared-core`, `npm run build:shared-core`, `shared/core/parity-harness.mjs`).
- [x] Security review covers local MCP authentication, Vault references, Agora isolation and local account scope (`docs/REMOTE_SHARED_CORE_ARCHITECTURE.md` Section 4).
- [x] Migration and rollback plan documented (`docs/REMOTE_SHARED_CORE_ARCHITECTURE.md` Section 5, `SHARED_CORE_COMPATIBILITY_POLICY`).
- [ ] No release is declared complete until each Remote agent supplies build/test evidence and a cross-platform parity report.

## Handoff

The platform-specific Remote PRs (`dinilsmobileapps/atax-remote-android`, `dinilsmobileapps/atax-remote-ios`, `dinilsdesktopapps/atax-remote-macos`, `dinilsdesktopapps/atax-remote-linux`) should integrate against `@atax/shared-core` v`1.0.0` (`atax-shared-core-v1`) following [`docs/REMOTE_SHARED_CORE_ARCHITECTURE.md`](./REMOTE_SHARED_CORE_ARCHITECTURE.md).
