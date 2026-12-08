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
import { CODESPACES_FREE_TIER_QUOTA, estimateCoreHoursPerHour } from './github-codespaces.mjs';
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
    capability: 'codespaces',
    role: 'interactive_cloud_development',
    description: 'Independently provisioned Linux development computers with remote SSH/bridge execution, file editing, dependency installation, local servers, port forwarding, and mandatory DELETE + HTTP 404 cleanup.',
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
    label: 'GitHub Disposable FMRL Bridge',
    capability: 'ci_cd',
    role: 'disposable_private_ci_bridge',
    description: 'Last-resort disposable public FMRL-* bridge for private-repository CI verification with mandatory 404 teardown; never an interactive development computer.',
    operations: ['atax_fmrl_create_run_dispose', 'atax_fmrl_get_status'],
  },
});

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
    providers: ['cloudflare', 'vercel', 'fly', 'render', 'northflank', 'railway', 'koyeb'],
    description: 'Deploys ephemeral preview branches and serverless/container builds across rotated Cloudflare, Vercel, Fly.io, Render, Northflank, Railway, and Koyeb accounts with account-agnostic env sync.',
  },
  preview_database: {
    id: 'preview_database',
    label: 'Ephemeral Preview Database Plane',
    capability: 'storage',
    providers: ['neon', 'supabase'],
    description: 'Provisions isolated per-branch preview databases via Neon serverless Postgres branching or Supabase preview branches, bypassing maxed-out free-tier accounts automatically.',
  },
  cloud_shell_debug: {
    id: 'cloud_shell_debug',
    label: 'Cloud Shell, Ephemeral Workspace & Browser Debug Plane',
    capability: 'cloud_shell',
    fallbackCapability: 'containers',
    providers: ['google_cloud', 'fly', 'render', 'northflank', 'railway', 'koyeb', 'cloudflare'],
    description: 'Provides interactive Google Cloud Shell, ephemeral Fly.io/Render/Northflank/Railway dev containers, and headless Chromium browser debugging without a local machine.',
  },
  ai_repair: {
    id: 'ai_repair',
    label: 'AI Repair & Verification Plane',
    capability: 'inference',
    providers: ['google', 'groq', 'cerebras', 'huggingface', 'together', 'nvidia', 'openrouter'],
    description: 'Rotates LLM inference across configured AI accounts by remaining quota headroom and burn ledger for automated repair, log triage, and test synthesis.',
  },
});

const DEFAULT_PREVIEW_PROVIDERS = ['cloudflare', 'vercel', 'fly', 'render', 'northflank', 'railway', 'koyeb'];
const DEFAULT_DB_PROVIDERS = ['neon', 'supabase'];
const DEFAULT_WORKSPACE_PROVIDERS = ['fly', 'render', 'northflank', 'railway', 'koyeb'];
const DEFAULT_DEBUG_PROVIDERS = ['google_cloud', 'fly', 'render', 'northflank', 'railway', 'cloudflare'];
const DEFAULT_INFERENCE_PROVIDERS = ['google', 'groq', 'cerebras', 'huggingface', 'together', 'nvidia', 'openrouter'];

function summarizeSelection(sel) {
  if (!sel) return null;
  return {
    provider: sel.provider,
    alias: sel.alias,
    weight: sel.weight,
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
      strategy: 'delete_not_stop',
      requireIndependent404Verification: true,
      reason: 'Stopped Codespaces still consume 15 GB-month storage quota.',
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
          deleteAndVerify: {
            module: 'atax_module_settings',
            operation: 'atax_github_codespace_delete',
            input: {
              account: selection.selected.alias,
              verify_deletion: true,
            },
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
  const developmentWorkspace = buildCodespacesWorkspacePlan(accounts, {
    repository,
    branch,
    ref,
    rotatorState,
    nowMs,
  });

  return {
    capability: 'fmrl-cloud-dev',
    zeroLocalMachineReady: readyPlanes >= 4,
    readyPlanesCount: readyPlanes,
    totalPlanesCount: stages.length,
    target: { repository, branch, ref, visibility, sourceProvider, previewUrl },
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
  requiredSecretKeys = [],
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
