/**
 * server/domainSpaceService.ts
 * Server & Cloudflare Worker service for ATAX Unified Domain Space & 3D Graph.
 *
 * Exposes a single Web-standard dispatcher `dispatchDomainSpaceRequest(request, env, fetcher)`
 * shared by Express (server.ts) and Cloudflare Workers (worker-dashboard.ts):
 * - GET  /api/domain-space/tags
 * - POST /api/domain-space/entity-tags
 * - POST /api/domain-space/search
 * - POST /api/domain-space/similarity
 * - POST /api/domain-space/visions/autocomplete-capabilities
 * - POST /api/domain-space/visions/auto-groups
 */

import { inspectSupabaseConnection, sanitizeVaultMessage } from './supabaseVault.ts';
import { createSubstrateService } from './supabaseSubstrate.ts';
import {
  hydrateBrainStateFromSupabase,
  persistBrainStateToSupabase,
} from './brainStateSync.ts';
import {
  computeScopeFabricAndGhostWires,
  createBrain,
  deleteBrain,
  ensureNodeAnimationSeeds,
  getBrainState,
  listBrains,
  listWorkflows,
  mergeCapabilitiesWithStore,
  resolveBrainScopeKey,
  setBrainState,
  updateBrain,
  getBrainDefinition,
  listWorkingBrains,
  createWorkingBrain,
  updateWorkingBrain,
  selectWorkingBrain,
  getWorkingBrain,
  mountBrainIntoWorking,
  unmountBrainFromWorking,
  ejectWorkingBrain,
  promoteWorkingBrainToLongTerm,
  setWorkingBrainAutoMountMode,
  routeWorkingBrainMounts,
  consolidateWorkingBrainToLongTerm,
  listWorkingBrainHistory,
  restoreWorkingBrainFromHistory,
  upsertWorkingBrainMask,
  deleteWorkingBrainMask,
  getAtaxGitHubAccount,
  setAtaxGitHubAccount,
  getAtaxCapabilitiesBackupPlan,
  saveTaskAsCapabilityWorkflow,
  convertVisionToSystemInStore,
} from '../tools/atax-mcp/brain-store.mjs';
import { createD1Fetch } from '../tools/atax-mcp/d1-ledger.mjs';
import {
  DOMAIN_ENTITY_TYPES,
  DOMAIN_SPACE_PROJECTION_VERSION,
  canonicalizeDomainTag,
  computeAutoVisionGroups,
  computeVisionSimilarity,
  deriveCapabilityDomainTags,
  formatDomainTagLabel,
  mergeEntityDomainTags,
  normalizeTagEntries,
  projectDomainTagsTo3D,
  resolveVisionTagEntries,
  searchDomainSpace,
  suggestCapabilitiesForVision,
  suggestCapabilitiesAndWorkflowsInFabric,
  computeSemanticFabricDistortion,
  computeProximityGhostWires,
  type SearchableDomainEntity,
} from '../src/utils/domainSpace';
import type {
  CapabilityRecord,
  DomainEntityType,
  DomainTagProvenance,
  EntityDomainTagEntry,
  GroupingBoxItem,
  VisionGraphNodeData,
  VisionSimilarityWeights,
} from '../src/types/substrate';

export interface DomainSpaceRouteResult {
  status: number;
  body: unknown;
}

const VALID_ENTITY_TYPES = new Set<string>(DOMAIN_ENTITY_TYPES);
const VALID_PROVENANCE = new Set<string>([
  'explicit',
  'context_derived',
  'system_inferred',
  'migrated_model_tag',
]);

function asRecord(val: unknown): Record<string, unknown> {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {};
}

function createRestClient(env: Record<string, string | undefined>, fetcher: typeof fetch) {
  if (env.ATAX_DB && typeof (env.ATAX_DB as any).prepare === 'function') {
    const d1Fetch = createD1Fetch(env.ATAX_DB as any, env as Record<string, any>);
    const endpoint = 'https://d1.internal';
    return {
      async select(path: string): Promise<Array<Record<string, unknown>>> {
        const response = await d1Fetch(endpoint + '/rest/v1/' + path, { method: 'GET' });
        if (!response.ok) throw new Error('Cloudflare D1 query failed (HTTP ' + response.status + ')');
        const data = await response.json();
        return Array.isArray(data) ? data.map(asRecord) : [];
      },
      async rpc(name: string, body: Record<string, unknown>): Promise<unknown> {
        const response = await d1Fetch(endpoint + '/rest/v1/rpc/' + encodeURIComponent(name), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        if (!response.ok) throw new Error('Cloudflare D1 RPC ' + name + ' failed (HTTP ' + response.status + ')');
        const text = await response.text();
        return text.trim() ? JSON.parse(text) : null;
      },
      async upsert(table: string, rows: Array<Record<string, unknown>>, onConflict: string) {
        const response = await d1Fetch(
          endpoint + '/rest/v1/' + encodeURIComponent(table) + '?on_conflict=' + encodeURIComponent(onConflict),
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(rows),
          },
        );
        if (!response.ok) throw new Error('Cloudflare D1 upsert failed (HTTP ' + response.status + ')');
        const text = await response.text();
        return text.trim() ? JSON.parse(text) : [];
      },
    };
  }

  const conn = inspectSupabaseConnection({
    ATAX_SUPABASE_URL: env.ATAX_SUPABASE_URL || env.SUPABASE_URL,
    ATAX_SUPABASE_SECRET_KEY:
      env.ATAX_SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY,
  });
  if (!conn.configured || !conn.baseUrl || !conn.apiKey) {
    return null;
  }
  const baseUrl = conn.baseUrl;
  const apiKey = conn.apiKey;
  const headers = {
    apikey: apiKey,
    Authorization: `Bearer ${apiKey}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };

  async function select(path: string): Promise<Array<Record<string, unknown>>> {
    const res = await fetcher(`${baseUrl}/rest/v1/${path}`, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      throw new Error(`Supabase query failed (HTTP ${res.status})`);
    }
    const data = await res.json();
    return Array.isArray(data) ? data.map(asRecord) : [];
  }

  async function rpc(name: string, body: Record<string, unknown>): Promise<unknown> {
    const res = await fetcher(`${baseUrl}/rest/v1/rpc/${encodeURIComponent(name)}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(
        sanitizeVaultMessage(txt || `Supabase RPC ${name} failed (HTTP ${res.status})`, apiKey, baseUrl),
      );
    }
    const text = await res.text();
    return text.trim() ? JSON.parse(text) : null;
  }

  async function upsert(table: string, rows: Array<Record<string, unknown>>, onConflict: string) {
    const res = await fetcher(
      `${baseUrl}/rest/v1/${encodeURIComponent(table)}?on_conflict=${encodeURIComponent(onConflict)}`,
      {
        method: 'POST',
        headers: { ...headers, Prefer: 'resolution=merge-duplicates,return=representation' },
        body: JSON.stringify(rows),
        signal: AbortSignal.timeout(15000),
      },
    );
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(
        sanitizeVaultMessage(txt || `Supabase upsert ${table} failed (HTTP ${res.status})`, apiKey, baseUrl),
      );
    }
    const text = await res.text();
    return text.trim() ? JSON.parse(text) : [];
  }

  return { select, rpc, upsert };
}

