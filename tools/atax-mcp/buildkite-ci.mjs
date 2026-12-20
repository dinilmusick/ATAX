/**
 * Buildkite CI/CD Adapter & Ferna Multi-CI Router.
 *
 * Supports Buildkite free-tier cloud pipelines AND self-hosted Buildkite agents
 * running on paired ATAX Remote workers, alongside CircleCI and GitHub Actions.
 * Enforces that creating/using a public GitHub FMRL repository is strictly the
 * last-ditch fallback, never the first choice, and carries the 7-day + 2,000 PR
 * run retention lock.
 */
import {
  MIN_POOL_RETENTION_HOURS,
  MIN_POOL_PR_RUNS_BEFORE_DELETE,
} from './fmrl-pool.mjs';
import { evaluateGravityHardExclusions } from '../../shared/gravity-policy.mjs';

export const BUILDKITE_API_BASE = 'https://api.buildkite.com/v2';

export const FERNA_CI_ROUTING_ORDER = Object.freeze([
  'buildkite_remote_agent',
  'circleci',
  'buildkite_cloud',
  'semaphore',
  'appveyor',
  'azure_devops',
  'gitlab_ci',
  'gitea_actions',
  'github_actions_direct',
  'fmrl_disposable_public_bridge',
]);

function redactSecret(text, secret) {
  const raw = String(text || '');
  if (!secret) return raw;
  return raw.split(String(secret)).join('[REDACTED]');
}

function buildkiteHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'User-Agent': 'atax-mcp-buildkite-ci',
  };
}

export async function verifyBuildkiteIdentity({ token }, fetcher = fetch) {
  const cleanToken = String(token || '').trim();
  if (!cleanToken) {
    return { ok: false, status: 401, error: 'Missing Buildkite API token.' };
  }
  const userRes = await fetcher(`${BUILDKITE_API_BASE}/user`, {
    method: 'GET',
    headers: buildkiteHeaders(cleanToken),
  });
  if (!userRes.ok) {
    const body = redactSecret(await userRes.text().catch(() => ''), cleanToken).slice(0, 240);
    return {
      ok: false,
      status: userRes.status,
      error: `Buildkite identity verification failed (HTTP ${userRes.status}): ${body || 'Unauthorized'}`,
    };
  }
  const user = await userRes.json();
  let organizations = [];
  const orgRes = await fetcher(`${BUILDKITE_API_BASE}/organizations`, {
    method: 'GET',
    headers: buildkiteHeaders(cleanToken),
  });
  if (orgRes.ok) {
    const orgs = await orgRes.json();
    if (Array.isArray(orgs)) {
      organizations = orgs.map((org) => ({
        slug: String(org.slug || ''),
        name: String(org.name || org.slug || ''),
      })).filter((org) => org.slug);
    }
  }
  return {
    ok: true,
    status: 200,
    identity: String(user?.email || user?.name || user?.id || 'buildkite-user'),
    userId: String(user?.id || ''),
    organizations,
  };
}

