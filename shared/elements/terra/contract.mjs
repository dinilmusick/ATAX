import {
  GRAVITY_CONTRACT_VERSION,
  GRAVITY_DOMAIN_PROFILE_IDS,
  GRAVITY_HARD_EXCLUSIONS,
  resolveGravityRoutingProfile,
} from '../../gravity-policy.mjs';

export const TERRA_SHARD_CATEGORIES = Object.freeze(['edge', 'hosting', 'container', 'worker']);

const TERRA_RESOLVED_GRAVITY = resolveGravityRoutingProfile('terra_burrow');

export const TERRA_GRAVITY_ROUTING_POLICY = Object.freeze({
  engine: 'gravity',
  contractVersion: GRAVITY_CONTRACT_VERSION,
  gravityDomain: TERRA_RESOLVED_GRAVITY.gravityDomain,
  gravityProfileId: GRAVITY_DOMAIN_PROFILE_IDS.terra_burrow,
  domain: 'terra_burrow',
  element: 'terra',
  unitName: 'Burrow',
  hardExclusions: GRAVITY_HARD_EXCLUSIONS,
  profile: TERRA_RESOLVED_GRAVITY.profile,
});

export const TECHNE_WORKFLOW_BURROW_SPEC = Object.freeze({
  slug: 'techne-workflow-runtime',
  name: 'Techne Workflow Runtime',
  description: 'Persistent, Terra-managed Burrow hosting the Techne Workflow application and runtime. Terra manages Burrow lifecycle, shards, and health; Techne remains the canonical Workflow executor.',
  role: 'canonical_workflow_executor',
  managedBy: 'terra',
  canonicalExecutor: 'techne',
  routingEngine: 'gravity',
  persistent: true,
  systemManaged: true,
  protectedFromDeletion: true,
  protectedFromPause: true,
  uiEnabled: true,
  capabilitySlug: 'techne-workflow-runtime',
  capabilityName: 'Techne Workflow Runtime',
  capabilityEndpointPath: '/api/substrate/workflows',
  capabilityEndpointMethod: 'POST',
  linkMode: 'endpoint',
});

export const TERRA_BURROW_STATUSES = Object.freeze([
  'draft',
  'deploying',
  'active',
  'degraded',
  'paused',
  'offline',
  'archived',
]);

export const TERRA_BURROW_LINK_MODES = Object.freeze([
  'endpoint',
  'mcp',
  'ui_embed',
  'webhook',
]);

export const TERRA_BURROW_ACTIONS = Object.freeze([
  'health_check',
  'redeploy',
  'restart',
  'pause',
  'resume',
]);

export const TERRA_BURROW_LIFECYCLE_POLICY = Object.freeze({
  ownerElement: 'terra',
  unitName: 'Burrow',
  routingEngine: 'gravity',
  canonicalWorkflowExecutor: 'techne',
  managedLifecycleActions: TERRA_BURROW_ACTIONS,
  persistentSystemBurrows: Object.freeze([TECHNE_WORKFLOW_BURROW_SPEC.slug]),
});