export async function dispatchDomainSpaceRequest(
  request: Request,
  env: Record<string, string | undefined>,
  fetcher: typeof fetch = fetch,
): Promise<DomainSpaceRouteResult | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/domain-space/')) {
    return null;
  }

  const method = request.method.toUpperCase();

  // 1b. GET /api/domain-space/brains
  if (url.pathname === '/api/domain-space/brains' && method === 'GET') {
    await hydrateBrainStateFromSupabase(env).catch(() => undefined);
    const brains = listBrains();
    const workingBrains = listWorkingBrains();
    const history = listWorkingBrainHistory();
    return {
      status: 200,
      body: {
        brains,
        count: brains.length,
        workingBrain: null,
        selectedWorkingBrainId: null,
        workingBrains,
        history,
      },
    };
  }

  // 1b-2. GET /api/domain-space/brains/working
  if (url.pathname === '/api/domain-space/brains/working' && method === 'GET') {
    await hydrateBrainStateFromSupabase(env).catch(() => undefined);
    const requestedWbId = (url.searchParams.get('workingBrainId') || url.searchParams.get('working_brain_id') || url.searchParams.get('working_brain') || '').trim() || null;
    if (!requestedWbId) {
      return {
        status: 400,
        body: {
          error: 'An explicit workingBrainId is required. Select a Working Brain; no default fallback exists.',
          code: 'WORKING_BRAIN_SELECTION_REQUIRED',
          workingBrains: listWorkingBrains(),
        },
      };
    }
    try {
      const workingBrain = getWorkingBrain(requestedWbId);
      return {
        status: 200,
        body: {
          workingBrain,
          workingBrains: listWorkingBrains(),
          history: listWorkingBrainHistory(),
        },
      };
    } catch (err) {
      return { status: 404, body: { error: err instanceof Error ? err.message : 'Working Brain not found.', code: 'WORKING_BRAIN_NOT_FOUND' } };
    }
  }

  // 1b-2a. GET /api/domain-space/brains/working/list
  if (url.pathname === '/api/domain-space/brains/working/list' && method === 'GET') {
    await hydrateBrainStateFromSupabase(env).catch(() => undefined);
    const workingBrains = listWorkingBrains();
    return {
      status: 200,
      body: {
        count: workingBrains.length,
        workingBrains,
        history: listWorkingBrainHistory(),
      },
    };
  }

  // 1b-2b. POST /api/domain-space/brains/working/create
  if (url.pathname === '/api/domain-space/brains/working/create' && method === 'POST') {
    let payload: Record<string, unknown> = {};
    try { payload = (await request.json()) as Record<string, unknown>; } catch { return { status: 400, body: { error: 'Invalid JSON payload.' } }; }
    await hydrateBrainStateFromSupabase(env).catch(() => undefined);
    try {
      const result = createWorkingBrain({ ...payload, select: false });
      await persistBrainStateToSupabase(env).catch(() => undefined);
      return { status: 201, body: result };
    } catch (err) {
      return { status: 400, body: { error: err instanceof Error ? err.message : 'Unable to create working brain.' } };
    }
  }

  // 1b-2c. POST /api/domain-space/brains/working/update
  if (url.pathname === '/api/domain-space/brains/working/update' && method === 'POST') {
    let payload: Record<string, unknown> = {};
    try { payload = (await request.json()) as Record<string, unknown>; } catch { return { status: 400, body: { error: 'Invalid JSON payload.' } }; }
    await hydrateBrainStateFromSupabase(env).catch(() => undefined);
    try {
      const target = String(payload.workingBrainId || payload.working_brain_id || payload.workingBrain || payload.working_brain || payload.id || '').trim();
      if (!target) return { status: 400, body: { error: 'workingBrainId is required.' } };
      const result = updateWorkingBrain(target, payload);
      await persistBrainStateToSupabase(env).catch(() => undefined);
      return { status: 200, body: result };
    } catch (err) {
      return { status: 400, body: { error: err instanceof Error ? err.message : 'Unable to update working brain.' } };
    }
  }

  // 1b-2d. POST /api/domain-space/brains/working/select
  if (url.pathname === '/api/domain-space/brains/working/select' && method === 'POST') {
    let payload: Record<string, unknown> = {};
    try { payload = (await request.json()) as Record<string, unknown>; } catch { return { status: 400, body: { error: 'Invalid JSON payload.' } }; }
    await hydrateBrainStateFromSupabase(env).catch(() => undefined);
    try {
      const target = String(payload.workingBrain || payload.working_brain || payload.id || payload.name || '').trim();
      if (!target) return { status: 400, body: { error: 'workingBrain (id or name) is required.' } };
      const result = selectWorkingBrain(target);
      await persistBrainStateToSupabase(env).catch(() => undefined);
      return { status: 200, body: result };
    } catch (err) {
      return { status: 400, body: { error: err instanceof Error ? err.message : 'Unable to select working brain.' } };
    }
  }

  // 1b-3. POST /api/domain-space/brains/working/mount
  if (url.pathname === '/api/domain-space/brains/working/mount' && method === 'POST') {
    let payload: Record<string, unknown> = {};
    try { payload = (await request.json()) as Record<string, unknown>; } catch { return { status: 400, body: { error: 'Invalid JSON payload.' } }; }
    await hydrateBrainStateFromSupabase(env).catch(() => undefined);
    try {
      const workingBrain = mountBrainIntoWorking(payload);
      await persistBrainStateToSupabase(env).catch(() => undefined);
      return { status: 200, body: { mounted: true, workingBrain } };
    } catch (err) {
      return { status: 400, body: { error: err instanceof Error ? err.message : 'Unable to mount brain.' } };
    }
  }

  // 1b-4. POST /api/domain-space/brains/working/unmount
  if (url.pathname === '/api/domain-space/brains/working/unmount' && method === 'POST') {
    let payload: Record<string, unknown> = {};
    try { payload = (await request.json()) as Record<string, unknown>; } catch { return { status: 400, body: { error: 'Invalid JSON payload.' } }; }
    await hydrateBrainStateFromSupabase(env).catch(() => undefined);
    const brainId = String(payload.brainId || payload.id || '').trim();
    if (!brainId) return { status: 400, body: { error: 'brainId is required.' } };
    const workingBrainId = String(payload.workingBrainId || payload.working_brain_id || payload.working_brain || '').trim() || null;
    const workingBrain = unmountBrainFromWorking(brainId, workingBrainId);
    await persistBrainStateToSupabase(env).catch(() => undefined);
    return { status: 200, body: { unmounted: true, workingBrain } };
  }

  // 1b-4b. POST /api/domain-space/brains/working/masks
  if (url.pathname === '/api/domain-space/brains/working/masks' && method === 'POST') {
    let payload: Record<string, unknown> = {};
    try { payload = (await request.json()) as Record<string, unknown>; } catch { return { status: 400, body: { error: 'Invalid JSON payload.' } }; }
    await hydrateBrainStateFromSupabase(env).catch(() => undefined);
    try {
      const result = upsertWorkingBrainMask(payload);
      await persistBrainStateToSupabase(env).catch(() => undefined);
      return { status: 200, body: result };
    } catch (err) {
      return { status: 400, body: { error: err instanceof Error ? err.message : 'Unable to save semantic zone mask.' } };
    }
  }

  // 1b-4c. DELETE /api/domain-space/brains/working/masks/:maskId
  if (url.pathname.startsWith('/api/domain-space/brains/working/masks/') && method === 'DELETE') {
    const maskId = decodeURIComponent(url.pathname.slice('/api/domain-space/brains/working/masks/'.length)).trim();
    if (!maskId) return { status: 400, body: { error: 'Mask ID is required.' } };
    await hydrateBrainStateFromSupabase(env).catch(() => undefined);
    const workingBrainId = (url.searchParams.get('workingBrainId') || url.searchParams.get('working_brain_id') || url.searchParams.get('working_brain') || '').trim() || null;
    const result = deleteWorkingBrainMask(maskId, workingBrainId);
    if (!result) return { status: 404, body: { error: `Mask not found: ${maskId}` } };
    await persistBrainStateToSupabase(env).catch(() => undefined);
    return { status: 200, body: result };
  }

  // 1b-5. POST /api/domain-space/brains/working/eject
  if (url.pathname === '/api/domain-space/brains/working/eject' && method === 'POST') {
    let payload: Record<string, unknown> = {};
    try { payload = (await request.json()) as Record<string, unknown>; } catch { payload = {}; }
    await hydrateBrainStateFromSupabase(env).catch(() => undefined);
    const result = ejectWorkingBrain(payload);
    await persistBrainStateToSupabase(env).catch(() => undefined);
    return { status: 200, body: result };
  }

  // 1b-6. POST /api/domain-space/brains/working/promote
  if (url.pathname === '/api/domain-space/brains/working/promote' && method === 'POST') {
    let payload: Record<string, unknown> = {};
    try { payload = (await request.json()) as Record<string, unknown>; } catch { payload = {}; }
    await hydrateBrainStateFromSupabase(env).catch(() => undefined);
    try {
      const result = promoteWorkingBrainToLongTerm(payload);
      await persistBrainStateToSupabase(env).catch(() => undefined);
      return { status: 201, body: result };
    } catch (err) {
      return { status: 400, body: { error: err instanceof Error ? err.message : 'Unable to promote working brain.' } };
    }
  }

  // 1b-6b. POST /api/domain-space/brains/working/route
  if (url.pathname === '/api/domain-space/brains/working/route' && method === 'POST') {
    let payload: Record<string, unknown> = {};
    try { payload = (await request.json()) as Record<string, unknown>; } catch { payload = {}; }
    await hydrateBrainStateFromSupabase(env).catch(() => undefined);
    try {
      const workingBrainId = String(payload.workingBrainId || payload.working_brain_id || payload.working_brain || '').trim() || null;
      const modeVal = typeof payload.autoMountMode === 'string' ? payload.autoMountMode : typeof payload.auto_mount_mode === 'string' ? payload.auto_mount_mode : null;
      if (modeVal && ['off', 'suggest', 'auto'].includes(modeVal)) {
        setWorkingBrainAutoMountMode(modeVal, workingBrainId);
      }
      const result = routeWorkingBrainMounts(
        {
          tags: Array.isArray(payload.tags) ? payload.tags : undefined,
          text: typeof payload.text === 'string' ? payload.text : undefined,
          focusVisionId: typeof payload.focusVisionId === 'string' ? payload.focusVisionId : typeof payload.focus_vision_id === 'string' ? payload.focus_vision_id : undefined,
          overrideSignalOnly: Boolean(payload.overrideSignalOnly ?? payload.override_signal_only),
        },
        { dryRun: Boolean(payload.dryRun ?? payload.dry_run), persist: true, workingBrainId },
      );
      if (result.changed || modeVal) {
        await persistBrainStateToSupabase(env).catch(() => undefined);
      }
      return { status: 200, body: result };
    } catch (err) {
      return { status: 400, body: { error: err instanceof Error ? err.message : 'Unable to route working brain mounts.' } };
    }
  }

  // 1b-6c. POST /api/domain-space/brains/working/consolidate
  if (url.pathname === '/api/domain-space/brains/working/consolidate' && method === 'POST') {
    let payload: Record<string, unknown> = {};
    try { payload = (await request.json()) as Record<string, unknown>; } catch { payload = {}; }
    await hydrateBrainStateFromSupabase(env).catch(() => undefined);
    try {
      const targetId = String(payload.targetBrainId || payload.target_brain_id || '').trim();
      const workingBrainId = String(payload.workingBrainId || payload.working_brain_id || payload.working_brain || '').trim() || null;
      const dryRun = Boolean(payload.dryRun ?? payload.dry_run);
      const result = consolidateWorkingBrainToLongTerm(targetId, { dryRun, workingBrainId });
      if (!dryRun) {
        await persistBrainStateToSupabase(env).catch(() => undefined);
      }
      return { status: 200, body: result };
    } catch (err) {
      return { status: 400, body: { error: err instanceof Error ? err.message : 'Unable to consolidate working brain.' } };
    }
  }

  // 1b-7. GET /api/domain-space/brains/history
  if (url.pathname === '/api/domain-space/brains/history' && method === 'GET') {
    await hydrateBrainStateFromSupabase(env).catch(() => undefined);
    const history = listWorkingBrainHistory();
    return { status: 200, body: { history, count: history.length, retentionDays: 30 } };
  }

  // 1b-8. POST /api/domain-space/brains/history/:id/restore
  if (url.pathname.startsWith('/api/domain-space/brains/history/') && url.pathname.endsWith('/restore') && method === 'POST') {
    const historyId = decodeURIComponent(
      url.pathname.slice('/api/domain-space/brains/history/'.length, -'/restore'.length),
    ).trim();
    if (!historyId) return { status: 400, body: { error: 'History ID is required.' } };
    await hydrateBrainStateFromSupabase(env).catch(() => undefined);
    const workingBrainId = (url.searchParams.get('workingBrainId') || url.searchParams.get('working_brain_id') || '').trim() || null;
    const result = restoreWorkingBrainFromHistory(historyId, workingBrainId);
    if (!result) return { status: 404, body: { error: `Episodic brain not found: ${historyId}` } };
    await persistBrainStateToSupabase(env).catch(() => undefined);
    return { status: 200, body: result };
  }

  // 1b-9. GET /api/domain-space/brains/:id/definition
  if (url.pathname.startsWith('/api/domain-space/brains/') && url.pathname.endsWith('/definition') && method === 'GET') {
    const brainId = decodeURIComponent(
      url.pathname.slice('/api/domain-space/brains/'.length, -'/definition'.length),
    ).trim();
    if (!brainId) return { status: 400, body: { error: 'Brain ID is required.' } };
    await hydrateBrainStateFromSupabase(env).catch(() => undefined);
    const definition = getBrainDefinition(brainId);
    if (!definition) return { status: 404, body: { error: `Brain not found: ${brainId}` } };
    return { status: 200, body: { definition } };
  }

  // 1c. DELETE /api/domain-space/brains/:id
  if (url.pathname.startsWith('/api/domain-space/brains/') && method === 'DELETE') {
    const brainId = decodeURIComponent(url.pathname.slice('/api/domain-space/brains/'.length)).trim();
    if (!brainId) return { status: 400, body: { error: 'Brain ID is required.' } };
    await hydrateBrainStateFromSupabase(env).catch(() => undefined);
    try {
      const deleted = deleteBrain(brainId);
      if (!deleted) return { status: 404, body: { error: `Brain not found: ${brainId}` } };
      await persistBrainStateToSupabase(env).catch(() => undefined);
      return { status: 200, body: { deleted: true, id: brainId, brains: listBrains() } };
    } catch (err) {
      return { status: 400, body: { error: err instanceof Error ? err.message : 'Unable to delete brain.' } };
    }
  }

  // 1d. POST /api/domain-space/tasks/save-as-workflow
  if (url.pathname === '/api/domain-space/tasks/save-as-workflow' && method === 'POST') {
    const body = asRecord(await request.json().catch(() => ({})));
    const taskId = typeof body.taskId === 'string' ? body.taskId.trim() : '';
    if (!taskId) return { status: 400, body: { error: 'taskId is required.' } };
    await hydrateBrainStateFromSupabase(env).catch(() => undefined);
    try {
      const result = saveTaskAsCapabilityWorkflow(taskId, {
        task: body.task && typeof body.task === 'object' ? body.task : undefined,
        goalId: typeof body.goalId === 'string' ? body.goalId : undefined,
        name: typeof body.name === 'string' ? body.name : undefined,
        description: typeof body.description === 'string' ? body.description : undefined,
        status: typeof body.status === 'string' ? body.status : 'active',
        domainTags: Array.isArray(body.domainTags) ? body.domainTags : undefined,
      });
      await persistBrainStateToSupabase(env).catch(() => undefined);
      return { status: 200, body: result };
    } catch (err) {
      return { status: 400, body: { error: err instanceof Error ? err.message : 'Unable to save task as capability workflow.' } };
    }
  }

  // 1e. GET /api/domain-space/atax-github-account
  if (url.pathname === '/api/domain-space/atax-github-account' && method === 'GET') {
    await hydrateBrainStateFromSupabase(env).catch(() => undefined);
    return { status: 200, body: { account: getAtaxGitHubAccount() } };
  }

  // 1f. POST /api/domain-space/atax-github-account
  if (url.pathname === '/api/domain-space/atax-github-account' && method === 'POST') {
    const body = asRecord(await request.json().catch(() => ({})));
    await hydrateBrainStateFromSupabase(env).catch(() => undefined);
    try {
      const account = setAtaxGitHubAccount(
        body.clear === true
          ? { clear: true }
          : {
              alias: typeof body.alias === 'string' ? body.alias : body.alias === null ? null : undefined,
              owner: typeof body.owner === 'string' ? body.owner : body.owner === null ? null : undefined,
              skillsOnlyRepo: typeof body.skillsOnlyRepo === 'string' ? body.skillsOnlyRepo : undefined,
              capabilitiesRepo: typeof body.capabilitiesRepo === 'string' ? body.capabilitiesRepo : undefined,
            },
      );
      await persistBrainStateToSupabase(env).catch(() => undefined);
      return { status: 200, body: { account } };
    } catch (err) {
      return { status: 400, body: { error: err instanceof Error ? err.message : 'Unable to update ATAX GitHub account.' } };
    }
  }

  // 1g. POST /api/domain-space/capabilities/backup-plan
  if (url.pathname === '/api/domain-space/capabilities/backup-plan' && method === 'POST') {
    const body = asRecord(await request.json().catch(() => ({})));
    await hydrateBrainStateFromSupabase(env).catch(() => undefined);
    const plan = getAtaxCapabilitiesBackupPlan({
      baseCapabilities: Array.isArray(body.capabilities) ? body.capabilities : [],
    });
    return { status: 200, body: { plan } };
  }

  // 1h. POST /api/domain-space/visions/convert-to-system
  if (url.pathname === '/api/domain-space/visions/convert-to-system' && method === 'POST') {
    const body = asRecord(await request.json().catch(() => ({})));
    const visionId = typeof body.visionId === 'string' ? body.visionId.trim() : '';
    if (!visionId) return { status: 400, body: { error: 'visionId is required.' } };
    await hydrateBrainStateFromSupabase(env).catch(() => undefined);
    try {
      const result = convertVisionToSystemInStore(visionId, {
        vision: body.vision && typeof body.vision === 'object' ? body.vision : undefined,
        goals: Array.isArray(body.goals) ? body.goals : undefined,
        tasks: Array.isArray(body.tasks) ? body.tasks : undefined,
        linkedRepo: body.linkedRepo ?? null,
        subsystemRepoOverrides:
          body.subsystemRepoOverrides && typeof body.subsystemRepoOverrides === 'object'
            ? body.subsystemRepoOverrides
            : {},
        sourceScopeKey: typeof body.sourceScopeKey === 'string' ? body.sourceScopeKey : undefined,
        targetScopeKey: typeof body.targetScopeKey === 'string' ? body.targetScopeKey : undefined,
        autoCreateInAtaxAccount: Boolean(body.autoCreateInAtaxAccount),
        syncToCapabilityLedger: body.syncToCapabilityLedger !== false,
      });

      const supabaseSyncedSlugs: string[] = [];
      const rest = createRestClient(env, fetcher);
      if (
        rest &&
        result.managedAsAtaxCapability &&
        Array.isArray(result.generatedCapabilityEntries) &&
        result.generatedCapabilityEntries.length > 0 &&
        body.syncToCapabilityLedger !== false
      ) {
        for (const entry of result.generatedCapabilityEntries) {
          try {
            await rest.rpc('atax_mcp_capability_upsert_v1', {
              p_slug: entry.slug,
              p_name: entry.name,
              p_description: entry.description,
              p_status: entry.status || 'active',
              p_repos: entry.repos || [],
              p_metadata: { ...(entry.metadata || {}), tags: entry.tags || [] },
            });
            supabaseSyncedSlugs.push(entry.slug);
          } catch {
            // Non-fatal: local Capability Ledger overlay already holds the synced capability
          }
        }
      }

      await persistBrainStateToSupabase(env).catch(() => undefined);
      return { status: 200, body: { ...result, supabaseSyncedSlugs } };
    } catch (err) {
      return { status: 400, body: { error: err instanceof Error ? err.message : 'Unable to convert vision to system.' } };
    }
  }

  // 1. GET /api/domain-space/tags
  if (url.pathname === '/api/domain-space/tags' && method === 'GET') {
    const q = (url.searchParams.get('q') || '').trim().toLowerCase();
    const rest = createRestClient(env, fetcher);
    if (!rest) {
      return { status: 200, body: { tags: [], count: 0, projectionVersion: DOMAIN_SPACE_PROJECTION_VERSION } };
    }
    try {
      const rows = await rest.select(
        'domain_tags?select=id,slug,label,description,aliases,parent_tag_id,related_slugs&order=slug.asc&limit=500',
      );
      const filtered = q
        ? rows.filter((r) => {
            const slug = String(r.slug || '').toLowerCase();
            const label = String(r.label || '').toLowerCase();
            const aliases = Array.isArray(r.aliases) ? r.aliases.map(String).join(' ').toLowerCase() : '';
            return slug.includes(q) || label.includes(q) || aliases.includes(q);
          })
        : rows;
      return {
        status: 200,
        body: {
          tags: filtered.map((r) => ({
            id: String(r.id || ''),
            slug: String(r.slug || ''),
            label: String(r.label || ''),
            description: String(r.description || ''),
            aliases: Array.isArray(r.aliases) ? r.aliases.map(String) : [],
            parentTagId: r.parent_tag_id ? String(r.parent_tag_id) : null,
            relatedSlugs: Array.isArray(r.related_slugs) ? r.related_slugs.map(String) : [],
          })),
          count: filtered.length,
          projectionVersion: DOMAIN_SPACE_PROJECTION_VERSION,
        },
      };
    } catch (err) {
      return {
        status: 502,
        body: { error: err instanceof Error ? err.message : 'Unable to query domain tags.' },
      };
    }
  }

  // Parse JSON body for POST routes
  let body: Record<string, unknown> = {};
  if (method === 'POST') {
    try {
      const parsed = await request.json();
      body = asRecord(parsed);
    } catch {
      return { status: 400, body: { error: 'Invalid JSON request body.' } };
    }
  }

  // 2. POST /api/domain-space/entity-tags
  if (url.pathname === '/api/domain-space/entity-tags' && method === 'POST') {
    const entityType = String(body.entityType || '').trim().toLowerCase() as DomainEntityType;
    const entityId = String(body.entityId || '').trim();
    const rawProvenance = String(body.provenance || 'explicit').trim().toLowerCase();
    const provenance = (VALID_PROVENANCE.has(rawProvenance)
      ? rawProvenance
      : 'explicit') as DomainTagProvenance;
    const confidence = Number.isFinite(Number(body.confidence))
      ? Math.max(0, Math.min(1, Number(body.confidence)))
      : provenance === 'explicit'
        ? 1.0
        : 0.75;
    const rawTags = Array.isArray(body.tags) ? body.tags : [];

    if (!VALID_ENTITY_TYPES.has(entityType) || !entityId) {
      return {
        status: 400,
        body: {
          error: `Valid entityType (${DOMAIN_ENTITY_TYPES.join(', ')}) and entityId are required.`,
        },
      };
    }

    const normalizedEntries = normalizeTagEntries(
      rawTags.map((t) =>
        typeof t === 'string'
          ? { slug: t, provenance, confidence }
          : {
              slug: String(asRecord(t).slug || ''),
              label: typeof asRecord(t).label === 'string' ? String(asRecord(t).label) : undefined,
              provenance: VALID_PROVENANCE.has(String(asRecord(t).provenance || ''))
                ? (String(asRecord(t).provenance) as DomainTagProvenance)
                : provenance,
              confidence: Number.isFinite(Number(asRecord(t).confidence))
                ? Number(asRecord(t).confidence)
                : confidence,
              contextSourceId:
                typeof asRecord(t).contextSourceId === 'string'
                  ? String(asRecord(t).contextSourceId)
                  : null,
              extractionRevision:
                typeof asRecord(t).extractionRevision === 'string'
                  ? String(asRecord(t).extractionRevision)
                  : null,
            },
      ),
      provenance,
    );

    const coordinate = projectDomainTagsTo3D(normalizedEntries);
    const rest = createRestClient(env, fetcher);
    const rpcReceipts: unknown[] = [];

    if (rest) {
      try {
        for (const entry of normalizedEntries) {
          const receipt = await rest.rpc('atax_upsert_entity_domain_tag_v1', {
            entity_type_in: entityType,
            entity_id_in: entityId,
            tag_slug_in: entry.slug,
            tag_label_in: entry.label || formatDomainTagLabel(entry.slug),
            provenance_in: entry.provenance,
            confidence_in: entry.confidence,
            context_source_id_in: entry.contextSourceId ?? null,
            extraction_revision_in: entry.extractionRevision ?? null,
            metadata_in: {},
          });
          rpcReceipts.push(receipt);
        }

        await rest.upsert(
          'entity_domain_coordinates',
          [
            {
              entity_type: entityType,
              entity_id: entityId,
              projection_version: coordinate.projectionVersion,
              x: coordinate.x,
              y: coordinate.y,
              z: coordinate.z,
              tag_signature: coordinate.tagSignature,
              tag_count: coordinate.tagCount,
              computed_at: new Date().toISOString(),
            },
          ],
          'entity_type,entity_id,projection_version',
        );

        // Keep WorkSocket domainTags in sync for vision/goal/task explicit updates
        if (
          (entityType === 'vision' || entityType === 'goal' || entityType === 'task') &&
          provenance === 'explicit'
        ) {
          const substrate = createSubstrateService(env, fetcher);
          await substrate
            .updateWorkSocketDomainTags(
              entityType,
              entityId,
              normalizedEntries.map((t) => t.slug),
            )
            .catch(() => undefined);
        }
      } catch (err) {
        return {
          status: 502,
          body: { error: err instanceof Error ? err.message : 'Unable to persist entity domain tags.' },
        };
      }
    }

    return {
      status: 200,
      body: {
        entityType,
        entityId,
        tags: normalizedEntries,
        coordinate,
        persisted: Boolean(rest),
        receipts: rpcReceipts,
      },
    };
  }

  // 3. POST /api/domain-space/search
  if (url.pathname === '/api/domain-space/search' && method === 'POST') {
    const query = typeof body.query === 'string' ? body.query.trim() : '';
    const tags = Array.isArray(body.tags)
      ? body.tags.map((t) => canonicalizeDomainTag(String(t))).filter(Boolean)
      : [];
    const requestedTypes = Array.isArray(body.entityTypes)
      ? body.entityTypes
          .map((t) => String(t).trim().toLowerCase())
          .filter((t): t is DomainEntityType => VALID_ENTITY_TYPES.has(t))
      : (['vision'] as DomainEntityType[]);
    const limit = Number.isFinite(Number(body.limit)) ? Number(body.limit) : 20;
    const minScore = Number.isFinite(Number(body.minScore)) ? Number(body.minScore) : 0.08;

    const entities: SearchableDomainEntity[] = [];

    if (Array.isArray(body.visions) && body.visions.length > 0) {
      for (const raw of body.visions) {
        const v = asRecord(raw) as unknown as VisionGraphNodeData;
        if (!v?.id) continue;
        const resolved = resolveVisionTagEntries(v);
        entities.push({
          entityType: 'vision',
          entityId: v.id,
          readableKey: v.readableKey,
          title: v.title || v.readableKey || v.id,
          description: v.description || '',
          tags: resolved,
          coordinate: v.domainCoordinate || projectDomainTagsTo3D(resolved),
        });
      }
    } else {
      const conn = inspectSupabaseConnection({
        ATAX_SUPABASE_URL: env.ATAX_SUPABASE_URL || env.SUPABASE_URL,
        ATAX_SUPABASE_SECRET_KEY:
          env.ATAX_SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY,
      });
      if (!conn.configured) {
        return {
          status: 503,
          body: { error: conn.error || 'Supabase backend is not connected.' },
        };
      }
      try {
        const substrate = createSubstrateService(env, fetcher);
        const needGraph = requestedTypes.some((t) => t === 'vision' || t === 'goal' || t === 'task');
        const needCaps = requestedTypes.includes('capability');

        const [graph, capsRes] = await Promise.all([
          needGraph ? substrate.getVisionsGoalsGraph() : Promise.resolve(null),
          needCaps ? substrate.getCapabilitiesCatalog() : Promise.resolve(null),
        ]);

        if (graph) {
          if (requestedTypes.includes('vision')) {
            for (const v of graph.visions) {
              const resolved = resolveVisionTagEntries(v);
              entities.push({
                entityType: 'vision',
                entityId: v.id,
                readableKey: v.readableKey,
                title: v.title,
                description: v.description,
                tags: resolved,
                coordinate: v.domainCoordinate || projectDomainTagsTo3D(resolved),
              });
            }
          }
          if (requestedTypes.includes('goal')) {
            for (const g of graph.goals) {
              const resolved = normalizeTagEntries(g.domainTags || [], 'explicit');
              entities.push({
                entityType: 'goal',
                entityId: g.id,
                readableKey: g.readableKey,
                title: g.title,
                description: g.description,
                tags: resolved,
                coordinate: projectDomainTagsTo3D(resolved),
              });
            }
          }
          if (requestedTypes.includes('task')) {
            for (const t of graph.tasks) {
              const resolved = normalizeTagEntries(t.domainTags || [], 'explicit');
              entities.push({
                entityType: 'task',
                entityId: t.id,
                readableKey: t.readableKey,
                title: t.title,
                description: t.description,
                tags: resolved,
                coordinate: projectDomainTagsTo3D(resolved),
              });
            }
          }
        }

        if (capsRes) {
          const mergedCaps = mergeCapabilitiesWithStore(capsRes.capabilities || []) as CapabilityRecord[];
          for (const cap of mergedCaps) {
            const derivedTags = deriveCapabilityDomainTags(cap);
            entities.push({
              entityType: 'capability',
              entityId: cap.id,
              readableKey: cap.slug,
              title: cap.name,
              description: cap.description,
              tags: derivedTags,
              coordinate: projectDomainTagsTo3D(derivedTags),
            });
          }
        }
      } catch (err) {
        return {
          status: 502,
          body: { error: err instanceof Error ? err.message : 'Unable to execute spatial search.' },
        };
      }
    }

    const result = searchDomainSpace(entities, {
      query,
      tags,
      entityTypes: requestedTypes,
      limit,
      minScore,
    });
    return { status: 200, body: result };
  }

  // 4. POST /api/domain-space/similarity
  if (url.pathname === '/api/domain-space/similarity' && method === 'POST') {
    const leftVisionId = String(body.leftVisionId || '').trim();
    const rightVisionId = typeof body.rightVisionId === 'string' ? body.rightVisionId.trim() : '';
    const weights = asRecord(body.weights) as Partial<VisionSimilarityWeights>;
    const limit = Number.isFinite(Number(body.limit)) ? Math.max(1, Math.min(50, Number(body.limit))) : 10;

    let visions: VisionGraphNodeData[] = [];
    if (Array.isArray(body.visions) && body.visions.length > 0) {
      visions = body.visions as VisionGraphNodeData[];
    } else {
      try {
        const substrate = createSubstrateService(env, fetcher);
        const graph = await substrate.getVisionsGoalsGraph();
        visions = graph.visions;
      } catch (err) {
        return {
          status: 502,
          body: { error: err instanceof Error ? err.message : 'Unable to load visions for similarity.' },
        };
      }
    }

    const left = visions.find((v) => v.id === leftVisionId || v.readableKey === leftVisionId);
    if (!left) {
      return { status: 404, body: { error: `Vision not found: ${leftVisionId || '(empty)'}` } };
    }

    if (rightVisionId) {
      const right = visions.find((v) => v.id === rightVisionId || v.readableKey === rightVisionId);
      if (!right) {
        return { status: 404, body: { error: `Comparison vision not found: ${rightVisionId}` } };
      }
      return {
        status: 200,
        body: {
          comparison: computeVisionSimilarity(left, right, weights),
        },
      };
    }

    const comparisons = visions
      .filter((v) => v.id !== left.id)
      .map((other) => computeVisionSimilarity(left, other, weights))
      .sort((a, b) => b.aggregate - a.aggregate)
      .slice(0, limit);

    return {
      status: 200,
      body: {
        visionId: left.id,
        comparisons,
      },
    };
  }

  // 5. POST /api/domain-space/visions/autocomplete-capabilities
  if (url.pathname === '/api/domain-space/visions/autocomplete-capabilities' && method === 'POST') {
    const visionId = String(body.visionId || '').trim();
    const limit = Number.isFinite(Number(body.limit)) ? Number(body.limit) : 5;
    const minScore = Number.isFinite(Number(body.minScore)) ? Number(body.minScore) : 0.1;
    const attachedCapabilityIds = Array.isArray(body.attachedCapabilityIds)
      ? body.attachedCapabilityIds.map(String)
      : [];

    let targetVision: VisionGraphNodeData | undefined =
      body.vision && typeof body.vision === 'object'
        ? (body.vision as VisionGraphNodeData)
        : undefined;
    let capabilities: CapabilityRecord[] = Array.isArray(body.capabilities)
      ? (body.capabilities as CapabilityRecord[])
      : [];

    if (!targetVision || capabilities.length === 0) {
      try {
        await hydrateBrainStateFromSupabase(env);
        const substrate = createSubstrateService(env, fetcher);
        const [graph, capsRes] = await Promise.all([
          targetVision ? Promise.resolve(null) : substrate.getVisionsGoalsGraph(),
          capabilities.length > 0 ? Promise.resolve(null) : substrate.getCapabilitiesCatalog(),
        ]);
        if (!targetVision && graph) {
          targetVision = graph.visions.find((v) => v.id === visionId || v.readableKey === visionId);
        }
        if (capabilities.length === 0 && capsRes) {
          capabilities = mergeCapabilitiesWithStore(capsRes.capabilities || []) as CapabilityRecord[];
        }
      } catch (err) {
        return {
          status: 502,
          body: {
            error: err instanceof Error ? err.message : 'Unable to load capabilities for autocomplete.',
          },
        };
      }
    }

    if (!targetVision) {
      return { status: 404, body: { error: `Vision not found: ${visionId || '(empty)'}` } };
    }

    const suggestions = suggestCapabilitiesForVision(targetVision, capabilities, {
      attachedCapabilityIds,
      limit,
      minScore,
    });

    const scopeKey =
      typeof body.scopeKey === 'string' && body.scopeKey.trim()
        ? body.scopeKey.trim()
        : resolveBrainScopeKey(typeof body.brainId === 'string' ? body.brainId : undefined);
    const includeWorkflows = body.includeWorkflows !== false;
    const rawWorkflows = Array.isArray(body.workflows) ? body.workflows : listWorkflows();
    const brainState = getBrainState();
    const wfCapNodes = Array.isArray(brainState.workflowCapabilityNodes)
      ? brainState.workflowCapabilityNodes
      : [];
    const workflowTargets = rawWorkflows.map((wf: Record<string, unknown>) => ({
      id: String(wf.id || ''),
      name: String(wf.name || wf.id || ''),
      description: typeof wf.description === 'string' ? wf.description : '',
      tags: Array.isArray(wf.tags) ? wf.tags.map(String) : [],
      capabilitySlugs: wfCapNodes
        .filter((n: Record<string, unknown>) => n.workflowId === wf.id)
        .map((n: Record<string, unknown>) => String(n.capabilitySlug || n.capabilityId || ''))
        .filter(Boolean),
    }));

    const externalNodes = Array.isArray(body.scopeNodes)
      ? (body.scopeNodes as Array<Record<string, unknown>>)
      : [
          {
            id: targetVision.id,
            kind: 'vision',
            title: targetVision.title,
            x: targetVision.domainCoordinate?.x ?? 0,
            y: targetVision.domainCoordinate?.y ?? 0,
            domainTags: resolveVisionTagEntries(targetVision).map((t) => t.slug),
          },
        ];
    const scopeSummary = computeScopeFabricAndGhostWires(scopeKey, externalNodes, {
      focusNodeId: targetVision.id,
    });
    const fabricSuggestions = suggestCapabilitiesAndWorkflowsInFabric(
      {
        id: targetVision.id,
        title: targetVision.title,
        description: targetVision.description,
        domainTags: resolveVisionTagEntries(targetVision).map((t) => t.slug),
      },
      capabilities,
      workflowTargets,
      scopeSummary.fabric,
      {
        attachedIds: attachedCapabilityIds,
        limit: Math.max(limit, 8),
        minScore: Math.min(minScore, 0.08),
        includeWorkflows,
      },
    );
    const workflowSuggestions = fabricSuggestions.filter((item) => item.kind === 'workflow');
    const nodeFabricState = scopeSummary.fabric?.nodeStatesById?.[targetVision.id] || null;

    return {
      status: 200,
      body: {
        visionId: targetVision.id,
        scopeKey,
        emptyCapabilitiesHandle: attachedCapabilityIds.length === 0,
        suggestions,
        workflowSuggestions,
        fabricSuggestions,
        fabricDistortion: {
          enabled: scopeSummary.fabricEnabled,
          dims: 64,
          distortedTagCount: scopeSummary.fabric?.distortedTagCount ?? 0,
          pairPullCount: scopeSummary.fabric?.pairPullCount ?? 0,
          nodeDistortionMagnitude: nodeFabricState?.distortionMagnitude ?? 0,
          effectiveTags: nodeFabricState?.effectiveTags ?? [],
          pulledBy: nodeFabricState?.pulledBy ?? [],
        },
        ghostWires: scopeSummary.ghostWires,
        autoAttach: false,
      },
    };
  }

  // 6. POST /api/domain-space/visions/auto-groups
  if (url.pathname === '/api/domain-space/visions/auto-groups' && method === 'POST') {
    const scopeKey = typeof body.scopeKey === 'string' && body.scopeKey.trim()
      ? body.scopeKey.trim()
      : 'visions:root';
    const enterThreshold = Number.isFinite(Number(body.enterThreshold))
      ? Number(body.enterThreshold)
      : 0.62;
    const exitThreshold = Number.isFinite(Number(body.exitThreshold))
      ? Number(body.exitThreshold)
      : Math.max(0.45, enterThreshold - 0.12);
    const minMembers = Number.isFinite(Number(body.minMembers)) ? Number(body.minMembers) : 2;
    const maxGroupsPerVision = Number.isFinite(Number(body.maxGroupsPerVision))
      ? Number(body.maxGroupsPerVision)
      : 2;
    const persist = body.persist === true;
    const weights = asRecord(body.weights) as Partial<VisionSimilarityWeights>;

    let visions: VisionGraphNodeData[] = Array.isArray(body.visions)
      ? (body.visions as VisionGraphNodeData[])
      : [];
    let existingGroupBoxes: GroupingBoxItem[] = Array.isArray(body.existingGroupBoxes)
      ? (body.existingGroupBoxes as GroupingBoxItem[])
      : [];

    if (visions.length === 0 || persist) {
      await hydrateBrainStateFromSupabase(env).catch(() => undefined);
    }

    if (existingGroupBoxes.length === 0) {
      const state = getBrainState();
      existingGroupBoxes = Array.isArray(state.groupBoxes) ? state.groupBoxes : [];
    }

    if (visions.length === 0) {
      try {
        const substrate = createSubstrateService(env, fetcher);
        const graph = await substrate.getVisionsGoalsGraph();
        visions = graph.visions;
      } catch (err) {
        return {
          status: 502,
          body: { error: err instanceof Error ? err.message : 'Unable to load visions for auto-grouping.' },
        };
      }
    }

    const result = computeAutoVisionGroups(visions, {
      scopeKey,
      enterThreshold,
      exitThreshold,
      minMembers,
      maxGroupsPerVision,
      weights,
      existingGroupBoxes,
    });

    if (persist) {
      const state = getBrainState();
      setBrainState({
        ...state,
        groupBoxes: result.groupBoxes,
      });
      await persistBrainStateToSupabase(env).catch(() => undefined);
    }

    return {
      status: 200,
      body: {
        ...result,
        persisted: persist,
      },
    };
  }

  // 7. POST /api/domain-space/brains
  if (url.pathname === '/api/domain-space/brains' && method === 'POST') {
    await hydrateBrainStateFromSupabase(env).catch(() => undefined);
    try {
      const brain = createBrain({
        name: typeof body.name === 'string' ? body.name : undefined,
        description: typeof body.description === 'string' ? body.description : undefined,
        color: typeof body.color === 'string' ? body.color : undefined,
        tags: Array.isArray(body.tags) ? body.tags.map(String) : undefined,
      });
      await persistBrainStateToSupabase(env).catch(() => undefined);
      return { status: 201, body: { brain, brains: listBrains() } };
    } catch (err) {
      return { status: 400, body: { error: err instanceof Error ? err.message : 'Unable to create brain.' } };
    }
  }

  // 8. PATCH /api/domain-space/brains/:id
  if (url.pathname.startsWith('/api/domain-space/brains/') && (method === 'PATCH' || method === 'PUT')) {
    const brainId = decodeURIComponent(url.pathname.slice('/api/domain-space/brains/'.length)).trim();
    if (!brainId) return { status: 400, body: { error: 'Brain ID is required.' } };
    await hydrateBrainStateFromSupabase(env).catch(() => undefined);
    const updated = updateBrain(brainId, {
      name: typeof body.name === 'string' ? body.name : undefined,
      description: typeof body.description === 'string' ? body.description : undefined,
      color: typeof body.color === 'string' ? body.color : undefined,
      tags: Array.isArray(body.tags) ? body.tags.map(String) : undefined,
    });
    if (!updated) return { status: 404, body: { error: `Brain not found: ${brainId}` } };
    await persistBrainStateToSupabase(env).catch(() => undefined);
    return { status: 200, body: { brain: updated, brains: listBrains() } };
  }

  // 9. POST /api/domain-space/node-seeds
  if (url.pathname === '/api/domain-space/node-seeds' && method === 'POST') {
    const nodeIds = Array.isArray(body.nodeIds) ? body.nodeIds.map(String) : [];
    await hydrateBrainStateFromSupabase(env).catch(() => undefined);
    const seeds = ensureNodeAnimationSeeds(nodeIds);
    await persistBrainStateToSupabase(env).catch(() => undefined);
    return { status: 200, body: { seeds } };
  }

  // 10. POST /api/domain-space/fabric-distortion
  if (url.pathname === '/api/domain-space/fabric-distortion' && method === 'POST') {
    const scopeKey =
      typeof body.scopeKey === 'string' && body.scopeKey.trim()
        ? body.scopeKey.trim()
        : resolveBrainScopeKey(typeof body.brainId === 'string' ? body.brainId : undefined);
    const nodes = Array.isArray(body.nodes) ? (body.nodes as Array<Record<string, unknown>>) : [];
    const edges = Array.isArray(body.edges) ? (body.edges as Array<{ source: string; target: string; weight?: number }>) : [];
    const focusNodeId = typeof body.focusNodeId === 'string' ? body.focusNodeId : null;
    if (nodes.length > 0) {
      const fabric = computeSemanticFabricDistortion(nodes as any, edges);
      const ghostWires = computeProximityGhostWires(nodes as any, edges, { focusNodeId });
      return {
        status: 200,
        body: {
          scopeKey,
          fabricEnabled: true,
          fabric: {
            dims: fabric.dims,
            distortedTagCount: fabric.distortedTagCount,
            pairPullCount: fabric.pairPullCount,
            warpedTagPairs: fabric.warpedTagPairs,
            nodeStatesById: fabric.nodeStatesById,
          },
          ghostWires,
        },
      };
    }
    await hydrateBrainStateFromSupabase(env).catch(() => undefined);
    const computed = computeScopeFabricAndGhostWires(scopeKey, [], { focusNodeId });
    return { status: 200, body: computed };
  }

  return { status: 404, body: { error: 'Domain space route not found.' } };
}