export async function dispatchBuildkiteBuild(
  {
    token,
    orgSlug,
    pipelineSlug,
    commit = 'HEAD',
    branch = 'main',
    message = 'ATAX Ferna CI build',
    env = {},
    metaData = {},
    queue = null,
    remoteWorkerId = null,
  },
  fetcher = fetch
) {
  const cleanToken = String(token || '').trim();
  const org = String(orgSlug || '').trim();
  const pipeline = String(pipelineSlug || '').trim();
  if (!cleanToken) throw Object.assign(new Error('Buildkite token is required.'), { status: 401 });
  if (!org || !pipeline) {
    throw Object.assign(new Error('Buildkite orgSlug and pipelineSlug are required.'), { status: 400 });
  }

  const targetQueue = queue || (remoteWorkerId ? 'atax-remote' : null);
  const buildEnv = {
    ...env,
    ...(targetQueue ? { BUILDKITE_AGENT_QUEUE: String(targetQueue) } : {}),
    ...(remoteWorkerId ? { ATAX_REMOTE_WORKER_ID: String(remoteWorkerId) } : {}),
  };
  const buildMeta = {
    ...metaData,
    atax_runner_mode: remoteWorkerId ? 'atax_remote_buildkite_agent' : 'buildkite_cloud',
    ...(targetQueue ? { buildkite_queue: String(targetQueue) } : {}),
    ...(remoteWorkerId ? { atax_remote_worker_id: String(remoteWorkerId) } : {}),
  };

  const url = `${BUILDKITE_API_BASE}/organizations/${encodeURIComponent(org)}/pipelines/${encodeURIComponent(pipeline)}/builds`;
  const res = await fetcher(url, {
    method: 'POST',
    headers: buildkiteHeaders(cleanToken),
    body: JSON.stringify({
      commit: String(commit || 'HEAD'),
      branch: String(branch || 'main'),
      message: String(message || 'ATAX Ferna CI build'),
      env: buildEnv,
      meta_data: buildMeta,
    }),
  });
  if (!res.ok) {
    const body = redactSecret(await res.text().catch(() => ''), cleanToken).slice(0, 300);
    throw Object.assign(
      new Error(`Buildkite build dispatch failed (HTTP ${res.status}): ${body || 'Request rejected'}`),
      { status: res.status }
    );
  }
  const data = await res.json();
  return {
    provider: 'buildkite',
    runnerMode: remoteWorkerId ? 'atax_remote_buildkite_agent' : 'buildkite_cloud',
    execution_id: String(data?.id || ''),
    build_number: Number(data?.number || 0),
    state: String(data?.state || 'scheduled'),
    web_url: String(data?.web_url || ''),
    queue: targetQueue,
    remote_worker_id: remoteWorkerId || null,
  };
}

export async function inspectBuildkiteBuild(
  { token, orgSlug, pipelineSlug, buildNumber },
  fetcher = fetch
) {
  const cleanToken = String(token || '').trim();
  const org = String(orgSlug || '').trim();
  const pipeline = String(pipelineSlug || '').trim();
  const num = Number(buildNumber);
  if (!cleanToken) throw Object.assign(new Error('Buildkite token is required.'), { status: 401 });
  if (!org || !pipeline || !Number.isFinite(num) || num <= 0) {
    throw Object.assign(new Error('Valid orgSlug, pipelineSlug, and buildNumber are required.'), { status: 400 });
  }
  const url = `${BUILDKITE_API_BASE}/organizations/${encodeURIComponent(org)}/pipelines/${encodeURIComponent(pipeline)}/builds/${num}`;
  const res = await fetcher(url, {
    method: 'GET',
    headers: buildkiteHeaders(cleanToken),
  });
  if (!res.ok) {
    const body = redactSecret(await res.text().catch(() => ''), cleanToken).slice(0, 300);
    throw Object.assign(
      new Error(`Buildkite build inspect failed (HTTP ${res.status}): ${body || 'Not found'}`),
      { status: res.status }
    );
  }
  const data = await res.json();
  const state = String(data?.state || 'unknown');
  const conclusion =
    state === 'passed' ? 'success'
      : state === 'failed' || state === 'canceled' || state === 'blocked_failed' ? 'failure'
        : null;
  return {
    provider: 'buildkite',
    execution_id: String(data?.id || ''),
    build_number: Number(data?.number || num),
    state,
    conclusion,
    web_url: String(data?.web_url || ''),
    jobs_count: Array.isArray(data?.jobs) ? data.jobs.length : 0,
  };
}

function isAccountEligible(account) {
  if (!account || account.enabled === false || account.lastProbeOk === false) return false;
  const remaining = account.usageSnapshots?.ci_cd?.quota_remaining;
  if (remaining !== undefined && remaining !== null && Number(remaining) <= 0) return false;
  return true;
}

function isOnlineBuildkiteRemoteWorker(worker) {
  if (!worker || worker.disabled || worker.draining) return false;
  const isAvailable = worker.available === true || (worker.online === true && worker.availabilityState === 'available');
  if (!isAvailable) return false;
  const caps = Array.isArray(worker.capabilities) ? worker.capabilities.map((c) => String(c).toLowerCase()) : [];
  return caps.includes('buildkite-agent') || caps.includes('buildkite');
}

