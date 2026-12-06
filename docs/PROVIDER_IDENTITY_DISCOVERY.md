# Provider Identity Discovery and Normalization

ATAX discovers real upstream account, user, and organization identities using official provider APIs rather than trusting configured credential aliases.

## Normalized Identity Schema

Every call to `discoverProviderIdentity` (and `probeProviderAccount`) returns an `identity` object with the following fields:

| Field | Type | Description |
|---|---|---|
| `provider` | `string` | Canonical lowercase provider identifier (e.g. `github`, `cloudflare`) |
| `alias` | `string` | Configured uppercase credential alias |
| `canonical_username` | `string \| null` | Upstream canonical username/login handle |
| `primary_email` | `string \| null` | Verified/authorized primary email (never inferred from alias or labels) |
| `display_name` | `string \| null` | Upstream display name / full name |
| `account_name` | `string \| null` | Account or workspace label |
| `organization_name` | `string \| null` | Primary organization, team, or workspace name |
| `provider_account_id` | `string \| null` | Immutable upstream user/account/org ID |
| `verification_status` | `string` | `verified`, `partial`, `invalid_credentials`, `insufficient_scope`, `api_failure`, `unavailable`, `unsupported`, `stale`, `unverified` |
| `verified_at` | `string \| null` | ISO-8601 timestamp of the upstream verification |
| `field_provenance` | `object` | Per-field `{ status, endpoint, method, scope, observed_at, note? }` |
| `unavailable_reasons` | `object` | Per-field `{ category, reason, endpoint, required_scope?, http_status? }` |

### Unavailable Reason Categories

- `unsupported`: Provider API does not expose this field for the credential type.
- `private_or_hidden`: Field is private on the upstream profile and not exposed.
- `missing_scope`: Credential lacks the required permission or OAuth scope (e.g. `user:email`, `User Details:Read`).
- `api_failure`: Upstream HTTP 5xx, network error, timeout, or invalid JSON.
- `unavailable`: Optional field is empty/unset or no organizations are accessible.
- `stale`: Cached identity exceeded freshness TTL (`DEFAULT_IDENTITY_MAX_AGE_SECONDS = 3600`) or refresh fell back to cached data after transient failure.
- `invalid_credentials`: Upstream rejected credential with HTTP 401.

## Provider Endpoints and Scopes

| Provider | Official Endpoints | Required Scopes / Permissions | Notes |
|---|---|---|---|
| **GitHub** | `GET /user`, `GET /user/emails`, `GET /user/orgs` | `user:email` (for private primary email), `read:org` (for private orgs) | Canonical `login` + immutable `id` from `/user`; primary email retrieved only from `/user/emails` (or public `/user.email` if `/user/emails` lacks scope), never inferred. |
| **Cloudflare** | `GET /client/v4/accounts`, `GET /client/v4/user` | `Account Settings:Read`, `User Details:Read` (for `/user`) | Account and user APIs inspected independently. Email-like account names on `/accounts` are never treated as `primary_email`. |
| **GitLab** | `GET /api/v4/user`, `GET /api/v4/groups` | `read_user`, `read_api` | Supports self-managed `base_url`. |
| **Azure DevOps** | `GET https://app.vssps.visualstudio.com/_apis/profile/profiles/me?api-version=7.1`, `GET https://dev.azure.com/{org}/_apis/projects?api-version=7.1` | `vso.profile`, `vso.project` | Supports PAT (Basic) and Entra Bearer tokens. |
| **CircleCI** | `GET /api/v2/me`, `GET /api/v2/me/collaborations` | Personal or org API token | `primary_email` is `unsupported` by CircleCI `/api/v2/me`. |
| **Bitbucket** | `GET /2.0/user`, `GET /2.0/user/emails`, `GET /2.0/workspaces` | `account`, `email` | Workspace-scoped tokens query `/2.0/workspaces/{workspace}` and mark user fields `unsupported`. |
| **Supabase** | `GET /v1/organizations` | Management API PAT (`sbp_...`) | Organization-scoped; personal user profile/email endpoints are `unsupported` in Management API v1. |
| **Neon** | `GET /api/v2/users/me`, `GET /api/v2/users/me/organizations` | Neon API Key | Returns user ID, email, login, display name, and orgs. |
| **Vercel** | `GET /v2/user`, `GET /v2/teams` | Vercel Access Token | Returns user ID, username, email, name, and accessible teams. |
| **Render** | `GET /v1/owners`, `GET /v1/services` | Render API Key | `canonical_username` is `unsupported`. |
| **Fly.io** | `POST https://api.fly.io/graphql` (`currentUser`), `GET https://api.machines.dev/v1/apps` | Fly API Token | `canonical_username` is `unsupported`. |
| **Railway** | `POST https://backboard.railway.com/graphql/v2` (`me`) | Railway API Token | Returns user ID, name, username, email, and teams. |
| **Koyeb** | `GET /v1/account/profile`, `GET /v1/apps` | Koyeb API Token | Returns user profile when accessible. |
| **Google Cloud** | `GET https://www.googleapis.com/oauth2/v3/userinfo`, `GET https://cloudshell.googleapis.com/v1/users/me/environments/default` | `openid email profile`, `cloud-platform` | `canonical_username` is `unsupported`. |
| **Northflank** | `GET /v1/projects` | Project/Team API Token | User/org identity fields are `unsupported` on `/v1/projects`. |
| **Hugging Face** | `GET /api/whoami-v2` | `read-email` (for `email`) | Returns username, ID, fullname, orgs, and optional email. |
| **OpenRouter** | `GET /api/v1/auth/key` | OpenRouter API Key | Exposes key `label` (`account_name`); user identity fields are `unsupported`. |
| **Google AI Studio, Groq, Cerebras, Together, NVIDIA, Anthropic, OpenAI** | Manifest `account_health_probe` (`/v1/models` / `/v1beta/models`) | API Key | API-key-only model endpoints verify key validity; user/org identity fields are marked `unsupported`. |

## Security and Freshness Guarantees

- **No Secret Leakage**: Credential tokens, `Bearer`/`Basic` headers, and known token prefixes are scrubbed via `sanitizeIdentityText` from all summaries, provenance notes, and error messages.
- **No Fabricated Values**: Missing, private, or unverified fields remain `null` with an explicit `unavailable_reasons` entry.
- **Freshness & Stale Handling**: `evaluateIdentityFreshness`, `markIdentityStale`, and `refreshProviderIdentity` track `verified_at` against `DEFAULT_IDENTITY_MAX_AGE_SECONDS` and preserve stale status on transient refresh failures.
