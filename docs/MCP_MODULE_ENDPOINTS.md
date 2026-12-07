# ATAX tab-aligned MCP module surface

## Decision

The authenticated dashboard and remote MCP gateway share `shared/atax-module-registry.mjs`. The registry currently contains the seven first-class tabs present in `src/App.tsx` (Systems are converted from and managed directly inside the Visions graph):

- Visions (`visions`)
- WorkSocket Operations (`worksockets`)
- Active Workers (`workers`)
- Intelligence Score Router (`intelligence`)
- Capabilities (`skills`)
- Workflows (`workflows`)
- Settings & Accounts (`settings`)

The UI navigation is rendered from this registry. The MCP worker generates one stable public tool per registry entry: `atax_module_<module-id>`. Adding an operation does not add an MCP tool. Adding a new module entry creates its public module tool automatically.

## Module tool contract

Each module tool accepts:

- `operation: "operations.list"` — returns the module's registered operations and their schemas, filtered by the caller's scopes.
- `operation: "state.get"` — fetches the module's current authorized state sources.
- `operation: "<registered tool name>"` with optional `input` — dispatches to the existing implementation.

Every delegated operation is still checked by the existing internal tool authorization and argument validation path. The module wrapper does not grant the caller the union of all module permissions. Read access to the module endpoint is not write access to its operations.

The state response includes `moduleId`, `status`, `fetchedAt`, `data`, `availableOperations`, the frontend route associated with the tab, and `revision: null` when the backing read sources do not provide a shared revision.

## Important implementation boundary

The first implementation establishes the shared registry, compact MCP discovery, operation delegation, and state aggregation over existing canonical MCP read tools. It does **not yet** prove full parity with every dashboard tab's React view model. Some tabs have multiple REST endpoints and browser-only state; their state providers must be consolidated into explicit server-side view-model adapters. Until then, `state.get` reports partial/unavailable source status rather than manufacturing missing fields.

The next implementation stage should move the tab-specific data projections behind shared server-side state providers used by both the dashboard REST routes and the MCP module gateway. Include source revisions/ETags where the canonical data supports them. Browser-only selection, open drawers, local viewport and unsaved edits should remain transient unless explicitly made shareable.

## Security and migration

- Public MCP discovery defaults to the eight module tools.
- Set Worker environment variable `MCP_TOOL_SURFACE=legacy` temporarily to expose the legacy flat tool surface during client migration. The legacy surface excludes `atax_agents_spawn` and `atax_admin_sweep`.
- `atax_upsert_node` is forced to `autoDecompose: false`; ATAX must not spawn or schedule agents.
- Unknown module operations are rejected.
- Dynamic capability and workflow operations remain behind the Capabilities and Workflows module tools.
- No arbitrary RPC, SQL, or unrestricted dispatch is introduced.

## Verification

Run:

```bash
node --test tools/atax-mcp/module-tools.test.mjs tools/atax-mcp/worker.test.mjs
npm test
npm run lint
npm run build
```

The focused module tests cover stable tool count, state.get, operation discovery, scope checks, unknown operations, and no-spawn behavior. The legacy worker protocol suite runs with `MCP_TOOL_SURFACE=legacy` to preserve existing test expectations while the public default changes.
