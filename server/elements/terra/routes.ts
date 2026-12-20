import { sameOriginRequest } from '../../settingsControlPlane.ts';
import {
  TerraService,
  TerraServiceError,
  createTerraServiceFromEnv,
} from './service.ts';
import { syncBurrowToTechneCapability } from './burrowCapabilitySync.ts';
import {
  ensurePersistentTechneBurrow,
  getPersistentTechneBurrow,
  guardProtectedBurrowMutation,
} from './techneBurrowBootstrap.ts';

export interface TerraRouteResult {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

export interface TerraRouteRuntime {
  service: TerraService;
  env?: Record<string, string | undefined>;
  authenticate?: (req: Request) => Promise<{ authenticated: boolean; ownerSubject?: string }>;
}

export function createTerraRouteRuntime(env: Record<string, string | undefined>): TerraRouteRuntime {
  return {
    service: createTerraServiceFromEnv(env),
    env,
  };
}

export async function dispatchTerraRequest(
  request: Request,
  runtime: TerraRouteRuntime
): Promise<TerraRouteResult | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (!path.startsWith('/api/terra')) return null;

  const method = request.method.toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    if (!sameOriginRequest(request)) {
      return { status: 403, body: { error: 'Cross-origin mutation rejected for Terra.' } };
    }
    if (runtime.authenticate) {
      const auth = await runtime.authenticate(request);
      if (!auth.authenticated) {
        return { status: 401, body: { error: 'Operator authentication required for Terra mutations.' } };
      }
    }
  }

  const ownerKey = url.searchParams.get('ownerKey') || 'default';

  try {
    if (path === '/api/terra/overview' && method === 'GET') {
      return { status: 200, body: await runtime.service.getOverview(ownerKey) };
    }

    if (path === '/api/terra/accounts' && method === 'GET') {
      const accounts = await runtime.service.listConsolidatedAccounts();
      return { status: 200, body: { accounts, fetchedAt: new Date().toISOString() } };
    }

    if (path === '/api/terra/burrows/techne' && method === 'GET') {
      const burrow = await getPersistentTechneBurrow(runtime.service, ownerKey);
      return { status: 200, body: { burrow, managedBy: 'terra', canonicalExecutor: 'techne' } };
    }

    if (path === '/api/terra/burrows/techne/ensure' && method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const result = await ensurePersistentTechneBurrow(runtime.service, runtime.env, {
        ownerKey,
        appUrl: typeof body.appUrl === 'string' ? body.appUrl : undefined,
        coreRepoUrl: typeof body.coreRepoUrl === 'string' ? body.coreRepoUrl : undefined,
        furnaceId: typeof body.furnaceId === 'string' ? body.furnaceId : undefined,
        autoRegisterCapability:
          typeof body.autoRegisterCapability === 'boolean' ? body.autoRegisterCapability : undefined,
      });
      return { status: result.created ? 201 : 200, body: result };
    }

    if (path === '/api/terra/burrows' && method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const burrow = await runtime.service.createBurrow(body, ownerKey);
      const autoCapability = await syncBurrowToTechneCapability(runtime.env, runtime.service, burrow, body);
      return { status: 201, body: { burrow, autoCapability } };
    }

    const burrowShardMatch = path.match(/^\/api\/terra\/burrows\/([^/]+)\/shards$/);
    if (burrowShardMatch && method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const shard = await runtime.service.addShard(decodeURIComponent(burrowShardMatch[1]), body);
      return { status: 201, body: { shard } };
    }

    const burrowCapMatch = path.match(/^\/api\/terra\/burrows\/([^/]+)\/capabilities$/);
    if (burrowCapMatch && method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const link = await runtime.service.linkCapability(decodeURIComponent(burrowCapMatch[1]), body);
      return { status: 201, body: { link } };
    }

    const burrowCapDeleteMatch = path.match(/^\/api\/terra\/burrows\/([^/]+)\/capabilities\/([^/]+)$/);
    if (burrowCapDeleteMatch && method === 'DELETE') {
      const result = await runtime.service.unlinkCapability(
        decodeURIComponent(burrowCapDeleteMatch[1]),
        decodeURIComponent(burrowCapDeleteMatch[2])
      );
      return { status: 200, body: result };
    }

    const burrowActionMatch = path.match(/^\/api\/terra\/burrows\/([^/]+)\/actions?$/);
    if (burrowActionMatch && method === 'POST') {
      const burrowId = decodeURIComponent(burrowActionMatch[1]);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const action = String(body.action || '').trim().toLowerCase();
      if (action === 'pause') {
        await guardProtectedBurrowMutation(runtime.service, burrowId, 'pause', ownerKey);
      }
      const result = await runtime.service.performAction(burrowId, action);
      return { status: 200, body: result };
    }

    const burrowExecMatch = path.match(/^\/api\/terra\/burrows\/([^/]+)\/exec$/);
    if (burrowExecMatch && method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const result = await runtime.service.execCommand(
        decodeURIComponent(burrowExecMatch[1]),
        String(body.command || '')
      );
      return { status: 200, body: result };
    }

    const burrowMatch = path.match(/^\/api\/terra\/burrows\/([^/]+)$/);
    if (burrowMatch) {
      const burrowId = decodeURIComponent(burrowMatch[1]);
      if (method === 'PATCH' || method === 'PUT') {
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        const burrow = await runtime.service.updateBurrow(burrowId, body);
        const autoCapability = await syncBurrowToTechneCapability(runtime.env, runtime.service, burrow, body);
        return { status: 200, body: { burrow, autoCapability } };
      }
      if (method === 'DELETE') {
        await guardProtectedBurrowMutation(runtime.service, burrowId, 'delete', ownerKey);
        const result = await runtime.service.deleteBurrow(burrowId);
        return { status: 200, body: result };
      }
    }

    const shardMatch = path.match(/^\/api\/terra\/shards\/([^/]+)$/);
    if (shardMatch && method === 'DELETE') {
      const result = await runtime.service.deleteShard(decodeURIComponent(shardMatch[1]));
      return { status: 200, body: result };
    }

    return { status: 404, body: { error: `Unknown Terra endpoint: ${method} ${path}` } };
  } catch (err) {
    if (err instanceof TerraServiceError) {
      return { status: err.status, body: { error: err.message, code: err.code } };
    }
    return {
      status: 500,
      body: { error: err instanceof Error ? err.message : 'Terra request failed.' },
    };
  }
}
