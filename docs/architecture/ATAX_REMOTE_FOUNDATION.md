# ATAX Remote — Trusted Machine Foundation

Status: architecture and implementation contract for the ATAX Remote expansion.
Target PR: #1942 (currently the terminology/compatibility groundwork).
This document is a foundation for the follow-on implementation; it does not claim that the capabilities below are already implemented.

## 1. Objective

Turn an enrolled ATAX Remote machine into a centrally manageable, persistent application and compute host. ATAX MCP must be able to configure the machine remotely after enrollment. The owner should not need to SSH into the machine or repeatedly approve routine operations.

The primary target is the owner's macOS machines (Intel and Apple Silicon), while preserving the existing Linux and Android compute-worker behavior. Do not regress the current job execution, device pairing, fleet discovery, graceful drain, or legacy API/tool compatibility.

## 2. Current baseline and constraints

The existing `local-worker/atax-local-worker.mjs` is an outbound-connected job runner. It:
- Registers machine identity and capabilities with ATAX.
- Receives jobs over the existing authenticated ATAX connection/event mechanism.
- Checks out repositories under `ATAX_WORKSPACE_DIR` (default `~/atax-workspaces`).
- Executes finite shell steps and streams job state/logs.
- Runs as the installing user's macOS LaunchAgent (or the existing Linux service mode).

It is not yet a persistent application supervisor, HTTP ingress, native-app manager, machine configuration controller, or OS sandbox. Its current job environment is derived from `process.env`; the app runtime must not inherit the Remote control token or unrelated daemon secrets.

The existing workspace path validation prevents repository-name path traversal; it does not confine arbitrary shell commands to that directory. A LaunchAgent has the filesystem and process permissions of its user. Do not describe workspace checks as a security sandbox.

## 3. Desired operating model

### Trusted Machine mode

Provide an explicit, opt-in **Trusted Machine** policy for personally owned and enrolled machines. It is intended to maximize unattended operation:
- Broad access to files and directories available to the authorized machine account, not just the default workspace.
- A configurable workspace root and additional allowed roots.
- Remote repository clone, update, build, install, start, stop, restart and health management.
- Persistent application processes that survive completion of the provisioning job and are supervised independently.
- Native macOS application launch through the logged-in user session where supported.
- Discovery and controlled exposure of verified application HTTP endpoints through ATAX's authenticated outbound channel.
- Machine-level configuration and status managed through ATAX MCP.

Trusted Machine is a high-trust execution policy, not a claim that ATAX can bypass macOS TCC, SIP, FileVault, administrator authorization, or other OS security boundaries.

### Restricted Application mode

Keep a narrower policy available for untrusted or externally supplied applications. It should use explicit directory, environment, process and resource boundaries where the host OS can enforce them.

Do not silently treat a path allowlist as a sandbox. If strong isolation is required, use an actual OS boundary (for example a separate unprivileged account, container or VM where appropriate) and report the effective isolation level.

## 4. macOS service architecture

Separate machine control from GUI-session operations:

1. **User-session agent (LaunchAgent):** owns the authenticated outbound connection, user-context filesystem operations, application lifecycle coordination, and GUI/native application launch in the logged-in session.
2. **Privileged helper (optional, separately installed):** handles only operations that genuinely require administrator/root privileges. Install and authorize it during explicit machine enrollment, not opportunistically during ordinary jobs.
3. **Local IPC boundary:** the LaunchAgent communicates with the helper through an authenticated, permission-restricted local IPC interface. The helper exposes a narrow allowlisted operation set; it must not become a general arbitrary-root shell.
4. **Recovery:** both components report health and version. A failed helper must not take down ordinary user-level Remote functionality.

Do not assume root automatically grants Full Disk Access or every TCC-protected capability. Detect actual effective access. Where macOS requires user/admin approval, request it during initial enrollment when practical, provide precise instructions, persist the authorization result, and avoid recurring prompts for already-approved operations. Never attempt to bypass TCC or other OS controls.

Keep existing daemon identifiers and installation paths compatible unless a migration is explicitly designed and tested. Support Intel and Apple Silicon and the repository's documented minimum macOS version.

