# Hybrid browser automation architecture

## Objective

Give ATAX one general browser automation capability across connected Android, macOS and Linux workers, with Cloudflare Browser Run as a cloud execution fallback. The user sees and can control active sessions in an authenticated ATAX browser workspace. The system automatically requests user intervention only when automation cannot safely continue.

## Runtime topology

```text
Agent / MCP client
       |
       v
ATAX control plane (Cloudflare Worker)
  - browser session API + policy
  - worker selection + fencing
  - checkpoint/recovery coordinator
  - intervention requests + audit
       |
       +---------------------+
       |                     |
       v                     v
ATAX Remote workers      Cloudflare Browser Run
Android / macOS / Linux  managed Chromium sessions
       |                     |
       +----------+----------+
                  |
                  v
       Authenticated ATAX Browser UI
       live view + human intervention
                  |
                  v
       Supabase canonical metadata
       Vault refs + session/checkpoint state
```

The Cloudflare Worker is the control plane. It should not attempt to host a long-lived Chromium process inside a normal Worker isolate. Cloudflare Browser Run is a supported managed browser execution service accessible from Workers through a browser binding and from external runtimes through CDP/API. The local-worker pool remains the preferred route for machine-local profiles, native browser visibility and device-specific capabilities.

## Provider selection and failover

Provider selection is capability-driven, not hardcoded by operating system. A worker advertises supported engines, headless/headful capability, persistent-profile support, screen capture/input support, network region, resource limits and current capacity.

Default preference:
1. Eligible ATAX Remote worker with the required browser/profile capabilities.
2. Another eligible ATAX Remote worker.
3. Cloudflare Browser Run when the workflow is compatible and account limits/credentials permit it.

A session lease includes a monotonically increasing fencing epoch. A worker must prove its current lease before mutating session state. On disconnect, mark the lease suspect, allow a bounded reconnect/grace period, then transition to recovery only after lease expiry or explicit release. A stale worker must be unable to resume writes after failover.

**Failover is logical, not process migration.** A browser's live memory, cookies, local storage, extensions and local profile cannot be assumed portable. Persist a safe checkpoint and resume on another worker. Use encrypted portable profile transfer only as a separately designed, explicit feature with strict consent and threat analysis; it is not part of this foundation.

## Live view and user handoff

A session has a stable ATAX session ID independent of its current provider/worker. The provider adapter emits sanitized frames/events and accepts typed user input. The ATAX UI opens a dedicated browser workspace showing the live page, status, current task, and intervention instructions.

Handoff protocol:
1. Automation emits a typed `intervention_required` event with reason, instructions, expiry and a scoped viewer reference.
2. Coordinator pauses the automation lease and notifies the user.
3. UI attaches to the session using a short-lived, session-bound capability; do not expose provider API tokens or raw privileged CDP credentials to the browser app.
4. User completes the action and explicitly chooses Done or Failed.
5. Coordinator verifies session ownership, lease epoch, expiry and resulting page state before resuming automation.
6. Record redacted evidence and resume outcome.

Support MFA, CAPTCHA, passkeys, consent prompts, payment confirmations and unexpected UI states as user-intervention reasons. Never bypass site controls or treat a screenshot as proof of successful authentication.

## Supabase state and retention

Supabase stores the durable control-plane record only:
- stable session ID, owner/principal, task/request correlation and status;
- provider kind, worker ID, lease epoch, lease expiry and last heartbeat;
- safe checkpoint (URL, title, tab IDs, step key, timestamp);
- opaque credential reference IDs and policy labels;
- intervention request metadata and completion outcome;
- redacted audit/evidence events and bounded recovery history.

Do not store live video/frame streams, screenshots by default, cookies, local/session storage, raw passwords/tokens, browser profile contents, or bearer-bearing WebSocket/Live View URLs in ordinary tables. Stream frames directly from worker/provider to authorized UI using short-lived scoped transport tickets. If recordings are enabled, require an explicit retention policy and redact sensitive content.

## Credential vault and account identity model

Extend the existing Supabase Vault and `atax_private.provider_accounts` implementation. Do not add a second account registry.

