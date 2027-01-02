import { defaultWorkflowPersistenceStore } from './tools/atax-mcp/capability-workflow-service.mjs';
import express from 'express';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSettingsControlPlane, dispatchSettingsRequest, isSameOriginRequest } from './server/settingsControlPlane.ts';
import { createSubstrateService } from './server/supabaseSubstrate.ts';
import { createSubstrateEventsResponse } from './server/supabaseRealtimeBridge.ts';
import { inspectSupabaseConnection } from './server/supabaseVault.ts';
import { handleConsentApi, renderConsentPage } from './server/oauthConsent.ts';
import {
  hydrateBrainStateFromSupabase,
  hydrateWorkflowRecordsFromSupabase,
  persistCapabilityToSupabase,
  persistBrainStateToSupabase,
  persistWorkflowRecordToSupabase,
  syncWorkflowRecordsDiffToSupabase,
} from './server/brainStateSync.ts';
import { openControlPlaneLedger } from './tools/atax-mcp/data-api-ledger.mjs';
import { createHandler as createMcpHandler } from './tools/atax-mcp/worker.mjs';
import { loadMcpRuntimeConfig } from './tools/atax-mcp/ledger-config.mjs';
import {
  addWorkflowAspectNode,
  addWorkflowCapabilityNode,
  addWorkflowSubWorkflowNode,
  createCapabilityInStore,
  createWorkflow,
  deleteCapabilityFromStore,
  deleteWorkflow,
  deleteWorkflowAspectNode,
  deleteWorkflowCapabilityNode,
  deleteWorkflowSubWorkflowNode,
  getBrainState,
  getWorkflowGraph,
  listWorkflows,
  mergeCapabilitiesWithStore,
  setBrainState,
  updateCapabilityInStore,
  updateWorkflow,
} from './tools/atax-mcp/brain-store.mjs';
import { createSkillService } from './server/skills.ts';
import {
  comparePrimitiveTypeFields,
  comparePrimitiveTypeVectors,
  primitiveFieldsToVector,
} from './server/primitiveTypeVector.ts';
import { downloadThemeAsset } from './server/themeAssets.ts';
import { createNodeOrchestrator } from './server/nodeOrchestrator.ts';
import { spawnAndRoamAgents } from './server/ataxInferenceTrickle.ts';
import { dispatchDomainSpaceRequest } from './server/domainSpaceService.ts';
import {
  createBrowserAndAccountsRuntime,
  dispatchBrowserAndAccountsRequest,
} from './server/browserControlPlane';
import {
  createHydraRouteRuntime,
  dispatchHydraRequest,
} from './server/elements/hydra/routes.ts';
import {
  createFernaRouteRuntime,
  dispatchFernaRequest,
  type FernaRouteRuntime,
} from './server/elements/ferna/routes.ts';
import {
  createTerraRouteRuntime,
  dispatchTerraRequest,
  type TerraRouteRuntime,
} from './server/elements/terra/routes.ts';
import { dispatchAgoraApprovalRequest } from './server/elements/agora/destructiveApprovals.ts';
import { createRemoteControlStore } from './tools/atax-mcp/remote-control-store.mjs';

const rootDir = dirname(fileURLToPath(import.meta.url));

const DATA_API_ENV_KEYS = new Set([
  'ATAX_SUPABASE_URL',
  'ATAX_SUPABASE_SECRET_KEY',
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_SECRET_KEY',
]);

function hydrateEnvFromDotEnv() {
  for (const candidate of [resolve(rootDir, '.env'), resolve(rootDir, 'supabase/.env')]) {
    if (!existsSync(candidate)) continue;
    try {
      for (const line of readFileSync(candidate, 'utf8').split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const idx = trimmed.indexOf('=');
        if (idx <= 0) continue;
        const key = trimmed.slice(0, idx).trim();
        let val = trimmed.slice(idx + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1);
        }
        if (DATA_API_ENV_KEYS.has(key) && val && !process.env[key]) {
          process.env[key] = val;
        }
      }
    } catch {
      // Ignore unreadable env file
    }
  }

  if (!process.env.ATAX_SUPABASE_URL && process.env.SUPABASE_URL) {
    process.env.ATAX_SUPABASE_URL = process.env.SUPABASE_URL;
  }
  if (!process.env.ATAX_SUPABASE_SECRET_KEY) {
    process.env.ATAX_SUPABASE_SECRET_KEY =
      process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
  }
}

hydrateEnvFromDotEnv();

if (!process.env.MCP_SHARED_TOKEN_SHA256) {
  const devToken =
    process.env.ATAX_MCP_SHARED_TOKEN ||
    'atax_5426bb43a95f34297740e50804035fc67db24be2be32098d';
  process.env.MCP_SHARED_TOKEN_SHA256 = createHash('sha256').update(devToken).digest('hex');
  process.env.MCP_SHARED_SUBJECT = process.env.MCP_SHARED_SUBJECT || 'atax-mcp-operator';
  process.env.MCP_SHARED_SCOPES = process.env.MCP_SHARED_SCOPES || 'atax:read atax:write atax:verify atax:cloudflare:read';
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);
app.use(express.json({ limit: '512kb' }));
app.use('/api', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});

function toWebRequest(
  req: express.Request,
  opts: { pathOverride?: string; forceJsonBody?: boolean } = {}
): Request {
  const forwardedProto = req.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  const protocol =
    forwardedProto === 'https' || forwardedProto === 'http'
      ? forwardedProto
      : req.protocol === 'https'
        ? 'https'
        : 'http';
  const host =
    req.get('x-forwarded-host')?.split(',')[0]?.trim() ||
    req.get('host') ||
    'localhost:3000';
  const path = opts.pathOverride ?? (req.originalUrl || req.url);
  const url = `${protocol}://${host}${path}`;
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    const lower = key.toLowerCase();
    if (lower === 'content-length' || lower === 'transfer-encoding') continue;
    if (Array.isArray(value)) headers.set(key, value.join(', '));
    else if (typeof value === 'string') headers.set(key, value);
  }
  const method = req.method.toUpperCase();
  let body: string | undefined
  if (method !== 'GET' && method !== 'HEAD') {
    if (opts.forceJsonBody) {
      body = JSON.stringify(req.body ?? {});
    } else if (
      req.body !== undefined &&
      (typeof req.body === 'string' || (typeof req.body === 'object' && req.body !== null && Object.keys(req.body).length > 0))
    ) {
      body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
    }
  }
  return new Request(url, { method, headers, body });
}

async function handleSettings(req: express.Request, res: express.Response) {
  const request = toWebRequest(req);
  const controller = createSettingsControlPlane(process.env);
  try {
    const result = await dispatchSettingsRequest(request, controller);
    if (!result) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.status(result.status);
    result.headers?.forEach((v, k) => res.setHeader(k, v));
    res.json(result.body);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Settings request failed.' });
  }
}

