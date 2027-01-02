/**
 * Authenticated HTTP Control Plane for Hydra / Hydrive (`/api/hydra/*`).
 *
 * Security invariants:
 *   - Every route requires an authenticated operator session.
 *   - Every mutating route enforces same-origin / CSRF checks and sliding-window rate limits.
 *   - Request payloads are validated for zero raw credentials (H3).
 *   - All JSON responses pass through redactSensitiveObject so secrets can never leak.
 */

import {
  assertNoHydraCredentials,
  classifyHydraAsset,
  mapVaultProviderToHydraProviders,
} from '../../../shared/elements/hydra/contract.mjs';
import {
  createRateLimiter,
  redactSensitiveObject,
  type RateLimiter,
} from '../../../browser/security.ts';
import {
  createHydraService,
  HydraService,
  HydraServiceError,
} from './service.ts';
import { HydraAdapterError } from './adapters.ts';
import {
  getDefaultHydraFolderHeadShardService,
  handleHydraFolderHeadShardRoute,
} from './folder-head-shard-service.ts';
import { sameOriginRequest } from '../../settingsControlPlane.ts';

export interface HydraRouteAuthResult {
  authenticated: boolean;
  ownerSubject?: string;
  authMethod?: 'cookie' | 'bearer' | 'internal';
}

export interface HydraConnectedStorageAccount {
  accountId: string;
  vaultProvider: string;
  accountAlias: string;
  label: string;
  status: string;
  hydraProviders: Array<{
    provider: string;
    family: string;
    category: 'git' | 'bucket' | 'database' | 'physical';
    label: string;
  }>;
  categories: Array<'git' | 'bucket' | 'database' | 'physical'>;
  persistentStorageMb: number | null;
}

export interface HydraRouteRuntime {
  service: HydraService;
  authenticate: (request: Request) => Promise<HydraRouteAuthResult>;
  rateLimiter?: RateLimiter;
  listConnectedStorageAccounts?: () => Promise<HydraConnectedStorageAccount[]>;
}

export interface HydraDispatchResult {
  status: number;
  body: Record<string, unknown>;
  headers?: Record<string, string>;
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

async function fetchVaultStorageAccounts(
  env: Record<string, string | undefined>
): Promise<HydraConnectedStorageAccount[]> {
  const supabaseUrl = String(env.SUPABASE_URL || env.ATAX_SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const supabaseKey = String(
    env.SUPABASE_SERVICE_ROLE_KEY || env.ATAX_SUPABASE_SECRET_KEY || env.SUPABASE_ANON_KEY || ''
  ).trim();
  if (!supabaseUrl || !supabaseKey) return [];
  try {
    const resp = await fetch(
      `${supabaseUrl}/rest/v1/provider_accounts?select=id,provider_id,alias,label,status,persistent_storage_mb&order=provider_id.asc`,
      {
        headers: {
          apikey: supabaseKey,
          Authorization: `Bearer ${supabaseKey}`,
          Accept: 'application/json',
        },
      }
    );
    if (!resp.ok) return [];
    const rows = (await resp.json()) as Array<Record<string, unknown>>;
    if (!Array.isArray(rows)) return [];
    const consolidated: HydraConnectedStorageAccount[] = [];
    for (const row of rows) {
      const vaultProvider = String(row.provider_id || '').trim().toLowerCase();
      const mapped = mapVaultProviderToHydraProviders(vaultProvider);
      if (mapped.length === 0) continue;
      const categories = Array.from(new Set(mapped.map((m) => m.category)));
      consolidated.push({
        accountId: String(row.id || ''),
        vaultProvider,
        accountAlias: String(row.alias || row.label || row.id || '').trim(),
        label: String(row.label || row.alias || vaultProvider).trim(),
        status: String(row.status || 'active').trim(),
        hydraProviders: mapped.map((m) => ({
          provider: m.provider,
          family: m.family,
          category: m.category,
          label: m.label,
        })),
        categories,
        persistentStorageMb:
          typeof row.persistent_storage_mb === 'number' && Number.isFinite(row.persistent_storage_mb)
            ? row.persistent_storage_mb
            : null,
      });
    }
    return consolidated;
  } catch {
    return [];
  }
}

export function createHydraRouteRuntime(
  env: Record<string, string | undefined> = {},
  overrides: Partial<HydraRouteRuntime> = {}
): HydraRouteRuntime {
  return {
    service: overrides.service || createHydraService({ env }),
    authenticate: overrides.authenticate || (async () => ({ authenticated: false })),
    rateLimiter: overrides.rateLimiter || createRateLimiter({ maxRequests: 90, windowMs: 60_000 }),
    listConnectedStorageAccounts:
      overrides.listConnectedStorageAccounts || (() => fetchVaultStorageAccounts(env)),
  };
}

async function parseJsonBody(request: Request): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new HydraServiceError('JSON request body must be an object.', 'INVALID_JSON', 400);
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof HydraServiceError) throw err;
    throw new HydraServiceError('Invalid JSON request body.', 'INVALID_JSON', 400);
  }
}

function safeResponse(status: number, body: Record<string, unknown>): HydraDispatchResult {
  return {
    status,
    body: redactSensitiveObject(body) as Record<string, unknown>,
  };
}

