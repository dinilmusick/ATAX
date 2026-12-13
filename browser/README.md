# ATAX Browser Runtime (foundation)

This directory defines the provider-neutral browser contract. It is intentionally an adapter boundary, not a second scheduler or credential registry.

## Execution providers

1. **ATAX Remote worker** — preferred for persistent, visible, machine-local browser sessions on Android, macOS and Linux. Worker capabilities and health determine eligibility.
2. **Cloudflare Browser Run** — first-class cloud execution/fallback through a Browser Run binding or CDP/API adapter. It runs managed Chromium on Cloudflare's browser infrastructure; it is not a Chromium process embedded in the ordinary Worker isolate.
3. **Future providers** — implement the same `BrowserProviderAdapter` contract; do not add provider-specific task semantics to the orchestration layer.

## Session invariants

- A session has one current fenced execution lease at a time.
- Worker loss marks a session recoverable; it does not imply that a browser process or its in-memory profile migrated.
- Persist safe checkpoints (URL, tab identifiers, task step, provider/worker identity, lease epoch, timestamps) and opaque credential references only.
- Never persist cookies, local storage, raw CDP/WebSocket URLs, browser profile directories, passwords or OAuth tokens in ordinary Supabase rows, task context, or logs.
- Recovery on a different worker replays only safe/idempotent steps. Reauthenticate or request user intervention when the new browser lacks the previous authenticated profile.
- Human handoff pauses automation, opens a scoped live view in ATAX UI, records the requested action and expiry, and resumes only after explicit completion plus state revalidation.

## Credential boundary

The existing `server/supabaseVault.ts` and `atax_private.provider_accounts` are the canonical vault/account foundation. Extend them through migrations and server-owned RPCs; do not create a competing registry. New credential kinds include password, OAuth refresh/access credentials, API key, and service-account material. The agent receives opaque references and operation results, not plaintext credentials. Authorized browser workers receive only the minimum secret material required for the specific login/API action over an authenticated channel.

Google should use official OAuth consent and provider APIs as the default connection route. Stored passwords remain a supported vault item for sites that permit password-based automation, but Google sign-in, MFA, CAPTCHA and security challenges must be completed through the official page and user handoff—not bypassed.

## Current status

This PR adds the shared contracts and architecture boundaries only. Browser provider adapters, stream transport, UI, credential schema changes, and provider onboarding are intentionally left as implementation stubs for the follow-on agent.