## 5. Central configuration control plane

ATAX MCP is a first-class configuration client. The user must be able to configure a Remote centrally, not only by editing a file or running setup locally.

Use Supabase as the durable control-plane store for **desired configuration and reported effective state**. Do not use Supabase as the application HTTP data plane.

Each Remote configuration should include:
- `remote_id`, schema version, monotonically increasing revision and update timestamp.
- Operating mode and machine capabilities.
- Workspace root and additional authorized directory roots.
- Application execution policy and application/bundle allowlist as applicable.
- Persistent hosting enablement and resource policy.
- Endpoint exposure policy and declared endpoint metadata.
- Requested privileged capabilities and their authorization state.
- Last desired revision, last applied revision, effective configuration, apply status and structured error.
- Actor/audit metadata for centrally initiated changes.

Required behavior:
1. MCP authenticates the caller and authorizes the requested configuration change for the target Remote.
2. MCP writes a versioned desired configuration and audit record to Supabase.
3. The Remote receives a revision notification through its existing authenticated outbound connection (or retrieves the latest revision on reconnect).
4. Remote fetches the full configuration over an authenticated channel, validates schema, machine capability and local authorization ceiling, then applies it atomically.
5. Remote reports applied revision, effective settings, unmet requirements and errors.
6. MCP can read back and verify the actual effective state; a successful database write alone is not proof of application.
7. Failed updates retain the last-known-good effective configuration. Support rollback to a prior valid revision.

Provide per-machine targeting first. The data model should not prevent future policy groups/fleet-wide configuration.

### Local and central authority

Local setup/CLI configuration remains available for bootstrap and recovery. Central desired state may change settings only within the machine's pre-authorized capability ceiling. Local hard-deny, OS permission boundaries and explicit owner revocation always win. A centrally requested increase in machine access that was not pre-authorized must be reported as pending owner approval, not silently applied.

Separate:
- requested capability,
- locally authorized capability,
- effective capability,
- current operational health.

Never represent a requested permission as granted until the Remote independently verifies it.

## 6. Persistent application hosting

Introduce a distinct application lifecycle model rather than stretching the finite compute-job state machine.

An application instance should have stable identity and metadata including:
- `app_id`, `instance_id`, `remote_id`, repository, revision and deployment artifact.
- Workspace and entrypoint.
- Runtime type and launch configuration.
- Lifecycle state: `provisioning`, `starting`, `running`, `stopping`, `stopped`, `failed`.
- Health state, last activity, process/service identity and timestamps.
- Declared endpoints and their verified status.

Required lifecycle operations: provision, install/build, start, stop, restart, health check, logs, update/redeploy and cleanup. Provisioning jobs may finish successfully while the managed application remains running. App lifecycle must survive Remote daemon restarts and reconcile desired vs actual state on reconnect.

Support multiple instances of the same app across multiple Remotes. Keep instance placement and routing metadata in Supabase. Implement load balancing at the ATAX gateway/control-plane edge using healthy registered instances; Supabase stores registry/metadata and is not in the HTTP request path.

## 7. Endpoint exposure and routing

No public inbound port, SSH tunnel setup, or user-managed port forwarding should be required.

The Remote establishes outbound authenticated connectivity to ATAX. An endpoint is eligible for exposure only when it is:
- Explicitly declared by the app manifest/deployment configuration, or discovered by a documented and verifiable mechanism.
- Probed and confirmed reachable on the local machine.
- Bound to the owning app instance and Remote identity.
- Allowed by the Remote's effective endpoint policy.

Do not invent ports or assume every native app has an API. Do not expose arbitrary localhost listeners. Support revocation and automatic removal from routing when an instance becomes unhealthy, stops, or disconnects. Keep route registration authenticated and resistant to endpoint spoofing/IDOR.

## 8. Execution and credential isolation