app.use('/api/settings', (req, res) => {
  void handleSettings(req, res);
});

const nodeBrowserRuntime = createBrowserAndAccountsRuntime(process.env as Record<string, string | undefined>);
async function handleBrowserAndAccounts(req: express.Request, res: express.Response) {
  const request = toWebRequest(req);
  const controller = createSettingsControlPlane(process.env);
  try {
    const result = await dispatchBrowserAndAccountsRequest(request, {
      ...nodeBrowserRuntime,
      authenticate: async (r: Request) => {
        const ok = await controller.authenticated(r);
        return ok ? { authenticated: true, ownerSubject: 'atax-operator' } : { authenticated: false };
      },
    });
    if (!result) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.status(result.status);
    if (result.headers) {
      for (const [k, v] of Object.entries(result.headers)) res.setHeader(k, String(v));
    }
    res.json(result.body);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Browser/Accounts request failed.' });
  }
}

app.use('/api/browser', (req, res) => {
  void handleBrowserAndAccounts(req, res);
});

app.use('/api/accounts', (req, res) => {
  void handleBrowserAndAccounts(req, res);
});

const nodeHydraRuntime = createHydraRouteRuntime(process.env as Record<string, string | undefined>);
async function handleHydra(req: express.Request, res: express.Response) {
  const request = toWebRequest(req);
  const controller = createSettingsControlPlane(process.env);
  try {
    const result = await dispatchHydraRequest(request, {
      ...nodeHydraRuntime,
      authenticate: async (r: Request) => {
        const ok = await controller.authenticated(r);
        return ok ? { authenticated: true, ownerSubject: 'atax-operator' } : { authenticated: false };
      },
    });
    if (!result) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.status(result.status);
    if (result.headers) {
      for (const [k, v] of Object.entries(result.headers)) res.setHeader(k, String(v));
    }
    res.json(result.body);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Hydra request failed.' });
  }
}

app.use('/api/hydra', (req, res) => {
  void handleHydra(req, res);
});

let fernaRuntime: FernaRouteRuntime | null = null;
function getFernaRuntime(): FernaRouteRuntime {
  if (!fernaRuntime) fernaRuntime = createFernaRouteRuntime(process.env);
  return fernaRuntime;
}

let terraRuntime: TerraRouteRuntime | null = null;
function getTerraRuntime(): TerraRouteRuntime {
  if (!terraRuntime) terraRuntime = createTerraRouteRuntime(process.env);
  return terraRuntime;
}

async function handleFerna(req: express.Request, res: express.Response) {
  try {
    const protocol = req.protocol || 'http';
    const host = req.get('host') || 'localhost';
    const fullUrl = `${protocol}://${host}${req.originalUrl}`;
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (Array.isArray(v)) headers.set(k, v.join(', '));
      else if (typeof v === 'string') headers.set(k, v);
    }
    const method = req.method.toUpperCase();
    const hasBody = method !== 'GET' && method !== 'HEAD';
    const webReq = new Request(fullUrl, {
      method,
      headers,
      body: hasBody ? JSON.stringify(req.body ?? {}) : undefined,
    });
    const controller = createSettingsControlPlane(process.env);
    const result = await dispatchFernaRequest(webReq, {
      ...getFernaRuntime(),
      authenticate: async (r: Request) => {
        const ok = await controller.authenticated(r);
        return ok ? { authenticated: true, ownerSubject: 'atax-operator' } : { authenticated: false };
      },
    });
    if (!result) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.status(result.status);
    if (result.headers) {
      for (const [k, v] of Object.entries(result.headers)) res.setHeader(k, String(v));
    }
    res.json(result.body);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Ferna request failed.' });
  }
}

async function handleTerra(req: express.Request, res: express.Response) {
  try {
    const protocol = req.protocol || 'http';
    const host = req.get('host') || 'localhost';
    const fullUrl = `${protocol}://${host}${req.originalUrl}`;
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (Array.isArray(v)) headers.set(k, v.join(', '));
      else if (typeof v === 'string') headers.set(k, v);
    }
    const method = req.method.toUpperCase();
    const hasBody = method !== 'GET' && method !== 'HEAD';
    const webReq = new Request(fullUrl, {
      method,
      headers,
      body: hasBody ? JSON.stringify(req.body ?? {}) : undefined,
    });
    const controller = createSettingsControlPlane(process.env);
    const result = await dispatchTerraRequest(webReq, {
      ...getTerraRuntime(),
      authenticate: async (r: Request) => {
        const ok = await controller.authenticated(r);
        return ok ? { authenticated: true, ownerSubject: 'atax-operator' } : { authenticated: false };
      },
    });
    if (!result) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.status(result.status);
    if (result.headers) {
      for (const [k, v] of Object.entries(result.headers)) res.setHeader(k, String(v));
    }
    res.json(result.body);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Terra request failed.' });
  }
}

app.use('/api/ferna', (req, res) => {
  void handleFerna(req, res);
});

app.use('/api/terra', (req, res) => {
  void handleTerra(req, res);
});

app.post('/api/data-types/vectorize', (req, res) => {
  try {
    const vector = primitiveFieldsToVector(req.body?.fields);
    res.json({ axes: ['number', 'boolean', 'string'], vector });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid primitive fields.' });
  }
});

app.post('/api/data-types/distance', (req, res) => {
  try {
    const result = comparePrimitiveTypeVectors(req.body?.left, req.body?.right);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid primitive vectors.' });
  }
});

app.post('/api/data-types/compare', (req, res) => {
  try {
    const result = comparePrimitiveTypeFields(req.body?.leftFields, req.body?.rightFields);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid primitive field sets.' });
  }
});

app.use('/api/domain-space', (req, res) => {
  void (async () => {
    try {
      const request = toWebRequest(req, { forceJsonBody: req.method !== 'GET' && req.method !== 'HEAD' });
      const result = await dispatchDomainSpaceRequest(
        request,
        process.env as Record<string, string | undefined>,
      );
      if (!result) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      res.status(result.status).json(result.body);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Domain space request failed.',
      });
    }
  })();
});

app.post('/api/substrate/worksockets/domain-tags', async (req, res) => {
  const conn = inspectSupabaseConnection(process.env);
  if (!conn.configured) {
    res.status(503).json({ error: conn.error || 'Supabase backend is not connected.' });
    return;
  }
  try {
    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const socketType = String(body.socketType || '').trim().toLowerCase();
    const socketId = String(body.socketId || '').trim();
    const domainTags = Array.isArray(body.domainTags) ? body.domainTags.map(String) : [];
    const parentSocketType = typeof body.parentSocketType === 'string' ? body.parentSocketType : null;
    const parentSocketId = typeof body.parentSocketId === 'string' ? body.parentSocketId : null;
    if ((socketType !== 'vision' && socketType !== 'goal' && socketType !== 'task') || !socketId) {
      res.status(400).json({ error: 'Valid socketType (vision, goal, task) and socketId are required.' });
      return;
    }
    const updated = await substrateService.updateWorkSocketDomainTags(
      socketType,
      socketId,
      domainTags,
      parentSocketType,
      parentSocketId,
    );
    res.json(updated);
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Unable to update WorkSocket domain tags.',
    });
  }
});