export const TERRA_PROVIDER_CATALOG = Object.freeze({
  cloudflare_workers: Object.freeze({
    id: 'cloudflare_workers',
    label: 'Cloudflare Workers',
    category: 'edge',
    vaultProviders: Object.freeze(['cloudflare']),
    defaultUnit: 'requests',
    supportsDualUse: false,
    description: 'Global edge serverless runtime for deployed apps and APIs.',
  }),
  cloudflare_pages: Object.freeze({
    id: 'cloudflare_pages',
    label: 'Cloudflare Pages',
    category: 'edge',
    vaultProviders: Object.freeze(['cloudflare']),
    defaultUnit: 'deployments',
    supportsDualUse: false,
    description: 'Edge static & full-stack web UI hosting.',
  }),
  deno_deploy: Object.freeze({
    id: 'deno_deploy',
    label: 'Deno Deploy',
    category: 'edge',
    vaultProviders: Object.freeze(['deno']),
    defaultUnit: 'requests',
    supportsDualUse: false,
    description: 'Distributed edge runtime for TypeScript apps.',
  }),
  supabase_edge_functions: Object.freeze({
    id: 'supabase_edge_functions',
    label: 'Supabase Edge Functions',
    category: 'edge',
    vaultProviders: Object.freeze(['supabase']),
    defaultUnit: 'invocations',
    supportsDualUse: true,
    lowResourceFallback: true,
    description: 'Database-backed serverless Deno edge functions usable in both Ferna & Terra for lightweight deployments, trivial tasks, and low-resource fallback.',
  }),
  neon_edge_compute: Object.freeze({
    id: 'neon_edge_compute',
    label: 'Neon Serverless Compute',
    category: 'edge',
    vaultProviders: Object.freeze(['neon']),
    defaultUnit: 'compute_hours',
    supportsDualUse: true,
    lowResourceFallback: true,
    description: 'Database-backed Neon serverless compute usable in both Ferna & Terra for lightweight tasks and low-resource fallback.',
  }),
  firebase_functions: Object.freeze({
    id: 'firebase_functions',
    label: 'Firebase Cloud Functions',
    category: 'edge',
    vaultProviders: Object.freeze(['firebase']),
    defaultUnit: 'invocations',
    supportsDualUse: true,
    lowResourceFallback: true,
    description: 'Database-backed Firebase serverless functions usable in both Ferna & Terra for lightweight tasks and low-resource fallback.',
  }),
  turso_edge: Object.freeze({
    id: 'turso_edge',
    label: 'Turso Edge Compute',
    category: 'edge',
    vaultProviders: Object.freeze(['turso']),
    defaultUnit: 'requests',
    supportsDualUse: true,
    lowResourceFallback: true,
    description: 'Database-backed Turso edge compute usable in both Ferna & Terra for small/trivial tasks and low-resource fallback.',
  }),
  vercel: Object.freeze({
    id: 'vercel',
    label: 'Vercel',
    category: 'hosting',
    vaultProviders: Object.freeze(['vercel']),
    defaultUnit: 'deployments',
    supportsDualUse: false,
    description: 'Frontend and full-stack web app hosting and preview deployments.',
  }),
  netlify: Object.freeze({
    id: 'netlify',
    label: 'Netlify',
    category: 'hosting',
    vaultProviders: Object.freeze(['netlify']),
    defaultUnit: 'bandwidth_gb',
    supportsDualUse: false,
    description: 'Web application hosting and serverless functions.',
  }),
  render: Object.freeze({
    id: 'render',
    label: 'Render',
    category: 'hosting',
    vaultProviders: Object.freeze(['render']),
    defaultUnit: 'hours',
    supportsDualUse: false,
    description: 'Managed web services, workers, and static sites.',
  }),
  railway: Object.freeze({
    id: 'railway',
    label: 'Railway',
    category: 'hosting',
    vaultProviders: Object.freeze(['railway']),
    defaultUnit: 'credits',
    supportsDualUse: false,
    description: 'Instant full-stack app and service deployments.',
  }),
  fly_io: Object.freeze({
    id: 'fly_io',
    label: 'Fly.io',
    category: 'hosting',
    vaultProviders: Object.freeze(['fly', 'fly_io']),
    defaultUnit: 'hours',
    supportsDualUse: false,
    description: 'Global app VMs close to users.',
  }),
  snapdeploy: Object.freeze({
    id: 'snapdeploy',
    label: 'SnapDeploy',
    category: 'hosting',
    vaultProviders: Object.freeze(['snapdeploy']),
    defaultUnit: 'instance_hours',
    supportsDualUse: true,
    description: 'Serverless container cloud platform usable in both Terra Burrows (app deployment) and Ferna Furnaces (app dev & compute).',
  }),
  daytona: Object.freeze({
    id: 'daytona',
    label: 'Daytona Sandbox Runtime',
    category: 'container',
    vaultProviders: Object.freeze(['daytona']),
    defaultUnit: 'credits_usd',
    supportsDualUse: true,
    description: 'Cloud sandbox & preview app runtime usable in both Terra Burrows (deployment/runtime) and Ferna Furnaces (app dev & compute).',
  }),
  e2b: Object.freeze({
    id: 'e2b',
    label: 'E2B Sandbox Runtime',
    category: 'container',
    vaultProviders: Object.freeze(['e2b']),
    defaultUnit: 'credits_usd',
    supportsDualUse: true,
    description: 'Isolated cloud VM/sandbox runtime usable in both Terra Burrows (deployment/runtime) and Ferna Furnaces (app dev & compute).',
  }),
  docker: Object.freeze({
    id: 'docker',
    label: 'Docker Runtime',
    category: 'container',
    vaultProviders: Object.freeze(['docker', 'dockerhub']),
    defaultUnit: 'containers',
    supportsDualUse: true,
    description: 'Containerized app runtime (usable in both Ferna & Terra).',
  }),
  cloud_run: Object.freeze({
    id: 'cloud_run',
    label: 'Google Cloud Run',
    category: 'container',
    vaultProviders: Object.freeze(['gcp', 'google_cloud']),
    defaultUnit: 'vcpu_seconds',
    supportsDualUse: false,
    description: 'Managed serverless container deployment.',
  }),
  atax_remote: Object.freeze({
    id: 'atax_remote',
    label: 'ATAX Remote Host',
    category: 'worker',
    vaultProviders: Object.freeze(['atax_remote']),
    defaultUnit: 'slots',
    supportsDualUse: true,
    description: 'Self-hosted app deployment running on a paired ATAX Remote worker.',
  }),
  vps: Object.freeze({
    id: 'vps',
    label: 'Dedicated VPS',
    category: 'worker',
    vaultProviders: Object.freeze(['vps', 'ssh']),
    defaultUnit: 'instances',
    supportsDualUse: true,
    description: 'Self-managed VPS deployment target.',
  }),
});

