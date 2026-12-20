/**
 * tools/atax-mcp/fmrl-orchestrator.mjs
 * Multi-Cloud FMRL (Zero-Local-Machine Cloud Development Substrate) Orchestrator.
 *
 * Coordinates a complete zero-local-machine development loop with automatic quota-aware
 * account rotation, active concurrency spreading, per-cycle burn tracking, and failover across:
 *   1. CI & Test Plane: CircleCI, GitLab (+ push-mirror bridge), Azure DevOps, Bitbucket, GitHub Actions, FMRL-* bridge
 *   2. Preview & Build Deploy Plane: Cloudflare Workers/Pages, Vercel, Fly.io, Render, Northflank, Railway, Koyeb
 *   3. Ephemeral Preview Database Plane: Neon (serverless Postgres branches), Supabase (preview branches)
 *   4. Interactive Cloud Shell, Ephemeral Dev Workspaces & Headless Debug Plane:
 *      Google Cloud Shell, Fly.io Firecracker microVMs, Render/Northflank/Railway containers,
 *      Cloudflare Browser Rendering & Playwright probes
 *   5. AI Repair & Verification Plane: Google AI Studio, Groq, Cerebras, Hugging Face, Together, NVIDIA, OpenRouter
 */
import {
  allocateCiExecution,
  buildCiAccountInventory,
  buildCiQuotaMap,
  detectPushMirrorCiBridge,
  executeCiWithFailover,
} from './ci-allocator.mjs';
import {
  selectRotatedAccount,
  defaultAccountRotatorState,
  applyRotatorStateToAccounts,
} from './account-rotator.mjs';
import {
  CODESPACE_MIN_DELETE_AGE_DAYS,
  CODESPACE_MIN_DELETE_AGE_HOURS,
  CODESPACES_FREE_TIER_QUOTA,
  estimateCoreHoursPerHour,
} from './github-codespaces.mjs';
import { CODESPACE_LIFECYCLE_STAGES } from './github-codespaces-lifecycle.mjs';

/**
 * Explicit separation of GitHub execution planes inside FMRL.
 * Never combine these into a single generic GitHub execution provider.
 */
export const GITHUB_EXECUTION_PLANES = Object.freeze({
  github_actions: {
    id: 'github_actions',
    label: 'GitHub Actions',
    capability: 'ci_cd',
    role: 'automated_ci',
    description: 'Automated CI, linting, testing, and release workflows on hosted runners (public repos free; private repos metered).',
    operations: ['atax_ci_run', 'atax_github_workflow_dispatch', 'atax_github_workflow_runs', 'atax_github_check_runs'],
  },
  github_codespaces: {
    id: 'github_codespaces',
    label: 'GitHub Codespaces',
    element: 'ferna',
    furnaceUnit: 'Furnace',
    capability: 'codespaces',
    role: 'interactive_cloud_development',
    description: 'Independently provisioned Linux development computers inside Ferna/Furnace with remote SSH/bridge execution. Stop after work; never delete until at least 3 days (72 hours) old to protect GitHub accounts.',
    freeTierAllowance: CODESPACES_FREE_TIER_QUOTA,
    operations: [
      'atax_github_codespace_create',
      'atax_github_codespace_list',
      'atax_github_codespace_inspect',
      'atax_github_codespace_start',
      'atax_github_codespace_stop',
      'atax_github_codespace_delete',
      'atax_github_codespace_publish',
      'atax_github_codespace_exec',
      'atax_github_codespace_reconcile',
    ],
  },
  github_fmrl: {
    id: 'github_fmrl',
    label: 'GitHub Disposable FMRL Bridge (Last-Ditch Only)',
    element: 'ferna',
    furnaceUnit: 'Furnace',
    capability: 'ci_cd',
    role: 'disposable_private_ci_bridge',
    lastResortOnly: true,
    description: 'Absolute last-ditch (lowest preference) disposable public FMRL-* CI bridge inside Ferna/Furnace. Use ONLY after local workers, external CI providers (CircleCI, GitLab, Azure DevOps, Bitbucket), and direct GitHub Actions across all configured accounts are unavailable or exhausted.',
    operations: ['atax_fmrl_create_run_dispose', 'atax_fmrl_get_status'],
  },
});

export const CLOUD_SANDBOX_PROVIDERS = Object.freeze([
  'daytona',
  'modal',
  'e2b',
  'blaxel',
  'fly',
  'northflank',
  'railway',
]);

export const SCARCE_INTERACTIVE_CLOUD_PROVIDERS = Object.freeze([
  'google_cloud',
  'oracle_cloud',
]);

export const FMRL_WORKLOAD_CLASSES = Object.freeze({
  ci_standard: {
    id: 'ci_standard',
    label: 'Standard CI / Build / Test / Validation',
    requiresLocalMachine: false,
    priorityOrder: ['abundant_ci', 'external_ci', 'github_actions', 'cloud_sandbox', 'github_fmrl', 'local_daemon'],
    codespacesAllowed: false,
    description:
      'Automated builds, linting, unit/integration tests, and validation. Routes to Tier 1 abundant CI providers (CircleCI, GitLab, Azure DevOps, Bitbucket, GitHub Actions) and never consumes scarce GitHub Codespaces core-hours or local compute.',
  },
  local_machine_cli: {
    id: 'local_machine_cli',
    label: 'Interactive CLI / Sandbox / Coding Workspace (Cloud-First)',
    requiresLocalMachine: false,
    priorityOrder: ['cloud_sandbox', 'scarce_interactive_cloud', 'github_codespaces', 'local_daemon'],
    codespacesAllowed: true,
    description:
      'Interactive CLI, shell, and coding tasks. Cloud-first scarcity-tiered routing: Tier 2 cloud sandboxes (Daytona, Modal, E2B, Blaxel, Fly, Northflank, Railway) FIRST -> Tier 3 scarce interactive cloud (GitHub Codespaces, Google Cloud Shell, Oracle Cloud VM) ONLY when Tier 2 is unavailable -> Tier 4 local compute (local_daemon) minimized to fallback or explicit requires_local_only tasks.',
  },
});

export const FMRL_EXECUTION_PRIORITY_POLICY = Object.freeze({
  version: '2026-12-cloud-first-scarcity-tiered-v2',
  rules: Object.freeze([
    'Tier 1 (abundant_ci / abundant_serverless): Standard CI, builds, tests, previews, and stateless jobs use CircleCI, GitHub Actions, GitLab, Azure DevOps, Bitbucket, Cloudflare, Vercel, Render, Hugging Face Spaces, SnapDeploy, and Koyeb without burning Codespaces or local compute.',
    'Tier 2 (cloud_sandbox): Isolated code execution, container jobs, and interactive agent CLI/coding tasks prioritize Daytona, Modal, E2B, Blaxel, Fly, Northflank, and Railway before touching scarce interactive cloud quotas or local compute.',
    'Tier 3 (scarce_interactive_cloud): GitHub Codespaces (120 core-hrs/mo), Google Cloud Shell (50 hrs/wk), and Oracle Cloud VMs are used sparingly when Tier 1/2 cannot satisfy the workload or are unavailable/exhausted.',
    'Tier 4 (local_compute): Local machine compute (local_daemon / ATAX Remote) is minimized and used only as last-resort fallback when cloud tiers are unavailable/exhausted or when requiresLocalOnly is explicitly true.',
  ]),
  workloadClasses: FMRL_WORKLOAD_CLASSES,
});