app.get('/oauth/consent', (_req, res) => {
  void (async () => {
    const response = await renderConsentPage(process.env);
    res.status(response.status);
    response.headers.forEach((v, k) => res.setHeader(k, v));
    res.send(await response.text());
  })();
});

app.all('/api/oauth/consent', (req, res) => {
  void (async () => {
    try {
      const request = toWebRequest(req, { forceJsonBody: req.method !== 'GET' && req.method !== 'HEAD' });
      const result = await handleConsentApi(request, process.env);
      res.status(result.status).json(result.body);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'OAuth consent failed.' });
    }
  })();
});

const substrateService = createSubstrateService(process.env);
const skillService = createSkillService(process.env);
async function handleSubstrate(
  res: express.Response,
  load: () => Promise<unknown>,
  fallbackMessage: string
) {
  const conn = inspectSupabaseConnection(process.env);
  if (!conn.configured) {
    res.status(503).json({ error: conn.error || 'Supabase backend is not connected.' });
    return;
  }
  try {
    res.json(await load());
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : fallbackMessage });
  }
}

app.get('/api/substrate/systems', (_req, res) => {
  void handleSubstrate(res, () => substrateService.getSystemsGraph(), 'Unable to query systems from Supabase.');
});

app.get('/api/substrate/brains-goals', (_req, res) => {
  void handleSubstrate(
    res,
    () => substrateService.getVisionsGoalsGraph(),
    'Unable to query visions and goals from Supabase.'
  );
});

app.get('/api/substrate/brains', (req, res) => {
  void handleSubstrate(
    res,
    async () => {
      const ledger = await openControlPlaneLedger(process.env as Record<string, string | undefined>);
      const status = typeof req.query.status === 'string' && req.query.status.trim() ? req.query.status.trim() : null;
      const rawLimit = Number(req.query.limit);
      const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 500) : 100;
      return ledger.rpc('vision_ledger_list', { status_in: status, limit_in: limit });
    },
    'Unable to list visions from Supabase.'
  );
});

app.delete('/api/substrate/brains/:id', async (req, res) => {
  const conn = inspectSupabaseConnection(process.env);
  if (!conn.configured) {
    res.status(503).json({ error: conn.error || 'Supabase backend is not connected.' });
    return;
  }
  try {
    const rawId = decodeURIComponent(req.params.id || '').trim();
    if (!rawId) {
      res.status(400).json({ error: 'Vision ID or key is required.' });
      return;
    }
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawId);
    const body = req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {};
    const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : 'dashboard_delete';
    const ledger = await openControlPlaneLedger(process.env as Record<string, string | undefined>);
    const result = await ledger.rpc('vision_ledger_delete', {
      vision_id_in: isUuid ? rawId : null,
      vision_key_in: isUuid ? null : rawId,
      actor_id_in: 'dashboard-operator',
      reason_in: reason,
      confirm_in: true,
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to delete vision.' });
  }
});

app.delete('/api/substrate/brains', async (req, res) => {
  const conn = inspectSupabaseConnection(process.env);
  if (!conn.configured) {
    res.status(503).json({ error: conn.error || 'Supabase backend is not connected.' });
    return;
  }
  const body = req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {};
  if (body.confirm !== true || typeof body.reason !== 'string' || !body.reason.trim()) {
    res.status(400).json({ error: 'Explicit confirm: true and non-empty reason are required to clear all visions.' });
    return;
  }
  try {
    const ledger = await openControlPlaneLedger(process.env as Record<string, string | undefined>);
    const result = await ledger.rpc('vision_ledger_clear_all', {
      actor_id_in: 'dashboard-operator',
      reason_in: body.reason.trim(),
      confirm_in: true,
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to clear visions.' });
  }
});

app.get('/api/substrate/worksockets', (_req, res) => {
  void handleSubstrate(
    res,
    () => substrateService.getWorkSockets(),
    'Unable to query WorkSockets from Supabase.'
  );
});

app.get('/api/substrate/worksockets/:taskId/suitability', (req, res) => {
  const taskId = String(req.params.taskId || '').trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(taskId)) {
    res.status(400).json({ error: 'Valid task UUID is required.' });
    return;
  }
  void handleSubstrate(
    res,
    () => substrateService.getWorkSocketSuitability(taskId),
    'Unable to evaluate WorkSocket suitability.'
  );
});

app.get('/api/substrate/intelligence-models', (_req, res) => {
  void handleSubstrate(
    res,
    () => substrateService.getIntelligenceRouterModels(),
    'Unable to query intelligence models from Supabase.'
  );
});

app.get('/api/atax-deployments', (_req, res) => {
  void handleSubstrate(
    res,
    () => substrateService.getAtaxDeployments(),
    'Unable to query ATAX deployments from Supabase.'
  );
});

app.get('/api/atax-deployments/active', (_req, res) => {
  void handleSubstrate(
    res,
    () => substrateService.getActiveAtaxDeployments(),
    'Unable to query active ATAX deployments from Supabase.'
  );
});

app.get('/api/substrate/workers', (_req, res) => {
  void handleSubstrate(
    res,
    () => substrateService.getActiveWorkers(),
    'Unable to query ATAX deployments from Supabase.'
  );
});

app.get('/api/substrate/local-compute-environments', (_req, res) => {
  void handleSubstrate(
    res,
    () => substrateService.getLocalComputeEnvironments(),
    'Unable to query local compute environments from Supabase.'
  );
});

app.get('/api/substrate/remote-compute-environments', (_req, res) => {
  void handleSubstrate(
    res,
    () => substrateService.getLocalComputeEnvironments(),
    'Unable to query ATAX Remote machines from Supabase.'
  );
});

app.use('/api/agora/approvals', async (req, res) => {
  const conn = inspectSupabaseConnection(process.env);
  if (!conn.configured) {
    res.status(503).json({
      ok: false,
      configured: false,
      pendingCount: 0,
      approvals: [],
      error: 'Supabase ledger is not configured for Agora approvals.',
    });
    return;
  }
  const request = toWebRequest(req);
  const controller = createSettingsControlPlane(process.env);
  try {
    const result = await dispatchAgoraApprovalRequest(request, {
      env: process.env as Record<string, string | undefined>,
      authenticate: async (r: Request) => {
        const ok = await controller.authenticated(r);
        return ok ? { authenticated: true, ownerSubject: 'atax-operator' } : { authenticated: false };
      },
    });
    if (!result) {
      res.status(404).json({ ok: false, error: 'Agora approvals route not found.' });
      return;
    }
    res.status(result.status).json(result.body);
  } catch (err) {
    res.status(502).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to reach Agora approvals.',
    });
  }
});