- Preserve the existing compute-job path, but separate it from long-lived app supervision.
- App processes must receive an explicit minimal environment, not `{ ...process.env }` from the Remote daemon.
- Never pass the Remote bearer token, Supabase credentials, MCP credentials or unrelated host secrets into application processes.
- Store sensitive credentials in an OS-appropriate secret store; do not put plaintext secrets in Supabase desired configuration or logs.
- Apply explicit timeouts, output/log limits, process-tree cleanup and resource controls where supported.
- Validate repository refs, artifact paths, entrypoints, endpoint declarations and app identity.
- Audit centrally initiated privileged operations and support immediate capability revocation.

## 9. MCP management surface

Add canonical ATAX Remote MCP operations (exact names may follow the repository's existing naming conventions) to:
- List Remotes and inspect capabilities/effective permissions.
- Get desired and effective configuration.
- Update configuration for a specific Remote.
- Inspect configuration revision/application status and errors.
- Request a privileged capability and inspect whether owner approval is required.
- List, deploy, inspect, start, stop, restart and remove app instances.
- Inspect verified endpoint registrations and routing health.

All mutations must enforce scopes and target-Remote authorization. Keep legacy `atax_compute_local_*` operations and API routes working as compatibility aliases during migration.

## 10. Implementation sequence

Implement in small, testable stages within this PR:

1. **Contracts and persistence:** define shared config/capability/status schemas, Supabase migration/store methods, revision and audit semantics, and validation tests.
2. **Remote configuration agent:** add authenticated revision delivery/fetch, atomic local config application, capability reporting, reconnect reconciliation and rollback. Keep current job protocol compatible.
3. **macOS trust foundation:** implement enrollment-time permission/capability inspection and the user-session/privileged-helper split only for operations that require it. Add install, upgrade, uninstall and recovery paths for Intel and Apple Silicon.
4. **Application supervisor:** introduce durable app-instance registry and Remote lifecycle manager, with process isolation and restart reconciliation.
5. **Endpoint gateway:** register and verify declared endpoints, proxy traffic through outbound authenticated Remote connectivity, and route only to healthy instances.
6. **MCP and UI surface:** expose central configuration and app-management operations, with truthful desired/effective/approval status.
7. **End-to-end validation:** test install-to-deploy-to-running-to-routed-request, restart/reconnect, permission denial, rollback, multiple instances and compatibility.

Do not implement all stages as one monolithic daemon rewrite. Keep each stage behind explicit contracts and feature flags where needed.

## 11. Acceptance criteria

The feature is not complete until all of the following are demonstrated:

- Existing enrolled Mac mini remains paired and can upgrade without losing its token, identity, workspace, or service registration.
- Existing compute jobs, graceful drain, fleet discovery, Android behavior, and legacy route/tool aliases continue to pass regression tests.
- After one-time enrollment and all legitimately grantable authorizations, ATAX MCP can remotely change a Remote's workspace, allowed roots and hosting policy without SSH or recurring routine prompts.
- Remote independently validates and reports effective permissions; unsupported or OS-protected capabilities are clearly identified as requiring owner/admin action.
- Configuration revisions are idempotent, ordered, auditable, reconnect-safe and rollback-capable.
- A repository can be deployed as a persistent app, remain running after its deployment job and Remote reconnect, and be stopped/restarted remotely.
- A declared and verified app endpoint can be reached through ATAX without opening a public inbound port.
- Multiple healthy instances can be registered and selected by the gateway; unhealthy instances are removed from routing.
- App processes do not inherit Remote/MCP/Supabase control credentials.
- Tests cover macOS Intel and Apple Silicon behavior where CI permits, Linux compatibility, permission-denied paths, malformed config, stale revisions, daemon/helper restart, endpoint spoofing and authorization failures.
- CI/build/typecheck/tests pass. Do not merge or mark ready until evidence is attached.

## 12. Non-goals and prohibitions

- ATAX Remote must not spawn or schedule autonomous ATAX agents. It executes externally authorized machine jobs and manages application processes only.
- Do not bypass macOS TCC, SIP, administrator consent or other OS security controls.
- Do not claim a directory allowlist confines arbitrary shell commands unless an OS-enforced sandbox actually does so.
- Do not use Supabase as an HTTP traffic proxy.
- Do not expose undeclared/unverified ports or invent APIs for applications.
- Do not break existing worker tokens, IDs, routes, tables, daemon labels or workspace paths without a tested migration.
