# ATAX Standardized Capabilities

Every ATAX **Capability** lives in the **Supabase ledger** (`public.capabilities` + `public.capability_endpoints`) with **zero hardcoded capabilities** in application or MCP source code.

Instead of fragmenting capabilities into separate skills, scripts, repositories, APIs, and MCP surfaces, every capability is divided cleanly into **Capability Endpoints**.

## Standardized Endpoint Structure

```
CAPABILITY (public.capabilities)
├── definition endpoint (default, endpoint_role = 'definition', slug = 'definition')
│   ├── SKILL.md (mandatory, <= 150 words, compressed pseudo-code / caveman style)
│   ├── RULES.md (optional, <= 150 words)
│   └── execution_kind = 'none' (locked)
└── action endpoints[] (endpoint_role = 'action')
    ├── SKILL.md (mandatory, <= 150 words)
    ├── RULES.md (optional, <= 150 words)
    └── execution_kind (optional, strictly mutually exclusive):
        - 'none'   : pure skill (+ optional rules)
        - 'script' : single function call on a Script
        - 'repo'   : single function call on a Full Repo
        - 'api'    : single endpoint call on an HTTP API
        - 'mcp'    : single endpoint call on an MCP tool/server
```

## Hard Invariants

1. **No Hardcoded Capabilities**: Canonical platform capabilities (`repository`, `backup-mirror`, `ci-cd`, `compute`, `deploy`, `functions`, `containers`, `vm`, `cloud-shell`, `storage`, `artifacts-packages`, `usage`, `inference`, `email`, `fmrl-cloud-dev`) are seeded and stored in `public.capabilities` in Supabase.
2. **Default Definition Endpoint**: Every capability has one default `definition` endpoint (`endpoint_role = 'definition'`, `slug = 'definition'`) containing a compressed pseudo-code / caveman `SKILL.md` (`<= 150` words) and `execution_kind = 'none'`.
3. **Mandatory `SKILL.md` (`<= 150` words)**: Every endpoint must include a non-empty `SKILL.md` of at most 150 words.
4. **Optional `RULES.md` (`<= 150` words)**: Any endpoint may optionally include `RULES.md` of at most 150 words.
5. **Mutual Exclusivity**: An action endpoint may bind **at most one** execution target (`none`, `script`, `repo`, `api`, or `mcp`). Combining a script call with an API call, or binding two MCP calls in one endpoint, is rejected at the shared validator, MCP tool, and Postgres `CHECK` constraint layers.

## Security Boundary

- Credentials remain in the Vault / provider account path (`auth_reference` aliases only; raw secrets are rejected).
- API and MCP URIs must be public HTTPS without embedded credentials (`atax_capability_assert_safe_uri_v1`).
- Read API endpoints must use `GET`, `HEAD`, or `OPTIONS`. Destructive endpoints require `confirmation_required = true` and `confirmed: true` on invocation.
- Mutating RPCs are restricted to `service_role`.