export async function dispatchHydraRequest(
  request: Request,
  runtime: HydraRouteRuntime
): Promise<HydraDispatchResult | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/hydra')) return null;

  const method = request.method.toUpperCase();
  const isAssetContentRead = url.pathname === '/api/hydra/assets/read';
  const requiresAuth = MUTATING_METHODS.has(method) || isAssetContentRead;

  const auth = await runtime.authenticate(request);
  if (requiresAuth && (!auth.authenticated || !auth.ownerSubject)) {
    return safeResponse(401, {
      error: 'Operator authentication required for Hydra mutations and asset reads. Sign in to continue.',
      code: 'UNAUTHORIZED',
    });
  }

  const owner = auth.authenticated && auth.ownerSubject ? auth.ownerSubject : 'atax-operator';

  if (MUTATING_METHODS.has(method)) {
    const authHeader = String(request.headers.get('authorization') || '').trim();
    const isBearerAuthenticated =
      auth.authenticated &&
      (auth.authMethod === 'bearer' ||
        auth.authMethod === 'internal' ||
        /^bearer\s+\S+/i.test(authHeader));
    if (!isBearerAuthenticated && !sameOriginRequest(request)) {
      return safeResponse(403, {
        error: 'Cross-origin mutating Hydra request rejected.',
        code: 'CSRF_REJECTED',
      });
    }
    if (runtime.rateLimiter) {
      const rateKey = `hydra:${owner}:${url.pathname}`;
      const rate = runtime.rateLimiter.check(rateKey);
      if (!rate.allowed) {
        return safeResponse(429, {
          error: 'Hydra rate limit exceeded. Retry shortly.',
          code: 'RATE_LIMITED',
        });
      }
    }
  }

  try {
    const fhsService = getDefaultHydraFolderHeadShardService();
    const fhsResult = await handleHydraFolderHeadShardRoute(request, owner, fhsService, {
      hydrate: async () => {
        try {
          const [overview, assetsResult] = await Promise.all([
            runtime.service.getOverview(owner),
            runtime.service.listAssets(owner, { includeDeleted: false }),
          ]);
          fhsService.hydrateFromPersistedState(owner, {
            shards: (overview?.shards || []) as any[],
            folders: (overview?.folders || []) as any[],
            assets: (assetsResult?.assets || []) as any[],
          });
        } catch {
          // If persisted Hydra storage is unavailable, serve current in-memory state cleanly.
        }
      },
    });
    if (fhsResult) {
      return safeResponse(fhsResult.status, fhsResult.body);
    }

    if (url.pathname === '/api/hydra/overview' && method === 'GET') {
      const overview = await runtime.service.getOverview(owner);
      return safeResponse(200, { ok: true, overview });
    }

    if (url.pathname === '/api/hydra/accounts' && method === 'GET') {
      const accounts = runtime.listConnectedStorageAccounts
        ? await runtime.listConnectedStorageAccounts()
        : [];
      const byCategory = {
        git: accounts.filter((a) => a.categories.includes('git')),
        bucket: accounts.filter((a) => a.categories.includes('bucket')),
        database: accounts.filter((a) => a.categories.includes('database')),
        physical: accounts.filter((a) => a.categories.includes('physical')),
      };
      return safeResponse(200, { ok: true, accounts, byCategory });
    }

    if ((url.pathname === '/api/hydra/drive' || /^\/api\/hydra\/drives\/[^/]+$/.test(url.pathname)) && method === 'DELETE') {
      await runtime.service.deleteDrive(owner);
      return safeResponse(409, {
        error: 'Cannot delete mandatory Primary Hydrive.',
        code: 'MANDATORY_PRIMARY_DRIVE',
      });
    }

    if (url.pathname === '/api/hydra/config' && (method === 'PUT' || method === 'PATCH')) {
      const body = await parseJsonBody(request);
      assertNoHydraCredentials(body, 'Hydrive config request');
      const drive = await runtime.service.updateDriveConfig(owner, {
        name: typeof body.name === 'string' ? body.name : undefined,
        syncScheduleMode: typeof body.syncScheduleMode === 'string' ? (body.syncScheduleMode as any) : undefined,
        syncIntervalMinutes: body.syncIntervalMinutes !== undefined ? Number(body.syncIntervalMinutes) : undefined,
        tombstoneRetentionDays: body.tombstoneRetentionDays !== undefined ? Number(body.tombstoneRetentionDays) : undefined,
        autoBackupEnabled: typeof body.autoBackupEnabled === 'boolean' ? body.autoBackupEnabled : undefined,
      });
      return safeResponse(200, { ok: true, drive });
    }

    if (url.pathname === '/api/hydra/links' && method === 'GET') {
      const linkState = await runtime.service.syncAnalogousShardLinks(owner);
      return safeResponse(200, { ok: true, ...linkState });
    }

    if (url.pathname === '/api/hydra/capacity-parity' && method === 'GET') {
      const capacityParity = await runtime.service.getCapacityParity(owner);
      return safeResponse(200, { ok: true, capacityParity });
    }

    if (url.pathname === '/api/hydra/links/replicate' && method === 'POST') {
      const body = await parseJsonBody(request);
      assertNoHydraCredentials(body, 'Hydra linked replication request');
      const result = await runtime.service.replicateLinkedMutation(owner, {
        primaryShardId: String(body.primaryShardId || '').trim(),
        logicalPath: String(body.logicalPath || '').trim(),
        operation: body.operation === 'delete' ? 'delete' : 'write',
        content: typeof body.content === 'string' ? body.content : undefined,
        mimeType: typeof body.mimeType === 'string' ? body.mimeType : undefined,
        idempotencyKey: typeof body.idempotencyKey === 'string' ? body.idempotencyKey : undefined,
        reason: typeof body.reason === 'string' ? body.reason : undefined,
      });
      return safeResponse(200, { ok: true, ...result });
    }

    if (url.pathname === '/api/hydra/shards' && method === 'POST') {
      const body = await parseJsonBody(request);
      assertNoHydraCredentials(body, 'Hydra shard request');
      const result = await runtime.service.upsertShard(owner, body as any);
      return safeResponse(201, { ok: true, ...result });
    }

    const shardMatch = /^\/api\/hydra\/shards\/([^/]+)$/.exec(url.pathname);
    if (shardMatch && (method === 'PATCH' || method === 'PUT')) {
      const body = await parseJsonBody(request);
      assertNoHydraCredentials(body, 'Hydra shard update');
      const result = await runtime.service.upsertShard(owner, {
        ...(body as any),
        shardId: decodeURIComponent(shardMatch[1]),
      });
      return safeResponse(200, { ok: true, ...result });
    }

    if (shardMatch && method === 'DELETE') {
      const force = url.searchParams.get('force') === 'true';
      const result = await runtime.service.deleteShard(owner, decodeURIComponent(shardMatch[1]), { force });
      return safeResponse(200, { ok: true, ...result });
    }

    if (url.pathname === '/api/hydra/folders' && method === 'POST') {
      const body = await parseJsonBody(request);
      assertNoHydraCredentials(body, 'Hydra folder request');
      const folder = await runtime.service.upsertFolder(owner, body as any);
      return safeResponse(201, { ok: true, folder });
    }

    if (url.pathname === '/api/hydra/assets/classify' && method === 'POST') {
      const body = await parseJsonBody(request);
      assertNoHydraCredentials(body, 'Hydra classify request');
      const classification = classifyHydraAsset(body as any);
      return safeResponse(200, { ok: true, classification });
    }

    if (url.pathname === '/api/hydra/assets/search' && method === 'GET') {
      const query = url.searchParams.get('q') ?? url.searchParams.get('query') ?? '';
      const category = url.searchParams.get('category') as any;
      const shardId = url.searchParams.get('shardId') || null;
      const rawTags = url.searchParams.get('tags') || '';
      const tags = rawTags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      const includeDeleted = url.searchParams.get('includeDeleted') === 'true';
      const limitParam = url.searchParams.get('limit');
      const limit = limitParam ? Number(limitParam) : undefined;
      const result = await runtime.service.searchAssets(owner, {
        query,
        category: category || null,
        shardId,
        tags,
        includeDeleted,
        limit,
      });
      return safeResponse(200, { ok: true, ...result });
    }

    if (url.pathname === '/api/hydra/assets' && method === 'GET') {
      const category = url.searchParams.get('category') as any;
      const pathPrefix = url.searchParams.get('pathPrefix');
      const includeDeleted = url.searchParams.get('includeDeleted') === 'true';
      const result = await runtime.service.listAssets(owner, {
        category: category || null,
        pathPrefix: pathPrefix || null,
        includeDeleted,
      });
      return safeResponse(200, { ok: true, ...result });
    }

    if (url.pathname === '/api/hydra/assets/read' && method === 'GET') {
      const logicalPath = url.searchParams.get('logicalPath') || undefined;
      const assetId = url.searchParams.get('assetId') || undefined;
      const result = await runtime.service.readAsset(owner, { logicalPath, assetId });
      return safeResponse(200, { ok: true, ...result });
    }

    if (url.pathname === '/api/hydra/assets' && method === 'POST') {
      const body = await parseJsonBody(request);
      assertNoHydraCredentials(body, 'Hydra asset write');
      const content =
        typeof body.content === 'string'
          ? body.content
          : typeof body.contentBase64 === 'string'
            ? new Uint8Array(Buffer.from(body.contentBase64, 'base64'))
            : '';
      const result = await runtime.service.writeAsset(owner, {
        logicalPath: String(body.logicalPath || ''),
        content,
        mimeType: typeof body.mimeType === 'string' ? body.mimeType : undefined,
        sensitivity: typeof body.sensitivity === 'string' ? (body.sensitivity as any) : undefined,
        explicitCategory: typeof body.explicitCategory === 'string' ? (body.explicitCategory as any) : null,
        targetShardId: typeof body.targetShardId === 'string' ? body.targetShardId : null,
        structuredRecord: body.structuredRecord === true,
        tableName: typeof body.tableName === 'string' ? body.tableName : null,
        tags: Array.isArray(body.tags) ? body.tags.map((t) => String(t)) : undefined,
        description: typeof body.description === 'string' ? body.description : undefined,
        idempotencyKey: typeof body.idempotencyKey === 'string' ? body.idempotencyKey : undefined,
        requireVerifiedCapacity: Boolean(body.requireVerifiedCapacity),
      });
      return safeResponse(result.protected ? 201 : 202, { ok: true, ...result });
    }

    const assetRestoreMatch = /^\/api\/hydra\/assets\/([^/]+)\/restore$/.exec(url.pathname);
    if (assetRestoreMatch && method === 'POST') {
      const result = await runtime.service.restoreAsset(owner, decodeURIComponent(assetRestoreMatch[1]));
      return safeResponse(200, { ok: true, ...result });
    }

    const assetHealMatch = /^\/api\/hydra\/assets\/([^/]+)\/heal$/.exec(url.pathname);
    if (assetHealMatch && method === 'POST') {
      const result = await runtime.service.healAsset(owner, decodeURIComponent(assetHealMatch[1]));
      return safeResponse(200, { ok: true, ...result });
    }

    const assetMatch = /^\/api\/hydra\/assets\/([^/]+)$/.exec(url.pathname);
    if (assetMatch && method === 'DELETE') {
      const body = await parseJsonBody(request);
      const result = await runtime.service.deleteAsset(owner, decodeURIComponent(assetMatch[1]), {
        reason: typeof body.reason === 'string' ? body.reason : null,
      });
      return safeResponse(200, { ok: true, ...result });
    }

    if (url.pathname === '/api/hydra/rebalance' && method === 'POST') {
      const body = await parseJsonBody(request);
      assertNoHydraCredentials(body, 'Hydra rebalance request');
      const result = await runtime.service.reconcileMirrorPlacement(owner, {
        dryRun: body.dryRun === true,
        requireVerifiedCapacity: body.requireVerifiedCapacity === true,
      });
      return safeResponse(200, { ok: true, ...result });
    }

    if (url.pathname === '/api/hydra/sync' && method === 'POST') {
      const body = await parseJsonBody(request);
      const triggerType =
        body.triggerType === 'scheduled' || body.triggerType === 'recovery' ? body.triggerType : 'manual';
      const run = await runtime.service.runSync(owner, { triggerType });
      return safeResponse(200, { ok: true, run });
    }

    if (url.pathname === '/api/hydra/sync/scheduled-tick' && method === 'POST') {
      const result = await runtime.service.runScheduledSyncIfDue(owner);
      return safeResponse(200, { ok: true, ...result });
    }

    if (url.pathname === '/api/hydra/sync/runs' && method === 'GET') {
      const { drive } = await runtime.service.ensureDrive(owner);
      const runs = await runtime.service.store.listSyncRuns(drive.driveId, 25);
      return safeResponse(200, { ok: true, runs });
    }

    if (url.pathname === '/api/hydra/lanes' && method === 'GET') {
      const lanes = await runtime.service.listLanes(owner);
      return safeResponse(200, { ok: true, lanes });
    }

    if (url.pathname === '/api/hydra/lanes' && (method === 'PUT' || method === 'POST')) {
      const body = await parseJsonBody(request);
      assertNoHydraCredentials(body, 'Hydra lane update');
      const lane = await runtime.service.upsertLane(owner, {
        laneKey: String(body.laneKey || ''),
        label: typeof body.label === 'string' ? body.label : undefined,
        required: typeof body.required === 'boolean' ? body.required : undefined,
        enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
        minVerifiedCopies: typeof body.minVerifiedCopies === 'number' ? body.minVerifiedCopies : undefined,
      });
      return safeResponse(200, { ok: true, lane });
    }

    if (url.pathname === '/api/hydra/routing-policies' && method === 'GET') {
      const policies = await runtime.service.listRoutingPolicies(owner);
      return safeResponse(200, { ok: true, policies });
    }

    if (url.pathname === '/api/hydra/routing-policies' && (method === 'PUT' || method === 'POST')) {
      const body = await parseJsonBody(request);
      assertNoHydraCredentials(body, 'Hydra routing policy update');
      const policy = await runtime.service.upsertRoutingPolicy(owner, {
        category: body.category as 'git' | 'bucket' | 'database' | 'physical',
        laneKey: String(body.laneKey || ''),
        preferredProviders: Array.isArray(body.preferredProviders) ? body.preferredProviders.map(String) : [],
        allowedProviders: Array.isArray(body.allowedProviders) ? body.allowedProviders.map(String) : undefined,
        requiredReplicaCoverage: typeof body.requiredReplicaCoverage === 'number' ? body.requiredReplicaCoverage : undefined,
        requireProviderIndependence: typeof body.requireProviderIndependence === 'boolean' ? body.requireProviderIndependence : undefined,
        requireDistinctFailureDomain: typeof body.requireDistinctFailureDomain === 'boolean' ? body.requireDistinctFailureDomain : undefined,
        autoOnboard: typeof body.autoOnboard === 'boolean' ? body.autoOnboard : undefined,
        autoBackfill: typeof body.autoBackfill === 'boolean' ? body.autoBackfill : undefined,
        priority: typeof body.priority === 'number' ? body.priority : undefined,
      });
      return safeResponse(200, { ok: true, policy });
    }

    if (url.pathname === '/api/hydra/onboarding/preview' && method === 'POST') {
      const preview = await runtime.service.previewOnboarding(owner);
      return safeResponse(200, { ok: true, ...preview });
    }

    if (url.pathname === '/api/hydra/onboarding/reconcile' && method === 'POST') {
      const body = await parseJsonBody(request);
      assertNoHydraCredentials(body, 'Hydra onboarding reconcile');
      if (typeof body.provider === 'string' && typeof body.accountAlias === 'string') {
        const result = await runtime.service.handleAccountLifecycleEvent(owner, {
          eventType: (typeof body.eventType === 'string' ? body.eventType : 'manual_reconcile') as any,
          provider: body.provider,
          accountAlias: body.accountAlias,
          idempotencyKey: typeof body.idempotencyKey === 'string' ? body.idempotencyKey : undefined,
          preferredResourceNamespace: typeof body.targetNamespace === 'string' ? body.targetNamespace : undefined,
          preferredLaneKey: typeof body.laneKey === 'string' ? (body.laneKey as any) : undefined,
          dryRun: body.dryRun === true,
          autoBackfill: body.autoBackfill !== false,
        });
        return safeResponse(200, { ok: true, ...result });
      }
      const result = await runtime.service.reconcileConnectedAccounts(owner, {
        dryRun: body.dryRun === true,
        autoBackfill: body.autoBackfill !== false,
      });
      return safeResponse(200, { ok: true, ...result });
    }

    if (url.pathname === '/api/hydra/onboarding/select-resource' && method === 'POST') {
      const body = await parseJsonBody(request);
      assertNoHydraCredentials(body, 'Hydra onboarding resource selection');
      const result = await runtime.service.handleAccountLifecycleEvent(owner, {
        eventType: 'manual_reconcile',
        provider: String(body.provider || ''),
        accountAlias: String(body.accountAlias || ''),
        preferredResourceNamespace: String(body.targetNamespace || ''),
        preferredLaneKey: typeof body.laneKey === 'string' ? (body.laneKey as any) : undefined,
        idempotencyKey: `select:${body.provider}:${body.accountAlias}:${body.targetNamespace}`,
        autoBackfill: body.autoBackfill !== false,
      });
      return safeResponse(200, { ok: true, ...result });
    }

    if (url.pathname === '/api/hydra/backfill' && method === 'POST') {
      const body = await parseJsonBody(request);
      assertNoHydraCredentials(body, 'Hydra backfill request');
      const laneKey = typeof body.laneKey === 'string' ? body.laneKey : 'mirror_1';
      const summary = await runtime.service.backfillLane(owner, laneKey, {
        category: typeof body.category === 'string' ? (body.category as any) : undefined,
        maxBatchSize: typeof body.maxBatchSize === 'number' ? body.maxBatchSize : 100,
      });
      return safeResponse(200, { ok: true, ...summary });
    }

    if (url.pathname === '/api/hydra/verify' && method === 'POST') {
      const run = await runtime.service.runSync(owner, { triggerType: 'manual' });
      return safeResponse(200, { ok: true, run });
    }

    if (url.pathname === '/api/hydra/inventory' && method === 'GET') {
      const snapshot = await runtime.service.getInventorySnapshot(owner);
      return safeResponse(200, { ok: true, ...snapshot });
    }

    if (url.pathname === '/api/hydra/inventory/scan' && method === 'POST') {
      const body = await parseJsonBody(request);
      assertNoHydraCredentials(body, 'Hydra inventory scan');
      const result = await runtime.service.scanAccountInventory(owner, {
        provider: String(body.provider || ''),
        accountAlias: String(body.accountAlias || ''),
        dryRun: body.dryRun === true,
        maxPages: typeof body.maxPages === 'number' ? body.maxPages : 5,
        provisionManagedIfEmpty: body.provisionManagedIfEmpty !== false,
      });
      return safeResponse(200, { ok: true, ...result });
    }

    if (url.pathname === '/api/hydra/intra-drive' && method === 'GET') {
      const snapshot = await runtime.service.getIntraDriveSnapshot(owner);
      return safeResponse(200, { ok: true, ...snapshot });
    }

    if (url.pathname === '/api/hydra/intra-drive/policy' && method === 'POST') {
      const body = await parseJsonBody(request);
      assertNoHydraCredentials(body, 'Hydra intra-drive policy update');
      const policy = await runtime.service.setIntraDrivePolicy(owner, {
        assetId: String(body.assetId || ''),
        eligible: body.eligible === true,
        reason: String(body.reason || (body.eligible ? 'Operator opt-in' : 'Operator disabled')),
        targetShardClass: typeof body.targetShardClass === 'string' ? (body.targetShardClass as any) : undefined,
        preferredTargetShardId: typeof body.preferredTargetShardId === 'string' ? body.preferredTargetShardId : undefined,
      });
      return safeResponse(200, { ok: true, policy });
    }

    if (url.pathname === '/api/hydra/intra-drive/run' && method === 'POST') {
      const body = await parseJsonBody(request);
      assertNoHydraCredentials(body, 'Hydra intra-drive backup run');
      const result = await runtime.service.runIntraDriveBackup(owner, {
        assetId: typeof body.assetId === 'string' ? body.assetId : undefined,
        dryRun: body.dryRun === true,
        maxBatchSize: typeof body.maxBatchSize === 'number' ? body.maxBatchSize : 25,
      });
      return safeResponse(200, { ok: true, result });
    }

    if (url.pathname === '/api/hydra/intra-drive/restore' && method === 'POST') {
      const body = await parseJsonBody(request);
      assertNoHydraCredentials(body, 'Hydra intra-drive restore');
      const restored = await runtime.service.restoreIntraDriveBackup(owner, String(body.assetId || ''));
      return safeResponse(200, {
        ok: true,
        assetId: restored.assetId,
        intraPlacementId: restored.intraPlacementId,
        sourceClass: restored.sourceClass,
        targetClass: restored.targetClass,
        verifiedSha256: restored.verifiedSha256,
        sizeBytes: restored.sizeBytes,
        manifest: restored.manifest,
        restoredAt: restored.restoredAt,
      });
    }

    if (url.pathname === '/api/hydra/scheduler' && method === 'GET') {
      const checkpoint = await runtime.service.getSchedulerState(owner);
      return safeResponse(200, { ok: true, scheduler: checkpoint });
    }

    // ── Per-Hydrive External Database Catalogue Lifecycle ──────────────────
    if (url.pathname === '/api/hydra/catalogue/binding' && method === 'GET') {
      const binding = await runtime.service.getCatalogueBinding(owner);
      return safeResponse(200, {
        ok: true,
        binding,
        status: binding ? binding.connectionStatus : 'awaiting_account',
      });
    }

    if (url.pathname === '/api/hydra/catalogue/accounts' && method === 'GET') {
      const fromService = await runtime.service.listEligibleCatalogueAccounts(owner);
      const merged = [...fromService];
      const seen = new Set(merged.map((a) => `${a.provider}:${a.accountAlias.toLowerCase()}`));
      if (runtime.listConnectedStorageAccounts) {
        const connected = await runtime.listConnectedStorageAccounts();
        for (const acct of connected) {
          for (const hp of acct.hydraProviders || []) {
            if (hp.provider !== 'supabase_db' && hp.provider !== 'neon') continue;
            const key = `${hp.provider}:${acct.accountAlias.toLowerCase()}`;
            if (seen.has(key)) continue;
            seen.add(key);
            merged.push({
              provider: hp.provider as 'supabase_db' | 'neon',
              vaultProvider: hp.provider === 'neon' ? 'neon' : 'supabase',
              accountAlias: acct.accountAlias,
              providerAccountId: acct.accountId || null,
              label: acct.label || `${hp.label} (${acct.accountAlias})`,
              boundToDriveId: null,
              availableForBinding: String(acct.status || 'active').toLowerCase() === 'active',
            });
          }
        }
      }
      return safeResponse(200, { ok: true, accounts: merged });
    }

    if (url.pathname === '/api/hydra/catalogue/bind' && method === 'POST') {
      const body = await parseJsonBody(request);
      assertNoHydraCredentials(body, 'Hydra catalogue bind request');
      const binding = await runtime.service.bindCatalogueAccount(owner, {
        provider: String(body.provider || ''),
        accountAlias: String(body.accountAlias || ''),
        providerAccountId: typeof body.providerAccountId === 'string' ? body.providerAccountId : null,
        externalDatabaseRef: typeof body.externalDatabaseRef === 'string' ? body.externalDatabaseRef : null,
      });
      return safeResponse(200, { ok: true, binding });
    }

    if (url.pathname === '/api/hydra/catalogue/bootstrap' && method === 'POST') {
      const body = await parseJsonBody(request);
      assertNoHydraCredentials(body, 'Hydra catalogue bootstrap request');
      const result = await runtime.service.bootstrapCatalogue(owner, {
        authorized: body.authorized === true,
        externalDatabaseRef: typeof body.externalDatabaseRef === 'string' ? body.externalDatabaseRef : undefined,
        schemaVersion: body.schemaVersion !== undefined ? Number(body.schemaVersion) : undefined,
      });
      return safeResponse(200, { ok: true, ...result });
    }

    if (url.pathname === '/api/hydra/catalogue/verify' && method === 'POST') {
      const result = await runtime.service.verifyCatalogue(owner);
      return safeResponse(200, { ok: true, ...result });
    }

    if (url.pathname === '/api/hydra/catalogue/migrate' && method === 'POST') {
      const body = await parseJsonBody(request);
      assertNoHydraCredentials(body, 'Hydra catalogue migrate request');
      const result = await runtime.service.migrateCatalogueMetadata(owner, {
        activateRouting: body.activateRouting !== false,
      });
      return safeResponse(200, { ok: true, ...result });
    }

    if (url.pathname === '/api/hydra/catalogue/recover' && method === 'POST') {
      const body = await parseJsonBody(request);
      assertNoHydraCredentials(body, 'Hydra catalogue recover request');
      const mode =
        body.mode === 'fallback_control_plane' || body.mode === 'replay_to_catalogue'
          ? body.mode
          : 'replay_to_catalogue';
      const result = await runtime.service.recoverCatalogueFromControlPlane(owner, {
        mode,
        authorized: body.authorized === true,
      });
      return safeResponse(200, { ok: true, ...result });
    }

    if (url.pathname === '/api/hydra/catalogue/disable' && method === 'POST') {
      const body = await parseJsonBody(request);
      assertNoHydraCredentials(body, 'Hydra catalogue disable request');
      const binding = await runtime.service.disableCatalogueBinding(owner, {
        reason: typeof body.reason === 'string' ? body.reason : undefined,
      });
      return safeResponse(200, { ok: true, binding });
    }

    return safeResponse(404, { error: 'Hydra endpoint not found.', code: 'NOT_FOUND' });
  } catch (err) {
    if (err instanceof HydraServiceError) {
      return safeResponse(err.statusCode, {
        ok: false,
        error: err.message,
        code: err.code,
        ...(err.details ? { details: err.details } : {}),
      });
    }
    if (err instanceof HydraAdapterError) {
      return safeResponse(err.statusCode, {
        ok: false,
        error: err.message,
        code: err.code,
        retryable: err.retryable,
      });
    }
    const message = err instanceof Error ? err.message : 'Unexpected Hydra error.';
    const status = message.includes('must never include raw credentials') ? 400 : 500;
    return safeResponse(status, {
      ok: false,
      error: message,
      code: status === 400 ? 'FORBIDDEN_CREDENTIALS' : 'HYDRA_INTERNAL_ERROR',
    });
  }
}

