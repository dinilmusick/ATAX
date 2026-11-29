# ATAX Capabilities

A capability is the semantic container for everything an agent can use for a coherent purpose. It composes existing skills and executable assets with application APIs, external MCP servers, and optional ATAX-generated MCP exports.

## Surfaces

- Skills: instructions and agent procedures.
- Assets: scripts, code, configs, references and tests attached through the existing skill package model.
- Endpoints: normal application APIs with natural-language descriptions, schemas, authentication references and side-effect metadata.
- MCP servers: connections to externally hosted MCP servers; ATAX stores connection metadata, never credentials.
- MCP exports: a declarative manifest for exposing selected capability endpoints through a generic ATAX MCP adapter.

MCP is an access surface, not the capability's primary data model.

## Planned resolution flow

Task -> required capability -> skills/assets/endpoints/MCP servers -> executable access surface -> evidence -> independent verification.

This scaffold defines storage and discovery contracts. Follow-up implementation should add CRUD/RPC orchestration, MCP discovery/synchronization, endpoint invocation, generated MCP serving, and ledger capability requirements.

## Security boundary

Credentials remain in the existing credential/Vault path. Capability records contain references, not secrets. Endpoint and MCP-server URLs must not contain embedded credentials. Write and destructive operations declare their side-effect and confirmation policy.
