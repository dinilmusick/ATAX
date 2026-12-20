import {
  GRAVITY_CONTRACT_VERSION,
  GRAVITY_DOMAIN_PROFILE_IDS,
  GRAVITY_HARD_EXCLUSIONS,
  GRAVITY_RETENTION_PROTECTIONS,
  resolveGravityRoutingProfile,
} from '../../gravity-policy.mjs';

export const FERNA_SHARD_CATEGORIES = Object.freeze(['ci', 'container', 'worker']);

const FERNA_RESOLVED_GRAVITY = resolveGravityRoutingProfile('ferna_furnace');

export const FERNA_GRAVITY_ROUTING_POLICY = Object.freeze({
  engine: 'gravity',
  contractVersion: GRAVITY_CONTRACT_VERSION,
  gravityDomain: FERNA_RESOLVED_GRAVITY.gravityDomain,
  gravityProfileId: GRAVITY_DOMAIN_PROFILE_IDS.ferna_furnace,
  domain: 'ferna_furnace',
  element: 'ferna',
  unitName: 'Furnace',
  hardExclusions: GRAVITY_HARD_EXCLUSIONS,
  retentionProtections: GRAVITY_RETENTION_PROTECTIONS,
  profile: FERNA_RESOLVED_GRAVITY.profile,
});

export const FERNA_FMRL_POLICY = Object.freeze({
  element: 'ferna',
  unitName: 'Furnace',
  routingEngine: 'gravity',
  fmrlIncludedInFurnace: true,
  fmrlRetiredAsGeneralRouter: true,
  fmrlRequiresExplicitUserApproval: true,
  fmrlStronglyFencedFurnaceFallbackOnly: true,
  disposablePublicBridgePolicy: 'last_resort_only',
  disposablePublicRepoLastDitchOnly: true,
  fmrlPoolMinRetentionDays: GRAVITY_RETENTION_PROTECTIONS.fmrlPoolMinRetentionDays,
  fmrlPoolMinRetentionHours: GRAVITY_RETENTION_PROTECTIONS.fmrlPoolMinRetentionHours,
  fmrlPoolMinPrRunsBeforeDelete: GRAVITY_RETENTION_PROTECTIONS.fmrlPoolMinPrRunsBeforeDelete,
  fmrlPoolLifecycleStrategy: GRAVITY_RETENTION_PROTECTIONS.fmrlPoolLifecycleStrategy,
  preferredCiProviders: Object.freeze([
    'buildkite',
    'circleci',
    'semaphore',
    'appveyor',
    'azure_devops',
    'gitea_actions',
    'github_actions',
    'gitlab_ci',
  ]),
  ciPreferenceOrder: Object.freeze([
    'local_runtime',
    'buildkite_remote_agent',
    'circleci',
    'buildkite_cloud',
    'semaphore',
    'appveyor',
    'azure_devops',
    'gitea_actions',
    'external_ci',
    'github_actions_direct',
    'fmrl_disposable_public_bridge',
  ]),
  codespaceMinDeleteAgeDays: GRAVITY_RETENTION_PROTECTIONS.codespaceMinDeleteAgeDays,
  codespaceMinDeleteAgeHours: GRAVITY_RETENTION_PROTECTIONS.codespaceMinDeleteAgeHours,
  codespaceMinDeleteAgeMinutes: GRAVITY_RETENTION_PROTECTIONS.codespaceMinDeleteAgeMinutes,
  codespaceLifecycleStrategy: GRAVITY_RETENTION_PROTECTIONS.codespaceLifecycleStrategy,
});

export const FERNA_FURNACE_STATUSES = Object.freeze([
  'ready',
  'building',
  'active',
  'degraded',
  'paused',
  'archived',
]);

export const FERNA_STACK_PROFILES = Object.freeze([
  { id: 'node_ts', label: 'Node.js / TypeScript', language: 'TypeScript', framework: 'Vite / Node' },
  { id: 'python', label: 'Python / AI', language: 'Python', framework: 'FastAPI / PyTorch' },
  { id: 'rust', label: 'Rust Systems', language: 'Rust', framework: 'Cargo / Tokio' },
  { id: 'go', label: 'Go Services', language: 'Go', framework: 'Standard / Fiber' },
  { id: 'docker_fullstack', label: 'Docker Full-Stack', language: 'Polyglot', framework: 'Docker Compose' },
  { id: 'mobile', label: 'Mobile / Cross-Platform', language: 'TypeScript / Swift', framework: 'React Native / Capacitor' },
  { id: 'custom', label: 'Custom Environment', language: 'Custom', framework: 'Custom' },
]);

