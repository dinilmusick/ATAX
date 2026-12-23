import {
  dispatchCapabilityArtifactToCi,
  NON_REPO_CI_PROVIDERS,
} from '../capability-artifact-dispatcher.mjs';
import {
  TERRA_BURROW_ACTIONS,
  TERRA_BURROW_LINK_MODES,
  TERRA_PROVIDER_CATALOG,
  TERRA_SHARD_CATEGORIES,
  validateBurrowCapabilityLinkInput,
  validateBurrowInput,
  validateTerraShardInput,
} from '../../../shared/elements/terra/contract.mjs';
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

async function callTerraApi(ctx, path, { method = 'GET', body = null } = {}) {
  const env = ctx?.env || {};
  if (typeof env.__dispatchTerra === 'function') {
    const dispatched = await env.__dispatchTerra(path, { method, body });
    const status = Number(dispatched?.status ?? 200);
    const payload = dispatched?.body && typeof dispatched.body === 'object' ? dispatched.body : dispatched || {};
    if (status >= 400 || payload?.ok === false) {
      return {
        ok: false,
        status,
        error: payload?.error || `Terra API error (${status})`,
      };
    }
    return { ok: true, ...payload };
  }

  const base = apiBase(ctx);
  if (!base) {
    return {
      ok: false,
      error: 'ATAX_DASHBOARD_ORIGIN is not configured for remote Terra HTTP dispatch.',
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
    async (args, db, _principal, ctx) => {
      const runtimeCtx = resolveRuntimeCtx(db, ctx);
      const ownerKey = encodeURIComponent(String(args?.ownerKey || 'default'));
      const result = await callTerraApi(runtimeCtx, `/api/terra/overview?ownerKey=${ownerKey}`);
      if (!result.ok && !apiBase(runtimeCtx) && typeof runtimeCtx?.env?.__dispatchTerra !== 'function') {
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
    'Create or update a Terra Burrow representing a deployed app with live UI access (displayed as a tile in the Terra tab), controls, optional core repository, and automatic registration + linking as a runnable Capability in the Techne tab.',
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
        capabilityEndpointPath: { type: 'string', description: 'Optional API path on the Burrow to auto-register as a Techne Capability endpoint (defaults to /api/run).' },
        capabilityEndpointMethod: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], description: 'HTTP method for the auto-registered Techne Capability endpoint (defaults to POST).' },
        capabilityEndpointSlug: { type: 'string', description: 'Optional endpoint slug in Techne (defaults to invoke).' },
        capabilityInputSchema: { type: 'object', description: 'Optional JSON Schema for the auto-registered Techne Capability endpoint.' },
      },
      ['name']
    ),
    async (args, db, _principal, ctx) => {
      const runtimeCtx = resolveRuntimeCtx(db, ctx);
      const check = validateBurrowInput(args || {});
      if (!check.ok) return { ok: false, error: check.errors.join(' ') };
      if (args?.id) {
        return callTerraApi(runtimeCtx, `/api/terra/burrows/${encodeURIComponent(args.id)}`, { method: 'PATCH', body: args });
      }
      return callTerraApi(runtimeCtx, '/api/terra/burrows', { method: 'POST', body: args });
    }
  ),
  tool(
    'atax_terra_shard_attach',
    'Attach a Terra deployment Shard (edge, hosting, container, or worker) backed by a connected Vault provider account or ATAX Remote host to a Burrow.',
    'atax:write',
    schema(
      {
        burrowId: { type: 'string', description: 'Target Terra Burrow ID.' },
        category: { type: 'string', enum: ['edge', 'hosting', 'container', 'worker'] },
        provider: { type: 'string', description: 'Provider ID (e.g. cloudflare_pages, cloudflare_workers, vercel, fly, render, atax_remote).' },
        providerAccountId: { type: 'string' },
        remoteWorkerId: { type: 'string' },
        label: { type: 'string' },
        region: { type: 'string' },
      },
      ['burrowId', 'category', 'provider']
    ),
    async (args, db, _principal, ctx) => {
      const runtimeCtx = resolveRuntimeCtx(db, ctx);
      if (isForbiddenComputeProvider(args?.provider)) return { ok: false, error: 'GitHub Codespaces is categorically forbidden for Terra Burrows and application hosting.' };
      const check = validateTerraShardInput(args || {});
      if (!check.ok) return { ok: false, error: check.errors.join(' ') };
      return callTerraApi(runtimeCtx, `/api/terra/burrows/${encodeURIComponent(args.burrowId)}/shards`, {
        method: 'POST',
        body: args,
      });
    }
  ),
  tool(
    'atax_terra_burrow_action',
    'Execute a Terra Burrow lifecycle or health action (redeploy, restart, pause, resume, health_check).',
    'atax:write',
    schema(
      {
        burrowId: { type: 'string', description: 'Target Terra Burrow ID.' },
        action: { type: 'string', enum: TERRA_BURROW_ACTIONS, description: 'Lifecycle action to perform.' },
      },
      ['burrowId', 'action']
    ),
    async (args, db, _principal, ctx) => {
      const runtimeCtx = resolveRuntimeCtx(db, ctx);
      const action = String(args?.action || '').trim().toLowerCase();
      if (!TERRA_BURROW_ACTIONS.includes(action)) {
        return { ok: false, error: `Unsupported Burrow action "${args?.action}".` };
      }
      return callTerraApi(runtimeCtx, `/api/terra/burrows/${encodeURIComponent(args.burrowId)}/actions`, {
        method: 'POST',
        body: { action },
      });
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
    async (args, db, _principal, ctx) => {
      const runtimeCtx = resolveRuntimeCtx(db, ctx);
      const check = validateBurrowCapabilityLinkInput(args || {});
      if (!check.ok) return { ok: false, error: check.errors.join(' ') };
      return callTerraApi(runtimeCtx, `/api/terra/burrows/${encodeURIComponent(args.burrowId)}/capabilities`, {
        method: 'POST',
        body: args,
      });
    }
  ),
  tool(
    'atax_terra_burrow_exec',
    'Execute a Burrow CLI command programmatically (status, health, lifecycle actions, or origin-pinned HTTP/curl backend requests such as "GET /health" or "POST /api/run {...}") against any Terra Burrow (frontend or backend).',
    'atax:write',
    schema(
      {
        burrowId: { type: 'string', description: 'Target Terra Burrow ID.' },
        command: {
          type: 'string',
          description: 'CLI command to run (e.g. "help", "status", "health", "GET /api/status", "curl -X POST /api/run -d \'{\"ok\":true}\'").',
        },
      },
      ['burrowId', 'command']
    ),
    async (args, db, _principal, ctx) => {
      const runtimeCtx = resolveRuntimeCtx(db, ctx);
      const command = String(args?.command || '').trim();
      if (!command) return { ok: false, error: 'Command is required.' };
      return callTerraApi(runtimeCtx, `/api/terra/burrows/${encodeURIComponent(args.burrowId)}/exec`, {
        method: 'POST',
        body: { command },
      });
    }
  ),
  tool(
    'atax_terra_techne_burrow_ensure',
    'Idempotently ensure the persistent, Terra-managed Techne Burrow exists for the Techne Workflow application/runtime while preserving Techne as the canonical Workflow executor.',
    'atax:write',
    schema({
      ownerKey: { type: 'string', description: 'Optional owner scope (defaults to "default").' },
      appUrl: { type: 'string', description: 'Optional deployed URL for the Techne Workflow runtime (http:// or https://).' },
      coreRepoUrl: { type: 'string', description: 'Optional core repository URL (defaults to https://github.com/dinilmusick/ATAX).' },
      furnaceId: { type: 'string', description: 'Optional Ferna Furnace ID that builds the Techne Workflow runtime.' },
    }),
    async (args, db, _principal, ctx) => {
      const runtimeCtx = resolveRuntimeCtx(db, ctx);
      const ownerKey = encodeURIComponent(String(args?.ownerKey || 'default'));
      return callTerraApi(runtimeCtx, `/api/terra/burrows/techne/ensure?ownerKey=${ownerKey}`, {
        method: 'POST',
        body: {
          ...(args?.appUrl ? { appUrl: args.appUrl } : {}),
          ...(args?.coreRepoUrl ? { coreRepoUrl: args.coreRepoUrl } : {}),
          ...(args?.furnaceId ? { furnaceId: args.furnaceId } : {}),
        },
      });
    }
  ),
  tool(
    'atax_terra_burrow_ci_deploy',
    'Deploy or update a Terra Burrow using external non-GitHub CI (CircleCI, Semaphore, Buildkite, AppVeyor) via module-terra capability YAML artifacts. GitHub Actions CI is strictly forbidden for Burrow deployments.',
    'atax:write',
    schema(
      {
        burrowId: { type: 'string', description: 'Burrow ID to deploy.' },
        burrowName: { type: 'string', description: 'Human-readable Burrow name.' },
        repository: { type: 'string', description: 'Source repository (owner/name).' },
        ref: { type: 'string', description: 'Git branch or commit ref (defaults to main).' },
        targetProvider: { type: 'string', description: 'Deployment target provider (e.g. cloudflare, vercel, render, fly, snapdeploy).' },
        buildCommand: { type: 'string', description: 'Build command to run in external CI.' },
        deployCommand: { type: 'string', description: 'Deploy command to run in external CI.' },
        ciArtifactSlug: { type: 'string', description: 'Optional module-terra CI YAML artifact slug (e.g. terra-burrow-deploy-circleci, terra-burrow-deploy-semaphore).' },
        preferredCiProviders: { type: 'array', items: { type: 'string' }, description: 'Preferred non-GitHub CI providers (defaults to CircleCI, Semaphore, Buildkite, AppVeyor).' },
      },
      ['burrowId', 'repository']
    ),
    async (args, db, _principal, ctx) => {
      const runtimeCtx = resolveRuntimeCtx(db, ctx);
      const requestedProviders = (Array.isArray(args?.preferredCiProviders) ? args.preferredCiProviders : NON_REPO_CI_PROVIDERS)
        .filter((p) => String(p || '').trim().toLowerCase() !== 'github');
      return dispatchCapabilityArtifactToCi({
        db: runtimeCtx?.db || db || null,
        accounts: Array.isArray(runtimeCtx?.ciAccounts) ? runtimeCtx.ciAccounts : [],
        remoteWorkers: Array.isArray(runtimeCtx?.remoteWorkers) ? runtimeCtx.remoteWorkers : [],
        remoteWorkerExecutor: typeof runtimeCtx?.remoteWorkerExecutor === 'function' ? runtimeCtx.remoteWorkerExecutor : null,
        credentialLookup: runtimeCtx?.credentialLookup || null,
        capability: 'module-terra',
        gravityDomain: 'terra_transient',
        artifactSlug: args?.ciArtifactSlug || null,
        repository: args.repository,
        ref: args?.ref || 'main',
        preferredCiProviders: requestedProviders.length > 0 ? requestedProviders : NON_REPO_CI_PROVIDERS,
        forbidGitHubCi: true,
        workloadType: 'burrow_deploy',
        allowAutonomousFmrlLastResort: false,
        variables: {
          BURROW_ID: args.burrowId,
          BURROW_NAME: args.burrowName || args.burrowId,
          TARGET_PROVIDER: args.targetProvider || 'cloudflare',
          BUILD_COMMAND: args.buildCommand || 'npm ci && npm run build',
          DEPLOY_COMMAND: args.deployCommand || 'npm run deploy',
        },
        fetcher: typeof runtimeCtx?.fetcher === 'function' ? runtimeCtx.fetcher : fetch,
      });
    }
  ),
];
