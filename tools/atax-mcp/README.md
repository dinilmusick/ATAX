# ATAX Remote MCP Gateway

This is an **additive remote Model Context Protocol (MCP) adapter**, not an alternative ATAX implementation. ATAX's existing GitHub-native repository/tools access and direct Supabase connector operations remain available and **do not call this Worker**. Both paths read/write the **same canonical Supabase records and RPCs**.

## Runtime

- Stateless Cloudflare Workers `fetch` service, **Streamable HTTP** `POST /mcp` (JSON-RPC 2.0, MCP `2025-06-18`, also accepting `2025-03-26`); no custom agent process, resident runtime, scheduling, polling, queuing or autonomous actions.
- `GET /health`: non-sensitive liveness. `GET /mcp`: 405 because the server is stateless and does not offer a stand-alone SSE notification stream. `DELETE /mcp`: 405 (no MCP sessions). `POST /mcp`: initialize, ping, tools/list, tools/call, resources/list, resources/templates/list, resources/read, prompts/list, notifications/initialized. Batched JSON-RPC messages are accepted.
- Exactly defined, schema-validated `atax_*` tools backed by canonical PostgREST RPCs; **no generic SQL or arbitrary RPC execution**. Live skill instructions come from the Supabase Skills Database.
- A verified token principal supplies every agent/verifier identity. The caller may never pass an impersonated `agent_id` or bypass task claim tokens. Lease fencing, loop contracts, submission and independent verification remain enforced by PostgreSQL.

## Secure configuration

Deploy to a selected Cloudflare account using Wrangler from this directory (Node 22+):

```bash
node --test worker.test.mjs
npx wrangler deploy
```

Configure **only** the HTTPS Data API connection secrets on your Worker (`ATAX_SUPABASE_URL` and `ATAX_SUPABASE_SECRET_KEY`). Never place secrets in `[vars]`, git, logs, or chats.

```bash
npx wrangler secret put ATAX_SUPABASE_URL
npx wrangler secret put ATAX_SUPABASE_SECRET_KEY
```

Owner authentication policy (`MCP_OWNER_SUBJECT`, `MCP_SHARED_TOKEN_SHA256`, `MCP_SHARED_SUBJECT`, `MCP_SHARED_SCOPES`, `MCP_AUTH_*`, `MCP_ATAX_OWNER_JWT_SUBJECT`, `MCP_AUTH_OWNER_SCOPES`) and encrypted GitHub/Cloudflare credentials live inside Supabase (`atax_private.mcp_server_settings` and Supabase Vault via `atax_private.provider_accounts`), loaded per request through `atax_mcp_runtime_config_v1` over HTTPS Data API:

1. **Recommended**: Configure `MCP_AUTH_JWKS_URL`, `MCP_AUTH_ISSUER`, and `MCP_AUTH_AUDIENCE` for signed, audience-bound resource tokens. Configure **exactly one verified owner** using `MCP_ATAX_OWNER_JWT_SUBJECT`, with scoped permissions in `MCP_AUTH_OWNER_SCOPES`. The gateway refuses non-owner subjects even if their JWT includes `atax:*` scopes. `MCP_AUTH_AUTHORIZATION_SERVER` optionally sets protected-resource metadata; ATAX does not mint tokens.
2. **Single-owner bootstrap**: Generate a **random 48+ byte** bearer token outside the repo, store only its SHA-256 hex digest as the `MCP_SHARED_TOKEN_SHA256` Worker secret, and configure `MCP_SHARED_SUBJECT` and `MCP_SHARED_SCOPES` (space separated). Use **read-only by default**. Do not share the same token between an executing worker and its independent verifier; for distinct principals prefer JWT mode. Neither the bearer token nor any Supabase secret belongs in source, issues, tests, logs or chats.

A sample credential-generation sequence *on your own trusted machine*:

```bash
TOKEN="$(openssl rand -base64 48 | tr -d '\n')"
printf %s "$TOKEN" | shasum -a 256 | awk '{print $1}'
# Secret-store only the digest as MCP_SHARED_TOKEN_SHA256.
# Supply TOKEN securely to your MCP client; never commit or paste it into issues.
```

Optional `MCP_ALLOWED_ORIGINS` (comma-separated exact HTTPS origin strings) enables browser CORS and Origin checking; unlisted browser origins are rejected. Non-browser clients usually omit Origin. Authentication is **fail-closed** if mandatory DB or token configuration is missing. Only HTTPS JWKS endpoints are accepted; unknown signature keys, expired/invalid JWTs, missing scopes and malformed input are rejected. Set Cloudflare Access/WAF rate limits separately before exposing the service publicly.

**Important:** This is deliberately a **single-owner** gateway. No multi-user BYOC onboarding, tenant credential storage, or shared access to the owner's ledger is supported. `SUPABASE_SECRET_KEY`/service-role credentials must remain server-side only.


## First-class GitHub, Unified Routing & Last-Resort FMRL tools

