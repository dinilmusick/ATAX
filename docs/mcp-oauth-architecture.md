# ATAX Remote MCP OAuth 2.1 & Multi-Account Architecture

## 1. Architecture Overview

```mermaid
sequenceDiagram
    participant Client as Remote MCP Client (Gemini / Claude)
    participant Worker as Cloudflare Worker (worker-dashboard.ts -> worker.mjs)
    participant SupaAuth as Supabase Auth OAuth 2.1 (/auth/v1)
    participant SupaDB as Supabase Data API & Vault
    participant GH as GitHub API

    Client->>Worker: POST /mcp (unauthenticated)
    Worker-->>Client: 401 + WWW-Authenticate (oauth-protected-resource/mcp)
    Client->>Worker: GET /.well-known/oauth-protected-resource/mcp
    Worker-->>Client: { resource, authorization_servers, registration_endpoint }
    Client->>Worker: GET /.well-known/oauth-authorization-server (optional)
    Worker->>SupaAuth: GET /auth/v1/.well-known/openid-configuration
    SupaAuth-->>Worker: OIDC / OAuth 2.1 metadata
    Worker-->>Client: Proxied discovery document
    Client->>SupaAuth: POST /auth/v1/oauth/clients/register (Dynamic Registration)
    Client->>SupaAuth: Authorization Code + PKCE (Google Login + Consent)
    SupaAuth-->>Client: Supabase JWT (ES256/RS256, sub=<user-uuid>, aud=authenticated)
    Client->>Worker: POST /mcp (Authorization: Bearer <jwt>)
    Worker->>SupaAuth: GET /auth/v1/.well-known/jwks.json (5m TTL cached)
    Worker->>Worker: Verify sig, iss, aud, exp, nbf, sub === MCP_ATAX_OWNER_JWT_SUBJECT
    Worker->>SupaDB: POST /rest/v1/rpc/... (using ATAX_SUPABASE_SECRET_KEY)
    Worker->>GH: Request using selected Vault GH_KEY_<ALIAS>
    Worker-->>Client: Scrubbed MCP JSON-RPC response
```

## 2. Deployed Endpoints & Configuration

- **Cloudflare Worker Entrypoint:** `wrangler.toml` (`name = "atax"`, `main = "worker-dashboard.ts"`)
- **Live MCP URL:** `https://atax.dextro1n1laevo.workers.dev/mcp`
- **Worker Secrets (Wrangler):** ONLY `ATAX_SUPABASE_URL` and `ATAX_SUPABASE_SECRET_KEY`.
- **Runtime Settings (`atax_private.mcp_server_settings` loaded via `atax_mcp_runtime_config_v1`):**
  - `MCP_AUTH_AUTHORIZATION_SERVER`: `https://<project>.supabase.co/auth/v1`
  - `MCP_AUTH_ISSUER`: `https://<project>.supabase.co/auth/v1`
  - `MCP_AUTH_JWKS_URL`: `https://<project>.supabase.co/auth/v1/.well-known/jwks.json`
  - `MCP_AUTH_AUDIENCE`: `authenticated` (or space/comma-separated list of accepted audiences)
  - `MCP_ATAX_OWNER_JWT_SUBJECT`: Supabase Auth `user.id` UUID of the owner's Google account
  - `MCP_AUTH_OWNER_SCOPES`: explicit space-separated `atax:*` scopes
  - `MCP_GITHUB_OWNER`

## 3. JWT Verification & Owner Isolation Rules

1. **Accepted Headers/Algorithms:** `typ` must be `'JWT'` (Supabase OAuth 2.1 default) or `'at+jwt'` (RFC 9068). `alg` must be `'ES256'`, `'RS256'`, or `'EdDSA'` matching the JWKS entry (`kty`/`crv`).
2. **Client Binding:** `azp` and `client_id` are optional; if present, both must satisfy safe identifier characters (`^[A-Za-z0-9_.:-]{3,160}$`).
3. **Claims Validation:** Exact `iss` match (`MCP_AUTH_ISSUER`), `aud` membership (`MCP_AUTH_AUDIENCE`), `exp > now`, `nbf <= now` (when present), and valid `sub`.
4. **JWKS Caching:** Keys are cached per `createHandler()` instance for 5 minutes; an unknown `kid` forces an immediate JWKS refresh before failing closed.
5. **Owner Pinning (`isOwnerPrincipal`):** Only when `claims.sub === env.MCP_ATAX_OWNER_JWT_SUBJECT` (and length >= 3) are `MCP_AUTH_OWNER_SCOPES` granted. Other authenticated Google/Supabase users receive no owner tools, no resources, and zero provider accounts.

