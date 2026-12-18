# Hydra, Terra, and Ferna — Techne Workflow Node Contract Alignment

## 1. Live Audit of PR #2005 and Current `main`

- **PR #2005** (`feat/hydra-mandatory-primary-mirror-cf-r2`, head `fb4c0bb1d84e18627a13f8f9213c12901332315f`) is **merged** into `main` at commit `78e39eb8ba63763ce04b6c5ae98a1729207bc796` (`2026-12-18T11:14:55Z`, 26 files changed, +4839/-82).
- **Already present on `main` (preserved without duplication or conflict)**:
  - `shared/elements/hydra/contract.mjs`: `HYDRA_DRIVE_NODE_KIND` (`hydra_drive`), `HYDRA_DRIVE_OPERATIONS`, `HYDRA_ASSET_KINDS`, `validateHydraDriveNode`, mandatory Primary Hydrive & mirror compliance, deterministic analogous shard links.
  - `shared/elements/ferna/contract.mjs`: `FERNA_FURNACE_NODE_KIND` (`ferna_furnace`), `FERNA_FURNACE_NODE_OPERATIONS`, `FERNA_COMPATIBLE_INPUT_TYPES`, `validateFernaFurnaceNode`, `FERNA_FMRL_POLICY`.
  - `shared/elements/terra/contract.mjs`: `TERRA_BURROW_NODE_KIND` (`terra_burrow`), `TERRA_BURROW_NODE_OPERATIONS`, `TERRA_BURROW_ACTIONS`, `TERRA_BURROW_LINK_MODES`, `TERRA_COMPATIBLE_INPUT_TYPES`, `validateTerraBurrowNode`.
  - `tools/atax-mcp/elements/hydra-workflow.test.mjs`: baseline end-to-end tests for `hydra_drive`, `ferna_furnace`, `terra_burrow`, and `brain_context`.

## 2. Module-Owned Techne Workflow Extension Alignment

To preserve strict module ownership without modifying Techne core runtime (`shared/capability-workflow-contract.mjs`, `tools/atax-mcp/capability-workflow-service.mjs`) or frontend files, each element now exports a self-contained, runtime-agnostic (Cloudflare Workers + Node + Browser) Techne Workflow Node Extension & Runtime Adapter:

| Module | Extension Export | Node Kind | Module-Owned Adapter |
| --- | --- | --- | --- |
| **Hydra** | `HYDRA_WORKFLOW_NODE_EXTENSION` | `hydra_drive` | `shared/elements/hydra/workflow-node-adapter.mjs` |
| **Ferna** | `FERNA_WORKFLOW_NODE_EXTENSION` | `ferna_furnace` | `shared/elements/ferna/workflow-node-adapter.mjs` |
| **Terra** | `TERRA_WORKFLOW_NODE_EXTENSION` | `terra_burrow` | `shared/elements/terra/workflow-node-adapter.mjs` |
| **Aggregate** | `ELEMENT_WORKFLOW_EXTENSION_LIST` | all 3 | `shared/elements/workflow-extensions.mjs` |

### Verified Supported Operations (Zero Invented Operations)

- **Hydra (`hydra_drive`)** — backed by `server/elements/hydra/routes.ts` & `tools/atax-mcp/elements/hydra-tools.mjs`:
  - `overview` (`atax_hydra_overview`, `GET /api/hydra/overview`)
  - `read` (`atax_hydra_asset_read`, `GET /api/hydra/assets/read`)
  - `write` (`atax_hydra_asset_write`, `POST /api/hydra/assets`) — enforces mandatory Primary Hydrive, H3 zero-credential invariant, `private_local_only` cloud blocking, and automatic deterministic mirror backup
  - `list` (`atax_hydra_asset_list`, `GET /api/hydra/assets`)
  - `search` (`atax_hydra_asset_search`, `GET /api/hydra/assets/search`)
  - `delete` (`atax_hydra_asset_delete`, `DELETE /api/hydra/assets/:assetId`)
  - `restore` (`atax_hydra_asset_restore`, `POST /api/hydra/assets/:assetId/restore`)
  - `sync` (`atax_hydra_sync`, `POST /api/hydra/sync`)
- **Ferna (`ferna_furnace`)** — backed by `server/elements/ferna/routes.ts` & `tools/atax-mcp/elements/ferna-tools.mjs`:
  - `inspect` (`atax_ferna_overview`, `GET /api/ferna/overview`)
  - `attach_repo` (`atax_ferna_furnace_upsert`, `PATCH /api/ferna/furnaces/:furnaceId`)
  - `run`, `build`, `exec_script` (Furnace compute/build/script execution adhering to `FERNA_FMRL_POLICY.ciPreferenceOrder` and zero-credential enforcement)
- **Terra (`terra_burrow`)** — backed by `server/elements/terra/routes.ts` & `tools/atax-mcp/elements/terra-tools.mjs`:
  - `inspect` (`atax_terra_overview`, `GET /api/terra/overview`)
  - `deploy`, `redeploy` (`atax_terra_burrow_upsert` / `POST /api/terra/burrows/:burrowId/action`)
  - `health_check`, `restart`, `pause`, `resume` (`POST /api/terra/burrows/:burrowId/action`)
  - `invoke` (linked capability/endpoint invocation with `TERRA_BURROW_LINK_MODES` and `/`-prefixed `endpointPath` validation)

## 3. Typed Port Compatibility Matrix

| Source Node | Emitted Ports | Compatible Targets | Guarded / Incompatible Edges |
| --- | --- | --- | --- |
| `hydra_drive` | `hydra_asset`, `hydra_repo`, `hydra_folder`, `hydra_file`, `hydra_script`, `hydra_media`, `hydra_document`, `hydra_database` | `ferna_furnace`, `terra_burrow` (repos/folders), `hydra_drive`, `brain_context` | `hydra_media` -> `terra_burrow` (blocked/warned); `hydra_media` -> `ferna_furnace` `build`/`attach_repo`/`exec_script` (blocked/warned) |
| `ferna_furnace` | `furnace_output`, `furnace_artifact`, `repo_ref` | `terra_burrow`, `hydra_drive`, `brain_context` | — |
| `terra_burrow` | `terra_deployment`, `app_url` | `hydra_drive`, `terra_burrow` (`health_check`/`restart`/`pause`/`resume`), `brain_context` | `terra_burrow` -> `ferna_furnace` `attach_repo` (blocked/warned) |

## 4. Dependencies & Integration Handoff for Techne Core PR

This branch (`feat/atax-3-hydra-terra-ferna-alignment`) intentionally does **not** edit Techne core runtime files (`shared/capability-workflow-contract.mjs`, `tools/atax-mcp/capability-workflow-service.mjs`) so it stays 100% conflict-free with `feat/atax-3-techne-workflow-core`.

During final reconciliation (or inside the Techne Core PR once both branches are ready):
1. Import `ELEMENT_WORKFLOW_EXTENSION_LIST` (or `getElementWorkflowExtension`, `validateElementWorkflowNode`, `validateElementWorkflowEdge`, `executeElementWorkflowNode`) from `shared/elements/workflow-extensions.mjs`.
2. Register each extension (`hydra_drive`, `ferna_furnace`, `terra_burrow`) into Techne Core's canonical Workflow Node Extension Registry.
3. Delegate inline `validate*Node`, `validateWorkflowPortCompatibility`, and `executeWorkflow` switch branches for `hydra_drive`, `ferna_furnace`, and `terra_burrow` directly to the module-owned adapters.