The server exposes `atax_github_workflows_guide` (always read first), `atax_github_repository_create` and `atax_github_repository_inspect` for permanent repositories, unified capability/routing/backup tools (`atax_providers_list`, `atax_accounts_list`, `atax_capabilities_list`, `atax_capability_spec`, `atax_account_probe`, `atax_capacity_usage`, `atax_routing_evaluate`, `atax_ci_run`, `atax_ci_inspect`, `atax_compute_request`, `atax_backup_*`), plus `atax_fmrl_create_run_dispose` and `atax_fmrl_get_status` for **last-resort automatic provision → run → mandatory delete and independent 404**. CI routing strictly prefers `local_runtime -> external_ci (CircleCI, Azure DevOps, GitLab, Bitbucket) -> github_actions -> fmrl_last_resort`, and FMRL calls the ATAX GitHub Actions *controller* rather than running target code in ATAX. Tools enforce distinct operator permissions (`atax:read`, `atax:write`, `atax:github:read`, `atax:github:create`, `atax:fmrl:execute`). Full setup, security and agent examples: [GITHUB_TOOLS.md](GITHUB_TOOLS.md).


## Single-owner provider secrets — managed in Supabase Vault

See **[OWNER_SETUP.md](OWNER_SETUP.md)** for the complete credential map, GitHub repository secrets boundary, and direct-GitHub/Supabase connector parity rules.

| Store | Secret / Record | Function |
| --- | --- | --- |
| Worker secret | `ATAX_SUPABASE_URL` | Canonical ATAX Supabase HTTPS API URL |
| Worker secret | `ATAX_SUPABASE_SECRET_KEY` | Canonical ledger server key for HTTPS Data API / PostgREST |
| Supabase Vault | Multi-provider accounts (`github`, `cloudflare`, `vercel`, `neon`, `circleci`, `gitlab`, `azure_devops`, `bitbucket`, `google_cloud`, etc.) | Encrypted per-alias credentials, metadata, policy constraints & native quota bindings hydrated via `MCP_UNIFIED_ACCOUNTS_JSON` + legacy `GH_KEY_<ALIAS>` / `CF_KEY_<ALIAS>` |

Duplicate alias bindings fail closed; secret *values* never appear in MCP tool results. Use `atax_accounts_list` / `atax_provider_accounts_list` to discover aliases, and either pass an explicit `account` selector on single-account tools or route by native-unit capacity gravity via `atax_ci_run` / `atax_compute_request`.

GitHub **repository secrets** and Cloudflare **Worker secrets** are independent stores. The same alias names can be configured in both, but GitHub Actions must explicitly map its own repository secrets into trusted workflow jobs; ordinary direct ChatGPT GitHub/Supabase connectors use their existing connector authentication. **Neither direct connector depends on this Worker.**

## Canonical single-owner admission

The Worker uses one Supabase server-side key for the same ledger accessed directly through the ChatGPT Supabase connector. It admits canonical ledger tools, provider tools, resources and prompts **only to the verified owner**, identified by (1) the actually verified bootstrap bearer and its exact shared subject, or (2) the verified OAuth JWT subject pinned in `MCP_ATAX_OWNER_JWT_SUBJECT`. The signed JWT's scope claims alone are never enough to gain owner access. Required per-tool scopes still apply after owner authentication.

Provider credentials are stored encrypted in **Supabase Vault** under the singleton instance owner (`atax_private.provider_accounts`) and loaded by `atax_mcp_runtime_config_v1` over HTTPS Data API — never tenant enrollment or per-user credential delegation. Direct GitHub/Supabase connector paths keep operating independently. A separate verifier identity and properly scoped verification authority remain required by ATAX's task governance.

## MCP client configuration

Configure your MCP client with a remote Streamable HTTP URL and a bearer Authorization header:

```text
MCP server URL: https://<your-worker-hostname>/mcp
Authorization: Bearer <your-client-access-token>
```

**When claim validation fails:** the agent stops updating the old task and calls `atax_task_handoff` with `task_id`, the lost `claim_token`, a partial-work note and optional evidence context. The event is append-only and does **not** renew the old claim. The same external agent then calls `atax_task_claim_next` or `atax_goal_claim_task` to occupy another available socket. Do not terminate the overall session merely because one lease expired.

An authenticated client sends `initialize`, `notifications/initialized`, `tools/list`, then `tools/call` (e.g. `atax_context`) to hydrate live state. For work, call `atax_skill_get` and `atax_goal_overview`, then claim work with fenced task tools. `atax_verification_claim` must run with an **independent verifier identity**; never self-certify. See `tools/list` for current schemas.

## Parity and tests

`node --test *.test.mjs` exercises both negative and positive protocol handshakes, CORS and origin checks, tool/resource discovery, credential denial, RSA JWKS verification, guarded RPC mappings, claim/heartbeat/submission mappings and verifier-scope segregation without making production writes. This is a **local contract test**; it does not assert a deployed Supabase integration is working.

Production acceptance requires, on the *selected* Cloudflare account: bound secrets and identity provider, a live `/mcp` handshake, actual scoped `atax_context` and `atax_skill_get`, an isolated **real** task claim→heartbeat→submit→independent verifier→finalize (with separately authorized identities), denial of an unauthorized client, and regression checks that direct GitHub+Supabase access still works during an MCP outage. Record exact evidence on the feature issue. Never mutate unrelated production tasks for smoke testing.

## Boundaries

ATAX is only a coordination control plane and tooling provider. This gateway neither creates external agents nor schedules them. It never executes target code; ATAX's existing container-first and disposable FMRL compute boundary remains in force. Remote MCP outages must not affect GitHub-native agents.