## 4. Multi-Account Vault & Last-Resort FMRL CI Scoping

- Credentials across all 24 supported providers (`github`, `cloudflare`, `vercel`, `neon`, `circleci`, `gitlab`, `azure_devops`, `bitbucket`, `google_cloud`, etc.) live encrypted in **Supabase Vault** keyed by `(owner_subject, provider, alias)` and exposed to the Worker runtime via `MCP_UNIFIED_ACCOUNTS_JSON` plus legacy `GH_KEY_<ALIAS>` / `CF_KEY_<ALIAS>` bindings.
- `resolveProviderAccount(env, principal, provider, requestedAlias)`:
  - Rejects non-owners immediately.
  - Auto-selects when exactly one active account exists for that provider (or resolves via `gravity-router.mjs` when using `atax_routing_evaluate` / `atax_ci_run` / `atax_compute_request`).
  - Requires explicit `account` alias when multiple accounts exist on single-account tools (never guesses or falls back).
- **FMRL Last-Resort Controller & Consistency:**
  - `atax_ci_run` routes `local_runtime -> external_ci (CircleCI, Azure DevOps, GitLab, Bitbucket) -> github_actions -> fmrl_last_resort` and invokes FMRL only when no higher-tier path is eligible.
  - `assertOwner(env)` validates `MCP_GITHUB_OWNER` format without locking the runtime to a hardcoded developer handle.
  - `atax_fmrl_create_run_dispose` returns `{ request_id, account, dispatched_account, controller }`.
  - `atax_fmrl_get_status` accepts `account` and optional `dispatched_account`, failing closed before touching GitHub if they mismatch, and verifies cleanup via anonymous `GET /repos/<owner>/FMRL-<run_id>-<attempt>` returning `404`.

## 5. Settings UI "Test" Button Root Cause & Fix

- **Root Cause:** `server/settingsControlPlane.ts:testProvider()` previously passed `undefined` as `suppliedOwner` to `vault.testAccountConnection()`, and `testAccountConnection()` did not reject missing owner subjects up front.
- **Fix:** `testProvider()` (as well as `setEnabled()` and `deleteProvider()`) resolves the canonical owner subject via `atax_mcp_instance_owner_subject_v1` from the active authenticated session (`503` if unconfigured) and passes it explicitly; `testAccountConnection()` rejects `undefined`/`null`/`''` owner before any RPC call; `SettingsView.tsx` preserves non-2xx HTTP status codes in test result feedback.

## 6. Troubleshooting

| Symptom | Likely Cause | Fix |
| --- | --- | --- |
| Client sees `404` at `/.well-known/oauth-authorization-server` | Old Worker without route forwarding or `/auth/v1` stripped | Deploy `worker-dashboard.ts` + `worker.mjs` (both forward `/.well-known/oauth-authorization-server` and preserve `/auth/v1`) |
| Client connects & authenticates, but `tools/list` is empty (`[]`) | `MCP_ATAX_OWNER_JWT_SUBJECT` missing or set to email instead of Supabase `user.id` UUID, or `MCP_AUTH_OWNER_SCOPES` unset | Set `MCP_ATAX_OWNER_JWT_SUBJECT` to the Supabase Auth `auth.users.id` UUID and set `MCP_AUTH_OWNER_SCOPES` |
| `401 Unauthorized` with valid Supabase OAuth access token | `MCP_AUTH_AUDIENCE` mismatch (`authenticated` vs custom URL) or `typ` rejected | Verify decoded `aud` matches `MCP_AUTH_AUDIENCE` in `atax_private.mcp_server_settings` |
| GitHub tool errors with `Specify an account alias` | Two+ GitHub accounts configured and `account` omitted | Call `atax_provider_accounts_list` and pass `account: "<ALIAS>"` |
| Settings `Test` returns `404 Active Vault secret not found` | Account alias is currently `DISABLED` in Settings | Enable the alias before testing (`atax_mcp_runtime_config_v1` returns only enabled secrets) |
| Settings `Test` returns `503 Instance owner not configured` | `MCP_OWNER_SUBJECT` missing in `atax_private.mcp_server_settings` | Configure `MCP_OWNER_SUBJECT` in canonical settings |