/**
 * Bounded Cloudflare Worker cron entrypoint (`scheduled()` handler).
 * Discovers due Hydra drives in Supabase and advances each by a bounded number
 * of durable checkpointed stages so cron runs stay well within Worker limits.
 */
export async function runHydraCronTick(
  env: Record<string, string | undefined> = {},
  options: { maxDrives?: number; maxStagesPerDrive?: number; maxBatchSize?: number } = {}
): Promise<{
  checkedDrives: number;
  triggeredDrives: number;
  results: Array<{ ownerSubject: string; triggered: boolean; cycleCompleted: boolean; nextStage: string }>;
  b2Backup?: { ok: boolean; backedUp?: number; failed?: number; skipped?: string };
  gitlabMirror?: { ok: boolean; status?: string; runId?: string; secretsDeleted?: boolean; error?: string };
  gravityJobs?: { ok: boolean; admitted: number; jobs: Array<{ job: string; runId?: string; selectedProvider?: string | null; targetClass?: string | null; idempotentReplay?: boolean; error?: string }> };
}> {
  const supabaseUrl = String(env.ATAX_SUPABASE_URL || env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const serviceKey = String(env.ATAX_SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!supabaseUrl || !serviceKey) {
    return { checkedDrives: 0, triggeredDrives: 0, results: [] };
  }
  const maxDrives = Math.max(1, Math.min(20, options.maxDrives ?? 5));
  const resp = await fetch(
    `${supabaseUrl}/rest/v1/hydra_drives?select=drive_id,owner_subject,sync_schedule_mode,sync_interval_minutes&sync_schedule_mode=neq.manual&limit=${maxDrives}`,
    {
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        Accept: 'application/json',
      },
    }
  ).catch(() => null);
  if (!resp || !resp.ok) {
    return { checkedDrives: 0, triggeredDrives: 0, results: [] };
  }
  const drives = (await resp.json().catch(() => [])) as Array<Record<string, unknown>>;
  if (!Array.isArray(drives) || drives.length === 0) {
    return { checkedDrives: 0, triggeredDrives: 0, results: [] };
  }

  const runtime = createHydraRouteRuntime(env);
  const results: Array<{ ownerSubject: string; triggered: boolean; cycleCompleted: boolean; nextStage: string }> = [];
  let triggeredDrives = 0;

  for (const row of drives) {
    const ownerSubject = String(row.owner_subject || '').trim();
    if (!ownerSubject) continue;
    try {
      const tick = await runtime.service.runDurableScheduledCycle(ownerSubject, {
        maxStagesThisTick: options.maxStagesPerDrive ?? 2,
        maxBatchSize: options.maxBatchSize ?? 25,
      });
      if (tick.triggered) triggeredDrives += 1;
      results.push({
        ownerSubject,
        triggered: tick.triggered,
        cycleCompleted: tick.cycleCompleted,
        nextStage: tick.nextStage,
      });
    } catch {
      results.push({
        ownerSubject,
        triggered: false,
        cycleCompleted: false,
        nextStage: 'error',
      });
    }
  }

  let b2Backup: { ok: boolean; backedUp?: number; failed?: number; skipped?: string } | undefined;
  try {
    const b2Account = String(env.HYDRA_CRON_B2_ACCOUNT || 'TODADJP').trim().toUpperCase();
    const ghAccount = String(env.HYDRA_CRON_GITHUB_ACCOUNT || 'DINILMUSICK').trim().toUpperCase();
    if (ghAccount && ghAccount !== 'DEXTRO1N1LAEVO' && b2Account) {
      const b2Mod = (await import('../../../tools/atax-mcp/backblaze-backup-tools.mjs')) as Record<string, any>;
      const backupGithubAccountToB2 = b2Mod.backupGithubAccountToB2;
      const res = await backupGithubAccountToB2(
        {
          github_account: ghAccount,
          b2_account: b2Account,
          bucket_name: String(env.HYDRA_CRON_B2_BUCKET || 'atax-github-backups').trim(),
          limit: Math.max(1, Math.min(10, Number(env.HYDRA_CRON_B2_BATCH_LIMIT || 5))),
          skip_unchanged: true,
        },
        env,
        null
      );
      b2Backup = {
        ok: Boolean(res?.ok),
        backedUp: Number(res?.counts?.backed_up ?? 0),
        failed: Number(res?.counts?.failed ?? 0),
      };
    }
  } catch (err) {
    b2Backup = { ok: false, skipped: err instanceof Error ? err.message.slice(0, 120) : 'b2_tick_error' };
  }

  let gitlabMirror: { ok: boolean; status?: string; runId?: string; secretsDeleted?: boolean; error?: string } | undefined;
  try {
    const ghAccount = String(env.HYDRA_CRON_GITHUB_ACCOUNT || 'DINILMUSICK').trim().toUpperCase();
    const glAccount = String(env.HYDRA_CRON_GITLAB_ACCOUNT || 'TODADJP').trim().toUpperCase();
    if (ghAccount && ghAccount !== 'DEXTRO1N1LAEVO' && glAccount) {
      const hydraMod = (await import('../../../tools/atax-mcp/elements/hydra-tools.mjs')) as Record<string, any>;
      const runHydraGitLabMirrorDispatch = hydraMod.runHydraGitLabMirrorDispatch;
      const mRes = await runHydraGitLabMirrorDispatch(
        {
          github_account: ghAccount,
          gitlab_account: glAccount,
          workflow_repository: String(env.HYDRA_MIRROR_WORKFLOW_REPO || 'dinilmusick/ATAX').trim(),
          max_repos: Math.max(1, Math.min(200, Number(env.HYDRA_CRON_GITLAB_MIRROR_MAX_REPOS || 50))),
          interval_hours: Math.max(1, Math.min(168, Number(env.HYDRA_CRON_GITLAB_MIRROR_INTERVAL_HOURS || 20))),
        },
        env,
        null
      );
      gitlabMirror = {
        ok: Boolean(mRes?.ok),
        ...(mRes?.status ? { status: String(mRes.status) } : {}),
        ...(mRes?.runId ? { runId: String(mRes.runId) } : {}),
        ...(typeof mRes?.secretsDeleted === 'boolean' ? { secretsDeleted: mRes.secretsDeleted } : {}),
        ...(mRes?.error ? { error: String(mRes.error).slice(0, 120) } : {}),
      };
    }
  } catch (err) {
    gitlabMirror = { ok: false, error: err instanceof Error ? err.message.slice(0, 120) : 'gitlab_mirror_tick_error' };
  }

  // Enqueue heavy Hydra backup & mirror workloads as durable Gravity-routed jobs
  // in Supabase (`capability_workflow_runs` + `workflow_node_dispatches` +
  // `workflow_event_outbox`) under profile `hydra.sync.v1`, so the unified compute
  // pool (ATAX Remote -> non-repo CI -> cloud sandbox) executes large repos like
  // `dinilmusick/ATAX` without hitting Cloudflare Worker memory/size limits.
  let gravityJobs:
    | {
        ok: boolean;
        admitted: number;
        jobs: Array<{
          job: string;
          runId?: string;
          selectedProvider?: string | null;
          targetClass?: string | null;
          idempotentReplay?: boolean;
          error?: string;
        }>;
      }
    | undefined;
  try {
    const ghAccount = String(env.HYDRA_CRON_GITHUB_ACCOUNT || 'DINILMUSICK').trim().toUpperCase();
    const b2Bucket = String(env.HYDRA_CRON_B2_BUCKET || 'atax-github-backups').trim();
    const primaryRepo = String(env.HYDRA_MIRROR_WORKFLOW_REPO || 'dinilmusick/ATAX').trim();
    const primaryDrive = drives[0] || {};
    const ownerSubject = String(primaryDrive.owner_subject || 'atax-operator').trim();
    const driveId = String(primaryDrive.drive_id || 'primary').trim();
    const dayKey = new Date().toISOString().slice(0, 10);

    const supabaseRpcDb = {
      async rpc(fnName: string, params: Record<string, unknown> = {}) {
        const r = await fetch(`${supabaseUrl}/rest/v1/rpc/${encodeURIComponent(fnName)}`, {
          method: 'POST',
          headers: {
            apikey: serviceKey,
            Authorization: `Bearer ${serviceKey}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify(params),
        });
        if (!r.ok) {
          throw new Error(`Supabase RPC ${fnName} failed (${r.status})`);
        }
        return r.json().catch(() => null);
      },
    };

    const dispMod = (await import('../../../tools/atax-mcp/distributed-workflow-dispatcher.mjs')) as Record<string, any>;
    const dispatcher = dispMod.createDistributedWorkflowDispatcher({ env });
    const jobSpecs = [
      {
        job: 'hydra_atax_b2_backup',
        workflowId: 'wf_hydra_scheduled_b2_backup',
        nodeId: 'hydra_b2_backup_atax',
        endpointId: 'atax_hydra_sync_b2_backup',
        idempotencyKey: `hydra_b2_backup:${primaryRepo}:${dayKey}`,
        inputs: {
          driveId,
          repository: primaryRepo,
          githubAccount: ghAccount,
          b2Bucket,
          artifactSlug: 'hydra-repo-b2-backup-circleci',
        },
      },
      {
        job: 'hydra_gitlab_mirror',
        workflowId: 'wf_hydra_scheduled_gitlab_mirror',
        nodeId: 'hydra_gitlab_mirror_sync',
        endpointId: 'atax_hydra_sync_gitlab_mirror',
        idempotencyKey: `hydra_gitlab_mirror:${ghAccount}:${dayKey}`,
        inputs: {
          driveId,
          repository: primaryRepo,
          githubAccount: ghAccount,
          maxRepos: Math.max(1, Math.min(200, Number(env.HYDRA_CRON_GITLAB_MIRROR_MAX_REPOS || 50))),
          artifactSlug: 'hydra-sync-mirror-circleci',
        },
      },
    ];

    const jobs: Array<{
      job: string;
      runId?: string;
      selectedProvider?: string | null;
      targetClass?: string | null;
      idempotentReplay?: boolean;
      error?: string;
    }> = [];
    let admitted = 0;

    for (const spec of jobSpecs) {
      try {
        const ack = await dispatcher.admitAndDecomposeRun({
          db: supabaseRpcDb,
          principal: { id: ownerSubject },
          run: { id: `r_${spec.job}_${dayKey.replace(/-/g, '')}` },
          workflow: {
            id: spec.workflowId,
            revision: 1,
            definition: {
              nodes: [
                {
                  id: spec.nodeId,
                  kind: 'capability_endpoint',
                  capabilityId: 'module-hydra',
                  endpointId: spec.endpointId,
                  label: spec.job,
                  placement: {
                    mode: 'remote_preferred',
                    gravityProfile: 'hydra_sync',
                    heavyExecution: true,
                  },
                },
              ],
              edges: [],
            },
          },
          inputs: spec.inputs,
          idempotencyKey: spec.idempotencyKey,
        });
        const firstDispatch = Array.isArray(ack?.dispatches) ? ack.dispatches[0] : null;
        const isAdmitted = Boolean(ack?.admission?.admitted ?? ack?.admitted);
        if (isAdmitted) admitted += 1;
        jobs.push({
          job: spec.job,
          runId: ack?.admission?.runId || ack?.runId || `r_${spec.job}_${dayKey.replace(/-/g, '')}`,
          selectedProvider: firstDispatch?.selectedProvider ?? null,
          targetClass: firstDispatch?.targetClass ?? null,
          idempotentReplay: Boolean(ack?.admission?.idempotentReplay ?? ack?.idempotentReplay),
        });
      } catch (err) {
        jobs.push({
          job: spec.job,
          error: err instanceof Error ? err.message.slice(0, 140) : 'gravity_admit_error',
        });
      }
    }
    gravityJobs = { ok: admitted > 0, admitted, jobs };
  } catch (err) {
    gravityJobs = {
      ok: false,
      admitted: 0,
      jobs: [{ job: 'hydra_gravity_enqueue', error: err instanceof Error ? err.message.slice(0, 140) : 'gravity_init_error' }],
    };
  }

  return {
    checkedDrives: drives.length,
    triggeredDrives,
    results,
    ...(b2Backup ? { b2Backup } : {}),
    ...(gitlabMirror ? { gitlabMirror } : {}),
    ...(gravityJobs ? { gravityJobs } : {}),
  };
}
