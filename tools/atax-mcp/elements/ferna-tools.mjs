import {
  FERNA_PROVIDER_CATALOG,
  FERNA_SHARD_CATEGORIES,
  FERNA_STACK_PROFILES,
  validateFernaShardInput,
  validateFurnaceInput,
} from '../../../shared/elements/ferna/contract.mjs';
import { isForbiddenComputeProvider } from '../../../shared/gravity-policy.mjs';

const tool = (name, description, scope, inputSchema, invoke) => ({
  name,
  description,
  scope,
  inputSchema,
  invoke,
});

const schema = (properties = {}, required = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

function resolveRuntimeCtx(db, ctx) {
  if (ctx && typeof ctx === 'object') return ctx;
  if (db && typeof db === 'object' && ('env' in db || 'fetcher' in db)) return db;
  return {};
}

function apiBase(ctx) {
  const env = ctx?.env || {};
  const base = String(
    env.ATAX_DASHBOARD_ORIGIN || env.ATAX_API_ORIGIN || env.__appOrigin || env.APP_URL || ''
  )
    .trim()
    .replace(/\/+$/, '');
  return base || null;
}

async function callFernaApi(ctx, path, { method = 'GET', body = null } = {}) {
  const env = ctx?.env || {};
  if (typeof env.__dispatchFerna === 'function') {
    const dispatched = await env.__dispatchFerna(path, { method, body });
    const status = Number(dispatched?.status ?? 200);
    const payload = dispatched?.body && typeof dispatched.body === 'object' ? dispatched.body : dispatched || {};
    if (status >= 400 || payload?.ok === false) {
      return {
        ok: false,
        status,
        error: payload?.error || `Ferna API error (${status})`,
      };
    }
    return { ok: true, ...payload };
  }

  const base = apiBase(ctx);
  if (!base) {
    return {
      ok: false,
      error: 'ATAX_DASHBOARD_ORIGIN is not configured for remote Ferna HTTP dispatch.',
    };
  }
  const doFetch = typeof ctx?.fetcher === 'function' ? ctx.fetcher : fetch;
  const res = await doFetch(`${base}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Origin: base,
      ...(env.ATAX_OPERATOR_TOKEN ? { Authorization: `Bearer ${env.ATAX_OPERATOR_TOKEN}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { ok: false, status: res.status, error: data.error || `Ferna API error (${res.status})` };
  }
  return { ok: true, ...data };
}

export const fernaTools = [
  tool(
    'atax_ferna_overview',
    'Inspect Ferna (Fire element) Furnaces, attached Ferna Shards (CI, container, worker), swappable repo links, and consolidated dev/compute account usage.',
    'atax:read',
    schema({
      ownerKey: { type: 'string', description: 'Optional owner scope (defaults to "default").' },
    }),
    async (args, db, _principal, ctx) => {
      const runtimeCtx = resolveRuntimeCtx(db, ctx);
      const ownerKey = encodeURIComponent(String(args?.ownerKey || 'default'));
      const result = await callFernaApi(runtimeCtx, `/api/ferna/overview?ownerKey=${ownerKey}`);
      if (!result.ok && !apiBase(runtimeCtx) && typeof runtimeCtx?.env?.__dispatchFerna !== 'function') {
        return {
          element: 'ferna',
          unitName: 'Furnace',
          categories: FERNA_SHARD_CATEGORIES,
          stackProfiles: FERNA_STACK_PROFILES,
          providers: Object.keys(FERNA_PROVIDER_CATALOG),
          note: result.error,
        };
      }
      return result;
    }
  ),
  tool(
    'atax_ferna_furnace_upsert',
    'Create or update a Ferna Furnace (development/build/compile environment organized by framework/language, with optional swappable repo attachment).',
    'atax:write',
    schema(
      {
        id: { type: 'string', description: 'Existing Furnace ID to update (omit to create new).' },
        name: { type: 'string', description: 'Furnace display name.' },
        description: { type: 'string' },
        stackProfile: { type: 'string', description: 'Stack preset (node_ts, python, rust, go, docker_fullstack, mobile, custom).' },
        language: { type: 'string' },
        framework: { type: 'string' },
        attachedRepoUrl: { type: 'string', description: 'Optional swappable repository URL.' },
        attachedRepoBranch: { type: 'string' },
      },
      ['name']
    ),
    async (args, db, _principal, ctx) => {
      const runtimeCtx = resolveRuntimeCtx(db, ctx);
      const check = validateFurnaceInput(args || {});
      if (!check.ok) return { ok: false, error: check.errors.join(' ') };
      if (args?.id) {
        return callFernaApi(runtimeCtx, `/api/ferna/furnaces/${encodeURIComponent(args.id)}`, { method: 'PATCH', body: args });
      }
      return callFernaApi(runtimeCtx, '/api/ferna/furnaces', { method: 'POST', body: args });
    }
  ),
  tool(
    'atax_ferna_shard_attach',
    'Attach a Ferna Shard (ci, container, or worker) backed by a connected Vault provider account or ATAX Remote worker to a Furnace.',
    'atax:write',
    schema(
      {
        furnaceId: { type: 'string', description: 'Target Furnace ID.' },
        category: { type: 'string', enum: ['ci', 'container', 'worker'] },
        provider: { type: 'string', description: 'Provider ID (e.g. atax_remote, circleci, semaphore, buildkite, daytona, e2b, docker).' },
        providerAccountId: { type: 'string' },
        remoteWorkerId: { type: 'string' },
        label: { type: 'string' },
      },
      ['furnaceId', 'category', 'provider']
    ),
    async (args, db, _principal, ctx) => {
      const runtimeCtx = resolveRuntimeCtx(db, ctx);
      if (isForbiddenComputeProvider(args?.provider)) return { ok: false, error: 'GitHub Codespaces is categorically forbidden for Ferna Furnaces and ATAX compute.' };
      const check = validateFernaShardInput(args || {});
      if (!check.ok) return { ok: false, error: check.errors.join(' ') };
      return callFernaApi(runtimeCtx, `/api/ferna/furnaces/${encodeURIComponent(args.furnaceId)}/shards`, {
        method: 'POST',
        body: args,
      });
    }
  ),
  tool(
    'atax_ferna_furnace_activity',
    'Inspect a Ferna Furnace live activity log, currently loaded repository and branch, and recent remote-worker jobs.',
    'atax:read',
    schema(
      {
        furnaceId: { type: 'string', description: 'Target Furnace ID.' },
      },
      ['furnaceId']
    ),
    async (args, db, _principal, ctx) => {
      const runtimeCtx = resolveRuntimeCtx(db, ctx);
      return callFernaApi(runtimeCtx, `/api/ferna/furnaces/${encodeURIComponent(args.furnaceId)}/activity`);
    }
  ),
  tool(
    'atax_ferna_furnace_exec',
    'Execute a Furnace CLI command programmatically (built-in commands such as help, status, repo, repo checkout, shards, activity, or Skipo maintenance commands such as "skipo check .", "skipo inspect .", "skipo diagnose .", "skipo verify .", "skipo test .", "skipo clean . --plan").',
    'atax:write',
    schema(
      {
        furnaceId: { type: 'string', description: 'Target Furnace ID.' },
        command: {
          type: 'string',
          description: 'Furnace or Skipo CLI command to execute (e.g. "status", "repo", "skipo check .", "skipo verify .").',
        },
      },
      ['furnaceId', 'command']
    ),
    async (args, db, _principal, ctx) => {
      const runtimeCtx = resolveRuntimeCtx(db, ctx);
      const command = String(args?.command || '').trim();
      if (!command) return { ok: false, error: 'Command is required.' };
      return callFernaApi(runtimeCtx, `/api/ferna/furnaces/${encodeURIComponent(args.furnaceId)}/exec`, {
        method: 'POST',
        body: { command },
      });
    }
  ),
];