const requireOperatorMutation = async (
  req: express.Request,
  res: express.Response,
): Promise<boolean> => {
  const request = toWebRequest(req);
  if (!isSameOriginRequest(request)) {
    res.status(403).json({ ok: false, error: 'Cross-origin mutation rejected.' });
    return false;
  }
  const controller = createSettingsControlPlane(process.env);
  const ok = await controller.authenticated(request);
  if (!ok) {
    res.status(401).json({ ok: false, error: 'Operator authentication required.' });
    return false;
  }
  return true;
};

app.get('/api/substrate/remote-chat-groups', async (req, res) => {
  const conn = inspectSupabaseConnection(process.env);
  if (!conn.configured) {
    res.status(503).json({
      ok: false,
      configured: false,
      groups: [],
      error: 'Supabase ledger is not configured for Agora chat groups.',
    });
    return;
  }
  try {
    const store = createRemoteControlStore(process.env as Record<string, string | undefined>, fetch);
    const limit = Math.min(200, Math.max(1, Number(req.query.limit || 100)));
    const rawMemberWorkerId =
      typeof req.query.workerId === 'string' && req.query.workerId.trim()
        ? req.query.workerId
        : typeof req.query.memberWorkerId === 'string'
          ? req.query.memberWorkerId
          : '';
    const memberWorkerId = rawMemberWorkerId.trim() || null;
    const groups = await store.listChatGroups({ memberWorkerId, limit });
    res.json({ ok: true, configured: true, groups });
  } catch (err) {
    const status = (err as { status?: number })?.status || 502;
    res.status(status).json({
      ok: false,
      groups: [],
      error: err instanceof Error ? err.message : 'Unable to list chat groups.',
    });
  }
});

app.post('/api/substrate/remote-chat-groups', async (req, res) => {
  if (!(await requireOperatorMutation(req, res))) return;
  const conn = inspectSupabaseConnection(process.env);
  if (!conn.configured) {
    res.status(503).json({ ok: false, configured: false, error: 'Supabase ledger is not configured.' });
    return;
  }
  try {
    const store = createRemoteControlStore(process.env as Record<string, string | undefined>, fetch);
    const body = (req.body || {}) as Record<string, unknown>;
    const group = await store.createChatGroup({
      name: body.name,
      description: body.description,
      topic: body.topic,
      memberWorkerIds: Array.isArray(body.memberWorkerIds) ? body.memberWorkerIds : [],
      createdBy: 'owner',
      metadata: typeof body.metadata === 'object' && body.metadata !== null ? body.metadata : {},
    });
    res.status(201).json({ ok: true, group });
  } catch (err) {
    const status = (err as { status?: number })?.status || 400;
    res.status(status).json({ ok: false, error: err instanceof Error ? err.message : 'Unable to create chat group.' });
  }
});

app.patch('/api/substrate/remote-chat-groups/:groupId', async (req, res) => {
  if (!(await requireOperatorMutation(req, res))) return;
  const conn = inspectSupabaseConnection(process.env);
  if (!conn.configured) {
    res.status(503).json({ ok: false, configured: false, error: 'Supabase ledger is not configured.' });
    return;
  }
  try {
    const store = createRemoteControlStore(process.env as Record<string, string | undefined>, fetch);
    const body = (req.body || {}) as Record<string, unknown>;
    const group = await store.updateChatGroup(String(req.params.groupId || ''), body);
    res.json({ ok: true, group });
  } catch (err) {
    const status = (err as { status?: number })?.status || 400;
    res.status(status).json({ ok: false, error: err instanceof Error ? err.message : 'Unable to update chat group.' });
  }
});

app.delete('/api/substrate/remote-chat-groups/:groupId', async (req, res) => {
  if (!(await requireOperatorMutation(req, res))) return;
  const conn = inspectSupabaseConnection(process.env);
  if (!conn.configured) {
    res.status(503).json({ ok: false, configured: false, error: 'Supabase ledger is not configured.' });
    return;
  }
  try {
    const store = createRemoteControlStore(process.env as Record<string, string | undefined>, fetch);
    const result = await store.deleteChatGroup(String(req.params.groupId || ''));
    res.json(result);
  } catch (err) {
    const status = (err as { status?: number })?.status || 400;
    res.status(status).json({ ok: false, error: err instanceof Error ? err.message : 'Unable to delete chat group.' });
  }
});

app.get('/api/substrate/remote-worker-messages/mentions', async (_req, res) => {
  const conn = inspectSupabaseConnection(process.env);
  if (!conn.configured) {
    res.status(503).json({
      ok: false,
      configured: false,
      models: [],
      entities: [],
      error: 'Supabase ledger is not configured for Agora mentions.',
    });
    return;
  }
  try {
    const [modelsPayload, workers] = await Promise.all([
      substrateService.getIntelligenceRouterModels().catch(() => ({ models: [] })),
      substrateService.getLocalComputeEnvironments().catch(() => ({ workers: [] })),
    ]);
    const workerList = Array.isArray((workers as { workers?: unknown[] })?.workers)
      ? (workers as { workers: Array<Record<string, unknown>> }).workers
      : [];
    const modelsList = Array.isArray(modelsPayload)
      ? modelsPayload
      : Array.isArray((modelsPayload as { models?: unknown[] })?.models)
        ? (modelsPayload as { models: unknown[] }).models
        : [];
    res.json({
      ok: true,
      configured: true,
      models: modelsList,
      entities: workerList.map((w) => ({
        id: String(w.worker_id || w.hostname || ''),
        label: String(w.display_name || w.hostname || w.worker_id || ''),
        kind: 'worker',
      })),
    });
  } catch (err) {
    res.status(502).json({ ok: false, models: [], entities: [], error: err instanceof Error ? err.message : 'Unable to load mentions.' });
  }
});

app.get('/api/substrate/remote-worker-messages', async (req, res) => {
  const conn = inspectSupabaseConnection(process.env);
  if (!conn.configured) {
    res.status(503).json({
      ok: false,
      configured: false,
      messages: [],
      error: 'Supabase ledger is not configured for Agora messages.',
    });
    return;
  }
  const channelId = String(req.query.groupId || req.query.workerId || '').trim();
  if (!channelId) {
    res.status(400).json({ ok: false, messages: [], error: 'groupId or workerId query parameter is required.' });
    return;
  }
  try {
    const store = createRemoteControlStore(process.env as Record<string, string | undefined>, fetch);
    const limit = Math.min(200, Math.max(1, Number(req.query.limit || 100)));
    const since = typeof req.query.since === 'string' ? req.query.since : null;
    const messages = await store.listMessages(channelId, { limit, since });
    res.json({ ok: true, configured: true, messages });
  } catch (err) {
    const status = (err as { status?: number })?.status || 502;
    res.status(status).json({ ok: false, messages: [], error: err instanceof Error ? err.message : 'Unable to load messages.' });
  }
});