export function normalizeTerraSlug(raw, fallback = 'burrow') {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || fallback;
}

export function normalizeTerraProvider(rawProvider, categoryHint = null) {
  const key = String(rawProvider || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!key) return null;
  if (TERRA_PROVIDER_CATALOG[key]) return key;
  if (key === 'cloudflare') return categoryHint === 'edge' ? 'cloudflare_workers' : 'cloudflare_workers';
  if (key === 'fly') return 'fly_io';
  if (key === 'dockerhub') return 'docker';
  if (key === 'gcp' || key === 'google_cloud') return 'cloud_run';
  if (key === 'remote' || key === 'local_worker' || key === 'remote_worker') return 'atax_remote';
  if (key === 'supabase' || key === 'supabase_edge' || key === 'supabase_functions') return 'supabase_edge_functions';
  if (key === 'neon' || key === 'neon_edge' || key === 'neon_serverless') return 'neon_edge_compute';
  if (key === 'firebase' || key === 'firebase_cloud_functions') return 'firebase_functions';
  if (key === 'turso') return 'turso_edge';
  return null;
}

export function mapVaultProviderToTerraProviders(vaultProviderId) {
  const raw = String(vaultProviderId || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!raw) return [];
  const matches = [];
  for (const spec of Object.values(TERRA_PROVIDER_CATALOG)) {
    if (spec.id === raw || spec.vaultProviders.includes(raw)) {
      matches.push(spec);
    }
  }
  return matches;
}

export function validateBurrowInput(input = {}) {
  const errors = [];
  const name = String(input.name || '').trim();
  if (!name) errors.push('Burrow name is required.');
  const status = String(input.status || 'active').trim().toLowerCase();
  if (!TERRA_BURROW_STATUSES.includes(status)) {
    errors.push(`Unsupported burrow status "${status}".`);
  }
  const appUrl = String(input.appUrl || input.app_url || '').trim();
  if (appUrl && !/^https?:\/\//i.test(appUrl)) {
    errors.push('Burrow appUrl must start with http:// or https://.');
  }
  return { ok: errors.length === 0, errors };
}

export function validateTerraShardInput(input = {}) {
  const errors = [];
  const category = String(input.category || '').trim().toLowerCase();
  if (!TERRA_SHARD_CATEGORIES.includes(category)) {
    errors.push(`Terra shard category must be one of: ${TERRA_SHARD_CATEGORIES.join(', ')}.`);
  }
  const provider = normalizeTerraProvider(input.provider, category);
  if (!provider) {
    errors.push(`Unsupported Terra provider "${input.provider || ''}".`);
  } else if (TERRA_PROVIDER_CATALOG[provider].category !== category) {
    errors.push(`Provider "${provider}" belongs to category "${TERRA_PROVIDER_CATALOG[provider].category}", not "${category}".`);
  }
  if (category === 'worker' && provider === 'atax_remote' && !String(input.remoteWorkerId || input.remote_worker_id || '').trim()) {
    errors.push('ATAX Remote host shard requires remoteWorkerId.');
  }
  return { ok: errors.length === 0, errors, normalizedProvider: provider };
}

export function validateBurrowCapabilityLinkInput(input = {}) {
  const errors = [];
  const capabilityId = String(input.capabilityId || input.capability_id || '').trim();
  if (!capabilityId) errors.push('capabilityId is required to link a capability to a Burrow.');
  const linkMode = String(input.linkMode || input.link_mode || 'endpoint').trim().toLowerCase();
  if (!TERRA_BURROW_LINK_MODES.includes(linkMode)) {
    errors.push(`linkMode must be one of: ${TERRA_BURROW_LINK_MODES.join(', ')}.`);
  }
  return { ok: errors.length === 0, errors, capabilityId, linkMode };
}

