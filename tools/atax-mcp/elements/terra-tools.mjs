import {
  TERRA_BURROW_LINK_MODES,
  TERRA_PROVIDER_CATALOG,
  TERRA_SHARD_CATEGORIES,
  validateBurrowCapabilityLinkInput,
  validateBurrowInput,
} from '../../../shared/elements/terra/contract.mjs';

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

function apiBase(ctx) {
  const env = ctx?.env || {};
  const base = String(env.ATAX_DASHBOARD_ORIGIN || env.ATAX_API_ORIGIN || env.__appOrigin || env.APP_URL || '').trim().replace(/\/+$/, '');
  return base || null;
}

async function callTerraApi(ctx, path, { method = 'GET', body = null } = {}) {
  const base = apiBase(ctx);
  if (!base) {
    return {
      ok: false,
      error: 'ATAX_DASHBOARD_ORIGIN is not configured for remote Terra HTTP dispatch.',
    };
  }
  const env = ctx?.env || {};
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(env.ATAX_OPERATOR_TOKEN ? { Authorization: `Bearer ${env.ATAX_OPERATOR_TOKEN}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { ok: false, status: res.status, error: data.error || `Terra API error (${res.status})` };
  }
  return { ok: true, ...data };
}

export const terraTools = [
  tool(
    'atax_terra_overview',
    'Inspect Terra (Earth element) Burrows (deployed apps), live UI URLs, Terra deployment shards (edge, hosting, container, worker), and linked ATAX Capabilities.',
    'atax:read',
    schema({
      ownerKey: { type: 'string', description: 'Optional owner scope (defaults to "default").' },
    }),
    async (args, ctx) => {
      const ownerKey = encodeURIComponent(String(args?.ownerKey || 'default'));
      const result = await callTerraApi(ctx, `/api/terra/overview?ownerKey=${ownerKey}`);
      if (!result.ok && !apiBase(ctx)) {
        return {
          element: 'terra',
          unitName: 'Burrow',
          categories: TERRA_SHARD_CATEGORIES,
          linkModes: TERRA_BURROW_LINK_MODES,
          providers: Object.keys(TERRA_PROVIDER_CATALOG),
          note: result.error,
        };
      }
      return result;
    }
  ),
  tool(
    'atax_terra_burrow_upsert',
    'Create or update a Terra Burrow representing a deployed app with live UI access, controls, and optional core repository.',
    'atax:write',
    schema(
      {
        id: { type: 'string', description: 'Existing Burrow ID to update (omit to create new).' },
        name: { type: 'string', description: 'Burrow / deployed app display name.' },
        description: { type: 'string' },
        appUrl: { type: 'string', description: 'Live deployed URL of the app (http:// or https://).' },
        uiEnabled: { type: 'boolean', description: 'Whether the app exposes an interactive web UI.' },
        coreRepoUrl: { type: 'string', description: 'Optional core repository URL for this deployed app.' },
        furnaceId: { type: 'string', description: 'Optional Ferna Furnace ID that builds this app.' },
      },
      ['name']
    ),
    async (args, ctx) => {
      const check = validateBurrowInput(args || {});
      if (!check.ok) return { ok: false, error: check.errors.join(' ') };
      if (args?.id) {
        return callTerraApi(ctx, `/api/terra/burrows/${encodeURIComponent(args.id)}`, { method: 'PATCH', body: args });
      }
      return callTerraApi(ctx, '/api/terra/burrows', { method: 'POST', body: args });
    }
  ),
  tool(
    'atax_terra_burrow_link_capability',
    'Link a deployed Terra Burrow directly to an ATAX Capability so workflows and agents can invoke the deployed app as a capability.',
    'atax:write',
    schema(
      {
        burrowId: { type: 'string', description: 'Target Terra Burrow ID.' },
        capabilityId: { type: 'string', description: 'ATAX Capability ID to link.' },
        capabilitySlug: { type: 'string' },
        capabilityName: { type: 'string' },
        linkMode: { type: 'string', enum: ['endpoint', 'mcp', 'ui_embed', 'webhook'] },
        endpointPath: { type: 'string', description: 'Optional API or MCP path on the Burrow (e.g. /api/run or /mcp).' },
      },
      ['burrowId', 'capabilityId']
    ),
    async (args, ctx) => {
      const check = validateBurrowCapabilityLinkInput(args || {});
      if (!check.ok) return { ok: false, error: check.errors.join(' ') };
      return callTerraApi(ctx, `/api/terra/burrows/${encodeURIComponent(args.burrowId)}/capabilities`, {
        method: 'POST',
        body: args,
      });
    }
  ),
];
