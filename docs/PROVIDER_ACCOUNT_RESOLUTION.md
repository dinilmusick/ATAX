# Provider Account Identity Persistence, Listing, and Resolution

This document describes the canonical ATAX account identity persistence, listing, and multi-identifier resolution contract implemented across `tools/atax-mcp/`, `server/`, and `supabase/migrations/`.

## Overview

Configured provider accounts are stored in `atax_private.provider_accounts` with secrets isolated in Supabase Vault (`vault.secrets`). Non-secret normalized provider identities (canonical username, primary email, display/account name, organization/team, immutable provider account ID, verification status, and timestamps) are persisted alongside each account record and surfaced across MCP and HTTP control-plane APIs.

**Security invariant:** Credential tokens, passwords, and authorization headers are **never** returned in any identity profile, listing response, resolution result, or error message.

---

## Normalized Identity Contract

Consumed from `probeProviderAccount` (`tools/atax-mcp/provider-adapters.mjs`, owned by Agent 1) and normalized by `normalizeAccountIdentity()` (`tools/atax-mcp/account-identity.mjs`):

```ts
interface NormalizedAccountIdentity {
  alias: string;
  provider: string;
  verified: boolean;
  verified_at: string | null; // ISO-8601
  account_name: string | null;
  display_name: string | null;
  primary_email: string | null;
  organization_name: string | null;
  canonical_username: string | null;
  provider_account_id: string | null;
  verified_identity: string | null;
  organizations: string[];
  teams: string[];
  field_provenance: Record<string, unknown>;
  unavailable_reasons: Record<string, unknown>;
  verification_status:
    | 'verified'
    | 'unverified'
    | 'stale'
    | 'unavailable'
    | 'permission_denied'
    | 'unsupported'
    | 'ambiguous';
}
```

---

## Shared Account Resolver (`resolveAccountIdentity`)

### Supported Inputs

Callers may resolve a configured account using `provider` plus any of:

- `alias` (e.g. `DINILMUSICK`, case-insensitive)
- `canonical_username` (e.g. `@dinilmeditates` or `dinilmeditates`)
- `primary_email` (e.g. `meditates@example.com`, case-insensitive)
- `display_name` / `account_name` (e.g. `Dinil Meditates`)
- `provider_account_id` (immutable upstream provider account ID)
- `organization` / `team` (`organization_name`, `organizations[]`, `teams[]`, `metadata.org`, `metadata.workspace`)
- Omitted `identifier` when only **one** canonical identity exists for the provider (backward-compatible single-account selection)

### Output Contract

```ts
interface AccountResolutionResult {
  ok: boolean;
  status:
    | 'resolved'
    | 'not_found'
    | 'ambiguous'
    | 'stale'
    | 'unavailable'
    | 'provider_auth_failed';
  provider: string | null;
  identity: NormalizedAccountIdentity | null;
  selected_alias: string | null;
  matched_by: string | null;
  refreshed: boolean;
  multiple_matches: boolean;
  deduplicated_identity: boolean;
  matched_aliases: string[];
  matches: Array<{
    canonical_key: string;
    selected_alias: string;
    aliases: string[];
    matched_by: string;
    identity: NormalizedAccountIdentity;
  }>;
  failure_reason: string | null;
  error: string | null;
}
```

### Resolution Rules

1. **Alias Deduplication:** Multiple configured aliases pointing to the same canonical upstream identity (`provider_account_id` -> `canonical_username` -> `primary_email` -> `verified_identity`) are grouped as a single canonical identity (`deduplicated_identity: true`, `matched_aliases: [...]`).
2. **Explicit Ambiguity:** If multiple distinct canonical identities match the identifier, resolution fails closed with `ok: false`, `status: 'ambiguous'`, `multiple_matches: true`, and `matches: [...]`. It never silently selects an arbitrary account.
3. **Stale/Missing Refresh:** Before declaring an account unresolvable (or when a matched identity is missing or older than `maxAgeSeconds`, default `3600s`), `resolveAccountIdentity` calls `probeProviderAccount` via `refreshAccountIdentity` and persists the refreshed identity via `atax_mcp_audit_provider_test_v2` / `atax_mcp_provider_identity_upsert_v1`.
4. **Distinct Failure Reasons:**
   - `not_found`: No configured account matches.
   - `ambiguous`: Multiple distinct canonical identities match.
   - `stale`: Cached identity exceeded TTL and refresh was disabled or unavailable when `requireFresh: true`.
   - `provider_auth_failed`: Upstream returned HTTP 401/403 or missing scopes (`verification_status: 'permission_denied'`).
   - `unavailable`: Account is disabled or upstream returned 5xx/network/timeout error.

---

## Caller Surfaces

### MCP Tools (`tools/atax-mcp/`)

- `atax_account_resolve`: Resolves `{ provider, identifier?, identifier_type?, refresh?, require_fresh? }` and returns `AccountResolutionResult`.
- `atax_accounts_list`: Refreshes missing/stale identities (unless `refresh: false`), returns `accounts` with `identity` and `canonical_identities`.
- `atax_provider_accounts_list`: Preserves `accounts` and `inference` alias lists while adding `identities` and `canonical_identities`.
- `atax_account_probe`: Accepts alias or supported identifier, probes via `probeProviderAccount`, persists normalized identity, and returns `{ ...probeResult, identity }`.

### Internal Helpers (for Agent 1 & Agent 4)

- `resolveAccountIdentity(...)` in `tools/atax-mcp/account-identity.mjs`
- `resolveUnifiedCredentialAsync(env, principal, provider, identifier, options)` in `tools/atax-mcp/provider-accounts.mjs`
- `resolveProviderAccountAsync(env, principal, provider, identifier, options)` in `tools/atax-mcp/provider-accounts.mjs`
- Synchronous `resolveProviderAccount(...)` and `resolveUnifiedCredential(...)` remain unchanged for legacy alias-only callers.

### HTTP Control Plane (`server/settingsControlPlane.ts` & `server/supabaseVault.ts`)

- `GET /api/settings/providers`: Includes normalized `identity` on each `ProviderAccountSummary`.
- `POST /api/settings/providers/resolve`: Resolves `{ provider, identifier?, identifierType?, refresh?, requireFresh? }` (`200` resolved, `404` not_found, `409` ambiguous/stale, `401` provider_auth_failed, `503` unavailable).
- `GET /api/settings/providers/:provider/:identifier`: Fetches a single account by alias or any supported identifier.