export function calculateBurrowUsage(shards = []) {
  const activeShards = shards.filter((s) => s && s.enabled !== false);
  const byCategory = { edge: 0, hosting: 0, container: 0, worker: 0 };
  let measuredCount = 0;
  let percentSum = 0;
  let healthyCount = 0;
  const accountIds = new Set();

  for (const shard of activeShards) {
    if (byCategory[shard.category] !== undefined) byCategory[shard.category] += 1;
    if (shard.providerAccountId) accountIds.add(shard.providerAccountId);
    if (shard.remoteWorkerId) accountIds.add(`worker:${shard.remoteWorkerId}`);
    if (shard.healthStatus === 'healthy') healthyCount += 1;
    const used = Number(shard.quotaUsed);
    const total = Number(shard.quotaTotal);
    if (Number.isFinite(used) && Number.isFinite(total) && total > 0) {
      percentSum += Math.max(0, Math.min(100, Math.round((used / total) * 100)));
      measuredCount += 1;
    }
  }

  return {
    totalShards: shards.length,
    activeShards: activeShards.length,
    connectedAccounts: accountIds.size,
    healthyShards: healthyCount,
    byCategory,
    usagePercent: measuredCount > 0 ? Math.round(percentSum / measuredCount) : null,
    usageState: measuredCount > 0 ? 'measured' : 'unavailable',
  };
}


export const TERRA_BURROW_NODE_KIND = 'terra_burrow';
export const TERRA_BURROW_NODE_OPERATIONS = Object.freeze([
  'deploy',
  'redeploy',
  'health_check',
  'invoke',
  'restart',
  'pause',
  'resume',
  'inspect',
]);
export const TERRA_COMPATIBLE_INPUT_TYPES = Object.freeze([
  'hydra_repo',
  'hydra_folder',
  'furnace_artifact',
  'repo_url',
  'brain_context',
]);

export function validateTerraBurrowNode(node) {
  const errors = [];
  if (!node || typeof node !== 'object') {
    return { valid: false, errors: ['Terra Burrow node must be an object.'] };
  }
  const id = typeof node.id === 'string' && node.id.trim() ? node.id.trim() : '(unnamed)';
  const op = typeof node.operation === 'string' && node.operation.trim()
    ? node.operation.trim().toLowerCase()
    : 'deploy';
  if (!TERRA_BURROW_NODE_OPERATIONS.includes(op)) {
    errors.push(`Terra Burrow node "${id}" has invalid operation "${node.operation}". Expected one of: ${TERRA_BURROW_NODE_OPERATIONS.join(', ')}.`);
  }
  if (op !== 'inspect' && !String(node.burrowId || node.burrowName || '').trim()) {
    errors.push(`Terra Burrow node "${id}" requires burrowId or burrowName.`);
  }
  return { valid: errors.length === 0, errors };
}

export function isPersistentProtectedBurrow(burrow) {
  if (!burrow || typeof burrow !== 'object') return false;
  const slug = String(burrow.slug || '').trim().toLowerCase();
  if (slug === TECHNE_WORKFLOW_BURROW_SPEC.slug) return true;
  const meta = burrow.metadata && typeof burrow.metadata === 'object' ? burrow.metadata : {};
  return meta.persistent === true && (meta.protectedFromDeletion === true || meta.systemManaged === true);
}

export function buildTechneBurrowSeedInput({
  appUrl = null,
  coreRepoUrl = 'https://github.com/dinilmusick/ATAX',
  furnaceId = null,
} = {}) {
  const cleanAppUrl = typeof appUrl === 'string' && /^https?:\/\//i.test(appUrl.trim())
    ? appUrl.trim().replace(/\/+$/, '')
    : null;
  return {
    slug: TECHNE_WORKFLOW_BURROW_SPEC.slug,
    name: TECHNE_WORKFLOW_BURROW_SPEC.name,
    description: TECHNE_WORKFLOW_BURROW_SPEC.description,
    appUrl: cleanAppUrl,
    uiEnabled: TECHNE_WORKFLOW_BURROW_SPEC.uiEnabled,
    coreRepoUrl: coreRepoUrl || null,
    furnaceId: furnaceId || null,
    status: 'active',
    controls: {
      canRedeploy: true,
      canRestart: true,
      canPause: false,
      canOpenUi: Boolean(cleanAppUrl),
    },
    metadata: {
      role: TECHNE_WORKFLOW_BURROW_SPEC.role,
      managedBy: TECHNE_WORKFLOW_BURROW_SPEC.managedBy,
      canonicalExecutor: TECHNE_WORKFLOW_BURROW_SPEC.canonicalExecutor,
      routingEngine: TECHNE_WORKFLOW_BURROW_SPEC.routingEngine,
      persistent: true,
      systemManaged: true,
      protectedFromDeletion: true,
      protectedFromPause: true,
    },
    capabilitySlug: TECHNE_WORKFLOW_BURROW_SPEC.capabilitySlug,
    capabilityName: TECHNE_WORKFLOW_BURROW_SPEC.capabilityName,
    capabilityEndpointPath: TECHNE_WORKFLOW_BURROW_SPEC.capabilityEndpointPath,
    capabilityEndpointMethod: TECHNE_WORKFLOW_BURROW_SPEC.capabilityEndpointMethod,
  };
}