function normalizePlatform(raw) {
  const v = String(raw || '').trim().toLowerCase();
  if (!v || v === 'any') return null;
  if (v === 'macos' || v === 'osx' || v === 'mac') return 'darwin';
  if (v === 'ubuntu' || v === 'debian' || v === 'alpine') return 'linux';
  if (v === 'windows' || v === 'win') return 'win32';
  return v;
}

function normalizeArch(raw) {
  const v = String(raw || '').trim().toLowerCase();
  if (!v || v === 'any') return null;
  if (v === 'amd64' || v === 'x86_64') return 'x64';
  if (v === 'aarch64') return 'arm64';
  return v;
}

/**
 * Deterministically evaluates connected ATAX local workers (local_daemon) for a local-machine/CLI workload.
 * Preference order: online & not offline/draining -> matches platform/arch/capabilities -> idle before busy -> cpus desc -> worker_id asc.
 */
export function selectBestLocalWorker(
  localWorkers = [],
  {
    requiredCapabilities = [],
    requiredPlatform = null,
    requiredArch = null,
    allowBusy = true,
  } = {},
) {
  const list = Array.isArray(localWorkers) ? localWorkers : [];
  const reqPlatform = normalizePlatform(requiredPlatform);
  const reqArch = normalizeArch(requiredArch);
  const reqCaps = Array.isArray(requiredCapabilities)
    ? requiredCapabilities.map((c) => String(c || '').trim().toLowerCase()).filter(Boolean)
    : [];

  const onlineWorkers = [];
  const eligibleIdle = [];
  const eligibleBusy = [];
  const rejectedWorkers = [];

  for (const w of list) {
    if (!w || !w.worker_id) continue;
    const status = String(w.status || '').toLowerCase();
    const isOnline = Boolean(w.online) && status !== 'offline' && status !== 'draining';
    if (!isOnline) {
      rejectedWorkers.push({
        worker_id: w.worker_id,
        status: w.status || 'offline',
        online: Boolean(w.online),
        reasons: [status === 'draining' ? 'worker_draining' : 'worker_offline'],
      });
      continue;
    }
    onlineWorkers.push(w);

    const reasons = [];
    const wPlatform = normalizePlatform(w.platform);
    const wArch = normalizeArch(w.arch);
    const wCaps = new Set(
      (Array.isArray(w.capabilities) ? w.capabilities : []).map((c) => String(c || '').trim().toLowerCase()),
    );

    if (reqPlatform && wPlatform && wPlatform !== reqPlatform) {
      reasons.push(`platform_mismatch:${wPlatform}!=${reqPlatform}`);
    }
    if (reqArch && wArch && wArch !== reqArch) {
      reasons.push(`arch_mismatch:${wArch}!=${reqArch}`);
    }
    for (const cap of reqCaps) {
      if (!wCaps.has(cap)) {
        reasons.push(`missing_capability:${cap}`);
      }
    }

    if (reasons.length > 0) {
      rejectedWorkers.push({
        worker_id: w.worker_id,
        status: w.status || 'unknown',
        online: true,
        reasons,
      });
      continue;
    }

    const isIdle = status === 'idle' && !w.current_job_id;
    if (isIdle) {
      eligibleIdle.push(w);
    } else {
      eligibleBusy.push(w);
    }
  }

  const sortWorkers = (a, b) => {
    const cpuDiff = Number(b.cpus || 0) - Number(a.cpus || 0);
    if (cpuDiff !== 0) return cpuDiff;
    return String(a.worker_id || '').localeCompare(String(b.worker_id || ''));
  };
  eligibleIdle.sort(sortWorkers);
  eligibleBusy.sort(sortWorkers);

  let selected = null;
  let queuedBehindActiveJob = false;
  let fallbackReason = null;

  if (eligibleIdle.length > 0) {
    selected = eligibleIdle[0];
  } else if (allowBusy && eligibleBusy.length > 0) {
    selected = eligibleBusy[0];
    queuedBehindActiveJob = true;
  } else if (onlineWorkers.length === 0) {
    fallbackReason = 'no_online_local_worker';
  } else if (eligibleBusy.length > 0 && !allowBusy) {
    fallbackReason = 'all_local_workers_busy';
  } else {
    fallbackReason = 'local_worker_capability_mismatch';
  }

  const summarizeWorker = (w, queued = false) =>
    w
      ? {
          worker_id: w.worker_id,
          hostname: w.hostname || '',
          platform: w.platform || '',
          arch: w.arch || '',
          cpus: Number(w.cpus || 1),
          status: w.status || 'idle',
          online: Boolean(w.online),
          capabilities: Array.isArray(w.capabilities) ? w.capabilities : [],
          workspace_root: w.workspace_root || '',
          queuedBehindActiveJob: queued,
        }
      : null;

  return {
    selected: summarizeWorker(selected, queuedBehindActiveJob),
    queuedBehindActiveJob,
    onlineCount: onlineWorkers.length,
    idleCount: eligibleIdle.length,
    busyCount: eligibleBusy.length,
    eligibleCount: eligibleIdle.length + (allowBusy ? eligibleBusy.length : 0),
    rejectedWorkers,
    fallbackReason,
  };
}

function deriveRepoName(repository) {
  const clean = String(repository || '').trim().split('/').pop() || 'workspace';
  return clean.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 100) || 'workspace';
}

