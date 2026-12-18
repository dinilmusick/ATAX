# Capability MCP Contract (ATAX 3.0 Techne Workflow-First)

> **ATAX 3.0 Migration Note:** Direct capability invocation (`atax_capability_endpoint_invoke`, `atax_code_execution_run`) is **disabled** on the public MCP surface (`DIRECT_CAPABILITY_EXECUTION_DENIED_TOOLS`). Capabilities are exposed exclusively as **Techne-category `capability_endpoint` nodes** inside a **Workflow**. See [`docs/atax-3-mcp-workflow-first-contract.md`](./atax-3-mcp-workflow-first-contract.md) for the complete ATAX 3.0 MCP client contract, module node categories, nested Workflow non-recursion rules, and Goal-scoped instance semantics.

## Public Workflow-First MCP Surface (`atax_capabilities`)

Connected MCP clients discover capabilities and execute Techne Workflows through the consolidated `atax_capabilities` endpoint (`tools/atax-mcp/consolidated-tools.mjs`):

- **Discovery (`atax:read`)**: `atax_capabilities_discover`, `atax_remote_workers_availability`, `atax_workflow_list`, `atax_workflow_get`, `atax_workflow_history_list`, `atax_workflow_inspect`, `atax_workflow_validate`, `atax_workflow_checkpoint_get`
- **Workflow Lifecycle & Execution (`atax:write`)**: `atax_workflow_compose`, `atax_workflow_execute`, `atax_workflow_edit`, `atax_workflow_rerun`, `atax_workflow_save`, `atax_workflow_cleanup_expired`

### Standard Execution Loop

1. Call `atax_capabilities` with `operation: "atax_capabilities_discover"` (optional `category`, `query`, `capability_id`) to retrieve machine-readable `executionContract`, `workflowRef`, `accountRouting`, `connectorPreference`, and `inputSchema`.
2. Compose a Workflow via `atax_workflow_compose` using Techne `capability_endpoint` nodes (and any other verified module node categories: `sub_workflow`, `brain_context`, `hydra_drive`, `ferna_furnace`, `terra_burrow`, `storage_volume`, `branch`, `script`, `eval`).
3. Validate via `atax_workflow_validate` (schema checks, transitive cycle rejection, fan-out/depth bounds, secret isolation).
4. Execute server-side via `atax_workflow_execute` (passing `confirmed: true` when an endpoint has `confirmationRequired: true`).
5. Inspect bounded receipts via `atax_workflow_inspect` and opt-in checkpoints via `atax_workflow_checkpoint_get`.

## Internal Registry & External MCP Sync

Internal capability catalog registration and external MCP export manifests (`tools/atax-mcp/capability-tools.mjs` and `tools/atax-mcp/capability-adapter.mjs`) remain backing administrative primitives:

- `atax_capabilities_search`, `atax_capability_get`, `atax_capability_resolve`, `atax_capability_mcp_servers_list`, `atax_capability_mcp_export_get`, `atax_capability_task_hydrate` (`atax:read`)
- `atax_capability_upsert`, `atax_capability_delete`, `atax_capability_skill_attach`, `atax_capability_endpoint_register`, `atax_capability_mcp_server_register`, `atax_capability_mcp_server_sync`, `atax_capability_mcp_export_upsert` (`atax:write`)
- `atax_capability_endpoint_invoke` is **denied** from direct MCP exposure; endpoints execute exclusively as Techne-category `capability_endpoint` nodes inside a Workflow.

### Endpoint to MCP Export

A capability MCP export is a declarative manifest (`public.capability_mcp_exports`). The generic adapter (`tools/atax-mcp/capability-adapter.mjs` and `public.atax_mcp_capability_mcp_export_get_v1`) projects each selected `mcp_exposed = true` endpoint with:

- `name`: `<capability_slug>__<endpoint_slug>`
- `title`, `description`, `inputSchema`, `outputSchema`
- `annotations`: `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`
- `safety`: `side_effect`, `idempotent`, `confirmation_required`, `method`, `auth_reference`

When `confirmation_required = true`, `confirmed: boolean` is enforced before side-effect execution (`CONFIRMATION_REQUIRED` unless `confirmed: true` is provided).

### External MCP Servers & Skills Compatibility

External MCP servers are linked to a capability by `capability_mcp_servers` and their synchronized tools are persisted in `capability_mcp_tools`. `atax_capability_mcp_server_sync` supports both explicit tool lists and live `tools/list` discovery over HTTPS, resolving `auth_reference` from server-side Vault credentials without storing or leaking secrets. The existing `skills`, `skill_versions`, and `skill_assets` model remains authoritative for skills and executable assets.
