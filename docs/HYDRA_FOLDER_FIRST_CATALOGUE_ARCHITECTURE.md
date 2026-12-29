# Hydra: folder-first explorer and per-Hydrive database catalogues

## Status and non-goals

This change establishes the control-plane contract for one independent metadata catalogue database per Hydrive. It does not connect provider accounts, create external databases, run bootstrap SQL against Supabase or Neon, initialize either Hydrive, or move existing Hydra data. Those actions are deliberately deferred until the owner adds and selects the two database accounts.

## User-facing model

- Hydra Folder Explorer is the default view. It presents only folders owned by the authenticated user and their logical contents.
- Folder details expose actual primary locations, mirrors, backup policy, integrity state and replication history.
- Hydrive Visualizer is a second view inside the existing Hydra module. It presents capacity allocation and shard composition for the primary Hydrive and each mirror.
- Both views use the existing ATAX Constellation Menu renderer and shared theme. Folder nodes open details in the existing double-click overlay; no parallel app or constellation renderer is introduced.

## Catalogue ownership

Each Hydrive has exactly one designated metadata catalogue database. The catalogue owns that Hydrive's folder, asset, placement, replica, policy and integrity metadata. The two Hydrives therefore receive separate catalogue bindings and separate database accounts.

The existing Supabase Hydra tables remain the ATAX control-plane registry during this staged rollout. The new hydra_catalogue_bindings table records provider/account/database references and lifecycle state for each Hydrive. It is a pointer and lifecycle record, not a second copy of the folder catalogue.

Credentials remain in the existing Vault/provider-account system. The binding stores only a provider account reference or alias and a non-secret external database identifier. Never persist connection strings, passwords, API keys or tokens in Hydra records or API responses.

## Provisioning boundary

An unbound Hydrive remains awaiting_account. Selecting an account advances it to awaiting_database. A separately authorized bootstrap operation may later create or initialize the external catalogue and mark it connected after independent verification.

No migration or deployment step in this PR may create projects, databases, schemas, tables or provider resources in the user's Supabase or Neon accounts. No account is selected automatically. Missing or inaccessible accounts leave the Hydrive uninitialized and report a clear state.

## Database binding contract

- One binding per Hydrive, enforced by unique drive_id.
- Initial catalogue providers: managed Supabase Postgres and Neon Postgres.
- Each binding is owner-scoped and protected by row-level security.
- The binding records provider, account alias/reference, external database reference, schema version, lifecycle state and last successful verification.
- The binding contains no raw credentials.
- The two Hydrives must not silently share one binding or one external database.

## Storage and placement semantics

A folder is a logical namespace, not a provider-specific directory. Git repositories, object-store prefixes and ATAX Remote filesystem paths are physical representations recorded in backend namespace mappings and asset placements.

Folder policy supplies defaults; actual asset placements and verified replicas remain explicit because one folder may contain mixed content. The folder explorer must not infer that a replica exists merely because a policy requests one.

## Current PR implementation

- HydraView now defaults to Folder Explorer and reads folder/asset metadata from the existing authenticated Hydra overview response.
- Users can create logical folders through the existing authenticated `POST /api/hydra/folders` route; this only writes the current Hydra metadata store and does not provision a provider directory or database.
- Folder nodes reuse `ConstellationTileGrid`, preserve parent-child links, and open a detail overlay with contents, current primary/mirror placement references, protection status and backend namespace metadata.
- Hydrive Visualizer is an alternate mode in the same Hydra component. It retains primary/mirror/third-mirror shard nodes and adds verified primary/mirror capacity bars; unknown capacity remains unverified.
- The catalogue-binding migration aligns the existing shard, folder-default and asset-classification category constraints with the shared contract's `database` category.

## UI acceptance criteria

1. Folder Explorer is the default Hydra view and uses ConstellationTileGrid.
2. Folder nodes are owner-scoped and double-click opens the existing detail overlay.
3. Folder details show verified physical placements and protection state, distinguishing desired from actual replicas.
4. Hydrive Visualizer is an alternate view in Hydra, not a separate application.
5. Capacity bars distinguish verified total, used and available capacity; unknown values remain unknown rather than becoming zero.
6. Primary and all configured mirror layouts are represented without assuming a fixed mirror count.
7. Database catalogue binding state is infrastructure metadata, not a user-created content folder.

## Remaining implementation after accounts are added

- Add runtime account binding and validation against the user's two explicitly selected Supabase/Neon Vault accounts.
- Implement a provider-backed catalogue adapter for the external per-Hydrive PostgreSQL databases.
- Add an explicit, separately authorized bootstrap/verification operation. It must not run on deploy, account discovery, or ordinary folder creation.
- Route folder, asset, placement, replica, policy and integrity catalogue reads/writes through the bound Hydrive database only after verified bootstrap, with safe control-plane recovery.
- Add integration tests for owner isolation, per-drive database isolation, unbound-drive behavior, database-shard availability, and rollback/rebind.

## Rollout sequence

1. Merge the control-plane binding schema without provisioning anything.
2. Owner adds two new database accounts through the existing account/Vault flow.
3. Explicitly bind one account to each of the two existing Hydrives.
4. Verify account ownership, provider identity, connectivity and database target.
5. Only after explicit authorization, bootstrap each external catalogue independently.
6. Verify catalogue schema and backup/recovery before switching catalogue reads or writes.
7. Enable explorer and visualizer against verified catalogue data, retaining a safe control-plane recovery path.

## Rollback and safety

This migration only adds a table, so rollback does not require deleting or modifying external databases. Do not drop bindings automatically when an account is disconnected; mark them disabled/degraded and preserve references for recovery and re-binding.
