# Capability MCP Contract

ATAX should expose capability discovery through the existing remote MCP surface. The minimum future tools are:

- atax_capabilities_search
- atax_capability_get
- atax_capability_resolve
- atax_capability_endpoint_invoke
- atax_capability_mcp_servers_list
- atax_capability_mcp_export_get

## Endpoint to MCP export

A capability MCP export is a declarative manifest. A generic adapter can turn each selected endpoint into an MCP tool using the endpoint name, description, input schema, output schema, side-effect classification and confirmation policy.

ATAX does not become the target application's canonical API. It provides an agent-facing adapter over explicitly registered endpoints.

## External MCP servers

External MCP servers are linked to a capability by capability_mcp_servers. Their discovered tools are represented by capability_mcp_tools. Authentication is resolved through an existing credential reference; secrets never enter capability responses, logs, manifests or public repositories.

## Compatibility

The existing skills, skill_versions, and skill_assets model remains authoritative for skills and executable assets. Capabilities compose that model rather than replacing it.
