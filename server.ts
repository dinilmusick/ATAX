import express from 'express';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSettingsControlPlane, dispatchSettingsRequest } from './server/settingsControlPlane.ts';
import { createSubstrateService } from './server/supabaseSubstrate.ts';
import {
  createHumanTaskWorkspaceService,
  dispatchHumanTaskRequest,
} from './server/humanTaskWorkspace.ts';
import { inspectSupabaseConnection } from './server/supabaseVault.ts';
import { createHandler as createMcpHandler } from './tools/atax-mcp/worker.mjs';
import {
  createCapabilityInStore,
  deleteCapabilityFromStore,
  getVisualState,
  mergeCapabilitiesWithStore,
  setVisualState,
  updateCapabilityInStore,
} from './tools/atax-mcp/visual-store.mjs';
import { createSkillService } from './server/skills.ts';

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
app.use(express.json({ limit: '256kb' }));
app.use('/api', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});

async function handleSettings(req: express.Request, res: express.Response) {
  const host = req.get('host') || 'localhost:3000';
  const protocol = req.protocol === 'https' ? 'https' : 'http';
  const url = `${protocol}://${host}${req.originalUrl}`;
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) headers.set(key, value.join(', '));
    else if (typeof value === 'string') headers.set(key, value);
  }
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD' && req.body && Object.keys(req.body).length > 0;
  const request = new Request(url, {
    method: req.method,
    headers,
    body: hasBody ? JSON.stringify(req.body) : undefined,
  });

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

const substrateService = createSubstrateService(process.env);
const skillService = createSkillService(process.env);
const humanTaskService = createHumanTaskWorkspaceService(process.env);

async function handleHumanTask(req: express.Request, res: express.Response) {
  const host = req.get('host') || 'localhost:3000';
  const protocol = req.protocol === 'https' ? 'https' : 'http';
  const url = `${protocol}://${host}${req.originalUrl}`;
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) headers.set(key, value.join(', '));
    else if (typeof value === 'string') headers.set(key, value);
  }
  const request = new Request(url, {
    method: req.method,
    headers,
    body: req.method === 'GET' || req.method === 'HEAD' ? undefined : JSON.stringify(req.body ?? {}),
  });

  try {
    const result = await dispatchHumanTaskRequest(request, humanTaskService);
    if (!result) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.status(result.status).json(result.body);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Human task request failed.' });
  }
}

app.all('/api/substrate/human-tasks/:taskId/:action', (req, res) => {
  void handleHumanTask(req, res);
});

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

app.get('/api/substrate/visions-goals', (_req, res) => {
  void handleSubstrate(
    res,
    () => substrateService.getVisionsGoalsGraph(),
    'Unable to query visions and goals from Supabase.'
  );
});

app.get('/api/substrate/tasks/:taskId/workspace', (req, res) => {
  void handleSubstrate(
    res,
    () => substrateService.getTaskWorkspace(req.params.taskId),
    'Unable to query task workspace from Supabase.'
  );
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
  const conn = inspectSupabaseConnection(process.env);
  if (!conn.configured) {
    res.json({
      capabilities: mergeCapabilitiesWithStore([]),
      fetchedAt: new Date().toISOString(),
    });
    return;
  }
  try {
    const base = await substrateService.getCapabilitiesCatalog();
    res.json({
      capabilities: mergeCapabilitiesWithStore(base.capabilities || []),
      fetchedAt: base.fetchedAt || new Date().toISOString(),
    });
  } catch (err) {
    const overlayCaps = mergeCapabilitiesWithStore([]);
    if (overlayCaps.length > 0) {
      res.json({
        capabilities: overlayCaps,
        fetchedAt: new Date().toISOString(),
      });
      return;
    }
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Unable to query capabilities catalog from Supabase.',
    });
  }
});

app.post('/api/substrate/capabilities', (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (!body.name || typeof body.name !== 'string' || !body.name.trim()) {
      res.status(400).json({ error: 'Capability name is required.' });
      return;
    }
    const created = createCapabilityInStore(body);
    res.status(201).json({ capability: created });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create capability.' });
  }
});

app.put('/api/substrate/capabilities/:id', (req, res) => {
  try {
    const id = decodeURIComponent(req.params.id);
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const updated = updateCapabilityInStore(id, body);
    res.json({ capability: updated });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update capability.' });
  }
});

app.delete('/api/substrate/capabilities/:id', (req, res) => {
  try {
    const id = decodeURIComponent(req.params.id);
    const result = deleteCapabilityFromStore(id);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to delete capability.' });
  }
});

app.get('/api/substrate/visual-state', (_req, res) => {
  res.json(getVisualState());
});

app.post('/api/substrate/visual-state', (req, res) => {
  try {
    const updated = setVisualState(req.body);
    res.json(updated);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid visual state update' });
  }
});

const mcpHandler = createMcpHandler();

async function handleMcp(req: express.Request, res: express.Response) {
  const host = req.get('host') || 'localhost:3000';
  const protocol = req.protocol === 'https' ? 'https' : 'http';
  let path = req.originalUrl || req.url;
  if (path.startsWith('/api/mcp')) {
    path = '/mcp' + path.slice('/api/mcp'.length);
  }
  const url = `${protocol}://${host}${path}`;

  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) headers.set(key, value.join(', '));
    else if (typeof value === 'string') headers.set(key, value);
  }

  const hasBody = req.method !== 'GET' && req.method !== 'HEAD' && req.body !== undefined;
  const webRequest = new Request(url, {
    method: req.method,
    headers,
    body: hasBody ? (typeof req.body === 'string' ? req.body : JSON.stringify(req.body)) : undefined,
  });

  try {
    const response = await mcpHandler(webRequest, process.env as Record<string, string>);
    res.status(response.status);
    response.headers.forEach((v: string, k: string) => res.setHeader(k, v));
    const text = await response.text();
    res.send(text);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'MCP processing error' });
  }
}

app.all(['/mcp', '/api/mcp', '/socket', '/health'], (req, res) => {
  void handleMcp(req, res);
});

app.use('/.well-known', (req, res) => {
  void handleMcp(req, res);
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
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
