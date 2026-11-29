# Capability MCP Contract

ATAX exposes capability discovery, resolution, endpoint invocation, external MCP sync, export retrieval, and task hydration through the remote MCP surface (`tools/atax-mcp/capability-tools.mjs`):

- `atax_capabilities_search` (`atax:read`)
- `atax_capability_get` (`atax:read`)
- `atax_capability_resolve` (`atax:read`)
- `atax_capability_endpoint_invoke` (`atax:write`)
- `atax_capability_mcp_servers_list` (`atax:read`)
- `atax_capability_mcp_export_get` (`atax:read`)
- `atax_capability_upsert` (`atax:write`)
- `atax_capability_delete` (`atax:write`)
- `atax_capability_skill_attach` (`atax:write`)
- `atax_capability_endpoint_register` (`atax:write`)
- `atax_capability_mcp_server_register` (`atax:write`)
- `atax_capability_mcp_server_sync` (`atax:write`)
- `atax_capability_mcp_export_upsert` (`atax:write`)
- `atax_capability_task_hydrate` (`atax:read`)

## Endpoint to MCP Export

A capability MCP export is a declarative manifest (`public.capability_mcp_exports`). The generic adapter (`tools/atax-mcp/capability-adapter.mjs` and `public.atax_mcp_capability_mcp_export_get_v1`) projects each selected `mcp_exposed = true` endpoint into an MCP tool definition with:

- `name`: `<capability_slug>__<endpoint_slug>`
- `title`, `description`, `inputSchema`, `outputSchema`
- `annotations`: `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`
- `safety`: `side_effect`, `idempotent`, `confirmation_required`, `method`, `auth_reference`

When `confirmation_required = true`, `confirmed: boolean` is injected into `inputSchema.properties` and `invokeCapabilityEndpoint` returns `CONFIRMATION_REQUIRED` unless `confirmed: true` is provided.

## External MCP Servers

External MCP servers are linked to a capability by `capability_mcp_servers` and their synchronized tools are persisted in `capability_mcp_tools`. `atax_capability_mcp_server_sync` supports both explicit tool lists and live `tools/list` discovery over HTTPS, resolving `auth_reference` from server-side credentials without storing or leaking secrets.

## Compatibility

The existing `skills`, `skill_versions`, and `skill_assets` model remains authoritative for skills and executable assets. Capabilities compose that model via `capability_skills` rather than replacing it.