app.post('/api/substrate/remote-worker-messages', async (req, res) => {
  if (!(await requireOperatorMutation(req, res))) return;
  const conn = inspectSupabaseConnection(process.env);
  if (!conn.configured) {
    res.status(503).json({ ok: false, configured: false, error: 'Supabase ledger is not configured.' });
    return;
  }
  const body = (req.body || {}) as Record<string, unknown>;
  const channelId = String(body.groupId || body.workerId || '').trim();
  if (!channelId) {
    res.status(400).json({ ok: false, error: 'groupId or workerId is required.' });
    return;
  }
  try {
    const store = createRemoteControlStore(process.env as Record<string, string | undefined>, fetch);
    const message = await store.postMessage(channelId, {
      senderType: 'owner',
      senderLabel: String(body.senderLabel || 'Owner').slice(0, 120),
      body: String(body.body || ''),
      contentFormat: typeof body.contentFormat === 'string' ? body.contentFormat : undefined,
      metadata: typeof body.metadata === 'object' && body.metadata !== null ? body.metadata : {},
    });
    res.status(201).json({ ok: true, message });
  } catch (err) {
    const status = (err as { status?: number })?.status || 400;
    res.status(status).json({ ok: false, error: err instanceof Error ? err.message : 'Unable to post message.' });
  }
});

app.post('/api/substrate/remote-worker-messages/poll-vote', async (req, res) => {
  if (!(await requireOperatorMutation(req, res))) return;
  const conn = inspectSupabaseConnection(process.env);
  if (!conn.configured) {
    res.status(503).json({ ok: false, configured: false, error: 'Supabase ledger is not configured.' });
    return;
  }
  try {
    const store = createRemoteControlStore(process.env as Record<string, string | undefined>, fetch);
    const body = (req.body || {}) as Record<string, unknown>;
    const channelId = String(body.groupId || body.workerId || '').trim();
    const messageId = String(body.messageId || '').trim();
    const result = await store.voteOnMessagePoll(channelId, messageId, body);
    res.json({ ok: true, result });
  } catch (err) {
    const status = (err as { status?: number })?.status || 400;
    res.status(status).json({ ok: false, error: err instanceof Error ? err.message : 'Unable to submit vote.' });
  }
});

app.post('/api/substrate/remote-worker-messages/questionnaire-submit', async (req, res) => {
  if (!(await requireOperatorMutation(req, res))) return;
  const conn = inspectSupabaseConnection(process.env);
  if (!conn.configured) {
    res.status(503).json({ ok: false, configured: false, error: 'Supabase ledger is not configured.' });
    return;
  }
  try {
    const store = createRemoteControlStore(process.env as Record<string, string | undefined>, fetch);
    const body = (req.body || {}) as Record<string, unknown>;
    const channelId = String(body.groupId || body.workerId || '').trim();
    const messageId = String(body.messageId || '').trim();
    const result = await store.submitMessageQuestionnaire(channelId, messageId, body);
    res.json({ ok: true, result });
  } catch (err) {
    const status = (err as { status?: number })?.status || 400;
    res.status(status).json({ ok: false, error: err instanceof Error ? err.message : 'Unable to submit questionnaire.' });
  }
});

app.get('/api/substrate/agents', (_req, res) => {
  void handleSubstrate(
    res,
    () => substrateService.getActiveAgents(),
    'Unable to query active agents from Supabase.'
  );
});

app.get('/api/substrate/events', (req, res) => {
  const ac = new AbortController();
  req.on('close', () => ac.abort());
  const webRequest = new Request('http://localhost/api/substrate/events', {
    method: 'GET',
    signal: ac.signal,
  });
  const response = createSubstrateEventsResponse(
    webRequest,
    process.env as Record<string, string | undefined>
  );
  res.status(response.status);
  response.headers.forEach((v, k) => res.setHeader(k, v));
  if (!response.body) {
    res.end();
    return;
  }
  const reader = response.body.getReader();
  void (async () => {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) res.write(Buffer.from(value));
      }
    } catch {
      // client closed or stream aborted
    } finally {
      res.end();
    }
  })();
});

app.post('/api/substrate/agents/spawn', async (req, res) => {
  const conn = inspectSupabaseConnection(process.env);
  if (!conn.configured) {
    res.status(503).json({ error: conn.error || 'Supabase backend is not connected.' });
    return;
  }
  try {
    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const result = await spawnAndRoamAgents(process.env as Record<string, unknown>, {
      maxAgents: Number(body.maxAgents ?? 3),
      maxCyclesPerAgent: Number(body.maxCyclesPerAgent ?? 5),
    });
    res.json(result);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to spawn agents.' });
  }
});

app.post('/api/substrate/intelligence-models/score', async (req, res) => {
  const conn = inspectSupabaseConnection(process.env);
  if (!conn.configured) {
    res.status(503).json({ error: conn.error || 'Supabase backend is not connected.' });
    return;
  }
  try {
    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const modelId = String(body.modelId || '').trim();
    const intelligenceScore = Number(body.intelligenceScore);
    const enabled = typeof body.enabled === 'boolean' ? body.enabled : undefined;
    if (!modelId || !Number.isFinite(intelligenceScore) || intelligenceScore < 0 || intelligenceScore > 100) {
      res.status(400).json({ error: 'Valid modelId and intelligenceScore (0-100) are required.' });
      return;
    }
    const updated = await substrateService.updateModelIntelligenceScore(modelId, intelligenceScore, enabled);
    res.json({ model: updated });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update intelligence score.' });
  }
});

app.post('/api/substrate/intelligence-models/profile', async (req, res) => {
  const conn = inspectSupabaseConnection(process.env);
  if (!conn.configured) {
    res.status(503).json({ error: conn.error || 'Supabase backend is not connected.' });
    return;
  }
  try {
    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const modelIds = Array.isArray(body.modelIds) ? body.modelIds.map(String).filter(Boolean) : [];
    const dimensions = body.dimensions && typeof body.dimensions === 'object' && !Array.isArray(body.dimensions)
      ? (body.dimensions as Record<string, number>)
      : {};
    const domainTags = Array.isArray(body.domainTags) ? body.domainTags.map(String) : [];
    const enabled = typeof body.enabled === 'boolean' ? body.enabled : undefined;
    if (!modelIds.length) {
      res.status(400).json({ error: 'At least one model variant is required.' });
      return;
    }
    const updated = await substrateService.updateModelIntelligenceProfile(modelIds, dimensions, domainTags, enabled);
    res.json(updated);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update intelligence profile.' });
  }
});