export const FERNA_PROVIDER_CATALOG = Object.freeze({
  github_actions: Object.freeze({
    id: 'github_actions',
    label: 'GitHub Actions',
    category: 'ci',
    vaultProviders: Object.freeze(['github']),
    defaultUnit: 'minutes',
    supportsDualUse: true,
    description: 'GitHub CI/CD build, lint, and test runners.',
  }),
  circleci: Object.freeze({
    id: 'circleci',
    label: 'CircleCI',
    category: 'ci',
    vaultProviders: Object.freeze(['circleci']),
    defaultUnit: 'credits',
    supportsDualUse: false,
    description: 'CircleCI build and continuous integration pipelines.',
  }),
  gitlab_ci: Object.freeze({
    id: 'gitlab_ci',
    label: 'GitLab CI',
    category: 'ci',
    vaultProviders: Object.freeze(['gitlab']),
    defaultUnit: 'minutes',
    supportsDualUse: true,
    description: 'GitLab CI runners for building and compiling repositories.',
  }),
  buildkite: Object.freeze({
    id: 'buildkite',
    label: 'Buildkite',
    category: 'ci',
    vaultProviders: Object.freeze(['buildkite']),
    defaultUnit: 'jobs',
    supportsDualUse: false,
    supportsSelfHostedRemoteAgents: true,
    defaultQueuePrefix: 'atax-remote',
    description: 'Hybrid CI/CD pipelines across Buildkite free-tier cloud and self-hosted ATAX Remote worker agents.',
  }),
  semaphore: Object.freeze({
    id: 'semaphore',
    label: 'Semaphore CI',
    category: 'ci',
    vaultProviders: Object.freeze(['semaphore']),
    defaultUnit: 'minutes',
    supportsDualUse: false,
    description: 'High-speed cloud CI/CD pipelines with Linux, macOS, and Docker execution.',
  }),
  appveyor: Object.freeze({
    id: 'appveyor',
    label: 'AppVeyor',
    category: 'ci',
    vaultProviders: Object.freeze(['appveyor']),
    defaultUnit: 'minutes',
    supportsDualUse: false,
    description: 'Hosted Windows, Linux, and macOS CI/CD builds across external Git repositories.',
  }),
  azure_devops: Object.freeze({
    id: 'azure_devops',
    label: 'Azure Pipelines',
    category: 'ci',
    vaultProviders: Object.freeze(['azure_devops']),
    defaultUnit: 'minutes',
    supportsDualUse: false,
    description: 'Microsoft-hosted and self-hosted CI/CD pipelines for GitHub and Azure Repos.',
  }),
  gitea_actions: Object.freeze({
    id: 'gitea_actions',
    label: 'Gitea Actions',
    category: 'ci',
    vaultProviders: Object.freeze(['gitea']),
    defaultUnit: 'minutes',
    supportsDualUse: true,
    description: 'GitHub-Actions-compatible CI/CD workflows running on Gitea Cloud or self-hosted Gitea runners.',
  }),
  fmrl_bridge: Object.freeze({
    id: 'fmrl_bridge',
    label: 'FMRL Public CI Bridge (Explicit User-Approved Last Resort)',
    category: 'ci',
    vaultProviders: Object.freeze(['github']),
    defaultUnit: 'runs',
    supportsDualUse: false,
    lastResortOnly: true,
    retiredAsGeneralRouter: true,
    requiresExplicitUserApproval: true,
    fencedToFurnaceOnly: true,
    preferenceRank: 999,
    minRetentionDays: 7,
    minRetentionHours: 168,
    minPrRunsBeforeDelete: 2000,
    description: 'Retired as a general router; retained strictly as an explicitly user-approved, strongly fenced last-resort public FMRL-* CI bridge inside Ferna Furnaces. Only permitted after all eligible Gravity-routed CI providers across all accounts are exhausted. Retained for at least 7 days AND 2,000 PR runs before deletion.',
  }),
  docker: Object.freeze({
    id: 'docker',
    label: 'Docker Engine',
    category: 'container',
    vaultProviders: Object.freeze(['docker', 'dockerhub']),
    defaultUnit: 'containers',
    supportsDualUse: true,
    description: 'Containerized dev/build environments (usable in both Ferna & Terra).',
  }),
  codespaces: Object.freeze({
    id: 'codespaces',
    label: 'GitHub Codespaces',
    category: 'container',
    vaultProviders: Object.freeze(['github', 'codespaces']),
    defaultUnit: 'core_hours',
    supportsDualUse: false,
    description: 'Cloud dev containers for editing and compiling code. Stop after work; minimum 3-day (72h) age enforced before deletion.',
  }),
  gitpod: Object.freeze({
    id: 'gitpod',
    label: 'Gitpod',
    category: 'container',
    vaultProviders: Object.freeze(['gitpod']),
    defaultUnit: 'hours',
    supportsDualUse: false,
    description: 'Ephemeral cloud development workspaces.',
  }),
  e2b: Object.freeze({
    id: 'e2b',
    label: 'E2B Sandbox',
    category: 'container',
    vaultProviders: Object.freeze(['e2b']),
    defaultUnit: 'credits_usd',
    supportsDualUse: true,
    description: 'Isolated cloud VM/code execution sandboxes usable in both Ferna Furnaces (app dev & compute) and Terra Burrows (deployment/runtime).',
  }),
  daytona: Object.freeze({
    id: 'daytona',
    label: 'Daytona',
    category: 'container',
    vaultProviders: Object.freeze(['daytona']),
    defaultUnit: 'credits_usd',
    supportsDualUse: true,
    description: 'Managed cloud sandboxes and dev environments usable in both Ferna Furnaces (app dev & compute) and Terra Burrows (preview/app deployment).',
  }),
  snapdeploy: Object.freeze({
    id: 'snapdeploy',
    label: 'SnapDeploy',
    category: 'container',
    vaultProviders: Object.freeze(['snapdeploy']),
    defaultUnit: 'instance_hours',
    supportsDualUse: true,
    description: 'Serverless container cloud platform usable in both Ferna Furnaces (app dev & compute) and Terra Burrows (deployment/runtime).',
  }),
  modal: Object.freeze({
    id: 'modal',
    label: 'Modal Compute',
    category: 'container',
    vaultProviders: Object.freeze(['modal']),
    defaultUnit: 'credits',
    supportsDualUse: true,
    description: 'Serverless GPU/CPU build and compute containers.',
  }),
  atax_remote: Object.freeze({
    id: 'atax_remote',
    label: 'ATAX Remote Worker',
    category: 'worker',
    vaultProviders: Object.freeze(['atax_remote']),
    defaultUnit: 'slots',
    supportsDualUse: true,
    supportsBuildkiteAgent: true,
    buildkiteAgentQueuePrefix: 'atax-remote',
    description: 'Paired local/remote machine running ATAX Remote and Buildkite agent for native builds, CI/CD, and editing.',
  }),
  ssh_worker: Object.freeze({
    id: 'ssh_worker',
    label: 'SSH Dev Worker',
    category: 'worker',
    vaultProviders: Object.freeze(['ssh', 'vps']),
    defaultUnit: 'slots',
    supportsDualUse: true,
    description: 'Dedicated remote Linux/macOS build host over SSH.',
  }),
  supabase_edge_functions: Object.freeze({
    id: 'supabase_edge_functions',
    label: 'Supabase Edge Functions',
    category: 'worker',
    vaultProviders: Object.freeze(['supabase']),
    defaultUnit: 'invocations',
    supportsDualUse: true,
    lowResourceFallback: true,
    description: 'Database-backed serverless Deno edge functions usable in both Ferna & Terra for small/trivial tasks and low-resource compute fallback.',
  }),
  neon_edge_compute: Object.freeze({
    id: 'neon_edge_compute',
    label: 'Neon Serverless Compute',
    category: 'worker',
    vaultProviders: Object.freeze(['neon']),
    defaultUnit: 'compute_hours',
    supportsDualUse: true,
    lowResourceFallback: true,
    description: 'Database-backed Neon serverless compute usable in both Ferna & Terra for lightweight tasks and low-resource fallback.',
  }),
  firebase_functions: Object.freeze({
    id: 'firebase_functions',
    label: 'Firebase Cloud Functions',
    category: 'worker',
    vaultProviders: Object.freeze(['firebase']),
    defaultUnit: 'invocations',
    supportsDualUse: true,
    lowResourceFallback: true,
    description: 'Database-backed Firebase serverless functions usable in both Ferna & Terra for lightweight tasks and low-resource fallback.',
  }),
  turso_edge: Object.freeze({
    id: 'turso_edge',
    label: 'Turso Edge Compute',
    category: 'worker',
    vaultProviders: Object.freeze(['turso']),
    defaultUnit: 'requests',
    supportsDualUse: true,
    lowResourceFallback: true,
    description: 'Database-backed Turso edge compute usable in both Ferna & Terra for small/trivial tasks and low-resource fallback.',
  }),
});