export function selectFernaCiTarget({
  ciAccounts = [],
  remoteWorkers = [],
  repository = '',
  visibility = 'private',
  allowDirectGithubActions = true,
  allowFmrlFallback = false,
  userApprovedFmrlFallback = false,
  explicitUserApproval = false,
  furnaceContext = true,
  isGeneralTechneCompute = false,
} = {}) {
  if (isGeneralTechneCompute) {
    const gate = evaluateGravityHardExclusions({
      domain: 'ferna_furnace',
      provider: 'github_actions',
      isGeneralTechneCompute: true,
      furnaceContext: false,
      repository,
    });
    return {
      tier: 'GRAVITY_EXCLUDED',
      routingEngine: 'gravity',
      provider: null,
      account: null,
      remoteWorker: null,
      fmrlUsed: false,
      lastDitchFallback: false,
      fmrlApprovalRequired: false,
      code: gate.code,
      reason: gate.reason,
    };
  }

  const eligible = (Array.isArray(ciAccounts) ? ciAccounts : []).filter(isAccountEligible);
  const bkAccounts = eligible.filter((a) => a.provider === 'buildkite');
  const cciAccounts = eligible.filter((a) => a.provider === 'circleci');
  const semAccounts = eligible.filter((a) => a.provider === 'semaphore');
  const avAccounts = eligible.filter((a) => a.provider === 'appveyor');
  const azAccounts = eligible.filter((a) => a.provider === 'azure_devops');
  const glAccounts = eligible.filter((a) => a.provider === 'gitlab');
  const giteaAccounts = eligible.filter((a) => a.provider === 'gitea');
  const ghAccounts = eligible.filter((a) => a.provider === 'github');
  const onlineBkWorkers = (Array.isArray(remoteWorkers) ? remoteWorkers : []).filter(isOnlineBuildkiteRemoteWorker);

  if (bkAccounts.length > 0 && onlineBkWorkers.length > 0) {
    return {
      tier: 'A_BUILDKITE_REMOTE_AGENT',
      routingEngine: 'gravity',
      provider: 'buildkite',
      account: bkAccounts[0],
      remoteWorker: onlineBkWorkers[0],
      queue: bkAccounts[0].metadata?.queue || 'atax-remote',
      fmrlUsed: false,
      lastDitchFallback: false,
      fmrlApprovalRequired: false,
      reason: 'Gravity selected Buildkite pipeline routed to online ATAX Remote self-hosted Buildkite agent.',
    };
  }

  if (cciAccounts.length > 0) {
    return {
      tier: 'B_EXTERNAL_CI_CIRCLECI',
      routingEngine: 'gravity',
      provider: 'circleci',
      account: cciAccounts[0],
      remoteWorker: null,
      fmrlUsed: false,
      lastDitchFallback: false,
      fmrlApprovalRequired: false,
      reason: 'Gravity selected CircleCI external CI ahead of direct GitHub Actions and fenced FMRL fallback.',
    };
  }

  if (bkAccounts.length > 0) {
    return {
      tier: 'B_EXTERNAL_CI_BUILDKITE',
      routingEngine: 'gravity',
      provider: 'buildkite',
      account: bkAccounts[0],
      remoteWorker: null,
      queue: bkAccounts[0].metadata?.queue || 'default',
      fmrlUsed: false,
      lastDitchFallback: false,
      fmrlApprovalRequired: false,
      reason: 'Gravity selected Buildkite free-tier/cloud CI ahead of direct GitHub Actions and fenced FMRL fallback.',
    };
  }

  if (semAccounts.length > 0) {
    return {
      tier: 'B_EXTERNAL_CI_SEMAPHORE',
      routingEngine: 'gravity',
      provider: 'semaphore',
      account: semAccounts[0],
      remoteWorker: null,
      fmrlUsed: false,
      lastDitchFallback: false,
      fmrlApprovalRequired: false,
      reason: 'Gravity selected Semaphore CI ahead of direct GitHub Actions and fenced FMRL fallback.',
    };
  }

  if (avAccounts.length > 0) {
    return {
      tier: 'B_EXTERNAL_CI_APPVEYOR',
      routingEngine: 'gravity',
      provider: 'appveyor',
      account: avAccounts[0],
      remoteWorker: null,
      fmrlUsed: false,
      lastDitchFallback: false,
      fmrlApprovalRequired: false,
      reason: 'Gravity selected AppVeyor CI ahead of direct GitHub Actions and fenced FMRL fallback.',
    };
  }

  if (azAccounts.length > 0) {
    return {
      tier: 'B_EXTERNAL_CI_AZURE_DEVOPS',
      routingEngine: 'gravity',
      provider: 'azure_devops',
      account: azAccounts[0],
      remoteWorker: null,
      fmrlUsed: false,
      lastDitchFallback: false,
      fmrlApprovalRequired: false,
      reason: 'Gravity selected Azure Pipelines ahead of direct GitHub Actions and fenced FMRL fallback.',
    };
  }

  if (giteaAccounts.length > 0) {
    return {
      tier: 'B_EXTERNAL_CI_GITEA',
      routingEngine: 'gravity',
      provider: 'gitea',
      account: giteaAccounts[0],
      remoteWorker: null,
      fmrlUsed: false,
      lastDitchFallback: false,
      fmrlApprovalRequired: false,
      reason: 'Gravity selected Gitea Actions ahead of direct GitHub Actions and fenced FMRL fallback.',
    };
  }

  if (glAccounts.length > 0) {
    return {
      tier: 'B_EXTERNAL_CI_GITLAB',
      routingEngine: 'gravity',
      provider: 'gitlab',
      account: glAccounts[0],
      remoteWorker: null,
      fmrlUsed: false,
      lastDitchFallback: false,
      fmrlApprovalRequired: false,
      reason: 'Gravity selected GitLab CI ahead of direct GitHub Actions and fenced FMRL fallback.',
    };
  }

  if (ghAccounts.length > 0 && (visibility === 'public' || allowDirectGithubActions)) {
    return {
      tier: 'C_GITHUB_ACTIONS_DIRECT',
      routingEngine: 'gravity',
      provider: 'github_actions',
      account: ghAccounts[0],
      remoteWorker: null,
      fmrlUsed: false,
      lastDitchFallback: false,
      fmrlApprovalRequired: false,
      reason: 'Gravity selected direct GitHub Actions on the target repository without creating a public FMRL repo.',
    };
  }

  if (ghAccounts.length > 0) {
    const fmrlApproved = (allowFmrlFallback || userApprovedFmrlFallback || explicitUserApproval)
      && (userApprovedFmrlFallback === true || explicitUserApproval === true);
    const gate = evaluateGravityHardExclusions({
      domain: 'ferna_furnace',
      provider: 'fmrl_disposable_public_bridge',
      furnaceContext: furnaceContext === true,
      userApprovedFmrlFallback: fmrlApproved,
      explicitUserApproval: fmrlApproved,
      primaryProvidersExhausted: true,
      repository,
    });
    if (gate.allowed) {
      return {
        tier: 'D_FMRL_LAST_RESORT',
        routingEngine: 'gravity',
        provider: 'fmrl_disposable_public_bridge',
        account: ghAccounts[0],
        remoteWorker: null,
        fmrlUsed: true,
        lastDitchFallback: true,
        fmrlApprovalRequired: false,
        explicitUserApproval: true,
        retentionPolicy: {
          minRetentionHours: MIN_POOL_RETENTION_HOURS,
          minPrRunsBeforeDelete: MIN_POOL_PR_RUNS_BEFORE_DELETE,
          lifecycleStrategy: 'retain_min_7d_and_2000_pr_runs',
        },
        reason: 'All Gravity-routed primary CI providers exhausted; proceeding with explicitly user-approved last-resort Furnace FMRL public pool under 7-day AND 2,000-PR-run retention lock.',
      };
    }

    return {
      tier: gate.requiresExplicitUserApproval ? 'FMRL_APPROVAL_REQUIRED' : 'NONE_ELIGIBLE',
      routingEngine: 'gravity',
      provider: null,
      account: null,
      remoteWorker: null,
      fmrlUsed: false,
      lastDitchFallback: false,
      fmrlApprovalRequired: gate.requiresExplicitUserApproval,
      code: gate.code,
      reason: gate.reason,
    };
  }

  return {
    tier: 'NONE_ELIGIBLE',
    routingEngine: 'gravity',
    provider: null,
    account: null,
    remoteWorker: null,
    fmrlUsed: false,
    lastDitchFallback: false,
    fmrlApprovalRequired: false,
    reason: 'No eligible Gravity-routed CI/CD provider available.',
  };
}