app.post('/api/substrate/intelligence-models/batch-score', async (req, res) => {
  const conn = inspectSupabaseConnection(process.env);
  if (!conn.configured) {
    res.status(503).json({ error: conn.error || 'Supabase backend is not connected.' });
    return;
  }
  try {
    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const entries = Array.isArray(body.entries) ? body.entries : [];
    if (!entries.length) {
      res.status(400).json({ error: 'entries array is required.' });
      return;
    }
    const result = await substrateService.batchUpdateModelIntelligenceProfiles(entries as any);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to batch score intelligence models.' });
  }
});

app.post('/api/substrate/intelligence-models/refresh', async (_req, res) => {
  const conn = inspectSupabaseConnection(process.env);
  if (!conn.configured) {
    res.status(503).json({ error: conn.error || 'Supabase backend is not connected.' });
    return;
  }
  try {
    const hydratedEnv = await loadMcpRuntimeConfig(process.env as Record<string, string | undefined>).catch(() => process.env) as Record<string, string | undefined>;
    const mergedEnv = { ...(process.env as Record<string, string | undefined>), ...hydratedEnv };
    res.json(await createSubstrateService(mergedEnv).refreshInferenceModelCatalog());
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to refresh inference model catalog.';
    const status = message.includes('required for live inference') || message.includes('not authorized') ? 403 : 502;
    res.status(status).json({ error: message });
  }
});

async function withNodeOrchestrator(res: express.Response, fn: (orch: ReturnType<typeof createNodeOrchestrator>) => Promise<unknown>) {
  const conn = inspectSupabaseConnection(process.env);
  if (!conn.configured) {
    res.status(503).json({ error: conn.error || 'Supabase backend unavailable.' });
    return;
  }
  try {
    const db = await openControlPlaneLedger(process.env as Record<string, string | undefined>);
    const orch = createNodeOrchestrator({ db });
    res.json(await fn(orch));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Node orchestrator operation failed.' });
  }
}

app.post('/api/nodes', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  void withNodeOrchestrator(res, (orch) => orch.upsertNode(body, 'dashboard-operator'));
});

app.get('/api/nodes/graph', (req, res) => {
  const rootId = typeof req.query.rootId === 'string' && req.query.rootId.trim() ? req.query.rootId.trim() : null;
  const level = typeof req.query.level === 'string' && req.query.level.trim() ? req.query.level.trim() : null;
  const includeSockets = req.query.includeSockets !== 'false';
  void withNodeOrchestrator(res, (orch) => orch.queryGraph({ rootId, level, includeSockets }));
});

app.post('/api/nodes/claim', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  void withNodeOrchestrator(res, (orch) => orch.claimSocket(body, 'dashboard-operator'));
});

app.post('/api/nodes/commit', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  void withNodeOrchestrator(res, (orch) => orch.commitSocket(body, 'dashboard-operator'));
});

app.post('/api/admin/sweep', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  void withNodeOrchestrator(res, async (orch) => {
    const [sweep, agentRoam] = await Promise.all([
      orch.adminSweep(body),
      spawnAndRoamAgents(process.env as Record<string, unknown>, {
        maxAgents: Number(body.maxAgents ?? 3),
        maxCyclesPerAgent: Number(body.maxCyclesPerAgent ?? 5),
      }).catch((err) => ({ spawned: 0, error: err instanceof Error ? err.message : 'Agent roam failed' })),
    ]);
    return { ...sweep, agentRoam };
  });
});

app.get('/api/skills', async (req, res) => {
  try {
    res.json(await skillService.search(typeof req.query.q === 'string' ? req.query.q : ''));
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to search skills.' });
  }
});

app.get('/api/skills/:slug', async (req, res) => {
  try {
    res.json(await skillService.get(req.params.slug));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to fetch skill.' });
  }
});

app.get('/api/skills/:slug/executable', async (req, res) => {
  try {
    res.json(await skillService.executable(req.params.slug));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to fetch executable skill spec.' });
  }
});

app.post('/api/skills/register', async (req, res) => {
  const request = new Request('http://localhost/api/skills/register', {
    method: 'POST',
    headers: { authorization: req.get('authorization') || '' },
  });
  if (!skillService.operatorAuthorized(request)) {
    res.status(401).json({ error: 'Operator authorization required.' });
    return;
  }
  try {
    res.status(201).json(await skillService.register(req.body));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to register skill.' });
  }
});

app.post('/api/skills/import/github', async (req, res) => {
  const request = new Request('http://localhost/api/skills/import/github', {
    method: 'POST',
    headers: { authorization: req.get('authorization') || '' },
  });
  if (!skillService.operatorAuthorized(request)) {
    res.status(401).json({ error: 'Operator authorization required.' });
    return;
  }
  try {
    res.status(201).json(await skillService.importGithub(req.body));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to import GitHub skill.' });
  }
});

app.get('/api/substrate/skills', (_req, res) => {
  void handleSubstrate(
    res,
    () => substrateService.getSkillsCatalog(),
    'Unable to query skills catalog from Supabase.'
  );
});

app.get('/api/substrate/capabilities', async (_req, res) => {
  const typedEnv = process.env as Record<string, string | undefined>;
  await hydrateBrainStateFromSupabase(typedEnv);
  const conn = inspectSupabaseConnection(process.env);
  if (!conn.configured) {
    res.status(503).json({ error: conn.error || 'Supabase backend is not connected.' });
    return;
  }
  try {
    const base = await substrateService.getCapabilitiesCatalog();
    res.json({
      capabilities: mergeCapabilitiesWithStore(base.capabilities || []),
      fetchedAt: base.fetchedAt || new Date().toISOString(),
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Unable to query capabilities catalog from Supabase.',
    });
  }
});

app.post('/api/substrate/capabilities', async (req, res) => {
  try {
    const typedEnv = process.env as Record<string, string | undefined>;
    await hydrateBrainStateFromSupabase(typedEnv);
    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    if (!body.name || typeof body.name !== 'string' || !body.name.trim()) {
      res.status(400).json({ error: 'Capability name is required.' });
      return;
    }
    const canonical = await persistCapabilityToSupabase(typedEnv, 'create', '', body);
    const created = createCapabilityInStore({
      ...body,
      ...(typeof canonical?.id === 'string' ? { id: canonical.id } : {}),
      ...(typeof canonical?.slug === 'string' ? { slug: canonical.slug } : {}),
    });
    await persistBrainStateToSupabase(typedEnv);
    res.status(201).json({ capability: created });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create capability.' });
  }
});