export function normalizeFernaSlug(raw, fallback = 'furnace') {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || fallback;
}

export function normalizeFernaProvider(rawProvider, categoryHint = null) {
  const key = String(rawProvider || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!key) return null;
  if (FERNA_PROVIDER_CATALOG[key]) return key;
  if (key === 'github') return categoryHint === 'container' ? 'codespaces' : 'github_actions';
  if (key === 'fmrl' || key === 'github_fmrl' || key === 'fmrl_bridge') return 'fmrl_bridge';
  if (key === 'gitlab') return 'gitlab_ci';
  if (key === 'gitea' || key === 'gitea_ci') return 'gitea_actions';
  if (key === 'semaphore_ci') return 'semaphore';
  if (key === 'appveyor_ci') return 'appveyor';
  if (key === 'azure_pipelines') return 'azure_devops';
  if (key === 'buildkite_cloud' || key === 'buildkite_remote_agent') return 'buildkite';
  if (key === 'dockerhub') return 'docker';
  if (key === 'remote' || key === 'local_worker' || key === 'remote_worker') return 'atax_remote';
  if (key === 'supabase' || key === 'supabase_edge' || key === 'supabase_functions') return 'supabase_edge_functions';
  if (key === 'neon' || key === 'neon_edge' || key === 'neon_serverless') return 'neon_edge_compute';
  if (key === 'firebase' || key === 'firebase_cloud_functions') return 'firebase_functions';
  if (key === 'turso') return 'turso_edge';
  return null;
}

