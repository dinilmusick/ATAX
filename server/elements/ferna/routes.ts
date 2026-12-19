import { sameOriginRequest } from '../../settingsControlPlane.ts';
import {
  FernaService,
  FernaServiceError,
  createFernaServiceFromEnv,
} from './service.ts';

export interface FernaRouteResult {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

export interface FernaRouteRuntime {
  service: FernaService;
  authenticate?: (req: Request) => Promise<{ authenticated: boolean; ownerSubject?: string }>;
}

export function createFernaRouteRuntime(env: Record<string, string | undefined>): FernaRouteRuntime {
  return {
    service: createFernaServiceFromEnv(env),
  };
}

export async function dispatchFernaRequest(
  request: Request,
  runtime: FernaRouteRuntime
): Promise<FernaRouteResult | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (!path.startsWith('/api/ferna')) return null;

  const method = request.method.toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    if (!sameOriginRequest(request)) {
      return { status: 403, body: { error: 'Cross-origin mutation rejected for Ferna.' } };
    }
    if (runtime.authenticate) {
      const auth = await runtime.authenticate(request);
      if (!auth.authenticated) {
        return { status: 401, body: { error: 'Operator authentication required for Ferna mutations.' } };
      }
    }
  }

  const ownerKey = url.searchParams.get('ownerKey') || 'default';

  try {
    if (path === '/api/ferna/overview' && method === 'GET') {
      return { status: 200, body: await runtime.service.getOverview(ownerKey) };
    }

    if (path === '/api/ferna/accounts' && method === 'GET') {
      const accounts = await runtime.service.listConsolidatedAccounts();
      return { status: 200, body: { accounts, fetchedAt: new Date().toISOString() } };
    }

    if (path === '/api/ferna/furnaces' && method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const furnace = await runtime.service.createFurnace(body, ownerKey);
      return { status: 201, body: { furnace } };
    }

    const furnaceShardMatch = path.match(/^\/api\/ferna\/furnaces\/([^/]+)\/shards$/);
    if (furnaceShardMatch && method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const shard = await runtime.service.addShard(decodeURIComponent(furnaceShardMatch[1]), body);
      return { status: 201, body: { shard } };
    }

    const furnaceActivityMatch = path.match(/^\/api\/ferna\/furnaces\/([^/]+)\/activity$/);
    if (furnaceActivityMatch && method === 'GET') {
      const activity = await runtime.service.getFurnaceActivity(decodeURIComponent(furnaceActivityMatch[1]));
      return { status: 200, body: activity };
    }

    const furnaceExecMatch = path.match(/^\/api\/ferna\/furnaces\/([^/]+)\/exec$/);
    if (furnaceExecMatch && method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const result = await runtime.service.execCommand(
        decodeURIComponent(furnaceExecMatch[1]),
        String(body.command || '')
      );
      return { status: 200, body: result };
    }

    const furnaceMatch = path.match(/^\/api\/ferna\/furnaces\/([^/]+)$/);
    if (furnaceMatch) {
      const furnaceId = decodeURIComponent(furnaceMatch[1]);
      if (method === 'PATCH' || method === 'PUT') {
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        const furnace = await runtime.service.updateFurnace(furnaceId, body);
        return { status: 200, body: { furnace } };
      }
      if (method === 'DELETE') {
        const result = await runtime.service.deleteFurnace(furnaceId);
        return { status: 200, body: result };
      }
    }

    const shardMatch = path.match(/^\/api\/ferna\/shards\/([^/]+)$/);
    if (shardMatch && method === 'DELETE') {
      const result = await runtime.service.deleteShard(decodeURIComponent(shardMatch[1]));
      return { status: 200, body: result };
    }

    return { status: 404, body: { error: `Unknown Ferna endpoint: ${method} ${path}` } };
  } catch (err) {
    if (err instanceof FernaServiceError) {
      return { status: err.status, body: { error: err.message, code: err.code } };
    }
    return {
      status: 500,
      body: { error: err instanceof Error ? err.message : 'Ferna request failed.' },
    };
  }
}