app.put('/api/substrate/capabilities/:id', async (req, res) => {
  try {
    const typedEnv = process.env as Record<string, string | undefined>;
    await hydrateBrainStateFromSupabase(typedEnv);
    const id = decodeURIComponent(req.params.id);
    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    await persistCapabilityToSupabase(typedEnv, 'update', id, body);
    const updated = updateCapabilityInStore(id, body);
    await persistBrainStateToSupabase(typedEnv);
    res.json({ capability: updated });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update capability.' });
  }
});

app.delete('/api/substrate/capabilities/:id', async (req, res) => {
  try {
    const typedEnv = process.env as Record<string, string | undefined>;
    await hydrateBrainStateFromSupabase(typedEnv);
    const id = decodeURIComponent(req.params.id);
    await persistCapabilityToSupabase(typedEnv, 'delete', id);
    const result = deleteCapabilityFromStore(id);
    await persistBrainStateToSupabase(typedEnv);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to delete capability.' });
  }
});

app.get('/api/substrate/workflows', async (_req, res) => {
  const typedEnv = process.env as Record<string, string | undefined>;
  await hydrateBrainStateFromSupabase(typedEnv);
  await hydrateWorkflowRecordsFromSupabase(typedEnv);
  const workflows = listWorkflows();
  res.json({ workflows, count: workflows.length });
});

app.post('/api/substrate/workflows', async (req, res) => {
  try {
    const typedEnv = process.env as Record<string, string | undefined>;
    await hydrateBrainStateFromSupabase(typedEnv);
    await hydrateWorkflowRecordsFromSupabase(typedEnv);
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const workflow = createWorkflow(body);
    await persistWorkflowRecordToSupabase(typedEnv, workflow.id);
    await persistBrainStateToSupabase(typedEnv);
    res.status(201).json({ workflow });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create workflow.' });
  }
});

app.get('/api/substrate/workflows/temporary', async (_req, res) => {
  const workflows = defaultWorkflowPersistenceStore
    .listAllActiveForOwner(null)
    .filter((wf: { kind?: string }) => wf.kind === 'temporary');
  res.json({ workflows, count: workflows.length, retentionHours: 24 });
});

app.get('/api/substrate/workflows/temporary/:id/runs/:runId/checkpoints/:nodeId/:phase', async (req, res) => {
  try {
    const workflowId = decodeURIComponent(req.params.id);
    const runId = decodeURIComponent(req.params.runId);
    const nodeId = decodeURIComponent(req.params.nodeId);
    const phase = decodeURIComponent(req.params.phase);
    const active = defaultWorkflowPersistenceStore.listAllActiveForOwner(null);
    const target = active.find((w: { id: string }) => w.id === workflowId);
    if (!target) {
      res.status(404).json({ error: 'Temporary workflow not found or expired.' });
      return;
    }
    const checkpoint = await defaultWorkflowPersistenceStore.getCheckpoint(null, {
      ownerId: target.ownerId,
      workflowId,
      runId,
      nodeId,
      phase,
    });
    if (!checkpoint) {
      res.status(404).json({ error: 'Checkpoint not found.' });
      return;
    }
    res.json({ checkpoint });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to fetch checkpoint.' });
  }
});

app.get('/api/substrate/workflows/:id', async (req, res) => {
  try {
    const typedEnv = process.env as Record<string, string | undefined>;
    await hydrateBrainStateFromSupabase(typedEnv);
    await hydrateWorkflowRecordsFromSupabase(typedEnv);
    const id = decodeURIComponent(req.params.id);
    res.json(getWorkflowGraph(id));
  } catch (err) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Workflow not found.' });
  }
});

app.put('/api/substrate/workflows/:id', async (req, res) => {
  try {
    const typedEnv = process.env as Record<string, string | undefined>;
    await hydrateBrainStateFromSupabase(typedEnv);
    await hydrateWorkflowRecordsFromSupabase(typedEnv);
    const id = decodeURIComponent(req.params.id);
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const workflow = updateWorkflow(id, body);
    await persistWorkflowRecordToSupabase(typedEnv, workflow.id);
    await persistBrainStateToSupabase(typedEnv);
    res.json({ workflow });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update workflow.' });
  }
});

app.delete('/api/substrate/workflows/:id', async (req, res) => {
  try {
    const typedEnv = process.env as Record<string, string | undefined>;
    await hydrateBrainStateFromSupabase(typedEnv);
    await hydrateWorkflowRecordsFromSupabase(typedEnv);
    const id = decodeURIComponent(req.params.id);
    const result = deleteWorkflow(id);
    await persistWorkflowRecordToSupabase(typedEnv, id, true);
    await persistBrainStateToSupabase(typedEnv);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to delete workflow.' });
  }
});

app.post('/api/substrate/workflows/:id/nodes', async (req, res) => {
  try {
    const typedEnv = process.env as Record<string, string | undefined>;
    await hydrateBrainStateFromSupabase(typedEnv);
    await hydrateWorkflowRecordsFromSupabase(typedEnv);
    const workflowId = decodeURIComponent(req.params.id);
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const nodeKind = body.nodeKind || body.kind || 'capability';
    if (nodeKind === 'capability') {
      const node = addWorkflowCapabilityNode({ ...body, workflowId });
      await persistWorkflowRecordToSupabase(typedEnv, workflowId);
      await persistBrainStateToSupabase(typedEnv);
      res.status(201).json({ nodeKind, node });
      return;
    }
    if (nodeKind === 'aspect') {
      const node = addWorkflowAspectNode({ ...body, workflowId });
      await persistWorkflowRecordToSupabase(typedEnv, workflowId);
      await persistBrainStateToSupabase(typedEnv);
      res.status(201).json({ nodeKind, node });
      return;
    }
    if (nodeKind === 'sub_workflow') {
      const node = addWorkflowSubWorkflowNode({ ...body, workflowId });
      await persistWorkflowRecordToSupabase(typedEnv, workflowId);
      await persistBrainStateToSupabase(typedEnv);
      res.status(201).json({ nodeKind, node });
      return;
    }
    res.status(400).json({ error: `Unsupported workflow nodeKind: ${nodeKind}` });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to add workflow node.' });
  }
});

app.delete('/api/substrate/workflows/:id/nodes/:nodeId', async (req, res) => {
  try {
    const typedEnv = process.env as Record<string, string | undefined>;
    await hydrateBrainStateFromSupabase(typedEnv);
    await hydrateWorkflowRecordsFromSupabase(typedEnv);
    const workflowId = decodeURIComponent(req.params.id);
    const nodeId = decodeURIComponent(req.params.nodeId);
    const graph = getWorkflowGraph(workflowId);
    if (graph.capabilityNodes.some((n: { id: string }) => n.id === nodeId)) {
      const result = deleteWorkflowCapabilityNode(nodeId);
      await persistWorkflowRecordToSupabase(typedEnv, workflowId);
      await persistBrainStateToSupabase(typedEnv);
      res.json(result);
      return;
    }
    if (graph.aspectNodes.some((n: { id: string }) => n.id === nodeId)) {
      const result = deleteWorkflowAspectNode(nodeId);
      await persistWorkflowRecordToSupabase(typedEnv, workflowId);
      await persistBrainStateToSupabase(typedEnv);
      res.json(result);
      return;
    }
    if (graph.subWorkflowNodes.some((n: { id: string }) => n.id === nodeId)) {
      const result = deleteWorkflowSubWorkflowNode(nodeId);
      await persistWorkflowRecordToSupabase(typedEnv, workflowId);
      await persistBrainStateToSupabase(typedEnv);
      res.json(result);
      return;
    }
    res.status(404).json({ error: `Workflow node not found: ${nodeId}` });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to delete workflow node.' });
  }
});