export function mapVaultProviderToFernaProviders(vaultProviderId) {
  const raw = String(vaultProviderId || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!raw) return [];
  const matches = [];
  for (const spec of Object.values(FERNA_PROVIDER_CATALOG)) {
    if (spec.id === raw || spec.vaultProviders.includes(raw)) {
      matches.push(spec);
    }
  }
  return matches;
}

export function validateFurnaceInput(input = {}) {
  const errors = [];
  const name = String(input.name || '').trim();
  if (!name) errors.push('Furnace name is required.');
  const status = String(input.status || 'ready').trim().toLowerCase();
  if (!FERNA_FURNACE_STATUSES.includes(status)) {
    errors.push(`Unsupported furnace status "${status}".`);
  }
  return { ok: errors.length === 0, errors };
}

export function validateFernaShardInput(input = {}) {
  const errors = [];
  const category = String(input.category || '').trim().toLowerCase();
  if (!FERNA_SHARD_CATEGORIES.includes(category)) {
    errors.push(`Ferna shard category must be one of: ${FERNA_SHARD_CATEGORIES.join(', ')}.`);
  }
  const provider = normalizeFernaProvider(input.provider, category);
  if (!provider) {
    errors.push(`Unsupported Ferna provider "${input.provider || ''}".`);
  } else if (FERNA_PROVIDER_CATALOG[provider].category !== category) {
    errors.push(`Provider "${provider}" belongs to category "${FERNA_PROVIDER_CATALOG[provider].category}", not "${category}".`);
  }
  if (category === 'worker' && provider === 'atax_remote' && !String(input.remoteWorkerId || input.remote_worker_id || '').trim()) {
    errors.push('ATAX Remote worker shard requires remoteWorkerId.');
  }
  return { ok: errors.length === 0, errors, normalizedProvider: provider };
}

