# ATAX Capabilities

A capability is the semantic container for everything an agent can use for a coherent purpose. It composes existing skills and executable assets with application APIs, external MCP servers, and optional ATAX-generated MCP exports.

## Surfaces

- **Skills**: instructions and agent procedures resolved from `public.skills` and `public.skill_versions`.
- **Assets**: scripts, code, configs, references, and tests attached through `public.skill_assets`.
- **Endpoints**: application APIs in `public.capability_endpoints` with natural-language descriptions, JSON schemas, `auth_reference` pointers, and safety metadata (`side_effect`, `idempotent`, `confirmation_required`).
- **MCP servers**: connections to externally hosted MCP servers in `public.capability_mcp_servers` with synchronized tool schemas in `public.capability_mcp_tools`; ATAX stores connection metadata and `auth_reference`, never credentials. See [tldraw Remote MCP Capability](tldraw-mcp.md) for the built-in `tldraw` capability (`https://mcp.tldraw.com/mcp`).
- **MCP exports**: declarative manifests in `public.capability_mcp_exports` that expose selected `mcp_exposed=true` endpoints through the generic ATAX MCP adapter (`tools/atax-mcp/capability-adapter.mjs`).

MCP is an access surface, not the capability's primary data model.

## Resolution and Hydration Flow

`Task / Goal (required_capabilities)` -> `atax_mcp_task_hydrate_v1` / `atax_mcp_capability_resolve_v1` -> `skills + skill_assets + endpoints + mcp_servers + mcp_exports` -> `atax_capability_endpoint_invoke` / external execution -> evidence -> independent verification.

## Security Boundary

- Credentials remain in the existing credential/Vault path (`atax_private.provider_accounts` / server-side `CAPABILITY_AUTH_*` / provider env aliases).
- Capability records, metadata, schemas, and URIs reject embedded credentials, secret-bearing keys, and raw tokens (`atax_capability_assert_no_secrets_v1`, `atax_capability_assert_safe_uri_v1`, `atax_capability_assert_safe_auth_ref_v1`).
- Read endpoints must use `GET`, `HEAD`, or `OPTIONS`. Destructive endpoints must set `confirmation_required = true`, and invocation fails closed until `confirmed: true` is supplied.
- Mutating RPCs are restricted to `service_role`; `anon` and `authenticated` cannot mutate capability records.
