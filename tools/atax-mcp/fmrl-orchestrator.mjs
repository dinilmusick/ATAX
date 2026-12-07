/**
 * tools/atax-mcp/fmrl-orchestrator.mjs
 * Multi-Cloud FMRL (Zero-Local-Machine Cloud Development Substrate) Orchestrator.
 *
 * Transforms FMRL from a GitHub-only last-resort bridge into a full-fledged,
 * multi-provider cloud development capability with automatic quota-aware account rotation across:
 *   1. CI & Test Plane: CircleCI, GitLab, Azure DevOps, Bitbucket, GitHub Actions, FMRL-* bridge
 *   2. Preview & Build Deploy Plane: Cloudflare Workers/Pages, Vercel, Fly.io, Render
 *   3. Interactive Cloud Shell & Headless Debug Plane: Google Cloud Shell, Cloudflare Browser Rendering, Fly/Render
 *   4. AI Repair & Verification Plane: Google AI Studio, Groq, Cerebras, Hugging Face
 */
import { allocateCiExecution, buildCiAccountInventory } from './ci-allocator.mjs';
import { selectRotatedAccount, defaultAccountRotatorState } from './account-rotator.mjs';

export const FMRL_PLANES = Object.freeze({
  ci_test: {
    id: 'ci_test',
    label: 'CI & Automated Test Plane',
    capability: 'ci_cd',
    providers: ['circleci', 'gitlab', 'azure_devops', 'bitbucket', 'github'],
    description: 'Runs builds, lint, unit/integration tests, and security checks across rotated external CI accounts before FMRL-* GitHub bridge.',
  },
  preview_deploy: {
    id: 'preview_deploy',
    label: 'Preview Build & Deploy Plane',
    capability: 'deploy',
    providers: ['cloudflare', 'vercel', 'fly', 'render'],
    description: 'Deploys ephemeral preview branches and serverless/container builds across rotated Cloudflare, Vercel, Fly.io, and Render accounts.',
  },
  cloud_shell_debug: {
    id: 'cloud_shell_debug',
    label: 'Cloud Shell & Remote Debug Plane',
    capability: 'cloud_shell',
    fallbackCapability: 'compute',
    providers: ['google_cloud', 'cloudflare', 'fly', 'render'],
    description: 'Provides interactive cloud shell, headless Chromium browser debugging (Cloudflare Browser Rendering), and container debug sessions without a local machine.',
  },
  ai_repair: {
    id: 'ai_repair',
    label: 'AI Repair & Verification Plane',
    capability: 'inference',
    providers: ['google', 'groq', 'cerebras', 'huggingface', 'openrouter'],
    description: 'Rotates LLM inference across configured AI accounts by remaining quota headroom for automated repair, log triage, and test synthesis.',
  },
});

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
    reason: sel.reason,
  };
}

/**
 * Builds a complete, deterministic zero-local-machine multi-cloud FMRL workspace plan
 * across all 4 execution planes using live quota-aware account rotation.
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
    preferredCiProviders = ['circleci', 'gitlab', 'azure_devops', 'bitbucket', 'github'],
    preferredPreviewProviders = ['cloudflare', 'vercel', 'fly', 'render'],
    preferredDebugProviders = ['google_cloud', 'cloudflare', 'fly', 'render'],
    preferredInferenceProviders = ['google', 'groq', 'cerebras', 'huggingface'],
    rotatorState = defaultAccountRotatorState,
    nowMs = Date.now(),
  } = {},
) {
  // 1. CI & Test Plane (strictly external CI -> GitHub -> FMRL bridge)
  const ciDecision = allocateCiExecution(
    accounts,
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
  const ciInventory = buildCiAccountInventory(accounts, { visibility, sourceProvider }, { nowMs });

  // 2. Preview & Build Deploy Plane (Cloudflare, Vercel, Fly, Render)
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

  // 3. Cloud Shell & Remote Debug Plane (Google Cloud Shell -> Cloudflare Browser Rendering / Fly / Render)
  const cloudShellSelection = selectRotatedAccount(
    accounts,
    'cloud_shell',
    {
      operationClass: 'operate',
      allowedProviders: ['google_cloud'],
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
  const containerDebugSelection = selectRotatedAccount(
    accounts,
    'compute',
    {
      operationClass: 'operate',
      allowedProviders: preferredDebugProviders,
      preferredProviders: preferredDebugProviders,
    },
    { state: rotatorState, nowMs },
  );

  // 4. AI Repair & Verification Plane (Google AI Studio, Groq, Cerebras, HF)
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
      mcpInvocation: previewSelection.selected?.provider === 'cloudflare'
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
      stage: '3_cloud_shell_and_browser_debug',
      plane: FMRL_PLANES.cloud_shell_debug.label,
      cloudShellAccount: summarizeSelection(cloudShellSelection.selected),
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
    },
    {
      stage: '4_ai_repair_and_verify',
      plane: FMRL_PLANES.ai_repair.label,
      selectedAccount: summarizeSelection(aiSelection.selected),
      failoverChain: aiSelection.failoverChain.slice(1, 6).map(summarizeSelection),
      totalEligibleInferenceAccounts: aiSelection.failoverChain.length,
    },
  ];

  const readyPlanes = stages.filter(
    (s) => s.selectedAccount || s.cloudShellAccount || s.browserDebugAccount || s.fallbackContainerAccount,
  ).length;

  return {
    capability: 'fmrl-cloud-dev',
    zeroLocalMachineReady: readyPlanes >= 3,
    readyPlanesCount: readyPlanes,
    totalPlanesCount: stages.length,
    target: { repository, branch, ref, visibility, sourceProvider, previewUrl },
    stages,
    accountRotationPolicy: {
      strategy: 'headroom_freshness_health_spread',
      ownedResourcesPinned: true,
      fungiblePoolsRotated: true,
      midCallFailoverOn429Or503: true,
    },
    evaluatedAt: new Date(nowMs).toISOString(),
  };
}