export function calculateFurnaceUsage(shards = []) {
  const activeShards = shards.filter((s) => s && s.enabled !== false);
  const byCategory = { ci: 0, container: 0, worker: 0 };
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


export const FERNA_FURNACE_NODE_KIND = 'ferna_furnace';
export const FERNA_FURNACE_NODE_OPERATIONS = Object.freeze([
  'run',
  'build',
  'attach_repo',
  'exec_script',
  'inspect',
]);
export const FERNA_COMPATIBLE_INPUT_TYPES = Object.freeze([
  'hydra_repo',
  'hydra_folder',
  'hydra_file',
  'hydra_script',
  'brain_context',
  'repo_url',
]);

export function validateFernaFurnaceNode(node) {
  const errors = [];
  if (!node || typeof node !== 'object') {
    return { valid: false, errors: ['Ferna Furnace node must be an object.'] };
  }
  const id = typeof node.id === 'string' && node.id.trim() ? node.id.trim() : '(unnamed)';
  const op = typeof node.operation === 'string' && node.operation.trim()
    ? node.operation.trim().toLowerCase()
    : 'run';
  if (!FERNA_FURNACE_NODE_OPERATIONS.includes(op)) {
    errors.push(`Ferna Furnace node "${id}" has invalid operation "${node.operation}". Expected one of: ${FERNA_FURNACE_NODE_OPERATIONS.join(', ')}.`);
  }
  if (op !== 'inspect' && !String(node.furnaceId || node.furnaceName || '').trim()) {
    errors.push(`Ferna Furnace node "${id}" requires furnaceId or furnaceName.`);
  }
  return { valid: errors.length === 0, errors };
}

export const FERNA_DEV_CAPABILITY_PATTERNS = Object.freeze([
  /\bferna\b/,
  /\bfurnace\b/,
  /\bbuildkite\b/,
  /\bsemaphore(?:[-_\s]?ci)?\b/,
  /\bappveyor\b/,
  /\bgitea(?:[-_\s]?actions)?\b/,
  /\bazure[-_\s]?(?:devops|pipelines)\b/,
  /\bcircleci\b/,
  /\bgitlab[-_\s]?ci\b/,
  /\bcodespaces?\b/,
  /\bgithub[-_\s]?(?:actions|ci|repo|pr|branch|pull[-_\s]?request|commit|code)\b/,
  /\b(?:ci[-_/\s]?cd|continuous[-_\s]?integration)\b/,
  /\b(?:dev[-_\s]?env|development[-_\s]?environment|software[-_\s]?dev(?:elopment)?|code[-_\s]?build|compile|linter|typecheck|unit[-_\s]?test|repo[-_\s]?tool|skipo)\b/,
  /\batax_(?:ferna|ci|buildkite|github_(?:branch|file|pull_request|commit|codespace|workflow|check_runs|job_logs)|compute_local)(?:_|\b)/,
]);

/**
 * Classifies whether a stock or user-defined capability (skills, scripts,
 * repositories, CI, build/compile/test tooling) belongs under Ferna-category
 * Workflow nodes.
 */
export function isSoftwareDevelopmentCapability(capability) {
  if (!capability || typeof capability !== 'object') return false;
  const slug = String(capability.slug || capability.id || '').toLowerCase();
  const name = String(capability.name || '').toLowerCase();
  const description = String(capability.description || '').toLowerCase();
  const category = String(capability.moduleCategory || capability.workflowModuleCategory || '').toLowerCase();
  if (category === 'ferna') return true;
  if (['agora', 'neura', 'hydra', 'terra'].includes(category)) return false;

  const haystack = `${slug} ${name} ${description}`;
  if (FERNA_DEV_CAPABILITY_PATTERNS.some((re) => re.test(haystack))) {
    return true;
  }
  const hasRepos = Array.isArray(capability.repos) && capability.repos.length > 0;
  const hasScripts = Array.isArray(capability.scripts) && capability.scripts.length > 0;
  const hasEndpoints = Array.isArray(capability.endpoints) && capability.endpoints.length > 0;
  const hasMcp = Array.isArray(capability.mcpServers) && capability.mcpServers.length > 0;
  if ((hasRepos || hasScripts) && !hasEndpoints && !hasMcp) {
    return true;
  }
  return false;
}