function deriveRepoUrl(repository, sourceProvider = 'github') {
  if (!repository) return null;
  const raw = String(repository).trim();
  if (/^https?:\/\//i.test(raw) || raw.startsWith('git@')) return raw;
  if (sourceProvider === 'gitlab') return `https://gitlab.com/${raw}.git`;
  if (sourceProvider === 'bitbucket') return `https://bitbucket.org/${raw}.git`;
  return `https://github.com/${raw}.git`;
}

/**
 * Deterministically plans local-machine / CLI execution:
 *   1. Connected online ATAX local workers (local_daemon) FIRST to save GitHub Codespaces tokens
 *   2. GitHub Codespaces (github_codespaces) ONLY as fallback when no eligible online local worker is available
 *      (or when explicitly forced via forceCodespaces: true).
 */
export function buildLocalMachineWorkspacePlan(
  accounts = [],
  {
    localWorkers = [],
    repository = null,
    branch = 'main',
    ref = null,
    sourceProvider = 'github',
    requiredCapabilities = [],
    requiredPlatform = null,
    requiredArch = null,
    allowBusyLocalWorkerQueue = true,
    requiresLocalOnly = false,
    forceCodespaces = false,
    machine = 'basicLinux32gb',
    idleTimeoutMinutes = CODESPACES_FREE_TIER_QUOTA.default_idle_timeout_minutes,
    rotatorState = defaultAccountRotatorState,
    nowMs = Date.now(),
  } = {},
) {
  // Tier 2: Cloud Agent Sandboxes (Daytona, Modal, E2B, Blaxel, Fly, Northflank, Railway)
  const sandboxShellSel = selectRotatedAccount(
    accounts,
    'cloud_shell',
    {
      operationClass: 'operate',
      allowedProviders: [...CLOUD_SANDBOX_PROVIDERS],
      preferredProviders: [...CLOUD_SANDBOX_PROVIDERS],
    },
    { state: rotatorState, nowMs },
  );
  const sandboxContainerSel = sandboxShellSel.selected
    ? sandboxShellSel
    : selectRotatedAccount(
        accounts,
        'containers',
        {
          operationClass: 'operate',
          allowedProviders: [...CLOUD_SANDBOX_PROVIDERS],
          preferredProviders: [...CLOUD_SANDBOX_PROVIDERS],
        },
        { state: rotatorState, nowMs },
      );
  const cloudSandboxSel = sandboxContainerSel.selected
    ? sandboxContainerSel
    : selectRotatedAccount(
        accounts,
        'compute',
        {
          operationClass: 'operate',
          allowedProviders: [...CLOUD_SANDBOX_PROVIDERS],
          preferredProviders: [...CLOUD_SANDBOX_PROVIDERS],
        },
        { state: rotatorState, nowMs },
      );

  // Tier 3: Scarce Interactive Cloud (GitHub Codespaces, Google Cloud Shell, Oracle Cloud VM)
  const codespacesPlan = buildCodespacesWorkspacePlan(accounts, {
    repository,
    branch,
    ref,
    machine,
    idleTimeoutMinutes,
    rotatorState,
    nowMs,
  });
  const scarceCloudShellSel = selectRotatedAccount(
    accounts,
    'cloud_shell',
    {
      operationClass: 'operate',
      allowedProviders: ['google_cloud'],
      preferredProviders: ['google_cloud'],
    },
    { state: rotatorState, nowMs },
  );
  const scarceVmSel = scarceCloudShellSel.selected
    ? scarceCloudShellSel
    : selectRotatedAccount(
        accounts,
        'vm',
        {
          operationClass: 'operate',
          allowedProviders: ['oracle_cloud'],
          preferredProviders: ['oracle_cloud'],
        },
        { state: rotatorState, nowMs },
      );

  // Tier 4: Local Compute (minimized; fallback or explicit requiresLocalOnly)
  const localEval = selectBestLocalWorker(localWorkers, {
    requiredCapabilities,
    requiredPlatform,
    requiredArch,
    allowBusy: allowBusyLocalWorkerQueue,
  });

  const repoUrl = deriveRepoUrl(repository, sourceProvider);
  const repoName = deriveRepoName(repository);
  const localInvocation = localEval.selected
    ? {
        module: 'atax_module_workers',
        operation: 'atax_compute_local_job_submit',
        input: {
          ...(repoUrl ? { repoUrl } : {}),
          repoName,
          ref: ref || branch || 'main',
          workerId: localEval.selected.worker_id,
          steps: [{ name: 'cli-task', cmd: 'echo "Replace with target CLI/build command"' }],
        },
      }
    : null;

  const cloudSandboxInvocation = cloudSandboxSel.selected
    ? {
        module: 'atax_module_settings',
        operation: 'atax_compute_request',
        input: {
          capability: cloudSandboxSel.capability,
          preferred_providers: [cloudSandboxSel.selected.provider],
          explicit_account: {
            provider: cloudSandboxSel.selected.provider,
            alias: cloudSandboxSel.selected.alias,
          },
        },
      }
    : null;

  const scarceCloudInvocation = scarceVmSel.selected
    ? {
        module: 'atax_module_settings',
        operation: 'atax_compute_request',
        input: {
          capability: scarceVmSel.capability,
          preferred_providers: [scarceVmSel.selected.provider],
          explicit_account: {
            provider: scarceVmSel.selected.provider,
            alias: scarceVmSel.selected.alias,
          },
        },
      }
    : null;

  const hasCloudSandbox = Boolean(cloudSandboxSel.selected);
  const hasCodespaces = Boolean(codespacesPlan.selectedAccount);
  const hasScarceInteractive = Boolean(scarceVmSel.selected);
  const hasLocalWorker = Boolean(localEval.selected);

  let selectedPlane = 'none';
  let selectedTier = 'NONE_ELIGIBLE';
  let serviceTier = null;
  let grossProviderPool = null;
  let fallbackUsed = false;
  let fallbackReason = null;
  let primaryInvocation = null;
  let fallbackInvocation = null;

  if (requiresLocalOnly) {
    if (hasLocalWorker) {
      selectedPlane = 'local_daemon';
      selectedTier = 'TIER_4_LOCAL_COMPUTE_PINNED';
      serviceTier = 'local_compute';
      primaryInvocation = localInvocation;
      fallbackInvocation = cloudSandboxInvocation || codespacesPlan.mcpInvocations?.create || null;
    } else {
      selectedPlane = 'none';
      selectedTier = 'NONE_ELIGIBLE';
      fallbackReason = localEval.fallbackReason || 'requires_local_only_no_eligible_worker';
    }
  } else if (forceCodespaces && hasCodespaces) {
    selectedPlane = 'github_codespaces';
    selectedTier = 'TIER_3_SCARCE_INTERACTIVE_CLOUD';
    serviceTier = 'scarce_interactive_cloud';
    grossProviderPool = codespacesPlan.gross_provider_pool || null;
    fallbackReason = 'explicit_codespaces_override';
    primaryInvocation = codespacesPlan.mcpInvocations?.create || null;
    fallbackInvocation = cloudSandboxInvocation || localInvocation;
  } else if (hasCloudSandbox) {
    selectedPlane = 'cloud_sandbox';
    selectedTier = 'TIER_2_CLOUD_SANDBOX';
    serviceTier = 'cloud_sandbox';
    grossProviderPool = cloudSandboxSel.gross_provider_pool || null;
    primaryInvocation = cloudSandboxInvocation;
    fallbackInvocation = codespacesPlan.mcpInvocations?.create || scarceCloudInvocation || localInvocation;
  } else if (hasCodespaces) {
    selectedPlane = 'github_codespaces';
    selectedTier = 'TIER_3_SCARCE_INTERACTIVE_CLOUD';
    serviceTier = 'scarce_interactive_cloud';
    grossProviderPool = codespacesPlan.gross_provider_pool || null;
    fallbackUsed = true;
    fallbackReason = 'no_cloud_sandbox_available_using_scarce_interactive_cloud';
    primaryInvocation = codespacesPlan.mcpInvocations?.create || null;
    fallbackInvocation = scarceCloudInvocation || localInvocation;
  } else if (hasScarceInteractive) {
    selectedPlane = 'scarce_interactive_cloud';
    selectedTier = 'TIER_3_SCARCE_INTERACTIVE_CLOUD';
    serviceTier = 'scarce_interactive_cloud';
    grossProviderPool = scarceVmSel.gross_provider_pool || null;
    fallbackUsed = true;
    fallbackReason = 'no_cloud_sandbox_available_using_scarce_interactive_cloud';
    primaryInvocation = scarceCloudInvocation;
    fallbackInvocation = localInvocation;
  } else if (hasLocalWorker) {
    selectedPlane = 'local_daemon';
    selectedTier = 'TIER_4_LOCAL_COMPUTE';
    serviceTier = 'local_compute';
    fallbackUsed = true;
    fallbackReason = 'no_cloud_sandbox_or_interactive_cloud_available';
    primaryInvocation = localInvocation;
    fallbackInvocation = null;
  } else {
    fallbackReason = localEval.fallbackReason || 'no_cloud_or_local_compute_available';
  }

  const cloudFirstApplied = !requiresLocalOnly;
  const localComputeMinimized = !requiresLocalOnly && selectedPlane !== 'local_daemon';

  return {
    workloadClass: 'local_machine_cli',
    priorityOrder: requiresLocalOnly
      ? ['local_daemon']
      : ['cloud_sandbox', 'scarce_interactive_cloud', 'github_codespaces', 'local_daemon'],
    selectedPlane,
    selectedTier,
    service_tier: serviceTier,
    gross_provider_pool: grossProviderPool,
    cloud_first_applied: cloudFirstApplied,
    local_compute_minimized: localComputeMinimized,
    codespacesTokensSaved: selectedPlane !== 'github_codespaces',
    fallbackUsed,
    fallbackReason,
    selectedCloudSandbox: selectedPlane === 'cloud_sandbox' ? summarizeSelection(cloudSandboxSel.selected) : null,
    selectedScarceInteractiveCloud:
      selectedPlane === 'scarce_interactive_cloud' ? summarizeSelection(scarceVmSel.selected) : null,
    onlineLocalWorkerCount: localEval.onlineCount,
    idleLocalWorkerCount: localEval.idleCount,
    busyLocalWorkerCount: localEval.busyCount,
    eligibleLocalWorkerCount: localEval.eligibleCount,
    selectedLocalWorker: selectedPlane === 'local_daemon' ? localEval.selected : null,
    rejectedLocalWorkers: localEval.rejectedWorkers,
    primaryInvocation,
    fallbackInvocation,
    codespacesFallback: codespacesPlan,
  };
}

export const FMRL_PLANES = Object.freeze({
  ci_test: {
    id: 'ci_test',
    label: 'CI & Automated Test Plane',
    capability: 'ci_cd',
    providers: ['circleci', 'gitlab', 'azure_devops', 'bitbucket', 'github'],
    description: 'Runs builds, lint, unit/integration tests, and security checks across rotated external CI accounts (plus GitLab/Bitbucket push-mirror bridges) before FMRL-* GitHub bridge.',
  },
  preview_deploy: {
    id: 'preview_deploy',
    label: 'Preview Build & Deploy Plane',
    capability: 'deploy',
    providers: ['cloudflare', 'vercel', 'render', 'huggingface', 'snapdeploy', 'koyeb', 'fly', 'northflank', 'railway'],
    description: 'Deploys ephemeral preview branches and serverless/container builds across Tier 1 abundant serverless/container providers (Cloudflare, Vercel, Render, Hugging Face Spaces, SnapDeploy, Koyeb) and Tier 2 sandboxes (Fly.io, Northflank, Railway) with account-agnostic env sync.',
  },
  preview_database: {
    id: 'preview_database',
    label: 'Ephemeral Preview Database Plane',
    capability: 'storage',
    providers: ['neon', 'supabase', 'turso'],
    description: 'Provisions isolated per-branch preview databases via Neon serverless Postgres branching, Supabase preview branches, or Turso ephemeral SQLite/libSQL databases.',
  },
  cloud_shell_debug: {
    id: 'cloud_shell_debug',
    label: 'Cloud Sandbox, Interactive Shell & Browser Debug Plane',
    capability: 'cloud_shell',
    fallbackCapability: 'containers',
    providers: ['daytona', 'modal', 'e2b', 'blaxel', 'fly', 'northflank', 'railway', 'huggingface', 'snapdeploy', 'render', 'koyeb', 'google_cloud', 'oracle_cloud', 'cloudflare'],
    description: 'Prioritizes Tier 2 cloud sandboxes (Daytona, Modal, E2B, Blaxel, Fly, Northflank, Railway) before Tier 3 scarce interactive cloud (Google Cloud Shell, Oracle Cloud VM), plus Cloudflare headless browser debugging.',
  },
  ai_repair: {
    id: 'ai_repair',
    label: 'AI Repair & Verification Plane',
    capability: 'inference',
    providers: ['google', 'groq', 'cerebras', 'huggingface', 'together', 'nvidia', 'openrouter'],
    description: 'Rotates LLM inference across configured AI accounts by remaining quota headroom and burn ledger for automated repair, log triage, and test synthesis.',
  },
});

const DEFAULT_PREVIEW_PROVIDERS = ['cloudflare', 'vercel', 'render', 'huggingface', 'snapdeploy', 'koyeb', 'fly', 'northflank', 'railway'];
const DEFAULT_DB_PROVIDERS = ['neon', 'supabase', 'turso'];
const DEFAULT_WORKSPACE_PROVIDERS = ['daytona', 'modal', 'e2b', 'blaxel', 'fly', 'northflank', 'railway', 'huggingface', 'snapdeploy', 'render', 'koyeb'];
const DEFAULT_DEBUG_PROVIDERS = ['daytona', 'modal', 'e2b', 'blaxel', 'fly', 'northflank', 'railway', 'google_cloud', 'oracle_cloud', 'render', 'cloudflare'];
const DEFAULT_INFERENCE_PROVIDERS = ['google', 'groq', 'cerebras', 'huggingface', 'together', 'nvidia', 'openrouter'];

function summarizeSelection(sel) {
  if (!sel) return null;
  return {
    provider: sel.provider,
    alias: sel.alias,
    weight: sel.weight,
    service_tier: sel.service_tier ?? null,
    pool_abundance_factor: sel.pool_abundance_factor ?? 1.0,
    gross_provider_pool: sel.gross_provider_pool ?? null,
    remaining_native_quota: sel.remaining_native_quota ?? null,
    quota_total: sel.quota_total ?? null,
    unit: sel.unit ?? 'units',
    confidence: sel.confidence ?? 'unavailable',
    dispatch_count: sel.dispatch_count ?? 0,
    reason: sel.reason,
  };
}

function sanitizeBranchSlug(branch = 'main') {
  return String(branch || 'main')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'main';
}

function buildScalingDiagnostics(accounts = [], ciInventory = null, nowMs = Date.now()) {
  const list = Array.isArray(accounts) ? accounts : [];
  const staleQuotaAccounts = [];
  const unavailableQuotaAccounts = [];
  const exhaustedOrBlockedAccounts = [];
  const providersPresent = new Set();

  for (const acc of list) {
    if (!acc || !acc.provider || !acc.alias) continue;
    providersPresent.add(acc.provider);
    if (acc.enabled === false) {
      exhaustedOrBlockedAccounts.push({ provider: acc.provider, alias: acc.alias, reason: 'account_disabled' });
      continue;
    }
    const snaps = Object.values(acc.usageSnapshots || {});
    if (snaps.length === 0) {
      unavailableQuotaAccounts.push({ provider: acc.provider, alias: acc.alias });
      continue;
    }
    const hasFresh = snaps.some((s) => s?.confidence === 'fresh' || s?.confidence === 'estimated_from_observed');
    const hasStale = snaps.some((s) => s?.confidence === 'stale' || (s?.observed_at && nowMs - Date.parse(s.observed_at) > 900_000));
    const exhausted = snaps.find(
      (s) =>
        (typeof s?.quota_remaining === 'number' && s.quota_remaining <= 0 && !s?.reset_elapsed) ||
        (typeof s?.concurrency_remaining === 'number' && s.concurrency_remaining <= 0),
    );
    if (exhausted) {
      exhaustedOrBlockedAccounts.push({
        provider: acc.provider,
        alias: acc.alias,
        reason:
          typeof exhausted.concurrency_remaining === 'number' && exhausted.concurrency_remaining <= 0
            ? 'concurrency_or_project_limit_reached'
            : 'quota_exhausted',
      });
    }
    if (!hasFresh && hasStale) {
      staleQuotaAccounts.push({ provider: acc.provider, alias: acc.alias });
    } else if (!hasFresh) {
      unavailableQuotaAccounts.push({ provider: acc.provider, alias: acc.alias });
    }
  }

  const optionalScaleProviders = [
    { provider: 'google_cloud', plane: 'cloud_shell_debug', benefit: '50 hrs/wk interactive Cloud Shell + 5 GB persistent $HOME per account' },
    { provider: 'azure_devops', plane: 'ci_test', benefit: '1,800 free CI minutes/month per organization' },
    { provider: 'bitbucket', plane: 'ci_test', benefit: '50 free build minutes/month per workspace' },
    { provider: 'vercel', plane: 'preview_deploy', benefit: '6,000 build minutes/month for preview deployments per Hobby account' },
    { provider: 'northflank', plane: 'cloud_shell_debug', benefit: 'Free developer sandbox (2 services + 2 container jobs) per account' },
  ].filter((item) => !providersPresent.has(item.provider));

  return {
    totalConfiguredAccounts: list.length,
    configuredProviderCount: providersPresent.size,
    staleQuotaCount: staleQuotaAccounts.length,
    unavailableQuotaCount: unavailableQuotaAccounts.length,
    exhaustedOrBlockedCount: exhaustedOrBlockedAccounts.length,
    staleQuotaAccounts: staleQuotaAccounts.slice(0, 12),
    exhaustedOrBlockedAccounts: exhaustedOrBlockedAccounts.slice(0, 12),
    missingOptionalProviders: optionalScaleProviders,
    missingCiProviders: ciInventory?.summary?.unavailable_providers || [],
    recommendedRefreshInvocation:
      staleQuotaAccounts.length > 0 || unavailableQuotaAccounts.length > 0
        ? {
            module: 'atax_module_settings',
            operation: 'atax_capacity_usage',
            input: { refresh: true, stale_only: true },
          }
        : null,
  };
}

/**
 * Build a dedicated GitHub Codespaces interactive development-workspace plan
 * strictly separated from github_actions and github_fmrl.
 */
export function buildCodespacesWorkspacePlan(
  accounts = [],
  {
    repository = null,
    branch = 'main',
    ref = null,
    machine = 'basicLinux32gb',
    idleTimeoutMinutes = CODESPACES_FREE_TIER_QUOTA.default_idle_timeout_minutes,
    rotatorState = defaultAccountRotatorState,
    nowMs = Date.now(),
  } = {},
) {
  const selection = selectRotatedAccount(
    accounts,
    'codespaces',
    {
      operationClass: 'provision',
      allowedProviders: ['github'],
      preferredProviders: ['github'],
      resourceKey: repository ? `codespace:${repository}` : null,
    },
    { state: rotatorState, nowMs },
  );
  const coreHoursPerActiveHour = estimateCoreHoursPerHour(machine);
  const approxMonthlyHours = Number(
    (CODESPACES_FREE_TIER_QUOTA.compute_core_hours_monthly / coreHoursPerActiveHour).toFixed(1),
  );
  return {
    executionPlane: 'github_codespaces',
    service_tier: 'scarce_interactive_cloud',
    gross_provider_pool: selection.gross_provider_pool || null,
    distinctFrom: ['github_actions', 'github_fmrl'],
    selectedAccount: summarizeSelection(selection.selected),
    failoverChain: selection.failoverChain.slice(1, 5).map(summarizeSelection),
    machine,
    coreHoursPerActiveHour,
    approxFreeTierMonthlyHours: approxMonthlyHours,
    idleTimeoutMinutes,
    freeTierAllowance: CODESPACES_FREE_TIER_QUOTA,
    remoteTransport: {
      required: true,
      mechanism: 'ssh_bridge_or_gh_codespace_ssh',
      note: 'Codespaces REST API manages lifecycle only; shell/file/port execution runs over the SSH execution bridge or gh codespace ssh.',
    },
    cleanupPolicy: {
      strategy: 'stop_after_work_delete_after_72h',
      minDeleteAgeDays: CODESPACE_MIN_DELETE_AGE_DAYS,
      minDeleteAgeHours: CODESPACE_MIN_DELETE_AGE_HOURS,
      requireIndependent404Verification: true,
      reason: 'Stop Codespaces after work and retain for at least 3 days (72 hours) before deleting to avoid triggering GitHub account create-and-delete flags.',
    },
    lifecycleStages: CODESPACE_LIFECYCLE_STAGES,
    mcpInvocations: selection.selected
      ? {
          create: {
            module: 'atax_module_settings',
            operation: 'atax_github_codespace_create',
            input: {
              account: selection.selected.alias,
              ...(repository ? { repository } : {}),
              ...(ref ? { ref } : { ref: branch }),
              machine,
              idle_timeout_minutes: idleTimeoutMinutes,
            },
          },
          exec: {
            module: 'atax_module_settings',
            operation: 'atax_github_codespace_exec',
            input: {
              account: selection.selected.alias,
              action: 'exec',
            },
          },
          stopAfterWork: {
            module: 'atax_module_settings',
            operation: 'atax_github_codespace_stop',
            input: {
              account: selection.selected.alias,
            },
          },
          deleteAfterMinAge: {
            module: 'atax_module_settings',
            operation: 'atax_github_codespace_delete',
            input: {
              account: selection.selected.alias,
              verify_deletion: true,
            },
            note: 'Blocked until Codespace is at least 3 days (72 hours) old.',
          },
          reconcileOrphans: {
            module: 'atax_module_settings',
            operation: 'atax_github_codespace_reconcile',
            input: {
              account: selection.selected.alias,
              ...(repository ? { repository } : {}),
            },
          },
        }
      : null,
  };
}

/**
 * Builds a complete, deterministic zero-local-machine multi-cloud FMRL workspace plan
 * across all 5 execution planes using live quota-aware account rotation, burn-ledger tracking,
 * ephemeral preview databases, ephemeral dev containers, and closed-loop orchestration.
 */
export function buildFmrlCloudWorkspacePlan(
  accounts = [],
  {
    repository = null,
    branch = 'main',
    ref = null,
    visibility = 'private',
    sourceProvider = 'github',
    previewUrl = null,
    requiredSecretKeys = [],
    preferredCiProviders = ['circleci', 'gitlab', 'azure_devops', 'bitbucket', 'github'],
    preferredPreviewProviders = DEFAULT_PREVIEW_PROVIDERS,
    preferredDbProviders = DEFAULT_DB_PROVIDERS,
    preferredWorkspaceProviders = DEFAULT_WORKSPACE_PROVIDERS,
    preferredDebugProviders = DEFAULT_DEBUG_PROVIDERS,
    preferredInferenceProviders = DEFAULT_INFERENCE_PROVIDERS,
    localWorkers = [],
    workloadType = 'auto',
    requiresLocalMachine = false,
    requiresLocalOnly = false,
    requiredCapabilities = [],
    requiredPlatform = null,
    requiredArch = null,
    allowBusyLocalWorkerQueue = true,
    forceCodespaces = false,
    rotatorState = defaultAccountRotatorState,
    nowMs = Date.now(),
  } = {},
) {
  const branchSlug = sanitizeBranchSlug(branch);
  const enrichedForCi = applyRotatorStateToAccounts(accounts, rotatorState, 'ci_cd', nowMs);

  // 1. CI & Test Plane (strictly external CI -> GitHub -> FMRL bridge + push-mirror bridge detection)
  const ciDecision = allocateCiExecution(
    enrichedForCi,
    {
      capability: 'ci_cd',
      visibility,
      sourceProvider,
      repository,
      preferredProviders: preferredCiProviders,
      localRuntimeAvailable: false,
      localRuntimeAuthorized: false,
    },
    { nowMs },
  );
  const ciInventory = buildCiAccountInventory(enrichedForCi, { visibility, sourceProvider }, { nowMs });
  const ciQuotaMap = buildCiQuotaMap(enrichedForCi, { visibility, sourceProvider }, { rotatorState, nowMs });
  const pushMirrorBridge = detectPushMirrorCiBridge(enrichedForCi, { sourceProvider, repository });

  // 2. Preview & Build Deploy Plane (Cloudflare, Vercel, Fly, Render, Northflank, Railway, Koyeb)
  const previewSelection = selectRotatedAccount(
    accounts,
    'deploy',
    {
      operationClass: 'operate',
      allowedProviders: preferredPreviewProviders,
      preferredProviders: preferredPreviewProviders,
      resourceKey: repository ? `preview:${repository}` : null,
    },
    { state: rotatorState, nowMs },
  );

  // 3. Ephemeral Preview Database Plane (Neon serverless Postgres branches / Supabase preview branches)
  const previewDbSelection = selectRotatedAccount(
    accounts,
    'storage',
    {
      operationClass: 'provision',
      allowedProviders: preferredDbProviders,
      preferredProviders: preferredDbProviders,
      resourceKey: repository ? `preview-db:${repository}:${branchSlug}` : null,
    },
    { state: rotatorState, nowMs },
  );

  // 4. Cloud Shell, Ephemeral Dev Containers & Headless Browser Debug Plane
  const cloudShellSelection = selectRotatedAccount(
    accounts,
    'cloud_shell',
    {
      operationClass: 'operate',
      allowedProviders: ['google_cloud'],
    },
    { state: rotatorState, nowMs },
  );
  const ephemeralWorkspaceSelection = selectRotatedAccount(
    accounts,
    'containers',
    {
      operationClass: 'operate',
      allowedProviders: preferredWorkspaceProviders,
      preferredProviders: preferredWorkspaceProviders,
    },
    { state: rotatorState, nowMs },
  );
  const browserDebugSelection = selectRotatedAccount(
    accounts,
    'compute',
    {
      operationClass: 'operate',
      allowedProviders: ['cloudflare'],
      preferredProviders: ['cloudflare'],
    },
    { state: rotatorState, nowMs },
  );
  const containerDebugSelection = ephemeralWorkspaceSelection.selected
    ? ephemeralWorkspaceSelection
    : selectRotatedAccount(
        accounts,
        'compute',
        {
          operationClass: 'operate',
          allowedProviders: preferredDebugProviders,
          preferredProviders: preferredDebugProviders,
        },
        { state: rotatorState, nowMs },
      );

  // 5. AI Repair & Verification Plane (Google AI Studio, Groq, Cerebras, HF, etc.)
  const aiSelection = selectRotatedAccount(
    accounts,
    'inference',
    {
      operationClass: 'operate',
      allowedProviders: preferredInferenceProviders,
      preferredProviders: preferredInferenceProviders,
    },
    { state: rotatorState, nowMs },
  );

  const previewDbBranchName = `preview-${branchSlug}`;
  const previewDbInvocation =
    previewDbSelection.selected?.provider === 'neon'
      ? {
          module: 'atax_module_settings',
          operation: 'atax_neon_branch_create',
          input: {
            account: previewDbSelection.selected.alias,
            branch_name: previewDbBranchName,
          },
        }
      : previewDbSelection.selected?.provider === 'supabase'
        ? {
            module: 'atax_module_settings',
            operation: 'atax_supabase_branch_create',
            input: {
              account: previewDbSelection.selected.alias,
              branch_name: previewDbBranchName,
              git_branch: branch,
            },
          }
        : null;

  const envSyncContract = {
    accountAgnostic: true,
    vaultBacked: true,
    targetAccounts: previewSelection.failoverChain.slice(0, 5).map((c) => `${c.provider}:${c.alias}`),
    requiredSecretKeys: Array.isArray(requiredSecretKeys) ? requiredSecretKeys.slice(0, 50) : [],
    previewDatabaseBinding: previewDbSelection.selected
      ? {
          provider: previewDbSelection.selected.provider,
          alias: previewDbSelection.selected.alias,
          branchName: previewDbBranchName,
        }
      : null,
  };

  const stages = [
    {
      stage: '1_ci_and_test',
      plane: FMRL_PLANES.ci_test.label,
      tier: ciDecision.tier,
      executionMode: ciDecision.execution_mode,
      fmrlBridgeUsed: Boolean(ciDecision.fmrl_used),
      selectedAccount: summarizeSelection(ciDecision.selected),
      failoverChain: (ciDecision.ranked_candidates || []).slice(1, 5).map(summarizeSelection),
      configuredCiProviders: ciInventory.summary.available_providers,
      missingCiProviders: ciInventory.summary.unavailable_providers,
      pushMirrorBridge,
      ciQuotaMap,
      mcpInvocation:
        ciDecision.tier === 'D_FMRL_LAST_RESORT'
          ? {
              module: 'atax_module_settings',
              operation: 'atax_fmrl_create_run_dispose',
              input: {
                ...(repository ? { repository } : {}),
                ...(ref ? { ref } : {}),
                ...(ciDecision.selected?.alias ? { account: ciDecision.selected.alias } : {}),
              },
            }
          : {
              module: 'atax_module_settings',
              operation: 'atax_ci_run',
              input: {
                ...(repository ? { repository } : {}),
                ...(branch ? { branch } : {}),
                ...(ref ? { ref } : {}),
                visibility,
                source_provider: sourceProvider,
              },
            },
    },
    {
      stage: '2_preview_build_deploy',
      plane: FMRL_PLANES.preview_deploy.label,
      selectedAccount: summarizeSelection(previewSelection.selected),
      failoverChain: previewSelection.failoverChain.slice(1, 5).map(summarizeSelection),
      envSyncContract,
      mcpInvocation:
        previewSelection.selected?.provider === 'cloudflare'
          ? {
              module: 'atax_module_settings',
              operation: 'atax_cloudflare_pages_deploy',
              input: {
                account: previewSelection.selected.alias,
                ...(repository ? { repository } : {}),
                production_branch: branch,
              },
            }
          : {
              module: 'atax_module_settings',
              operation: 'atax_compute_request',
              input: {
                capability: 'deploy',
                preferred_providers: preferredPreviewProviders,
              },
            },
    },
    {
      stage: '3_preview_database',
      plane: FMRL_PLANES.preview_database.label,
      branchName: previewDbBranchName,
      selectedAccount: summarizeSelection(previewDbSelection.selected),
      failoverChain: previewDbSelection.failoverChain.slice(1, 4).map(summarizeSelection),
      ineligibleAccounts: previewDbSelection.ineligibleAccounts,
      mcpInvocation: previewDbInvocation,
    },
    {
      stage: '4_cloud_shell_and_browser_debug',
      plane: FMRL_PLANES.cloud_shell_debug.label,
      cloudShellAccount: summarizeSelection(cloudShellSelection.selected),
      ephemeralWorkspaceAccount: summarizeSelection(ephemeralWorkspaceSelection.selected),
      ephemeralWorkspaceFailoverChain: ephemeralWorkspaceSelection.failoverChain.slice(1, 5).map(summarizeSelection),
      browserDebugAccount: summarizeSelection(browserDebugSelection.selected),
      fallbackContainerAccount: summarizeSelection(containerDebugSelection.selected),
      mcpInvocation: browserDebugSelection.selected
        ? {
            module: 'atax_module_settings',
            operation: 'atax_browser_render',
            input: {
              account: browserDebugSelection.selected.alias,
              ...(previewUrl ? { url: previewUrl } : {}),
              mode: 'content',
            },
          }
        : null,
      browserProbeInvocation: previewUrl
        ? {
            module: 'atax_module_settings',
            operation: 'atax_browser_test_dispatch',
            input: {
              target_url: previewUrl,
              check_console_errors: true,
            },
          }
        : null,
    },
    {
      stage: '5_ai_repair_and_verify',
      plane: FMRL_PLANES.ai_repair.label,
      selectedAccount: summarizeSelection(aiSelection.selected),
      failoverChain: aiSelection.failoverChain.slice(1, 6).map(summarizeSelection),
      totalEligibleInferenceAccounts: aiSelection.failoverChain.length,
    },
  ];

  const readyPlanes = stages.filter(
    (s) =>
      s.selectedAccount ||
      s.cloudShellAccount ||
      s.ephemeralWorkspaceAccount ||
      s.browserDebugAccount ||
      s.fallbackContainerAccount,
  ).length;

  const closedLoopPipeline = [
    {
      step: '1_remote_edit_and_branch',
      status: repository ? 'ready' : 'awaiting_repository',
      operations: ['atax_github_branch_create', 'atax_github_file_patch', 'atax_github_file_put_gitdata'],
    },
    {
      step: '2_ci_and_test',
      status: ciDecision.selected ? 'ready' : 'blocked',
      provider: ciDecision.selected?.provider || null,
      account: ciDecision.selected?.alias || null,
      invocation: stages[0].mcpInvocation,
    },
    {
      step: '3_preview_database_branch',
      status: previewDbSelection.selected ? 'ready' : 'optional_unconfigured',
      provider: previewDbSelection.selected?.provider || null,
      account: previewDbSelection.selected?.alias || null,
      invocation: previewDbInvocation,
    },
    {
      step: '4_preview_build_deploy',
      status: previewSelection.selected ? 'ready' : 'blocked',
      provider: previewSelection.selected?.provider || null,
      account: previewSelection.selected?.alias || null,
      invocation: stages[1].mcpInvocation,
    },
    {
      step: '5_headless_browser_verify',
      status: browserDebugSelection.selected ? 'ready' : 'optional_unconfigured',
      provider: browserDebugSelection.selected?.provider || null,
      account: browserDebugSelection.selected?.alias || null,
      invocation: stages[3].mcpInvocation,
    },
    {
      step: '6_ai_repair_on_failure',
      status: aiSelection.selected ? 'ready' : 'blocked',
      provider: aiSelection.selected?.provider || null,
      account: aiSelection.selected?.alias || null,
      eligibleAccounts: aiSelection.failoverChain.length,
    },
    {
      step: '7_open_pull_request',
      status: repository ? 'ready' : 'awaiting_repository',
      operations: ['atax_github_pull_request_create', 'atax_github_check_runs', 'atax_github_pull_request_merge'],
    },
  ];

  const scalingDiagnostics = buildScalingDiagnostics(accounts, ciInventory, nowMs);
  const localMachineWorkspace = buildLocalMachineWorkspacePlan(accounts, {
    localWorkers,
    repository,
    branch,
    ref,
    sourceProvider,
    requiredCapabilities,
    requiredPlatform,
    requiredArch,
    allowBusyLocalWorkerQueue,
    requiresLocalOnly,
    forceCodespaces,
    rotatorState,
    nowMs,
  });

  const developmentWorkspace = {
    ...localMachineWorkspace.codespacesFallback,
    preferredLocalWorkerAvailable: localMachineWorkspace.selectedPlane === 'local_daemon',
    recommendedPlane: localMachineWorkspace.selectedPlane,
    service_tier: localMachineWorkspace.service_tier,
    codespacesRole: 'scarce_interactive_fallback_after_cloud_sandboxes',
  };

  const normalizedWorkload =
    workloadType === 'local_machine_cli' || requiresLocalMachine === true || requiresLocalOnly === true
      ? 'local_machine_cli'
      : workloadType === 'ci_standard'
        ? 'ci_standard'
        : 'auto';

  const recommendedExecutionRoute =
    normalizedWorkload === 'local_machine_cli'
      ? {
          workloadType: 'local_machine_cli',
          selectedPlane: localMachineWorkspace.selectedPlane,
          selectedTier: localMachineWorkspace.selectedTier,
          service_tier: localMachineWorkspace.service_tier,
          gross_provider_pool: localMachineWorkspace.gross_provider_pool,
          cloud_first_applied: localMachineWorkspace.cloud_first_applied,
          local_compute_minimized: localMachineWorkspace.local_compute_minimized,
          codespacesTokensSaved: localMachineWorkspace.codespacesTokensSaved,
          fallbackUsed: localMachineWorkspace.fallbackUsed,
          fallbackReason: localMachineWorkspace.fallbackReason,
          selectedCloudSandbox: localMachineWorkspace.selectedCloudSandbox,
          selectedScarceInteractiveCloud: localMachineWorkspace.selectedScarceInteractiveCloud,
          selectedLocalWorker: localMachineWorkspace.selectedLocalWorker,
          invocation: localMachineWorkspace.primaryInvocation,
          fallbackInvocation: localMachineWorkspace.fallbackInvocation,
        }
      : {
          workloadType: normalizedWorkload,
          selectedPlane:
            ciDecision.tier === 'D_FMRL_LAST_RESORT'
              ? 'github_fmrl'
              : ciDecision.selected?.provider === 'github'
                ? 'github_actions'
                : ciDecision.selected?.provider
                  ? 'external_ci'
                  : localMachineWorkspace.selectedPlane === 'cloud_sandbox'
                    ? 'cloud_sandbox'
                    : localMachineWorkspace.selectedPlane === 'local_daemon'
                      ? 'local_daemon'
                      : 'none',
          selectedTier: ciDecision.selected
            ? ciDecision.tier
            : localMachineWorkspace.selectedPlane === 'cloud_sandbox'
              ? 'TIER_2_CLOUD_SANDBOX'
              : localMachineWorkspace.selectedPlane === 'local_daemon'
                ? 'TIER_4_LOCAL_COMPUTE'
                : 'NONE_ELIGIBLE',
          service_tier: ciDecision.selected
            ? ciDecision.service_tier || 'abundant_ci'
            : localMachineWorkspace.service_tier,
          gross_provider_pool: ciDecision.selected
            ? ciDecision.gross_provider_pool || ciDecision.selected?.gross_provider_pool || null
            : localMachineWorkspace.gross_provider_pool,
          cloud_first_applied: true,
          local_compute_minimized: ciDecision.selected ? true : localMachineWorkspace.local_compute_minimized,
          codespacesTokensSaved: true,
          codespacesDisallowedForStandardCi: true,
          fallbackUsed: !ciDecision.selected && (localMachineWorkspace.selectedPlane === 'cloud_sandbox' || localMachineWorkspace.selectedPlane === 'local_daemon'),
          fallbackReason: !ciDecision.selected && localMachineWorkspace.selectedPlane === 'local_daemon'
            ? 'no_ci_or_cloud_sandbox_available_using_local_worker'
            : null,
          selectedAccount: summarizeSelection(ciDecision.selected),
          invocation: ciDecision.selected
            ? stages[0].mcpInvocation
            : localMachineWorkspace.selectedPlane !== 'none'
              ? localMachineWorkspace.primaryInvocation
              : null,
          localMachineCliPlane: localMachineWorkspace.selectedPlane,
        };

  return {
    capability: 'fmrl-cloud-dev',
    zeroLocalMachineReady: readyPlanes >= 4,
    cloudFirstReady: localMachineWorkspace.cloud_first_applied && localMachineWorkspace.selectedPlane !== 'local_daemon' && localMachineWorkspace.selectedPlane !== 'none',
    localWorkerFirstReady: localMachineWorkspace.selectedPlane === 'local_daemon',
    service_tier: recommendedExecutionRoute.service_tier ?? null,
    gross_provider_pool: recommendedExecutionRoute.gross_provider_pool ?? null,
    cloud_first_applied: recommendedExecutionRoute.cloud_first_applied ?? true,
    local_compute_minimized: recommendedExecutionRoute.local_compute_minimized ?? true,
    readyPlanesCount: readyPlanes,
    totalPlanesCount: stages.length,
    target: { repository, branch, ref, visibility, sourceProvider, previewUrl, workloadType: normalizedWorkload },
    executionPriorityPolicy: FMRL_EXECUTION_PRIORITY_POLICY,
    recommendedExecutionRoute,
    localMachineWorkspace,
    githubExecutionPlanes: GITHUB_EXECUTION_PLANES,
    developmentWorkspace,
    stages,
    ciQuotaMap,
    closedLoopPipeline,
    scalingDiagnostics,
    accountRotationPolicy: {
      strategy: 'headroom_freshness_health_spread',
      ownedResourcesPinned: true,
      fungiblePoolsRotated: true,
      midCallFailoverOn429Or503: true,
      activeConcurrencyTracking: true,
      perCycleBurnLedger: true,
    },
    evaluatedAt: new Date(nowMs).toISOString(),
  };
}

/**
 * Orchestrates a zero-local-machine FMRL development cycle:
 * - mode='plan': builds the 5-plane closed-loop plan + scaling diagnostics
 * - mode='preflight_refresh': refreshes stale/unavailable quota snapshots first, then builds the plan
 * - mode='dispatch_ci': refreshes stale quotas if requested, builds the plan, and dispatches CI with failover
 */
export async function executeFmrlClosedLoop({
  accounts = [],
  mode = 'plan',
  repository = null,
  branch = 'main',
  ref = null,
  visibility = 'private',
  sourceProvider = 'github',
  previewUrl = null,
  workflow = null,
  fmrlAccount = null,
  sourceAccount = null,
  runnerOs = null,
  forceFmrl = false,
  fmrlAuthorization = null,
  interactiveClient = true,
  ciMode = null,
  command = null,
  requiredSecretKeys = [],
  localWorkers = [],
  workloadType = 'auto',
  requiresLocalMachine = false,
  requiresLocalOnly = false,
  requiredCapabilities = [],
  requiredPlatform = null,
  requiredArch = null,
  allowBusyLocalWorkerQueue = true,
  forceCodespaces = false,
  refreshStaleQuotas = mode === 'preflight_refresh',
  refreshUsageFn = null,
  resolveCredential = null,
  dispatchCiFn = null,
  rotatorState = defaultAccountRotatorState,
  fetcher = fetch,
  db = null,
  owner = null,
  nowMs = Date.now(),
} = {}) {
  const refreshedAccounts = [];
  if (refreshStaleQuotas && typeof refreshUsageFn === 'function') {
    const staleTargets = (Array.isArray(accounts) ? accounts : []).filter((acc) => {
      if (!acc || acc.enabled === false) return false;
      const snaps = Object.values(acc.usageSnapshots || {});
      return snaps.length === 0 || snaps.every((s) => s?.confidence === 'unavailable' || s?.confidence === 'stale');
    });
    await Promise.allSettled(
      staleTargets.map(async (acc) => {
        const snap = await refreshUsageFn(acc);
        if (snap) {
          acc.usageSnapshots = { ...(acc.usageSnapshots || {}), [snap.capability || 'usage']: snap };
          refreshedAccounts.push({
            provider: acc.provider,
            alias: acc.alias,
            confidence: snap.confidence || 'unavailable',
            quota_remaining: snap.quota_remaining ?? null,
            unit: snap.unit || 'units',
          });
        }
      }),
    );
  }

  const plan = buildFmrlCloudWorkspacePlan(accounts, {
    repository,
    branch,
    ref,
    visibility,
    sourceProvider,
    previewUrl,
    requiredSecretKeys,
    localWorkers,
    workloadType,
    requiresLocalMachine,
    requiresLocalOnly,
    requiredCapabilities,
    requiredPlatform,
    requiredArch,
    allowBusyLocalWorkerQueue,
    forceCodespaces,
    rotatorState,
    nowMs,
  });

  if (mode !== 'dispatch_ci') {
    return {
      mode,
      refreshedCount: refreshedAccounts.length,
      refreshedAccounts,
      plan,
    };
  }

  if (typeof resolveCredential !== 'function') {
    throw new Error('resolveCredential is required when mode is dispatch_ci.');
  }

  const ciExecution = await executeCiWithFailover({
    accounts: applyRotatorStateToAccounts(accounts, rotatorState, 'ci_cd', nowMs),
    request: {
      capability: 'ci_cd',
      repository,
      branch,
      ref,
      visibility,
      sourceProvider,
      workflow,
      ...(fmrlAccount ? { fmrlAccount } : {}),
      ...(sourceAccount ? { sourceAccount } : {}),
      ...(runnerOs ? { runner_os: runnerOs } : {}),
      ...(forceFmrl ? { forceFmrl: true } : {}),
      ...(fmrlAuthorization ? { fmrlAuthorization } : {}),
      interactiveClient: interactiveClient !== false,
      ...(ciMode ? { mode: ciMode } : {}),
      ...(command ? { command } : {}),
      localRuntimeAvailable: false,
      localRuntimeAuthorized: false,
      owner,
      db,
    },
    resolveCredential,
    rotatorState,
    ...(typeof dispatchCiFn === 'function' ? { dispatchFn: dispatchCiFn } : {}),
    fetcher,
    nowMs,
  });

  return {
    mode,
    refreshedCount: refreshedAccounts.length,
    refreshedAccounts,
    plan,
    ciExecution: {
      ok: Boolean(ciExecution.ok),
      tier: ciExecution.tier,
      executionMode: ciExecution.execution_mode,
      fmrlStatus: ciExecution.fmrl_status || null,
      requiresUserDecision: Boolean(ciExecution.requires_user_decision),
      fmrlPrompt: ciExecution.fmrl_prompt || null,
      eligibleFmrlHostAccounts: ciExecution.eligible_fmrl_host_accounts || [],
      fmrlAuthorization: ciExecution.fmrl_authorization || null,
      provider: ciExecution.provider,
      account: ciExecution.account,
      failoverUsed: Boolean(ciExecution.failover_used),
      attempts: ciExecution.attempts || [],
      execution: ciExecution.execution || null,
      error: ciExecution.error || null,
      reason: ciExecution.reason || null,
    },
  };
}
