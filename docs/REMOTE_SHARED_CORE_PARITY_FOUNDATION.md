# ATAX Remote shared-core parity foundation

Status: foundational PR for follow-up implementation. This document defines the canonical-code contract; it does not claim that extraction or platform integration is complete.

## Objective

Make the main ATAX application and every ATAX Remote client consume the same canonical ATAX internal implementations. Remote applications are different product shells and execution hosts, not independent ATAX systems.

## Canonical implementations to reuse

The implementation audit must identify and reuse the existing main-app implementations of:

- Gravity: compute/provider discovery, capacity/quota-aware selection, execution routing and provider policy.
- Indra: intelligence classification, decision routing, model/provider selection and routing policy.
- Christos: crystallized intelligence and canonical brain/intelligence representations.
- Neura: Working Brain lifecycle/context, brain catalogue, intelligence specifications, model readiness/ranking and inference integration.
- Techne: capability catalogue, workflow graph/schema, validation, reusable workflow resolution, cycle prevention, event-driven admission/decomposition, execution receipts and workflow history.
- Hydra, Terra and Ferna: their existing storage, deployment/environment and execution integrations.
- Agora and ATAX Vault: canonical messaging and provider-account/credential brokering contracts.
- Shared authorization, Supabase data access, API schemas, event contracts, telemetry and error models used by the above.

Names above are product-level boundaries. The follow-up agent must inspect the actual code and preserve the current canonical module ownership; do not invent parallel implementations or move code blindly.

## Non-negotiable architecture

1. One authoritative implementation per internal module. Main ATAX and Remote apps must import/consume it or call the same canonical service/API. No platform-specific forks, copied source trees or behaviorally divergent rewrites.
2. Supabase and the existing ATAX backend remain the canonical durable state for brains, intelligence configuration, capability registrations and saved workflows. Do not create per-Remote brain/workflow databases or synchronization replicas.
3. Shared internal code should be extracted behind stable package/service boundaries only after dependency and runtime audit. Select a distribution mechanism compatible with the existing repositories, build systems, private source access and release pipelines; document why. Do not assume that a public npm package is acceptable.
4. Platform adapters are permitted only for OS-specific UI, secure local storage, local process/device execution, native APIs, Appium integration and local MCP transport. They must implement shared contracts rather than duplicate domain logic.
5. Version shared packages/contracts explicitly. Define compatibility policy, minimum supported versions, upgrade behavior and graceful incompatibility errors. Avoid silently loading stale internal implementations.
6. Every Remote can optionally expose an authenticated local MCP server to local MCP clients. Its tools must be discoverable, scoped, auditable and limited to the user's authorized shared operations plus that device's local capabilities.
7. Provider credentials remain in ATAX Vault. Remote local accounts are device-scoped references/configuration, not a second credential authority.
8. Agora must enforce principal + worker/device scoping server-side. A Remote may read/send its own authorized messages, not enumerate other workers' message streams.

## Main ATAX work

- Audit current module locations, import graph, build targets, runtime assumptions and Supabase service boundaries.
- Establish the canonical shared-core package/service boundary with the least disruptive extraction path.
- Make the main app consume the extracted boundary first, proving there is still only one implementation.
- Publish or otherwise make the versioned shared contract consumable by private Remote repositories without leaking secrets or requiring Codespaces.
- Add contract tests for Gravity, Indra, Christos, Neura, Techne, Vault and Agora.
- Add compatibility/version checks and a parity test harness usable by all Remote CI pipelines.
- Document ownership: which repo owns source, which repo owns platform adapters, and how releases propagate.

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

- [ ] Canonical module inventory and dependency map reviewed.
- [ ] Main ATAX consumes the shared boundary; no duplicate canonical source remains.
- [ ] Android, iOS, Linux and macOS integration contract documented and versioned.
- [ ] All parity tests run in main CI and can be consumed by Remote CI.
- [ ] Security review covers local MCP authentication, Vault references, Agora isolation and local account scope.
- [ ] Migration and rollback plan documented.
- [ ] No release is declared complete until each Remote agent supplies build/test evidence and a cross-platform parity report.

## Handoff

The platform-specific PRs depend on this contract. Coordinate package/API version and integration points with the main ATAX implementation agent before coding against an assumed package name or API.