app.get('/api/substrate/visual-state', async (_req, res) => {
  await hydrateBrainStateFromSupabase(process.env as Record<string, string | undefined>);
  res.json(getBrainState());
});

app.post('/api/substrate/visual-state', async (req, res) => {
  try {
    const typedEnv = process.env as Record<string, string | undefined>;
    await hydrateBrainStateFromSupabase(typedEnv);
    const beforeState = getBrainState();
    const updated = setBrainState(req.body);
    await syncWorkflowRecordsDiffToSupabase(typedEnv, beforeState, updated);
    const persistResult = await persistBrainStateToSupabase(typedEnv);
    const conn = inspectSupabaseConnection(typedEnv);
    res.json({
      ...updated,
      _persistence: {
        supabaseConfigured: conn.configured,
        supabasePersisted: persistResult.persisted,
        ...(persistResult.error ? { warning: persistResult.error } : {}),
      },
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid Brain state update' });
  }
});

const localVisualOverlayDb = {
  __isLocalVisualOverlay: true,
  rpc: async () => ({}),
  skills: async () => [],
  skill: async () => ({}),
  request: async () => [],
};

const mcpHandler = createMcpHandler(undefined, async (bootstrapEnv: Record<string, string>) => {
  const conn = inspectSupabaseConnection(bootstrapEnv);
  if (conn.configured) {
    try {
      const remoteConfig = await loadMcpRuntimeConfig(bootstrapEnv);
      return {
        ...remoteConfig,
        ...(!remoteConfig.MCP_SHARED_TOKEN_SHA256 && bootstrapEnv.MCP_SHARED_TOKEN_SHA256
          ? {
              MCP_SHARED_TOKEN_SHA256: bootstrapEnv.MCP_SHARED_TOKEN_SHA256,
              MCP_SHARED_SUBJECT: bootstrapEnv.MCP_SHARED_SUBJECT || 'atax-mcp-operator',
              MCP_SHARED_SCOPES:
                bootstrapEnv.MCP_SHARED_SCOPES ||
                'atax:read atax:write atax:verify atax:cloudflare:read',
            }
          : {}),
      };
    } catch {
      // Fallback to local visual overlay MCP config when canonical RPC policy is unreachable
    }
  }
  return {
    __ledgerDb: localVisualOverlayDb,
    MCP_SHARED_TOKEN_SHA256: bootstrapEnv.MCP_SHARED_TOKEN_SHA256,
    MCP_SHARED_SUBJECT: bootstrapEnv.MCP_SHARED_SUBJECT || 'atax-mcp-operator',
    MCP_SHARED_SCOPES:
      bootstrapEnv.MCP_SHARED_SCOPES || 'atax:read atax:write atax:verify atax:cloudflare:read',
    MCP_OWNER_SUBJECT: bootstrapEnv.MCP_SHARED_SUBJECT || 'atax-mcp-operator',
  };
});

async function handleMcp(req: express.Request, res: express.Response) {
  let path = req.originalUrl || req.url;
  if (path.startsWith('/api/mcp')) {
    path = '/mcp' + path.slice('/api/mcp'.length);
  }
  const webRequest = toWebRequest(req, { pathOverride: path });

  try {
    await hydrateBrainStateFromSupabase(process.env as Record<string, string | undefined>);
    const beforeUpdatedAt = getBrainState().updatedAt;
    const response = await mcpHandler(webRequest, {
      ...(process.env as Record<string, unknown>),
      __spawnAndRoamAgents: (opts: { maxAgents?: number; maxCyclesPerAgent?: number } = {}) =>
        spawnAndRoamAgents(process.env as Record<string, unknown>, opts),
    } as unknown as Record<string, string>);
    const afterUpdatedAt = getBrainState().updatedAt;
    if (afterUpdatedAt !== beforeUpdatedAt) {
      await persistBrainStateToSupabase(process.env as Record<string, string | undefined>);
    }
    res.status(response.status);
    response.headers.forEach((v: string, k: string) => res.setHeader(k, v));
    const text = await response.text();
    res.send(text);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'MCP processing error' });
  }
}

app.get('/api/theme-assets/*path', async (req, res) => {
  try {
    const rawPath = Array.isArray(req.params.path) ? req.params.path.join('/') : String(req.params.path || '');
    const response = await downloadThemeAsset(process.env as Record<string, string | undefined>, fetch, rawPath);
    res.status(response.status);
    response.headers.forEach((value, key) => res.setHeader(key, value));
    if (response.body) {
      const buffer = Buffer.from(await response.arrayBuffer());
      res.send(buffer);
    } else {
      res.end();
    }
  } catch (err) {
    const status = err instanceof Error && 'statusCode' in err ? Number((err as Error & { statusCode?: number }).statusCode) : 502;
    res.status(status).send(err instanceof Error ? err.message : 'Theme asset unavailable.');
  }
});

app.get('/health', (_req, res) => {
  const conn = inspectSupabaseConnection(process.env);
  res.json({
    service: 'atax',
    status: 'ok',
    protocol: '2025-06-18',
    transports: ['dashboard', 'mcp', 'socket'],
    databaseTransport: conn.configured ? 'supabase-data-api' : 'unconfigured',
    supabaseHost: conn.hostLabel,
    settings: { routes: true, authentication: 'instance-passkey' },
  });
});

app.all(['/mcp', '/api/mcp', '/socket', '/api/remote', '/api/remote/*remotePath', '/api/local-workers', '/api/local-workers/*workerPath'], (req, res) => {
  void handleMcp(req, res);
});

app.use('/.well-known', (req, res) => {
  void handleMcp(req, res);
});

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API route not found.' });
});

const PORT = 3000;

async function startServer() {
  if (process.env.NODE_ENV === 'production') {
    const distDir = resolve(rootDir, 'dist');
    app.use(express.static(distDir));
    app.use((_req, res) => {
      res.sendFile(resolve(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ATAX Substrate server listening on http://0.0.0.0:${PORT}`);
    void hydrateBrainStateFromSupabase(process.env as Record<string, string | undefined>, { force: true });
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
