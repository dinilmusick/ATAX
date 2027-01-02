# ATAVerse Constellation API Contract Gaps

Observed live against `https://ataverse.todadjp.workers.dev` vs `https://atax.dextro1n1laevo.workers.dev` on `2027-01-02`, and verified directly in `ataversebydinil/ataverse-cloud` (`cloudflare/api-routes.mjs`) and `dinilmusick/ATAX`.

Because `ataversebydinil/ataverse-ui-react` syncs its React UI directly from `dinilmusick/ATAX` via `.github/workflows/sync-atax-react-ui.yml`, these gaps cause the synced ATAVerse constellation UI to report empty state, silently drop creations, or crash in Indra.

## 1. NEURA — `/api/domain-space/brains` (and `/working/*`)

- **Canonical ATAX contract (`server/domainSpaceService.ts`):**
  - `GET /api/domain-space/brains` returns:
    ```json
    {
      "brains": [/* BrainGraphRecord[] */],
      "count": 1,
      "workingBrain": null,
      "selectedWorkingBrainId": null,
      "workingBrains": [/* BrainGraphRecord[] */],
      "history": [/* BrainGraphRecord[] */]
    }
    ```
  - `POST /api/domain-space/brains/working/create` returns `201 { workingBrain, workingBrains, ... }` and persists canonical state to `capability_workflows` row `slug = "__atax_brain_substrate_state__"`.
  - `POST /api/domain-space/brains` returns `201 { brain, brains }`.
- **Current upstream `ataverse-cloud` behavior (`cloudflare/api-routes.mjs`):**
  - Falls through to the catch-all stub:
    ```js
    if (path.startsWith("/api/domain-space/")) {
      return json({ ok: true, path, items: [], data: {} });
    }
    ```
  - Returns HTTP `200` with no `brains` / `workingBrains` and does **not** persist creates/updates/deletes.
  - Meanwhile, `GET /api/brains` queries `atax_brains?limit=100` (which is empty), whereas canonical ATAX brains live in `capability_workflows` (`slug = "__atax_brain_substrate_state__"`).
- **Smallest required upstream change in `ataversebydinil/ataverse-cloud`:**
  - Implement `/api/domain-space/brains` (`GET`, `POST`), `/api/domain-space/brains/:id` (`PATCH`, `DELETE`), and `/api/domain-space/brains/working/{list,create,update,select,mount,unmount,masks,eject,promote,route,consolidate}` backed by the canonical `capability_workflows` row (`slug = "__atax_brain_substrate_state__"`) using the same contract as `server/domainSpaceService.ts` + `server/brainStateSync.ts`.

## 2. WORKFLOWS — `/api/substrate/workflows` and `/api/substrate/workflows/temporary`

- **Canonical ATAX contract (`worker-dashboard.ts`):**
  - `GET /api/substrate/workflows` returns `{ workflows: WorkflowDefinition[], count: number }` (excluding internal sentinel rows `__atax_brain_substrate_state__` and `__atax_visual_substrate_state__`).
  - `POST /api/substrate/workflows` returns `201 { workflow }`.
  - `DELETE /api/substrate/workflows/:id` deletes and persists.
  - `GET /api/substrate/workflows/temporary` returns `{ workflows: TemporaryWorkflowSummary[], count, retentionHours: 24 }`.
- **Current upstream `ataverse-cloud` behavior:**
  - `GET /api/substrate/workflows` -> `404 { error: "Not found" }`
  - `GET /api/substrate/workflows/temporary` -> `404 { error: "Not found" }`
  - `GET /api/remote` -> `404 { error: "Not found" }`
  - `GET /api/substrate/visual-state` -> returns stub `{ ok: true, state: {} }` (wrapped, not persisted).
- **Smallest required upstream change in `ataversebydinil/ataverse-cloud`:**
  - Add `/api/substrate/workflows` (`GET`, `POST`), `/api/substrate/workflows/:id` (`GET`, `PUT`, `DELETE`), and `/api/substrate/workflows/temporary` (`GET`) backed by `capability_workflows` (excluding `__atax_brain_substrate_state__` and `__atax_visual_substrate_state__`), and persist `/api/substrate/visual-state` to `slug = "__atax_visual_substrate_state__"`.

## 3. INDRA — `/api/substrate/intelligence-models`

- **Canonical ATAX contract (`server/supabaseSubstrate.ts`):**
  - Filters out `enabled === false`.
  - Returns `{ models: IntelligenceRouterModelRecord[], notWorkingAccounts: [], fetchedAt }` with camelCase keys (`modelId`, `canonicalModelId`, `runtimeModelId`, `providerId`, `displayName`, `providers`, `domainTags`, `dimensions`, `intelligenceScore`, `capabilities`, `confidence`, `scoreVersion`, `enabled`, `accountCount`, `readinessStatus`, ...).
  - `POST /api/substrate/intelligence-models/refresh` returns `providersProbed` (array or count) and `modelsSeen`.
- **Current upstream `ataverse-cloud` behavior (`cloudflare/api-routes.mjs`):**
  - Returns raw snake_case Supabase rows (`model_id`, `provider_id`, `display_name`, `domain_tags`, ...) including `enabled: false` rows.
  - `model.displayName` is `undefined`, which previously crashed `shortConstellationLabel(model.displayName, 18)` with `TypeError: undefined is not an object (evaluating 't.replace')`.
  - `POST /api/substrate/intelligence-models/refresh` returns `providersProbed` as a number (`providers.size`), not an array.
- **Smallest required upstream change in `ataversebydinil/ataverse-cloud`:**
  - Filter `enabled !== false` and serialize rows to the canonical camelCase `IntelligenceRouterModelRecord` contract (and return `providersProbed` as the list of probed provider IDs).

## 4. What `dinilmusick/ATAX` fixes in this PR

- Adds shared contract normalizers (`src/utils/constellationData.ts`) used by Neura, Workflows, Indra, and visual-state hydration.
- Fixes `WorkflowsView.tsx` to actually fetch, normalize, merge, create, and delete canonical workflows via `/api/substrate/workflows` instead of relying only on `localStorage`/`visual-state`.
- Filters internal sentinel slug `__atax_visual_substrate_state__` out of `tools/atax-mcp/brain-store.mjs` (`listWorkflows()` and `hydrateWorkflowFromRemote()`).
- Fixes `BrainsView.tsx` to remove the fabricated `FALLBACK_DEFAULT_BRAIN` placeholder, reject stub payloads honestly instead of silently displaying empty state, and fail visibly (keeping create/edit forms open) when persistence endpoints return no-op responses.
- Fixes `IntelligenceRouterView.tsx` and `shortConstellationLabel()` so canonical camelCase and raw snake_case/partial model records render safely without throwing on `.replace()`.