- **Account group:** user-defined collection anchored by a primary email/identity label (for example `xyz@gmail.com`). Groups organize service tiles; they are not authentication principals.
- **Base provider identity:** one canonical Google identity for a Google email / subject, not separate unrelated accounts for Gmail, Google Cloud and Google AI Studio.
- **Service connection:** Gmail, Drive, Calendar, Google Cloud, Gemini/AI Studio and other service-specific grants/scopes linked to the base identity.
- **Credential slot:** independently versioned secret material for a service connection (OAuth grant, API key, password, service-account key), with scopes, expiry, status and rotation history.

A provider account can expose multiple service connections and multiple credential slots. Distinct Google Cloud projects or organizations remain separate resource bindings beneath the same Google identity where applicable. Never merge identities solely because their email strings match; verify the provider subject and let the user resolve ambiguous duplicates.

Existing GitHub accounts remain unchanged and should continue to work. Initial onboarding priority is Google, then Meta/Instagram/WhatsApp. Meta/Instagram/WhatsApp should use official Meta OAuth/API permissions and product-specific adapters where available; browser automation is the general fallback, not a way to evade API restrictions.

## Security requirements

- Supabase Vault or an equivalent server-side envelope-encryption service stores secrets. Encryption keys are never stored beside ciphertext in ordinary rows.
- Credential reads require owner authorization, purpose, account/service scope and an auditable short-lived grant.
- Plaintext secrets never enter MCP context, WorkSocket descriptions, logs, traces, screenshots or UI responses.
- Browser workers authenticate with per-device scoped tokens and receive secrets only for the assigned session and operation.
- Password entry and secret reveal require explicit authenticated user action; display is write-only by default.
- Support secret versioning, rotation, revocation, last-used metadata and account deletion cleanup.
- Use CSRF protection, origin checks, rate limits, session binding, redaction and audit events.
- No generic URL-fetch proxy; enforce hostname policy, private-network/loopback blocking, redirect revalidation and download restrictions to reduce SSRF and exfiltration.
- User handoff is required for MFA/CAPTCHA/passkeys and high-impact irreversible actions unless a narrowly scoped user policy explicitly authorizes them.

## Implementation slices

1. **Contracts and ledger reconciliation (this PR):** provider-neutral session/worker/intervention/credential/group types and security invariants.
2. **Worker browser runtime:** browser install/launch, worker capability heartbeat, command/event channel, screenshots/frames, session leases and clean shutdown on Android/macOS/Linux.
3. **Cloudflare Browser Run adapter:** binding/CDP session lifecycle, Live View, handoff commands, account quota checks and policy-compatible fallback.
4. **Control plane + persistence:** Supabase migrations/RPCs for sessions, checkpoints, worker leases, account groups, base identities, service connections and credential slots. Reuse existing Vault and provider account tables.
5. **ATAX browser UI:** authenticated dedicated browser workspace, session list, live view, user intervention notifications, account-group tiles and service connection management.
6. **Google onboarding:** official OAuth scopes and service connections for Gmail/Drive/Cloud/AI; then Meta/Instagram/WhatsApp.
7. **Certification:** worker loss/failover, stale lease fencing, secret isolation, OAuth refresh/revoke, UI handoff, provider policy, deployed Worker and cross-platform tests.

## Acceptance criteria for the completion agent

- Same automation contract works across Android, macOS, Linux and Browser Run.
- Killing a worker cannot cause duplicate concurrent control; replacement worker resumes only after lease fencing and safe checkpoint recovery.
- Human can see/control the session in ATAX UI, complete a challenge and return control to automation.
- Supabase contains only bounded session metadata and opaque secret references; no frame stream or raw secret leakage.
- Passwords are stored encrypted in the existing Vault, retrievable only by authorized scoped operations, rotatable and revocable.
- Gmail, Google Cloud and Google AI service connections appear under one verified Google identity/group, with distinct scopes/credentials where needed.
- Existing GitHub account behavior and current ATAX worker registration remain compatible.
- Cloudflare Browser Run is tested as a real fallback; ordinary Worker runtime does not assume local Chromium.
- Full tests, independent security review, deployment checks and evidence are attached before merge. Keep this PR open until those checks pass.
