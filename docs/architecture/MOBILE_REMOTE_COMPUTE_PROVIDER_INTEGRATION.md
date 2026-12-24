# Mobile Remote Compute Provider Integration — Implementation Foundation

Status: architecture and acceptance foundation for coordinated Android, iOS, macOS, and Linux worker support. This PR does not claim implementation is complete.

## Objective
Use one canonical ATAX remote-worker contract across heterogeneous devices. Mobile devices must participate in distributed Techne/compute workloads where their real capabilities and OS execution policies permit. Do not create separate mobile dispatch pools or pretend mobile operating systems provide unrestricted desktop-daemon semantics.

## 1. Canonical worker state and availability (P0)
Replace status-only availability with a single normalized state model used by worker registry, discovery, compute-machine listing, Gravity, dispatch, and UI.
Required independent fields: installationState, configurationState, permissionState, processState, backgroundExecutionState, connectionState, availabilityState, lastHeartbeatAt, leaseExpiresAt, appliedConfigRevision, desiredConfigRevision, effectiveConfig, permissionReport, suspensionReason, capabilities, protocolVersions.
Explicit online=false, stale/disconnected state, expired heartbeat/lease, missing effective config, config revision mismatch, revoked permission, or unsupported background state must override status=idle. Share one normalizer and fixtures across discovery, compute list, Gravity and dispatcher. Use injected clocks.

## 2. Mobile background working onboarding (P0)
Background working is the default product configuration and onboarding goal on Android and iOS. On first launch and every launch where background readiness is missing, show a resumable dialog that guides the user through platform-supported permissions/settings. Re-check actual state after returning from Settings; a button click is not proof of permission. Allow deferral and report restricted/suspended accurately. Persist verified state and onboarding progress, not assumed permission.

### Android
Use a persistent foreground service with a user-visible notification, correct service type/manifest permissions, and supported boot/restart lifecycle. Guide the user through notification permission, foreground worker activation, battery optimisation/unrestricted usage, and OEM autostart/background controls where present. Respect API-level and target-SDK restrictions. Never silently bypass user controls.

### iOS
Use only Apple's supported BackgroundTasks, permitted background modes, push/background refresh where applicable, and bounded execution windows. Show onboarding for supported settings/permissions and re-check state on return. iOS does not allow an unrestricted always-on third-party daemon. Checkpoint, resume, and schedule eligible work within OS-granted windows. No private APIs or indefinite background loops.

### Shared lifecycle
Expose ready, action_required, restricted, scheduled_only, suspended, or unsupported. Keep a persistent setup/health screen and re-prompt after revocation or OS upgrade. macOS/Linux retain daemon/service behaviour and report equivalent normalized readiness.

## 3. Android compute correctness (P0/P1)
Unknown workflow operations fail closed; remove handlers that return ok=true while echoing input. Success receipts require actual execution, captured output/exit code, valid fencing token, and independent receipt validation. Android publishes atax-workflow-execution-v1 in protocolVersions. Runtime discovery reports actual availability/versions for shell, toybox, curl, tar, git, Java, Python, Node, Bun and package managers; never assume Linux/macOS parity. Use ATAX Vault-brokered short-lived scoped credentials for private repository checkout; never persist/log tokens. Reconcile desired/applied config and report effective config and permission state. Feed CPU, memory, disk, thermal, battery, network and max execution duration into capability matching/chunk sizing.

## 4. Gravity and distributed dispatch (P0/P1)
Normalize capability IDs and provider declarations across Android/iOS/macOS/Linux. workflow_chunk requires canonical protocolVersions membership. Terra/Ferna eligibility requires verified support, configuration, permission, runtime and healthy service state. Gravity considers freshness, execution mode, capacity, resources, user policy and capability compatibility. A healthy idle Android worker can receive compatible bounded work; suspended iOS cannot receive immediate chunks merely because it was recently active.
Decompose workflows into independently claimable chunks and allow any eligible deployment/worker to execute chunks within declared capacity, including Cloudflare deployments other than the registration deployment. Do not pin all chunks to the originating deployment. Preserve idempotent claims, leases, fencing, retries, cancellation, checkpoints and independently verifiable receipts.

## 5. Terra, Ferna and FMRL
Verify Terra runtime/deployment tasks and Ferna build/compile tasks only where required toolchains exist. Do not set terraWorkerEnabled/fernaWorkerEnabled optimistically. FMRL remains absolute last resort after permitted local workers, Cloudflare/other remote workers and non-repo CI; require explicit user approval and explicit host-account selection under the workload-bound authorization envelope. Never auto-select an FMRL account.

## 6. iOS repository integration (P0/P1)
Identify the canonical iOS app repository and release/branch topology before implementation; do not guess its name. Add a native iOS background worker lifecycle adapter with capability-aware scheduling and checkpoint/resume. Add first-launch/repeated-launch setup dialog, supported Settings guidance, state rechecks and deferral. Register with the same ATAX worker identity, auth, heartbeat, config reconciliation, capability advertisement, dispatch, cancellation and receipt protocol. Surface foreground/background/suspended/terminated/relaunched transitions, Background App Refresh changes, Low Power Mode, network changes and scheduling delays honestly.

## 7. Configuration and observability
Fix desired/applied revision disagreement, including embedded revision 1 paired with API desiredRevision 0. Reconcile on launch, service start, reconnect, config update and permitted periodic execution. Missing effective config or permission report is not in-sync. Record applied revision, effective config, permission report, apply result/error and state transition timestamps. Redact credentials and secret-bearing command lines.

## 8. Required end-to-end acceptance matrix
Shared: truthful registration/state transitions; stale heartbeat/expired lease exclusion; config mismatch/missing permission exclusion; capability/protocol mismatch exclusion; chunk fan-out across multiple deployments/workers; independent receipts; retry/cancellation/fencing/idempotency/recovery; no false-success unsupported operations.
Android: shell exact stdout/stderr/exit code; public and private Vault-authenticated checkout; onboarding/notification/battery/autostart/deferral/settings recheck; Doze/OEM restriction/reboot/process death/network recovery; multiple physical devices executing distinct chunks; API 21 Moto G Android 5.0.2 build/install/launch/register/shell execution.
iOS: onboarding on missing/regressed readiness; supported BackgroundTasks registration/scheduling on physical device; deferral/settings recheck; lifecycle checkpoint/resume; Low Power Mode, Background App Refresh disabled, network loss and scheduling delay produce truthful states; no claim of continuous daemon availability.
Modules: Techne workflow chunks, Terra workload, Ferna workload, FMRL fallback negative tests and explicit two-stage authorization.

## 9. Implementation sequence
1. Shared availability normalizer, config invariants, capability schema and regression tests.
2. Android executor correctness, registration metadata, Vault checkout and onboarding/lifecycle.
3. Discover canonical iOS repository; implement native background onboarding/lifecycle and worker protocol integration.
4. Gravity/dispatch fan-out, Terra/Ferna gates and FMRL fallback tests.
5. Cross-platform end-to-end matrix on physical devices and live workers.

## Agent instructions
Inspect open PRs/branches in every affected repository before coding. Use ATAX Vault-backed GitHub capabilities for private repositories. Keep changes small and reviewable. Do not merge until CI, unit/integration tests, physical-device evidence and independent receipt verification are complete. Never claim iOS has desktop-style continuous daemon semantics.