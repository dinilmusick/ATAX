/**
 * Unified Official Upstream API Adapters for Probes, Native-Unit Capacity/Usage,
 * Remote CI/CD Dispatch & Inspection, and Compute Execution.
 *
 * Strictly uses official REST/GraphQL endpoints and never fabricates unknown capacity.
 */
import { getProviderManifest, INFERENCE_PROVIDER_IDS } from './provider-manifests.mjs';
import { normalizeUsageSnapshot } from './gravity-router.mjs';
import {
  discoverProviderIdentity,
  evaluateIdentityFreshness,
  markIdentityStale,
  refreshProviderIdentity,
  areSameProviderIdentity,
} from './provider-identity.mjs';
import { ensureGithubFmrlPool, configureGithubFmrlRun, releaseGithubFmrlPool } from './fmrl-pool.mjs';
import {
  validateFmrlAuthorization,
  buildFmrlAuthorizationError,
  normalizeAccountAlias,
} from './fmrl-authorization.mjs';

export {
  discoverProviderIdentity,
  evaluateIdentityFreshness,
  markIdentityStale,
  refreshProviderIdentity,
  areSameProviderIdentity,
};

const REQUEST_TIMEOUT_MS = 6000;

function randomUuid() {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

function providerAuthHeaders(provider, token, metadata = {}) {
  const headers = {
    Accept: 'application/json',
    'User-Agent': 'atax-control-plane',
  };
  if (provider === 'google') {
    headers['x-goog-api-key'] = token;
    return headers;
  }
  if (provider === 'anthropic') {
    headers['x-api-key'] = token;
    headers['anthropic-version'] = '2023-06-01';
    return headers;
  }
  if (provider === 'circleci') {
    headers['Circle-Token'] = token;
    return headers;
  }
  if (provider === 'gitea') {
    headers.Authorization = `token ${token}`;
    return headers;
  }
  if (provider === 'semaphore') {
    headers.Authorization = `Token ${token}`;
    return headers;
  }
  if (provider === 'azure_devops') {
    if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) {
      headers.Authorization = `Bearer ${token}`;
    } else {
      headers.Authorization = `Basic ${btoa(`:${token}`)}`;
    }
    return headers;
  }
  if (provider === 'bitbucket' && typeof metadata.username === 'string' && metadata.username.trim()) {
    headers.Authorization = `Basic ${btoa(`${metadata.username.trim()}:${token}`)}`;
    return headers;
  }
  if (provider === 'e2b') {
    headers['X-API-Key'] = token;
    return headers;
  }
  if (provider === 'modal' && typeof metadata.token_secret === 'string' && metadata.token_secret.trim()) {
    headers['Modal-Key'] = token;
    headers['Modal-Secret'] = metadata.token_secret.trim();
    return headers;
  }
  if (provider === 'github') {
    headers['X-GitHub-Api-Version'] = '2022-11-28';
  }
  headers.Authorization = `Bearer ${token}`;
  return headers;
}

function parseRateLimitHeaders(res) {
  if (!res?.headers?.get) return {};
  const parseNum = (h) => {
    const v = res.headers.get(h);
    if (v === null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const retryAfterRaw = res.headers.get('retry-after');
  const retryAfterSeconds = retryAfterRaw && /^\d+$/.test(retryAfterRaw.trim()) ? Number(retryAfterRaw.trim()) : null;
  const rateLimitRemaining =
    parseNum('x-ratelimit-remaining') ??
    parseNum('ratelimit-remaining') ??
    parseNum('x-ratelimit-remaining-requests');
  const rateLimitLimit =
    parseNum('x-ratelimit-limit') ??
    parseNum('ratelimit-limit') ??
    parseNum('x-ratelimit-limit-requests');
  const resetRaw = res.headers.get('x-ratelimit-reset') || res.headers.get('ratelimit-reset');
  let rateLimitResetAt = null;
  if (resetRaw) {
    const asNum = Number(resetRaw);
    if (Number.isFinite(asNum) && asNum > 1_000_000_000) {
      rateLimitResetAt = new Date(asNum * 1000).toISOString();
    } else if (!Number.isNaN(Date.parse(resetRaw))) {
      rateLimitResetAt = new Date(Date.parse(resetRaw)).toISOString();
    }
  }
  return { retryAfterSeconds, rateLimitRemaining, rateLimitLimit, rateLimitResetAt };
}

function extractUpstreamErrorMessage(data) {
  const raw =
    (typeof data?.message === 'string' && data.message) ||
    (typeof data?.error === 'string' && data.error) ||
    (typeof data?.error_description === 'string' && data.error_description) ||
    '';
  return raw
    .replace(/(?:ghp_|gho_|github_pat_|glpat-|sk-|CCIPAT_)[A-Za-z0-9_-]+/gi, '[REDACTED]')
    .trim()
    .slice(0, 200);
}

function makeHttpError(message, res, networkError = false, data = null) {
  const detail = extractUpstreamErrorMessage(data);
  const fullMessage = detail && !message.includes(detail) ? `${message} (${detail})` : message;
  const err = new Error(fullMessage);
  err.status = res?.status ?? (networkError ? 503 : 502);
  const rl = parseRateLimitHeaders(res);
  if (rl.retryAfterSeconds !== null) err.retryAfterSeconds = rl.retryAfterSeconds;
  if (rl.rateLimitRemaining !== null) err.rateLimitRemaining = rl.rateLimitRemaining;
  if (rl.rateLimitLimit !== null) err.rateLimitLimit = rl.rateLimitLimit;
  if (rl.rateLimitResetAt) err.rateLimitResetAt = rl.rateLimitResetAt;
  return err;
}

async function fetchJsonWithTimeout(fetcher, url, init = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetcher(url, { redirect: 'manual', signal: controller.signal, ...init });
    const data = await res.json().catch(() => null);
    return { res, data, timedOut: false, networkError: false, rateLimit: parseRateLimitHeaders(res) };
  } catch (err) {
    return { res: null, data: null, timedOut: err?.name === 'AbortError', networkError: true, rateLimit: {} };
  } finally {
    clearTimeout(timer);
  }
}

function deriveCircleCiProjectSlug(repository, sourceProvider) {
  const repo = String(repository || '').trim();
  if (!repo) return '';
  if (/^(?:gh|github|gl|gitlab|bb|bitbucket)\//.test(repo)) return repo;
  const sp = String(sourceProvider || 'github').trim().toLowerCase();
  const prefix = sp === 'gitlab' ? 'gl' : sp === 'bitbucket' ? 'bb' : 'gh';
  return `${prefix}/${repo}`;
}

/**
 * Independently verify provider credential reachability + upstream account identity.
 * Ensures an account alias genuinely belongs to the resolved provider identity.
 */
export async function probeProviderAccount(
  { provider, alias, token, accountId = null, metadata = {} },
  fetcher = fetch
) {
  return discoverProviderIdentity({ provider, alias, token, accountId, metadata }, fetcher);
}

/**
 * Fetch capability-specific native usage snapshot from verified upstream APIs.
 * Never fabricates unknown totals/remaining capacity.
 */
export async function fetchProviderUsageSnapshot(
  { provider, alias, token, accountId = null, metadata = {}, capability = null },
  fetcher = fetch
) {
  const manifest = getProviderManifest(provider);
  const nowIso = new Date().toISOString();
  const cap = capability || manifest?.capabilities?.[0] || 'usage';
  const meta = metadata && typeof metadata === 'object' ? metadata : {};
  const headers = providerAuthHeaders(provider, token, meta);

  if (!manifest) {
    return normalizeUsageSnapshot({ capability: cap, confidence: 'unavailable', note: 'Unknown provider.' }, null);
  }

  if (provider === 'github') {
    const org = String(meta.org || accountId || '').trim();
    if (org) {
      const { res, data } = await fetchJsonWithTimeout(
        fetcher,
        `https://api.github.com/orgs/${encodeURIComponent(org)}/settings/billing/usage`,
        { method: 'GET', headers }
      );
      if (res?.ok && Array.isArray(data?.usageItems)) {
        const actionsItems = data.usageItems.filter((item) => String(item.product || '').toLowerCase() === 'actions');
        const usedMin = actionsItems.reduce((sum, item) => sum + Number(item.quantity || 0), 0);
        return normalizeUsageSnapshot(
          {
            capability: cap,
            quota_total: null,
            quota_used: Number(usedMin.toFixed(2)),
            quota_remaining: null,
            unit: 'minutes',
            observed_at: nowIso,
            source: 'github_org_billing_usage_api',
            confidence: 'estimated_from_observed',
            note: 'GitHub enhanced billing usage reports billed/included quantities; private quota remaining depends on org plan.',
          },
          manifest
        );
      }
    }
    const rlRes = await fetchJsonWithTimeout(fetcher, 'https://api.github.com/rate_limit', {
      method: 'GET',
      headers,
    });
    const coreRl = rlRes.res?.ok ? rlRes.data?.resources?.core || null : null;
    const coreRemaining = typeof coreRl?.remaining === 'number' && Number.isFinite(coreRl.remaining) ? coreRl.remaining : null;
    const coreLimit = typeof coreRl?.limit === 'number' && Number.isFinite(coreRl.limit) ? coreRl.limit : null;
    const coreResetAt =
      typeof coreRl?.reset === 'number' && Number.isFinite(coreRl.reset)
        ? new Date(coreRl.reset * 1000).toISOString()
        : null;
    return normalizeUsageSnapshot(
      {
        capability: cap,
        quota_total: 2000,
        quota_used: null,
        quota_remaining: null,
        unit: 'minutes',
        rate_limit_remaining: coreRemaining,
        rate_limit_limit: coreLimit,
        rate_limit_reset_at: coreResetAt,
        observed_at: nowIso,
        source: coreRemaining !== null ? 'github_rate_limit_and_manifest' : 'github_manifest_honest_unavailable',
        confidence: 'unavailable',
        note:
          coreRemaining !== null
            ? `Personal GitHub accounts do not expose a live remaining Actions minutes API (public standard runners are unlimited); core REST rate limit ${coreRemaining}/${coreLimit ?? 'n/a'} remaining.`
            : 'Personal GitHub accounts do not expose a live remaining Actions minutes API; public standard runners are unlimited.',
      },
      manifest
    );
  }

  if (provider === 'gitlab') {
    const base = String(meta.base_url || 'https://gitlab.com').replace(/\/+$/, '');
    const tier = String(meta.plan_tier || 'free').toLowerCase();
    const defaultTotal = tier === 'free' ? 400 : tier === 'premium' ? 10000 : 50000;
    let nsPath = String(accountId || '').trim();
    const nsId = String(meta.namespace_id || '').trim();
    let resolvedGid = nsId
      ? nsId.startsWith('gid://')
        ? nsId
        : `gid://gitlab/Group/${nsId}`
      : '';

    if (!resolvedGid && !nsPath) {
      const userRes = await fetchJsonWithTimeout(fetcher, `${base}/api/v4/user`, { method: 'GET', headers });
      if (userRes.res?.ok && userRes.data) {
        nsPath = String(userRes.data.username || '').trim();
      }
    }

    if (!resolvedGid && nsPath) {
      const nsLookup = await fetchJsonWithTimeout(fetcher, `${base}/api/graphql`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: 'query($p: ID!) { namespace(fullPath: $p) { id } }',
          variables: { p: nsPath },
        }),
      });
      const discoveredId = nsLookup.res?.ok ? String(nsLookup.data?.data?.namespace?.id || '').trim() : '';
      if (discoveredId) resolvedGid = discoveredId;
    }

    if (resolvedGid) {
      const gqlBody = {
        query:
          'query($ns: NamespaceID!) { ciMinutesUsage(namespaceId: $ns) { months { month nodes { minutes sharedRunnersDuration } } } }',
        variables: { ns: resolvedGid },
      };
      const { res, data } = await fetchJsonWithTimeout(fetcher, `${base}/api/graphql`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(gqlBody),
      });
      if (res?.ok && data?.data) {
        const months = data.data.ciMinutesUsage?.months;
        const firstMonthNodes = Array.isArray(months?.[0]?.nodes) ? months[0].nodes : [];
        const usedMin = firstMonthNodes.reduce((s, n) => s + Number(n.minutes || 0), 0);
        if (months) {
          return normalizeUsageSnapshot(
            {
              capability: cap,
              quota_total: defaultTotal,
              quota_used: usedMin,
              quota_remaining: Math.max(0, defaultTotal - usedMin),
              unit: 'compute_minutes',
              observed_at: nowIso,
              source: 'gitlab_graphql_ci_minutes_usage',
              confidence: 'fresh',
              note: `Live GitLab GraphQL ciMinutesUsage for ${nsPath || resolvedGid} (${usedMin}/${defaultTotal} compute minutes used).`,
            },
            manifest
          );
        }
      }
    }
    return normalizeUsageSnapshot(
      {
        capability: cap,
        quota_total: defaultTotal,
        quota_used: null,
        quota_remaining: null,
        unit: 'compute_minutes',
        observed_at: nowIso,
        source: 'gitlab_plan_baseline',
        confidence: 'unavailable',
        note: 'Configure namespace_id for live GitLab GraphQL ciMinutesUsage query.',
      },
      manifest
    );
  }

  if (provider === 'circleci') {
    const collabRes = await fetchJsonWithTimeout(fetcher, 'https://circleci.com/api/v2/me/collaborations', {
      method: 'GET',
      headers,
    });
    const orgSlug = String(meta.org_slug || (Array.isArray(collabRes.data) ? collabRes.data[0]?.slug : '') || '').trim();
    const totalCredits = String(meta.plan_tier || 'free').toLowerCase() === 'free' ? 30000 : null;
    if (orgSlug && meta.project_slug) {
      const insights = await fetchJsonWithTimeout(
        fetcher,
        `https://circleci.com/api/v2/insights/${meta.project_slug}/workflows?reporting-window=last-30-days`,
        { method: 'GET', headers }
      );
      if (insights.res?.ok && Array.isArray(insights.data?.items)) {
        const usedCredits = insights.data.items.reduce(
          (sum, wf) => sum + Number(wf?.metrics?.total_credits_used || 0),
          0
        );
        return normalizeUsageSnapshot(
          {
            capability: cap,
            quota_total: totalCredits,
            quota_used: usedCredits,
            quota_remaining: totalCredits !== null ? Math.max(0, totalCredits - usedCredits) : null,
            unit: 'credits',
            observed_at: nowIso,
            source: 'circleci_insights_v2',
            confidence: 'estimated_from_observed',
            note: 'Observed from CircleCI Insights v2 workflow metrics in native credits.',
          },
          manifest
        );
      }
    }
    if (orgSlug) {
      const orgInsights = await fetchJsonWithTimeout(
        fetcher,
        `https://circleci.com/api/v2/insights/pages/${orgSlug}/summary?reporting-window=last-30-days`,
        { method: 'GET', headers }
      );
      if (orgInsights.res?.ok && orgInsights.data) {
        const orgMetricsCredits = orgInsights.data?.org_data?.metrics?.total_credits_used;
        const projectList = Array.isArray(orgInsights.data?.org_project_data) ? orgInsights.data.org_project_data : [];
        const hasOrgMetric = typeof orgMetricsCredits === 'number' && Number.isFinite(orgMetricsCredits);
        if (hasOrgMetric || projectList.length > 0) {
          const usedCredits = hasOrgMetric
            ? orgMetricsCredits
            : projectList.reduce((sum, proj) => sum + Number(proj?.metrics?.total_credits_used || 0), 0);
          return normalizeUsageSnapshot(
            {
              capability: cap,
              quota_total: totalCredits,
              quota_used: usedCredits,
              quota_remaining: totalCredits !== null ? Math.max(0, totalCredits - usedCredits) : null,
              unit: 'credits',
              observed_at: nowIso,
              source: 'circleci_org_insights_v2',
              confidence: 'estimated_from_observed',
              note: `Observed from CircleCI Org Insights v2 (${orgSlug}, last 30 days): ${usedCredits} credits used.`,
            },
            manifest
          );
        }
      }
    }
    return normalizeUsageSnapshot(
      {
        capability: cap,
        quota_total: totalCredits,
        quota_used: null,
        quota_remaining: null,
        unit: 'credits',
        observed_at: nowIso,
        source: 'circleci_api_v2',
        confidence: 'unavailable',
        note: 'CircleCI free tier grants 30,000 credits/month; org-wide remaining balance requires async usage_export_job or project insights.',
      },
      manifest
    );
  }

  if (provider === 'buildkite') {
    const orgSlug = String(meta.org_slug || meta.org || accountId || '').trim();
    const totalJobs = Number(meta.monthly_job_quota) || 1000;
    if (orgSlug) {
      const agentsRes = await fetchJsonWithTimeout(
        fetcher,
        `https://api.buildkite.com/v2/organizations/${encodeURIComponent(orgSlug)}/agents`,
        { method: 'GET', headers }
      );
      if (agentsRes.res?.ok && Array.isArray(agentsRes.data)) {
        const connected = agentsRes.data.filter((a) => a?.connection_state === 'connected').length;
        return normalizeUsageSnapshot(
          {
            capability: cap,
            quota_total: totalJobs,
            quota_used: null,
            quota_remaining: null,
            concurrency_total: Math.max(1, connected),
            concurrency_remaining: Math.max(1, connected),
            unit: 'jobs',
            observed_at: nowIso,
            source: 'buildkite_api_v2',
            confidence: 'estimated_from_observed',
            note: `Buildkite org "${orgSlug}" has ${connected} connected agent(s); monthly job consumption is tracked via pipeline builds.`,
          },
          manifest
        );
      }
    }
    return normalizeUsageSnapshot(
      {
        capability: cap,
        quota_total: totalJobs,
        quota_used: null,
        quota_remaining: null,
        unit: 'jobs',
        observed_at: nowIso,
        source: 'buildkite_api_v2',
        confidence: 'unavailable',
        note: 'Configure org_slug metadata to observe Buildkite agent concurrency and pipeline usage.',
      },
      manifest
    );
  }

  if (provider === 'semaphore') {
    const orgSlug = String(meta.org_slug || meta.org || accountId || '').trim();
    const base = String(meta.base_url || (orgSlug ? `https://${orgSlug}.semaphoreci.com` : '')).replace(/\/+$/, '');
    const totalMinutes = Number(meta.monthly_minutes_quota) || 1300;
    if (base) {
      const wfRes = await fetchJsonWithTimeout(fetcher, `${base}/api/v1alpha/projects`, { method: 'GET', headers });
      if (wfRes.res?.ok) {
        const count = Array.isArray(wfRes.data) ? wfRes.data.length : 0;
        return normalizeUsageSnapshot(
          {
            capability: cap,
            quota_total: totalMinutes,
            quota_used: null,
            quota_remaining: null,
            unit: 'minutes',
            observed_at: nowIso,
            source: 'semaphore_api_v1alpha',
            confidence: 'unavailable',
            note: `Semaphore org reachable (${count} project(s)); billing minute consumption is not exposed via v1alpha projects API.`,
          },
          manifest
        );
      }
    }
    return normalizeUsageSnapshot(
      {
        capability: cap,
        quota_total: totalMinutes,
        quota_used: null,
        quota_remaining: null,
        unit: 'minutes',
        observed_at: nowIso,
        source: 'semaphore_api_v1alpha',
        confidence: 'unavailable',
        note: 'Configure org_slug or base_url for Semaphore API telemetry.',
      },
      manifest
    );
  }

  if (provider === 'appveyor') {
    const totalMinutes = Number(meta.monthly_minutes_quota) || 1000;
    const projRes = await fetchJsonWithTimeout(fetcher, 'https://ci.appveyor.com/api/projects', { method: 'GET', headers });
    const count = projRes.res?.ok && Array.isArray(projRes.data) ? projRes.data.length : 0;
    return normalizeUsageSnapshot(
      {
        capability: cap,
        quota_total: totalMinutes,
        quota_used: null,
        quota_remaining: null,
        concurrency_total: Number(meta.concurrent_jobs) || 1,
        unit: 'minutes',
        observed_at: nowIso,
        source: 'appveyor_api',
        confidence: 'unavailable',
        note: projRes.res?.ok
          ? `AppVeyor account reachable (${count} project(s)); free tier includes 1 concurrent build job.`
          : 'AppVeyor API did not return project telemetry.',
      },
      manifest
    );
  }

  if (provider === 'gitea') {
    const base = String(meta.base_url || 'https://gitea.com').replace(/\/+$/, '');
    const userRes = await fetchJsonWithTimeout(fetcher, `${base}/api/v1/user`, { method: 'GET', headers });
    const selfHosted = meta.self_hosted_runners === true || base !== 'https://gitea.com';
    return normalizeUsageSnapshot(
      {
        capability: cap,
        quota_total: selfHosted ? null : Number(meta.monthly_minutes_quota) || 2000,
        quota_used: null,
        quota_remaining: null,
        unit: 'minutes',
        observed_at: nowIso,
        source: 'gitea_api_v1',
        confidence: 'unavailable',
        note: userRes.res?.ok
          ? `Gitea instance (${base}) reachable for user ${userRes.data?.login || userRes.data?.username || 'authenticated'}.`
          : 'Gitea API telemetry unavailable.',
      },
      manifest
    );
  }

  if (provider === 'azure_devops') {
    const org = String(meta.org || accountId || '').trim();
    const billingLinked = meta.billing_linked !== false;
    const totalMinutes = billingLinked ? 1800 : 0;
    if (org) {
      const { res, data } = await fetchJsonWithTimeout(
        fetcher,
        `https://dev.azure.com/${encodeURIComponent(org)}/_apis/distributedtask/resourceusage?api-version=7.1`,
        { method: 'GET', headers }
      );
      if (res?.ok && data) {
        const msRuns = data.msHostedRuns || data;
        const used = typeof msRuns?.totalTimeInMinutes === 'number' ? msRuns.totalTimeInMinutes : null;
        const limit = typeof msRuns?.freeTimeInMinutes === 'number' ? msRuns.freeTimeInMinutes : totalMinutes;
        const parallel = typeof data.paidPrivateAgentSlots === 'number' ? data.paidPrivateAgentSlots + 1 : 1;
        return normalizeUsageSnapshot(
          {
            capability: cap,
            quota_total: limit,
            quota_used: used,
            quota_remaining: used !== null ? Math.max(0, limit - used) : null,
            unit: 'minutes',
            concurrency_remaining: parallel,
            observed_at: nowIso,
            source: 'azure_devops_resourceusage_v7_1',
            confidence: used !== null ? 'fresh' : 'unavailable',
          },
          manifest
        );
      }
    }
    return normalizeUsageSnapshot(
      {
        capability: cap,
        quota_total: totalMinutes,
        quota_used: null,
        quota_remaining: null,
        unit: 'minutes',
        observed_at: nowIso,
        source: 'azure_devops_unavailable',
        confidence: 'unavailable',
        note: 'Set Azure DevOps Organization to query live _apis/distributedtask/resourceusage.',
      },
      manifest
    );
  }

  if (provider === 'bitbucket') {
    const ws = String(meta.workspace || accountId || '').trim();
    const repo = String(meta.sample_repo || '').trim();
    if (ws && repo) {
      const { res, data } = await fetchJsonWithTimeout(
        fetcher,
        `https://api.bitbucket.org/2.0/repositories/${encodeURIComponent(ws)}/${encodeURIComponent(repo)}/pipelines/?pagelen=20`,
        { method: 'GET', headers }
      );
      if (res?.ok && Array.isArray(data?.values)) {
        const usedMinutes = Number(
          (data.values.reduce((sum, p) => sum + Number(p.build_seconds_used || 0), 0) / 60).toFixed(2)
        );
        return normalizeUsageSnapshot(
          {
            capability: cap,
            quota_total: 50,
            quota_used: usedMinutes,
            quota_remaining: Math.max(0, 50 - usedMinutes),
            unit: 'build_minutes',
            observed_at: nowIso,
            source: 'bitbucket_pipelines_observed',
            confidence: 'estimated_from_observed',
            note: 'Aggregated from observed repository pipeline runs (Bitbucket has no workspace remaining-balance REST endpoint).',
          },
          manifest
        );
      }
    }
    return normalizeUsageSnapshot(
      {
        capability: cap,
        quota_total: 50,
        quota_used: null,
        quota_remaining: null,
        unit: 'build_minutes',
        observed_at: nowIso,
        source: 'bitbucket_no_workspace_balance_api',
        confidence: 'unavailable',
        note: 'Bitbucket Cloud exposes no workspace monthly quota balance endpoint (50 build min/mo free baseline).',
      },
      manifest
    );
  }

  if (provider === 'google_cloud') {
    const { res, data } = await fetchJsonWithTimeout(
      fetcher,
      'https://cloudshell.googleapis.com/v1/users/me/environments/default',
      { method: 'GET', headers }
    );
    const resetAt = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
    return normalizeUsageSnapshot(
      {
        capability: cap,
        quota_total: cap === 'cloud_shell' ? 50 : null,
        quota_used: null,
        quota_remaining: cap === 'cloud_shell' && res?.ok ? 50 : null,
        unit: cap === 'cloud_shell' ? 'hours_per_week' : 'minutes',
        reset_at: cap === 'cloud_shell' ? resetAt : null,
        observed_at: nowIso,
        source: res?.ok ? 'cloudshell_environment_probe' : 'google_cloud_unavailable',
        confidence: res?.ok && cap === 'cloud_shell' ? 'estimated_from_observed' : 'unavailable',
        note: res?.ok
          ? `Cloud Shell state: ${data?.state || 'READY'}. Weekly rolling quota is 50 h/week with 5 GiB persistent $HOME (not repository storage).`
          : 'Google Cloud usage endpoint unreachable.',
      },
      manifest
    );
  }

  if (provider === 'openrouter') {
    const { res, data } = await fetchJsonWithTimeout(fetcher, 'https://openrouter.ai/api/v1/auth/key', {
      method: 'GET',
      headers,
    });
    if (res?.ok && data?.data) {
      const limit = typeof data.data.limit === 'number' ? data.data.limit : null;
      const used = typeof data.data.usage === 'number' ? data.data.usage : null;
      const remaining = typeof data.data.limit_remaining === 'number' ? data.data.limit_remaining : limit !== null && used !== null ? Math.max(0, limit - used) : null;
      if (limit !== null) {
        return normalizeUsageSnapshot(
          {
            capability: cap,
            quota_total: limit,
            quota_used: used,
            quota_remaining: remaining,
            unit: 'credits',
            observed_at: nowIso,
            source: 'openrouter_auth_key',
            confidence: remaining !== null ? 'fresh' : 'unavailable',
          },
          manifest
        );
      }
      const creditsRes = await fetchJsonWithTimeout(fetcher, 'https://openrouter.ai/api/v1/credits', {
        method: 'GET',
        headers,
      });
      const credits = creditsRes.res?.ok ? creditsRes.data?.data : null;
      const totalCredits = typeof credits?.total_credits === 'number' ? credits.total_credits : null;
      const totalUsage = typeof credits?.total_usage === 'number' ? credits.total_usage : null;
      if (totalCredits !== null) {
        return normalizeUsageSnapshot(
          {
            capability: cap,
            quota_total: totalCredits,
            quota_used: totalUsage,
            quota_remaining: totalUsage !== null ? Math.max(0, Number((totalCredits - totalUsage).toFixed(6))) : null,
            unit: 'credits',
            observed_at: nowIso,
            source: 'openrouter_credits_api',
            confidence: 'fresh',
            note: 'Key has no credit limit; total purchased credits and usage from the OpenRouter credits API.',
          },
          manifest
        );
      }
      return normalizeUsageSnapshot(
        {
          capability: cap,
          quota_total: null,
          quota_used: used,
          quota_remaining: null,
          unit: 'credits',
          observed_at: nowIso,
          source: 'openrouter_auth_key',
          confidence: 'unavailable',
        },
        manifest
      );
    }
  }

  if (provider === 'render') {
    const { res, data } = await fetchJsonWithTimeout(fetcher, 'https://api.render.com/v1/services?limit=1', {
      method: 'GET',
      headers,
    });
    if (res?.ok) {
      return normalizeUsageSnapshot(
        {
          capability: cap,
          quota_total: 750,
          quota_used: null,
          quota_remaining: null,
          unit: 'instance_hours',
          observed_at: nowIso,
          source: 'render_services_probe',
          confidence: 'unavailable',
          note: `Render exposes dashboard billing totals only (${Array.isArray(data) ? data.length : 0} service(s) sampled); RateLimit-Remaining=${res.headers.get('RateLimit-Remaining') || 'n/a'}.`,
        },
        manifest
      );
    }
  }

  if (provider === 'fly') {
    const { res, data } = await fetchJsonWithTimeout(fetcher, 'https://api.fly.io/graphql', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'query { currentUser { email organizations { nodes { id slug name type } } } }' }),
    });
    if (res?.ok && data?.data?.currentUser) {
      return normalizeUsageSnapshot(
        {
          capability: cap,
          quota_total: null,
          quota_used: null,
          quota_remaining: null,
          unit: 'credits',
          observed_at: nowIso,
          source: 'fly_graphql_orgs',
          confidence: 'unavailable',
          note: 'Fly token API verifies organizations cleanly; credit balance is exposed only via Fly dashboard/MCP.',
        },
        manifest
      );
    }
  }

  if (provider === 'northflank') {
    const { res, data } = await fetchJsonWithTimeout(fetcher, 'https://api.northflank.com/v1/organization/billing/usage', {
      method: 'GET',
      headers,
    });
    if (res?.ok && data?.data) {
      return normalizeUsageSnapshot(
        {
          capability: cap,
          quota_total: typeof data.data.creditLimit === 'number' ? data.data.creditLimit : null,
          quota_used: typeof data.data.totalCost === 'number' ? data.data.totalCost : null,
          quota_remaining:
            typeof data.data.creditLimit === 'number' && typeof data.data.totalCost === 'number'
              ? Math.max(0, data.data.creditLimit - data.data.totalCost)
              : null,
          unit: 'credits',
          observed_at: nowIso,
          source: 'northflank_billing_usage_api',
          confidence: 'fresh',
        },
        manifest
      );
    }
  }

  if (provider === 'modal') {
    const { res, data } = await fetchJsonWithTimeout(fetcher, 'https://api.modal.com/v1/workspaces', {
      method: 'GET',
      headers,
    });
    if (res?.ok) {
      const creditsRemaining =
        typeof data?.credits_remaining === 'number' && Number.isFinite(data.credits_remaining)
          ? data.credits_remaining
          : null;
      const creditsTotal =
        typeof data?.credits_total === 'number' && Number.isFinite(data.credits_total)
          ? data.credits_total
          : 30;
      return normalizeUsageSnapshot(
        {
          capability: cap,
          quota_total: creditsTotal,
          quota_used: creditsRemaining !== null ? Math.max(0, creditsTotal - creditsRemaining) : null,
          quota_remaining: creditsRemaining,
          unit: 'credits_usd',
          observed_at: nowIso,
          source: 'modal_workspaces_probe',
          confidence: creditsRemaining !== null ? 'fresh' : 'unavailable',
          note:
            creditsRemaining !== null
              ? 'Live Modal workspace credit balance reported by API.'
              : 'Modal token verified ($30/mo recurring free credit tier); live remaining credit balance is not exposed by this endpoint.',
        },
        manifest
      );
    }
  }

  if (provider === 'blaxel') {
    const { res, data } = await fetchJsonWithTimeout(fetcher, 'https://api.blaxel.ai/v0/workspaces', {
      method: 'GET',
      headers,
    });
    if (res?.ok) {
      const rem =
        typeof data?.credits_remaining === 'number' && Number.isFinite(data.credits_remaining)
          ? data.credits_remaining
          : null;
      return normalizeUsageSnapshot(
        {
          capability: cap,
          quota_total: 200,
          quota_used: rem !== null ? Math.max(0, 200 - rem) : null,
          quota_remaining: rem,
          unit: 'credits_usd',
          observed_at: nowIso,
          source: 'blaxel_workspaces_probe',
          confidence: rem !== null ? 'fresh' : 'unavailable',
          note:
            rem !== null
              ? 'Live Blaxel credit balance reported by API.'
              : 'Blaxel workspace verified (up to $200 free credits); live remaining balance is not exposed by /v0/workspaces.',
        },
        manifest
      );
    }
  }

  if (provider === 'daytona') {
    const baseUrl = String(meta.api_url || 'https://app.daytona.io/api').replace(/\/+$/, '');
    const { res, data } = await fetchJsonWithTimeout(fetcher, `${baseUrl}/sandbox`, {
      method: 'GET',
      headers,
    });
    if (res?.ok) {
      const count = Array.isArray(data) ? data.length : Array.isArray(data?.items) ? data.items.length : 0;
      return normalizeUsageSnapshot(
        {
          capability: cap,
          quota_total: 200,
          quota_used: null,
          quota_remaining: null,
          unit: 'credits_usd',
          observed_at: nowIso,
          source: 'daytona_sandbox_probe',
          confidence: 'unavailable',
          note: `Daytona verified (${count} sandbox(es) visible; $200 free compute tier); live credit balance is dashboard-only.`,
        },
        manifest
      );
    }
  }

  if (provider === 'e2b') {
    const { res, data } = await fetchJsonWithTimeout(fetcher, 'https://api.e2b.dev/sandboxes', {
      method: 'GET',
      headers,
    });
    if (res?.ok) {
      const active = Array.isArray(data) ? data.length : 0;
      return normalizeUsageSnapshot(
        {
          capability: cap,
          quota_total: 100,
          quota_used: null,
          quota_remaining: null,
          concurrency_remaining: Math.max(0, 20 - active),
          unit: 'credits_usd',
          observed_at: nowIso,
          source: 'e2b_sandboxes_probe',
          confidence: 'unavailable',
          note: `E2B verified (${active} active sandbox(es), ${Math.max(0, 20 - active)} concurrency slots remaining; $100 free credits); live dollar balance is dashboard-only.`,
        },
        manifest
      );
    }
  }

  if (provider === 'snapdeploy') {
    const { res, data } = await fetchJsonWithTimeout(fetcher, 'https://api.snapdeploy.io/v1/containers', {
      method: 'GET',
      headers,
    });
    if (res?.ok) {
      const list = Array.isArray(data) ? data : Array.isArray(data?.containers) ? data.containers : Array.isArray(data?.data) ? data.data : [];
      const active = list.length;
      return normalizeUsageSnapshot(
        {
          capability: cap,
          quota_total: 100,
          quota_used: null,
          quota_remaining: null,
          concurrency_remaining: Math.max(0, 4 - active),
          unit: 'instance_hours',
          observed_at: nowIso,
          source: 'snapdeploy_containers_probe',
          confidence: 'unavailable',
          note: `SnapDeploy verified (${active}/4 free Docker containers active); monthly 100 instance-hours remaining is not exposed via /v1/containers.`,
        },
        manifest
      );
    }
  }

  if (provider === 'turso') {
    const { res, data } = await fetchJsonWithTimeout(fetcher, 'https://api.turso.tech/v1/organizations', {
      method: 'GET',
      headers,
    });
    if (res?.ok) {
      const orgs = Array.isArray(data) ? data : Array.isArray(data?.organizations) ? data.organizations : [];
      const orgSlug = String(meta.org_slug || accountId || orgs[0]?.slug || '').trim();
      if (orgSlug) {
        const dbRes = await fetchJsonWithTimeout(fetcher, `https://api.turso.tech/v1/organizations/${encodeURIComponent(orgSlug)}/databases`, {
          method: 'GET',
          headers,
        });
        if (dbRes.res?.ok && Array.isArray(dbRes.data?.databases)) {
          const usedDbs = dbRes.data.databases.length;
          return normalizeUsageSnapshot(
            {
              capability: cap,
              quota_total: 500,
              quota_used: usedDbs,
              quota_remaining: Math.max(0, 500 - usedDbs),
              unit: 'databases',
              observed_at: nowIso,
              source: 'turso_databases_api',
              confidence: 'fresh',
              note: `Turso org ${orgSlug}: ${usedDbs}/500 starter SQLite databases in use.`,
            },
            manifest
          );
        }
      }
      return normalizeUsageSnapshot(
        {
          capability: cap,
          quota_total: 500,
          quota_used: null,
          quota_remaining: null,
          unit: 'databases',
          observed_at: nowIso,
          source: 'turso_organizations_probe',
          confidence: 'unavailable',
          note: `Turso verified (${orgs.length} org(s) accessible); specify org_slug to query live database count.`,
        },
        manifest
      );
    }
  }

  if (provider === 'backblaze_b2') {
    const keyId = String(accountId || meta.key_id || '').trim();
    if (keyId && token) {
      const basic = typeof btoa === 'function'
        ? btoa(`${keyId}:${token}`)
        : Buffer.from(`${keyId}:${token}`).toString('base64');
      const { res, data } = await fetchJsonWithTimeout(fetcher, 'https://api.backblazeb2.com/b2api/v3/b2_authorize_account', {
        method: 'GET',
        headers: {
          authorization: `Basic ${basic}`,
          accept: 'application/json',
        },
      });
      if (res?.ok && data?.accountId) {
        return normalizeUsageSnapshot(
          {
            capability: cap,
            quota_total: 10,
            quota_used: null,
            quota_remaining: null,
            unit: 'gb_storage',
            observed_at: nowIso,
            source: 'backblaze_b2_authorize_api',
            confidence: 'unavailable',
            note: `Backblaze B2 account ${data.accountId} authorized; 10 GB free storage tier.`,
          },
          manifest
        );
      }
    }
    return normalizeUsageSnapshot(
      {
        capability: cap,
        quota_total: 10,
        quota_used: null,
        quota_remaining: null,
        unit: 'gb_storage',
        observed_at: nowIso,
        source: 'backblaze_b2_configured',
        confidence: 'unavailable',
        note: 'Backblaze B2 credentials configured; provide Application Key ID + Key for live authorization probe.',
      },
      manifest
    );
  }

  if (provider === 'tigris') {
    const endpoint = String(meta.s3_endpoint || 'https://fly.storage.tigris.dev').trim();
    return normalizeUsageSnapshot(
      {
        capability: cap,
        quota_total: 5,
        quota_used: null,
        quota_remaining: null,
        unit: 'gb_storage',
        observed_at: nowIso,
        source: 'tigris_s3_configured',
        confidence: 'unavailable',
        note: `Tigris Data S3-compatible storage configured (${endpoint}); 5 GB free tier with zero egress.`,
      },
      manifest
    );
  }

  if (provider === 'firebase') {
    const projectId = String(accountId || meta.project_id || '').trim();
    if (projectId && token) {
      const { res, data } = await fetchJsonWithTimeout(
        fetcher,
        `https://storage.googleapis.com/storage/v1/b?project=${encodeURIComponent(projectId)}`,
        { method: 'GET', headers }
      );
      if (res?.ok) {
        const buckets = Array.isArray(data?.items) ? data.items : [];
        return normalizeUsageSnapshot(
          {
            capability: cap,
            quota_total: 5,
            quota_used: null,
            quota_remaining: null,
            unit: 'gb_storage',
            observed_at: nowIso,
            source: 'firebase_storage_buckets_api',
            confidence: 'unavailable',
            note: `Firebase project ${projectId}: ${buckets.length} Cloud Storage bucket(s) accessible (5 GB Spark free).`,
          },
          manifest
        );
      }
    }
    return normalizeUsageSnapshot(
      {
        capability: cap,
        quota_total: 5,
        quota_used: null,
        quota_remaining: null,
        unit: 'gb_storage',
        observed_at: nowIso,
        source: 'firebase_storage_configured',
        confidence: 'unavailable',
        note: 'Firebase Storage configured; provide Firebase Project ID + OAuth access token to list buckets.',
      },
      manifest
    );
  }

  if (provider === 'backblaze_b2') {
    const keyId = String(accountId || meta.key_id || '').trim();
    if (keyId && token) {
      const basic = typeof btoa === 'function'
        ? btoa(`${keyId}:${token}`)
        : Buffer.from(`${keyId}:${token}`).toString('base64');
      const { res, data } = await fetchJsonWithTimeout(fetcher, 'https://api.backblazeb2.com/b2api/v3/b2_authorize_account', {
        method: 'GET',
        headers: {
          authorization: `Basic ${basic}`,
          accept: 'application/json',
        },
      });
      if (res?.ok && data?.accountId) {
        return normalizeUsageSnapshot(
          {
            capability: cap,
            quota_total: 10,
            quota_used: null,
            quota_remaining: null,
            unit: 'gb_storage',
            observed_at: nowIso,
            source: 'backblaze_b2_authorize_api',
            confidence: 'unavailable',
            note: `Backblaze B2 account ${data.accountId} authorized; 10 GB free storage tier.`,
          },
          manifest
        );
      }
    }
    return normalizeUsageSnapshot(
      {
        capability: cap,
        quota_total: 10,
        quota_used: null,
        quota_remaining: null,
        unit: 'gb_storage',
        observed_at: nowIso,
        source: 'backblaze_b2_configured',
        confidence: 'unavailable',
        note: 'Backblaze B2 credentials configured; provide Application Key ID + Key for live authorization probe.',
      },
      manifest
    );
  }

  if (provider === 'tigris') {
    const endpoint = String(meta.s3_endpoint || 'https://fly.storage.tigris.dev').trim();
    return normalizeUsageSnapshot(
      {
        capability: cap,
        quota_total: 5,
        quota_used: null,
        quota_remaining: null,
        unit: 'gb_storage',
        observed_at: nowIso,
        source: 'tigris_s3_configured',
        confidence: 'unavailable',
        note: `Tigris Data S3-compatible storage configured (${endpoint}); 5 GB free tier with zero egress.`,
      },
      manifest
    );
  }

  if (provider === 'firebase') {
    const projectId = String(accountId || meta.project_id || '').trim();
    if (projectId && token) {
      const { res, data } = await fetchJsonWithTimeout(
        fetcher,
        `https://storage.googleapis.com/storage/v1/b?project=${encodeURIComponent(projectId)}`,
        { method: 'GET', headers }
      );
      if (res?.ok) {
        const buckets = Array.isArray(data?.items) ? data.items : [];
        return normalizeUsageSnapshot(
          {
            capability: cap,
            quota_total: 5,
            quota_used: null,
            quota_remaining: null,
            unit: 'gb_storage',
            observed_at: nowIso,
            source: 'firebase_storage_buckets_api',
            confidence: 'unavailable',
            note: `Firebase project ${projectId}: ${buckets.length} Cloud Storage bucket(s) accessible (5 GB Spark free).`,
          },
          manifest
        );
      }
    }
    return normalizeUsageSnapshot(
      {
        capability: cap,
        quota_total: 5,
        quota_used: null,
        quota_remaining: null,
        unit: 'gb_storage',
        observed_at: nowIso,
        source: 'firebase_storage_configured',
        confidence: 'unavailable',
        note: 'Firebase Storage configured; provide Firebase Project ID + OAuth access token to list buckets.',
      },
      manifest
    );
  }

  if (provider === 'oracle_cloud') {
    const region = String(meta.region || 'us-ashburn-1').trim();
    const tenancyId = String(meta.tenancy_id || accountId || '').trim();
    const url = tenancyId
      ? `https://identity.${region}.oraclecloud.com/20160918/tenancies/${encodeURIComponent(tenancyId)}`
      : `https://identity.${region}.oraclecloud.com/20160918/tenancies`;
    const { res } = await fetchJsonWithTimeout(fetcher, url, { method: 'GET', headers });
    if (res?.ok) {
      return normalizeUsageSnapshot(
        {
          capability: cap,
          quota_total: 3000,
          quota_used: null,
          quota_remaining: null,
          unit: 'ocpu_hours',
          observed_at: nowIso,
          source: 'oci_tenancy_probe',
          confidence: 'unavailable',
          note: 'Oracle Cloud Always Free tenancy verified (4 ARM OCPU / 24 GB RAM + 2 AMD VMs); live OCPU-hours require OCI Usage API.',
        },
        manifest
      );
    }
  }

  if (provider === 'huggingface') {
    const { res, data } = await fetchJsonWithTimeout(fetcher, 'https://huggingface.co/api/whoami-v2', {
      method: 'GET',
      headers,
    });
    if (res?.ok && data) {
      return normalizeUsageSnapshot(
        {
          capability: cap,
          quota_total: null,
          quota_used: null,
          quota_remaining: null,
          unit: 'credits',
          observed_at: nowIso,
          source: 'huggingface_whoami_probe',
          confidence: 'unavailable',
          note: `Hugging Face verified (${data.name || 'authenticated'}; Spaces Docker 2 vCPU / 16 GB RAM free tier + serverless inference); live monthly credit balance is not exposed by /api/whoami-v2.`,
        },
        manifest
      );
    }
  }

  if (provider === 'cloudflare') {
    let cfAccountId = String(accountId || meta.account_id || '').trim();
    if (!cfAccountId) {
      const acctRes = await fetchJsonWithTimeout(
        fetcher,
        'https://api.cloudflare.com/client/v4/accounts?page=1&per_page=5',
        { method: 'GET', headers }
      );
      if (acctRes.res?.ok && acctRes.data?.success && Array.isArray(acctRes.data?.result)) {
        cfAccountId = String(acctRes.data.result[0]?.id || '').trim();
      }
    }
    if (cfAccountId) {
      const now = new Date();
      const dayStart = `${now.toISOString().slice(0, 10)}T00:00:00Z`;
      const nextMidnight = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString();
      const tier = String(meta.plan_tier || 'free').toLowerCase();
      const dailyLimit =
        typeof meta.quota_total === 'number' && Number.isFinite(meta.quota_total)
          ? meta.quota_total
          : tier === 'paid'
            ? 10000000
            : 100000;
      const gqlQuery = {
        query:
          'query($accountTag: String!, $since: Time!, $until: Time!) { viewer { accounts(filter: { accountTag: $accountTag }) { workersInvocationsAdaptive(limit: 100, filter: { datetime_geq: $since, datetime_leq: $until }) { sum { requests subrequests } } } } }',
        variables: { accountTag: cfAccountId, since: dayStart, until: nowIso },
      };
      const gqlRes = await fetchJsonWithTimeout(fetcher, 'https://api.cloudflare.com/client/v4/graphql', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(gqlQuery),
      });
      const gqlErrors = Array.isArray(gqlRes.data?.errors) ? gqlRes.data.errors : [];
      const errorSummary = gqlErrors
        .map((e) => String(e?.message || '').trim())
        .filter(Boolean)
        .slice(0, 3)
        .join('; ')
        .slice(0, 240);
      const accountsNode = gqlRes.data?.data?.viewer?.accounts;
      if (gqlRes.res?.ok && Array.isArray(accountsNode)) {
        const groups = Array.isArray(accountsNode[0]?.workersInvocationsAdaptive)
          ? accountsNode[0].workersInvocationsAdaptive
          : [];
        const usedRequests = groups.reduce((sum, g) => sum + Number(g?.sum?.requests || 0), 0);
        return normalizeUsageSnapshot(
          {
            capability: cap,
            quota_total: dailyLimit,
            quota_used: usedRequests,
            quota_remaining: Math.max(0, dailyLimit - usedRequests),
            unit: 'requests',
            reset_at: nextMidnight,
            observed_at: nowIso,
            source: 'cloudflare_graphql_workers_invocations',
            confidence: 'fresh',
            note: `Cloudflare Workers GraphQL invocations today (${usedRequests}/${dailyLimit} daily requests).${errorSummary ? ` Partial GraphQL errors: ${errorSummary}` : ''}`,
          },
          manifest
        );
      }
      return normalizeUsageSnapshot(
        {
          capability: cap,
          quota_total: dailyLimit,
          quota_used: null,
          quota_remaining: null,
          unit: 'requests',
          observed_at: nowIso,
          source: 'cloudflare_graphql_unavailable',
          confidence: 'unavailable',
          note: `Cloudflare Workers GraphQL unavailable (HTTP ${gqlRes.res?.status ?? 'unknown'}${errorSummary ? `: ${errorSummary}` : ''}). Token requires Account Analytics:Read permission for workersInvocationsAdaptive.`,
        },
        manifest
      );
    }
  }

  if (provider === 'neon') {
    let orgId = String(accountId || meta.org_id || '').trim();
    if (!orgId) {
      const orgsRes = await fetchJsonWithTimeout(
        fetcher,
        'https://console.neon.tech/api/v2/users/me/organizations',
        { method: 'GET', headers }
      );
      if (orgsRes.res?.ok && Array.isArray(orgsRes.data?.organizations)) {
        orgId = String(orgsRes.data.organizations[0]?.id || '').trim();
      }
    }
    const tier = String(meta.plan_tier || 'free').toLowerCase();
    const monthlyLimit =
      typeof meta.quota_total === 'number' && Number.isFinite(meta.quota_total)
        ? meta.quota_total
        : tier === 'free'
          ? 191.9
          : null;
    const now = new Date();
    const monthStart = `${now.toISOString().slice(0, 7)}-01T00:00:00Z`;
    const nextMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
    const orgQs = orgId ? `&org_id=${encodeURIComponent(orgId)}` : '';
    const consRes = await fetchJsonWithTimeout(
      fetcher,
      `https://console.neon.tech/api/v2/consumption_history/v2/projects?from=${encodeURIComponent(monthStart)}&to=${encodeURIComponent(nowIso)}&granularity=monthly${orgQs}&metrics=compute_unit_seconds`,
      { method: 'GET', headers }
    );
    if (consRes.res?.ok && Array.isArray(consRes.data?.projects)) {
      let computeSeconds = 0;
      for (const proj of consRes.data.projects) {
        for (const period of Array.isArray(proj?.periods) ? proj.periods : []) {
          for (const c of Array.isArray(period?.consumption) ? period.consumption : []) {
            if (Array.isArray(c?.metrics)) {
              for (const m of c.metrics) {
                if (m?.metric_name === 'compute_unit_seconds') {
                  computeSeconds += Number(m?.value || 0);
                }
              }
            } else {
              computeSeconds += Number(c?.compute_unit_seconds ?? c?.compute_time_seconds ?? c?.active_time_seconds ?? 0);
            }
          }
        }
      }
      const usedHours = Number((computeSeconds / 3600).toFixed(3));
      return normalizeUsageSnapshot(
        {
          capability: cap,
          quota_total: monthlyLimit,
          quota_used: usedHours,
          quota_remaining: monthlyLimit !== null ? Math.max(0, Number((monthlyLimit - usedHours).toFixed(3))) : null,
          unit: 'compute_hours',
          reset_at: nextMonth,
          observed_at: nowIso,
          source: 'neon_consumption_history_v2',
          confidence: 'fresh',
          note: `Neon monthly compute usage across ${consRes.data.projects.length} project(s).`,
        },
        manifest
      );
    }
    const neonErr =
      typeof consRes.data?.message === 'string'
        ? consRes.data.message
        : typeof consRes.data?.error === 'string'
          ? consRes.data.error
          : null;
    return normalizeUsageSnapshot(
      {
        capability: cap,
        quota_total: monthlyLimit,
        quota_used: null,
        quota_remaining: null,
        unit: 'compute_hours',
        observed_at: nowIso,
        source: 'neon_consumption_history_unavailable',
        confidence: 'unavailable',
        note: `Neon consumption history v2 unavailable (HTTP ${consRes.res?.status ?? 'unknown'}${neonErr ? `: ${neonErr.slice(0, 160)}` : ''}). v2 metrics require a Launch plan or above; free-plan credentials may be denied access.`,
      },
      manifest
    );
  }

  if (provider === 'supabase') {
    let orgSlug = String(accountId || meta.organization_slug || meta.org_slug || '').trim();
    const orgsRes = await fetchJsonWithTimeout(fetcher, 'https://api.supabase.com/v1/organizations', {
      method: 'GET',
      headers,
    });
    if (!orgSlug && orgsRes.res?.ok && Array.isArray(orgsRes.data) && orgsRes.data.length > 0) {
      orgSlug = String(orgsRes.data[0]?.slug || orgsRes.data[0]?.id || '').trim();
    }

    const [orgDetailRes, entRes, projRes] = await Promise.all([
      orgSlug
        ? fetchJsonWithTimeout(fetcher, `https://api.supabase.com/v1/organizations/${encodeURIComponent(orgSlug)}`, {
            method: 'GET',
            headers,
          })
        : Promise.resolve({ res: null, data: null }),
      orgSlug
        ? fetchJsonWithTimeout(
            fetcher,
            `https://api.supabase.com/v1/organizations/${encodeURIComponent(orgSlug)}/entitlements`,
            { method: 'GET', headers }
          )
        : Promise.resolve({ res: null, data: null }),
      fetchJsonWithTimeout(fetcher, 'https://api.supabase.com/v1/projects', {
        method: 'GET',
        headers,
      }),
    ]);

    const allProjects = projRes.res?.ok && Array.isArray(projRes.data) ? projRes.data : [];
    const orgProjects = orgSlug
      ? allProjects.filter((p) => p?.organization_slug === orgSlug || p?.organization_id === orgSlug)
      : allProjects;
    const activeProjects = orgProjects.filter(
      (p) => p?.status && !['INACTIVE', 'PAUSING', 'REMOVED'].includes(p.status)
    );
    const plan = orgDetailRes.res?.ok && orgDetailRes.data?.plan ? String(orgDetailRes.data.plan).toLowerCase() : null;
    const freeActiveLimit = plan === 'free' || (!plan && typeof meta.quota_total !== 'number') ? 2 : null;

    let projectRef = String(meta.project_ref || '').trim();
    if (!projectRef) {
      const activeProj = activeProjects.find((p) => p?.status === 'ACTIVE_HEALTHY') || activeProjects[0] || orgProjects[0];
      projectRef = String(activeProj?.id || activeProj?.ref || '').trim();
    }

    if (projectRef) {
      const [usageRes, reqCountRes, diskRes] = await Promise.all([
        fetchJsonWithTimeout(
          fetcher,
          `https://api.supabase.com/v1/projects/${encodeURIComponent(projectRef)}/analytics/endpoints/usage.api-counts`,
          { method: 'GET', headers }
        ),
        fetchJsonWithTimeout(
          fetcher,
          `https://api.supabase.com/v1/projects/${encodeURIComponent(projectRef)}/analytics/endpoints/usage.api-requests-count`,
          { method: 'GET', headers }
        ),
        fetchJsonWithTimeout(
          fetcher,
          `https://api.supabase.com/v1/projects/${encodeURIComponent(projectRef)}/config/disk/util`,
          { method: 'GET', headers }
        ),
      ]);

      const rows =
        usageRes.res?.ok && usageRes.data
          ? Array.isArray(usageRes.data?.result)
            ? usageRes.data.result
            : Array.isArray(usageRes.data)
              ? usageRes.data
              : []
          : [];
      let usedRequests = rows.reduce((sum, r) => {
        return (
          sum +
          Number(r?.total_rest_requests || 0) +
          Number(r?.total_auth_requests || 0) +
          Number(r?.total_storage_requests || 0) +
          Number(r?.total_realtime_requests || 0) +
          Number(r?.count || 0)
        );
      }, 0);
      if (usedRequests === 0 && reqCountRes.res?.ok && Array.isArray(reqCountRes.data?.result)) {
        usedRequests = reqCountRes.data.result.reduce((sum, r) => sum + Number(r?.count || 0), 0);
      }

      const hasApiTelemetry = Boolean(usageRes.res?.ok || reqCountRes.res?.ok);
      const diskPct =
        diskRes.res?.ok && typeof diskRes.data?.metrics?.fs_used_bytes === 'number' && typeof diskRes.data?.metrics?.fs_size_bytes === 'number' && diskRes.data.metrics.fs_size_bytes > 0
          ? `${Math.round((diskRes.data.metrics.fs_used_bytes / diskRes.data.metrics.fs_size_bytes) * 100)}% disk`
          : null;
      const entitlementFeatures = Array.isArray(entRes.data?.entitlements) ? entRes.data.entitlements.length : null;
      const quotaTotal =
        typeof meta.quota_total === 'number' && Number.isFinite(meta.quota_total)
          ? meta.quota_total
          : plan === 'free'
            ? 50000
            : null;

      if (hasApiTelemetry || orgProjects.length > 0) {
        return normalizeUsageSnapshot(
          {
            capability: cap,
            quota_total: quotaTotal,
            quota_used: hasApiTelemetry ? usedRequests : activeProjects.length,
            quota_remaining:
              quotaTotal !== null && hasApiTelemetry
                ? Math.max(0, quotaTotal - usedRequests)
                : freeActiveLimit !== null && !hasApiTelemetry
                  ? Math.max(0, freeActiveLimit - activeProjects.length)
                  : null,
            unit: hasApiTelemetry ? 'api_requests' : 'active_projects',
            concurrency_remaining: freeActiveLimit !== null ? Math.max(0, freeActiveLimit - activeProjects.length) : null,
            observed_at: nowIso,
            source: hasApiTelemetry ? 'supabase_management_usage_api_counts' : 'supabase_management_projects_quota',
            confidence: hasApiTelemetry ? 'estimated_from_observed' : 'fresh',
            note: [
              `Plan: ${plan || 'unknown'}`,
              `Projects: ${activeProjects.length} active / ${orgProjects.length} total${freeActiveLimit !== null ? ` (free limit ${freeActiveLimit})` : ''}`,
              hasApiTelemetry ? `Project ${projectRef}: ${usedRequests} API requests observed` : null,
              diskPct,
              entitlementFeatures !== null ? `${entitlementFeatures} org entitlements` : null,
            ]
              .filter(Boolean)
              .join(' · '),
          },
          manifest
        );
      }
    }
  }

  if (provider === 'vercel') {
    const teamQs = accountId || meta.team_id ? `&teamId=${encodeURIComponent(String(accountId || meta.team_id))}` : '';
    const { res, data } = await fetchJsonWithTimeout(
      fetcher,
      `https://api.vercel.com/v2/deployments?limit=20${teamQs}`,
      { method: 'GET', headers }
    );
    if (res?.ok) {
      const rlLimit = Number(res.headers.get('x-ratelimit-limit'));
      const rlRem = Number(res.headers.get('x-ratelimit-remaining'));
      const hasRl = Number.isFinite(rlLimit) && rlLimit > 0 && Number.isFinite(rlRem);
      const depCount = Array.isArray(data?.deployments) ? data.deployments.length : null;
      return normalizeUsageSnapshot(
        {
          capability: cap,
          quota_total: hasRl ? rlLimit : 100,
          quota_used: hasRl ? Math.max(0, rlLimit - rlRem) : depCount,
          quota_remaining: hasRl ? rlRem : depCount !== null ? Math.max(0, 100 - depCount) : null,
          unit: hasRl ? 'requests' : 'deployments_per_day',
          observed_at: nowIso,
          source: 'vercel_deployments_api',
          confidence: hasRl ? 'fresh' : depCount !== null ? 'estimated_from_observed' : 'unavailable',
          note: `Vercel deployments API sampled (${depCount ?? 0} recent deployment(s)).`,
        },
        manifest
      );
    }
  }

  if (['groq', 'cerebras', 'openai', 'together', 'nvidia', 'vercel_ai', 'zai', 'anthropic', 'google', 'huggingface'].includes(provider)) {
    const probeUrl =
      provider === 'huggingface'
        ? 'https://huggingface.co/api/whoami-v2'
        : provider === 'google'
          ? 'https://generativelanguage.googleapis.com/v1beta/models'
          : manifest.account_health_probe?.url;
    if (probeUrl) {
      const { res } = await fetchJsonWithTimeout(fetcher, probeUrl, { method: 'GET', headers });
      if (res?.ok) {
        const parseNum = (h) => {
          const v = res.headers.get(h);
          if (v === null || v === '') return null;
          const n = Number(v);
          return Number.isFinite(n) ? n : null;
        };
        const tokLimit =
          parseNum('x-ratelimit-limit-tokens') ??
          parseNum('anthropic-ratelimit-tokens-limit');
        const tokRem =
          parseNum('x-ratelimit-remaining-tokens') ??
          parseNum('anthropic-ratelimit-tokens-remaining');
        const reqLimit =
          parseNum('x-ratelimit-limit-requests') ??
          parseNum('anthropic-ratelimit-requests-limit') ??
          parseNum('x-ratelimit-limit');
        const reqRem =
          parseNum('x-ratelimit-remaining-requests') ??
          parseNum('anthropic-ratelimit-requests-remaining') ??
          parseNum('x-ratelimit-remaining') ??
          parseNum('ratelimit-remaining');
        const useTokens = tokLimit !== null && tokRem !== null;
        const total = useTokens ? tokLimit : reqLimit;
        const remaining = useTokens ? tokRem : reqRem;
        const unit = useTokens ? 'tokens_per_minute' : manifest.quota_unit || 'requests_per_minute';
        const resetHeader =
          res.headers.get('x-ratelimit-reset-tokens') ||
          res.headers.get('x-ratelimit-reset-requests') ||
          res.headers.get('anthropic-ratelimit-tokens-reset') ||
          null;
        return normalizeUsageSnapshot(
          {
            capability: cap,
            quota_total: total,
            quota_used: total !== null && remaining !== null ? Math.max(0, total - remaining) : null,
            quota_remaining: remaining,
            unit,
            reset_at: resetHeader && !Number.isNaN(Date.parse(resetHeader)) ? resetHeader : null,
            observed_at: nowIso,
            source: `${provider}_live_probe`,
            confidence: remaining !== null ? 'fresh' : 'unavailable',
            note:
              remaining !== null
                ? `Live rate-limit headers from ${manifest.label} (${remaining}${total !== null ? `/${total}` : ''} ${unit}).`
                : `${manifest.label} API reachable (HTTP ${res.status}); endpoint did not emit rate-limit headers on GET.`,
          },
          manifest
        );
      }
    }
  }

  return normalizeUsageSnapshot(
    {
      capability: cap,
      quota_total: null,
      quota_used: null,
      quota_remaining: null,
      unit: manifest.quota_unit || 'units',
      observed_at: nowIso,
      source: 'provider_probe_fallback',
      confidence: 'unavailable',
      note: manifest.usage_api_source || 'Live remaining balance unavailable over current credential scope.',
    },
    manifest
  );
}

/**
 * Dispatch CI/CD execution through the selected provider account (Tier B/C/D).
 * Every dispatch carries the exact selected account alias and records an execution receipt.
 */
export function isCircleCiMissingSshKeyError(res, data) {
  if (res?.status !== 403) return false;
  const upstream = extractUpstreamErrorMessage(data);
  return /\bno\s+ssh\s+key\b|\bmissing\s+(?:checkout\s+)?ssh\s+key\b|\bproject\s+has\s+no\s+ssh\s+key\b/i.test(upstream);
}

export async function ensureCircleCiCheckoutKey(
  fetcher,
  projectSlug,
  headers,
  options = {}
) {
  const slug = String(projectSlug || '').trim();
  if (!slug) {
    return { provisioned: false, supported: false, status: 400, message: 'Missing CircleCI project slug.' };
  }
  const slugLower = slug.toLowerCase();
  if (slugLower.startsWith('circleci/')) {
    return {
      provisioned: false,
      supported: false,
      status: 400,
      message: 'CircleCI checkout-key API is only supported for GitHub OAuth (gh/) and Bitbucket Cloud (bb/) projects, not circleci/ GitHub App or GitLab slugs.',
    };
  }
  const requestedType = String(options.keyType || 'deploy-key').trim().toLowerCase();
  const keyType = requestedType === 'user-key' ? 'user-key' : 'deploy-key';

  const { res, data, networkError } = await fetchJsonWithTimeout(
    fetcher,
    `https://circleci.com/api/v2/project/${slug}/checkout-key`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({ type: keyType }),
    }
  );
  if (!res?.ok) {
    const upstream = extractUpstreamErrorMessage(data);
    return {
      provisioned: false,
      supported: true,
      status: res?.status || 502,
      key_type: keyType,
      message: upstream || (networkError ? String(networkError.message || networkError) : `HTTP ${res?.status || 502}`),
    };
  }
  return {
    provisioned: true,
    supported: true,
    status: res.status,
    key_type: String(data?.type || keyType),
    fingerprint: data?.fingerprint ? String(data.fingerprint) : null,
    preferred: Boolean(data?.preferred),
    created_at: data?.created_at ? String(data.created_at) : null,
  };
}

export async function dispatchRemoteCi(routeDecision, credentialEntry, request = {}, fetcher = fetch) {
  const selected = routeDecision?.selected;
  if (!selected) {
    throw new Error('No eligible CI/CD route selected.');
  }
  if (routeDecision.tier === 'A_LOCAL_RUNTIME') {
    return {
      execution_id: `local-${randomUuid()}`,
      tier: 'A_LOCAL_RUNTIME',
      provider: 'local_runtime',
      ci_execution_provider: 'local_runtime',
      fmrl_workspace_account: null,
      alias: 'LOCAL',
      capability: 'ci_cd',
      status: 'ready_for_local_container',
      external_run_id: null,
      external_url: null,
      dispatchedAt: new Date().toISOString(),
    };
  }

  if (!credentialEntry?.token) {
    const err = new Error(`No Vault credential available for ${selected.provider}:${selected.alias}`);
    err.status = 401;
    throw err;
  }
  const meta = credentialEntry.metadata || {};
  const headers = {
    ...providerAuthHeaders(selected.provider, credentialEntry.token, meta),
    'Content-Type': 'application/json',
  };
  const dispatchedAt = new Date().toISOString();
  const branch = String(request.branch || 'main').trim();

  if (selected.provider === 'circleci') {
    const projectSlug = String(
      request.projectSlug ||
        request.project ||
        meta.project_slug ||
        deriveCircleCiProjectSlug(request.repository, request.sourceProvider)
    ).trim();
    if (!projectSlug) throw new Error('CircleCI pipeline dispatch requires projectSlug (e.g. gh/org/repo).');
    const triggerPipeline = () =>
      fetchJsonWithTimeout(
        fetcher,
        `https://circleci.com/api/v2/project/${projectSlug}/pipeline`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ branch, parameters: request.parameters || {} }),
        }
      );

    let { res, data, networkError, rateLimit } = await triggerPipeline();
    let checkoutKeyProvisioned = null;
    let checkoutKeyAttemptNote = '';

    if ((!res?.ok || !data?.id) && request.autoProvisionSshKey !== false && isCircleCiMissingSshKeyError(res, data)) {
      const keyResult = await ensureCircleCiCheckoutKey(fetcher, projectSlug, headers, {
        keyType: request.checkoutKeyType || 'deploy-key',
      });
      if (keyResult.provisioned) {
        checkoutKeyProvisioned = {
          type: keyResult.key_type,
          fingerprint: keyResult.fingerprint,
          preferred: keyResult.preferred,
        };
        ({ res, data, networkError, rateLimit } = await triggerPipeline());
      } else {
        checkoutKeyAttemptNote = ` Automatic CircleCI checkout key provisioning (${keyResult.key_type || 'deploy-key'}) failed (HTTP ${keyResult.status}): ${keyResult.message}.`;
      }
    }

    let projectAutoBootstrapped = null;
    let projectBootstrapNote = '';

    if (!res?.ok || !data?.id) {
      let diagnostic = checkoutKeyAttemptNote;
      if (res?.status === 403 || res?.status === 404) {
        const projCheck = await fetchJsonWithTimeout(
          fetcher,
          `https://circleci.com/api/v2/project/${projectSlug}`,
          { method: 'GET', headers }
        );
        if (projCheck.res?.status === 404) {
          // Auto-resolve missing/unfollowed CircleCI project using the account's Vault token
          // (never writes static provider tokens into CircleCI project env vars; runtime jobs
          // continue redeeming single-use Vault Credential Leases).
          const slugParts = projectSlug.split('/');
          const vcsMap = { gh: 'github', github: 'github', bb: 'bitbucket', bitbucket: 'bitbucket' };
          const v1Vcs = vcsMap[String(slugParts[0] || '').toLowerCase()] || null;
          if (request.autoBootstrapProject !== false && v1Vcs && slugParts.length === 3 && slugParts[1] && slugParts[2]) {
            const followRes = await fetchJsonWithTimeout(
              fetcher,
              `https://circleci.com/api/v1.1/project/${v1Vcs}/${encodeURIComponent(slugParts[1])}/${encodeURIComponent(slugParts[2])}/follow`,
              { method: 'POST', headers }
            );
            if (followRes.res?.ok) {
              projectAutoBootstrapped = {
                provider: 'circleci',
                project_slug: projectSlug,
                method: 'follow_api',
                account: selected.alias,
              };
              ({ res, data, networkError, rateLimit } = await triggerPipeline());
              if ((!res?.ok || !data?.id) && request.autoProvisionSshKey !== false && isCircleCiMissingSshKeyError(res, data)) {
                const keyResult = await ensureCircleCiCheckoutKey(fetcher, projectSlug, headers, {
                  keyType: request.checkoutKeyType || 'deploy-key',
                });
                if (keyResult.provisioned) {
                  checkoutKeyProvisioned = {
                    type: keyResult.key_type,
                    fingerprint: keyResult.fingerprint,
                    preferred: keyResult.preferred,
                  };
                  ({ res, data, networkError, rateLimit } = await triggerPipeline());
                }
              }
            } else {
              projectBootstrapNote = ` Automatic CircleCI project follow failed (HTTP ${followRes.res?.status || 502}).`;
            }
          }
          if (!res?.ok || !data?.id) {
            diagnostic += ` Project ${projectSlug} is not set up/followed in CircleCI for account ${selected.alias} (GET /api/v2/project/${projectSlug} returned HTTP 404).${projectBootstrapNote}`;
          }
        } else if (projCheck.res?.ok) {
          diagnostic += ` Project ${projectSlug} is readable (HTTP 200), but POST /pipeline was rejected (check CircleCI GitHub App vs OAuth integration or API pipeline trigger permissions).`;
        } else if (projCheck.res?.status) {
          diagnostic += ` GET /api/v2/project/${projectSlug} also returned HTTP ${projCheck.res.status}.`;
        }
      }
      if (!res?.ok || !data?.id) {
        throw makeHttpError(
          `CircleCI pipeline dispatch failed (HTTP ${res?.status || 502}).${diagnostic}`,
          res,
          networkError,
          data
        );
      }
    }
    return {
      execution_id: String(data.id),
      tier: routeDecision.tier,
      provider: 'circleci',
      ci_execution_provider: 'circleci',
      fmrl_workspace_account: null,
      alias: selected.alias,
      capability: 'ci_cd',
      status: String(data.state || 'created'),
      external_run_id: String(data.id),
      external_number: data.number ?? null,
      ...(checkoutKeyProvisioned ? { checkout_key_provisioned: checkoutKeyProvisioned } : {}),
      ...(projectAutoBootstrapped ? { project_auto_bootstrapped: projectAutoBootstrapped } : {}),
      rate_limit_remaining: rateLimit?.rateLimitRemaining ?? null,
      rate_limit_limit: rateLimit?.rateLimitLimit ?? null,
      rate_limit_reset_at: rateLimit?.rateLimitResetAt ?? null,
      dispatchedAt,
    };
  }

  if (selected.provider === 'azure_devops') {
    const org = String(request.org || meta.org || credentialEntry.accountId || '').trim();
    const project = String(request.project || meta.project || '').trim();
    const pipelineId = String(request.pipelineId ?? request.definitionId ?? meta.default_pipeline_id ?? '').trim();
    if (!org || !project || !pipelineId) {
      throw new Error('Azure Pipelines dispatch requires org, project, and pipelineId.');
    }
    const { res, data, networkError, rateLimit } = await fetchJsonWithTimeout(
      fetcher,
      `https://dev.azure.com/${encodeURIComponent(org)}/${encodeURIComponent(project)}/_apis/pipelines/${encodeURIComponent(pipelineId)}/runs?api-version=7.1`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          resources: { repositories: { self: { refName: `refs/heads/${branch}` } } },
          templateParameters: request.parameters || {},
        }),
      }
    );
    if (!res?.ok || !data?.id) {
      throw makeHttpError(`Azure Pipelines dispatch failed (HTTP ${res?.status || 502}).`, res, networkError);
    }
    return {
      execution_id: String(data.id),
      tier: routeDecision.tier,
      provider: 'azure_devops',
      ci_execution_provider: 'azure_devops',
      fmrl_workspace_account: null,
      alias: selected.alias,
      capability: 'ci_cd',
      status: String(data.state || 'inProgress'),
      external_run_id: String(data.id),
      external_url: data?._links?.web?.href || null,
      rate_limit_remaining: rateLimit?.rateLimitRemaining ?? null,
      rate_limit_limit: rateLimit?.rateLimitLimit ?? null,
      rate_limit_reset_at: rateLimit?.rateLimitResetAt ?? null,
      dispatchedAt,
    };
  }

  if (selected.provider === 'buildkite') {
    const orgSlug = String(request.org || request.orgSlug || meta.org_slug || meta.org || credentialEntry.accountId || '').trim();
    const pipelineSlug = String(request.pipelineSlug || request.pipeline || meta.default_pipeline_slug || meta.pipeline_slug || '').trim();
    if (!orgSlug || !pipelineSlug) {
      throw new Error('Buildkite build dispatch requires orgSlug and pipelineSlug.');
    }
    let { res, data, networkError, rateLimit } = await fetchJsonWithTimeout(
      fetcher,
      `https://api.buildkite.com/v2/organizations/${encodeURIComponent(orgSlug)}/pipelines/${encodeURIComponent(pipelineSlug)}/builds`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          commit: String(request.commit || 'HEAD'),
          branch,
          message: String(request.message || 'ATAX Ferna Gravity CI build'),
          env: request.parameters || request.env || {},
        }),
      }
    );
    let projectAutoBootstrapped = null;
    if ((!res?.ok || !data?.id) && res?.status === 404 && request.autoBootstrapProject !== false && request.repository) {
      const repoUrl = /^https?:\/\//i.test(String(request.repository))
        ? String(request.repository)
        : `https://github.com/${String(request.repository).replace(/^\/+/, '')}.git`;
      const createRes = await fetchJsonWithTimeout(
        fetcher,
        `https://api.buildkite.com/v2/organizations/${encodeURIComponent(orgSlug)}/pipelines`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            name: pipelineSlug,
            repository: repoUrl,
            configuration: 'steps:\n  - label: "ATAX Gravity CI"\n    command: "buildkite-agent pipeline upload || true"\n',
          }),
        }
      );
      if (createRes.res?.ok) {
        const createdSlug = String(createRes.data?.slug || pipelineSlug);
        projectAutoBootstrapped = { provider: 'buildkite', org_slug: orgSlug, pipeline_slug: createdSlug, method: 'create_pipeline_api', account: selected.alias };
        ({ res, data, networkError, rateLimit } = await fetchJsonWithTimeout(
          fetcher,
          `https://api.buildkite.com/v2/organizations/${encodeURIComponent(orgSlug)}/pipelines/${encodeURIComponent(createdSlug)}/builds`,
          {
            method: 'POST',
            headers,
            body: JSON.stringify({
              commit: String(request.commit || 'HEAD'),
              branch,
              message: String(request.message || 'ATAX Ferna Gravity CI build'),
              env: request.parameters || request.env || {},
            }),
          }
        ));
      }
    }
    if (!res?.ok || !data?.id) {
      throw makeHttpError(`Buildkite build dispatch failed (HTTP ${res?.status || 502}).`, res, networkError, data);
    }
    return {
      execution_id: String(data.id),
      tier: routeDecision.tier,
      provider: 'buildkite',
      ci_execution_provider: 'buildkite',
      fmrl_workspace_account: null,
      alias: selected.alias,
      capability: 'ci_cd',
      status: String(data.state || 'scheduled'),
      external_run_id: String(data.number ?? data.id),
      external_number: data.number ?? null,
      external_url: data.web_url || null,
      orgSlug,
      pipelineSlug,
      ...(projectAutoBootstrapped ? { project_auto_bootstrapped: projectAutoBootstrapped } : {}),
      rate_limit_remaining: rateLimit?.rateLimitRemaining ?? null,
      rate_limit_limit: rateLimit?.rateLimitLimit ?? null,
      rate_limit_reset_at: rateLimit?.rateLimitResetAt ?? null,
      dispatchedAt,
    };
  }

  if (selected.provider === 'semaphore') {
    const orgSlug = String(request.org || request.orgSlug || meta.org_slug || meta.org || credentialEntry.accountId || '').trim();
    const base = String(meta.base_url || (orgSlug ? `https://${orgSlug}.semaphoreci.com` : '')).replace(/\/+$/, '');
    const projectId = String(request.projectId || request.project || meta.project_id || '').trim();
    if (!base || !projectId) {
      throw new Error('Semaphore workflow dispatch requires orgSlug/base_url and projectId.');
    }
    const { res, data, networkError, rateLimit } = await fetchJsonWithTimeout(
      fetcher,
      `${base}/api/v1alpha/plumber-workflows`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          project_id: projectId,
          reference: `refs/heads/${branch}`,
          commit_sha: request.commit || undefined,
          pipeline_file: String(request.pipelineFile || meta.pipeline_file || '.semaphore/semaphore.yml'),
        }),
      }
    );
    const wfId = data?.workflow_id || data?.ppl_id || data?.id;
    if (!res?.ok || !wfId) {
      throw makeHttpError(`Semaphore workflow dispatch failed (HTTP ${res?.status || 502}).`, res, networkError, data);
    }
    return {
      execution_id: String(wfId),
      tier: routeDecision.tier,
      provider: 'semaphore',
      ci_execution_provider: 'semaphore',
      fmrl_workspace_account: null,
      alias: selected.alias,
      capability: 'ci_cd',
      status: 'running',
      external_run_id: String(data?.ppl_id || wfId),
      workflow_id: String(data?.workflow_id || wfId),
      orgSlug,
      rate_limit_remaining: rateLimit?.rateLimitRemaining ?? null,
      rate_limit_limit: rateLimit?.rateLimitLimit ?? null,
      rate_limit_reset_at: rateLimit?.rateLimitResetAt ?? null,
      dispatchedAt,
    };
  }

  if (selected.provider === 'appveyor') {
    const accountName = String(request.accountName || meta.account_name || credentialEntry.accountId || '').trim();
    const projectSlug = String(request.projectSlug || request.project || meta.project_slug || '').trim();
    if (!accountName || !projectSlug) {
      throw new Error('AppVeyor build dispatch requires accountName and projectSlug.');
    }
    const { res, data, networkError, rateLimit } = await fetchJsonWithTimeout(
      fetcher,
      'https://ci.appveyor.com/api/builds',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          accountName,
          projectSlug,
          branch,
          environmentVariables: request.parameters || request.env || {},
        }),
      }
    );
    const buildId = data?.buildId || data?.version;
    if (!res?.ok || !buildId) {
      throw makeHttpError(`AppVeyor build dispatch failed (HTTP ${res?.status || 502}).`, res, networkError, data);
    }
    return {
      execution_id: String(buildId),
      tier: routeDecision.tier,
      provider: 'appveyor',
      ci_execution_provider: 'appveyor',
      fmrl_workspace_account: null,
      alias: selected.alias,
      capability: 'ci_cd',
      status: String(data.status || 'queued'),
      external_run_id: String(data.version || buildId),
      external_number: data.buildNumber ?? null,
      accountName,
      projectSlug,
      rate_limit_remaining: rateLimit?.rateLimitRemaining ?? null,
      rate_limit_limit: rateLimit?.rateLimitLimit ?? null,
      rate_limit_reset_at: rateLimit?.rateLimitResetAt ?? null,
      dispatchedAt,
    };
  }

  if (selected.provider === 'gitea') {
    const base = String(meta.base_url || 'https://gitea.com').replace(/\/+$/, '');
    const repo = String(request.repository || '').trim();
    const workflowId = String(request.workflowId || request.workflow || meta.default_workflow || 'ci.yml').trim();
    const parts = repo.split('/').filter(Boolean);
    const owner = parts.length >= 2 ? parts[0] : String(meta.owner || credentialEntry.accountId || '').trim();
    const repoName = parts[parts.length - 1] || repo;
    if (!owner || !repoName) {
      throw new Error('Gitea Actions dispatch requires owner/repo.');
    }
    const { res, data, networkError, rateLimit } = await fetchJsonWithTimeout(
      fetcher,
      `${base}/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/actions/workflows/${encodeURIComponent(workflowId)}/dispatches`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          ref: branch,
          inputs: request.parameters || request.inputs || {},
        }),
      }
    );
    if (!res?.ok) {
      throw makeHttpError(`Gitea Actions workflow dispatch failed (HTTP ${res?.status || 502}).`, res, networkError, data);
    }
    const runId = data?.id ? String(data.id) : `gitea-${owner}-${repoName}-${Date.now()}`;
    return {
      execution_id: runId,
      tier: routeDecision.tier,
      provider: 'gitea',
      ci_execution_provider: 'gitea',
      fmrl_workspace_account: null,
      alias: selected.alias,
      capability: 'ci_cd',
      status: 'dispatched',
      external_run_id: runId,
      repository: `${owner}/${repoName}`,
      workflowId,
      rate_limit_remaining: rateLimit?.rateLimitRemaining ?? null,
      rate_limit_limit: rateLimit?.rateLimitLimit ?? null,
      rate_limit_reset_at: rateLimit?.rateLimitResetAt ?? null,
      dispatchedAt,
    };
  }

  if (selected.provider === 'gitlab') {
    const base = String(meta.base_url || 'https://gitlab.com').replace(/\/+$/, '');
    const projectId = String(request.projectId || request.repository || '').trim();
    if (!projectId) throw new Error('GitLab pipeline dispatch requires projectId or owner/repo.');
    // If Premium external repo mode & pull mirror configured, trigger pull sync first
    if (selected.contract?.external_repo_mode === 'lightweight_pull_mirror_project' && request.triggerPullMirror !== false) {
      await fetchJsonWithTimeout(fetcher, `${base}/api/v4/projects/${encodeURIComponent(projectId)}/mirror/pull`, {
        method: 'POST',
        headers,
      });
    }
    const { res, data, networkError, rateLimit } = await fetchJsonWithTimeout(
      fetcher,
      `${base}/api/v4/projects/${encodeURIComponent(projectId)}/pipeline`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ ref: branch }),
      }
    );
    if (!res?.ok || !data?.id) {
      throw makeHttpError(`GitLab CI pipeline dispatch failed (HTTP ${res?.status || 502}).`, res, networkError);
    }
    return {
      execution_id: String(data.id),
      tier: routeDecision.tier,
      provider: 'gitlab',
      ci_execution_provider: 'gitlab',
      fmrl_workspace_account: null,
      alias: selected.alias,
      capability: 'ci_cd',
      status: String(data.status || 'created'),
      external_run_id: String(data.id),
      external_url: data.web_url || null,
      rate_limit_remaining: rateLimit?.rateLimitRemaining ?? null,
      rate_limit_limit: rateLimit?.rateLimitLimit ?? null,
      rate_limit_reset_at: rateLimit?.rateLimitResetAt ?? null,
      dispatchedAt,
    };
  }

  if (selected.provider === 'bitbucket') {
    const repo = String(request.repository || '').trim();
    const parts = repo.split('/').filter(Boolean);
    const ws = parts.length >= 2 ? parts[0] : String(meta.workspace || credentialEntry.accountId || '').trim();
    const slug = parts[parts.length - 1] || repo;
    if (!ws || !slug) throw new Error('Bitbucket Pipelines dispatch requires workspace/repo.');
    const { res, data, networkError, rateLimit } = await fetchJsonWithTimeout(
      fetcher,
      `https://api.bitbucket.org/2.0/repositories/${encodeURIComponent(ws)}/${encodeURIComponent(slug)}/pipelines/`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          target: { type: 'pipeline_ref_target', ref_type: 'branch', ref_name: branch },
        }),
      }
    );
    if (!res?.ok || !data?.uuid) {
      throw makeHttpError(`Bitbucket Pipelines dispatch failed (HTTP ${res?.status || 502}).`, res, networkError);
    }
    return {
      execution_id: String(data.uuid),
      tier: routeDecision.tier,
      provider: 'bitbucket',
      ci_execution_provider: 'bitbucket',
      fmrl_workspace_account: null,
      alias: selected.alias,
      capability: 'ci_cd',
      status: String(data?.state?.name || 'PENDING'),
      external_run_id: String(data.uuid),
      external_number: data.build_number ?? null,
      rate_limit_remaining: rateLimit?.rateLimitRemaining ?? null,
      rate_limit_limit: rateLimit?.rateLimitLimit ?? null,
      rate_limit_reset_at: rateLimit?.rateLimitResetAt ?? null,
      dispatchedAt,
    };
  }

  if (selected.provider === 'github') {
    if (routeDecision.tier === 'D_FMRL_LAST_RESORT') {
      const repo = String(request.repository || '').trim();
      if (!repo || /\/ATAX$/i.test(repo)) {
        throw new Error('ATAX itself is never a CI target; FMRL requires a non-ATAX repository.');
      }
      const sha = String(request.ref || '').trim();
      if (!/^[0-9a-f]{40}$/.test(sha)) {
        throw new Error('Tier D FMRL dispatch requires exact 40-character lowercase commit SHA in request.ref.');
      }
      // Canonical FMRL authorization boundary: reject any dispatch lacking valid,
      // workload-bound, non-replayable user approval, explicit host-account selection,
      // independent source-account authorization (when distinct), and final preflight.
      const fmrlAuthCheck = validateFmrlAuthorization({
        workload: request,
        authorization: request.fmrlAuthorization || request.fmrl_authorization || null,
        eligibleHostAccounts: [selected],
        sourceAccount: request.sourceAccount || request.source_account || null,
        requiresSourceAccountAuthorization: Boolean(request.requiresSourceAccountAuthorization),
        interactiveClient: request.interactiveClient !== false && request.interactive_client !== false,
        nowMs: typeof request.nowMs === 'number' ? request.nowMs : Date.now(),
        consumeNonce: true,
        enforceDispatchPreflight: true,
        ...(request.replayRegistry ? { replayRegistry: request.replayRegistry } : {}),
      });
      if (!fmrlAuthCheck.permitted || normalizeAccountAlias(selected.alias) !== fmrlAuthCheck.selected_host_account) {
        throw buildFmrlAuthorizationError(fmrlAuthCheck);
      }
      const requestId = randomUuid();
      const fmrlMode = request.mode && ['direct', 'workflow'].includes(request.mode) ? request.mode : 'direct';
      const fmrlWorkspaceAccount = {
        provider: 'github',
        alias: selected.alias,
        identity: selected.identity ?? null,
        account_id: credentialEntry.accountId ?? selected.accountId ?? null,
      };

      // Integrate with Agent 3's canonical 48h pooled FMRL lifecycle when db is available
      if (request.db && typeof request.db.rpc === 'function') {
        const sourceAlias = typeof request.sourceAccount === 'string' && request.sourceAccount.trim()
          ? request.sourceAccount.trim().toUpperCase()
          : null;
        let cloneToken = null;
        if (sourceAlias && sourceAlias !== String(selected.alias || '').toUpperCase() && typeof request.resolveCredential === 'function') {
          const sourceCred = request.resolveCredential('github', sourceAlias);
          if (sourceCred?.token) cloneToken = sourceCred.token;
        }
        const runnerOs = ['macos-15', 'macos-15-intel', 'macos-14'].includes(request.runner_os)
          ? request.runner_os
          : 'ubuntu-latest';
        const pool = await ensureGithubFmrlPool({
          db: request.db,
          fetcher,
          selected: { alias: selected.alias, token: credentialEntry.token },
          sourceRepository: repo,
          purpose: fmrlMode,
          requestId,
          cloneToken,
          secretWriter: request.secretWriter,
        });
        await configureGithubFmrlRun({
          db: request.db,
          fetcher,
          selected: { alias: selected.alias, token: credentialEntry.token },
          pool,
          requestId,
          repository: repo,
          ref: sha,
          event: String(request.event || 'push'),
          workflow: String(request.workflow || ''),
          mode: fmrlMode,
          branch: request.branch || '',
          command: String(request.command || ''),
          secretWriter: request.secretWriter,
        });
        const { res, networkError, rateLimit } = await fetchJsonWithTimeout(
          fetcher,
          `https://api.github.com/repos/${pool.repository_full_name}/actions/workflows/fmrl-pool.yml/dispatches`,
          {
            method: 'POST',
            headers,
            body: JSON.stringify({ ref: 'main', inputs: { request_id: requestId, mode: fmrlMode, runner_os: runnerOs } }),
          }
        );
        if (!res?.ok) {
          if (pool?.pool_id) {
            await releaseGithubFmrlPool({
              db: request.db,
              fetcher,
              selected: { alias: selected.alias, token: credentialEntry.token },
              poolId: pool.pool_id,
              requestId,
              repositoryFullName: pool.repository_full_name,
              outcome: 'cancelled',
              checkoutCleaned: true,
            }).catch(() => {});
          }
          throw makeHttpError(`FMRL pooled workflow dispatch failed (HTTP ${res?.status || 502}).`, res, networkError);
        }
        return {
          execution_id: requestId,
          request_id: requestId,
          tier: 'D_FMRL_LAST_RESORT',
          provider: 'github',
          alias: selected.alias,
          host_account: selected.alias,
          source_account: sourceAlias || selected.alias,
          runner_os: runnerOs,
          ci_execution_provider: 'fmrl_disposable_workspace',
          fmrl_workspace_account: fmrlWorkspaceAccount,
          pool_repository: pool.repository_full_name,
          pool_expires_at: pool.expires_at ?? null,
          target_repository: repo,
          target_ref: sha,
          capability: 'ci_cd',
          status: 'dispatch_accepted_not_executed',
          external_run_id: requestId,
          fmrl_authorization_audit: fmrlAuthCheck.audit,
          cleanup_verified: false,
          rate_limit_remaining: rateLimit?.rateLimitRemaining ?? null,
          rate_limit_limit: rateLimit?.rateLimitLimit ?? null,
          rate_limit_reset_at: rateLimit?.rateLimitResetAt ?? null,
          dispatchedAt,
        };
      }

      const controllerRepo = String(request.controllerRepo || `${repo.split('/')[0]}/ATAX`);
      const { res, networkError, rateLimit } = await fetchJsonWithTimeout(
        fetcher,
        `https://api.github.com/repos/${controllerRepo}/actions/workflows/private-repo-ci.yml/dispatches`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            ref: 'main',
            inputs: {
              repository: repo,
              ref: sha,
              event: String(request.event || 'push'),
              workflow: String(request.workflow || ''),
              request_id: requestId,
            },
          }),
        }
      );
      if (!res?.ok) {
        throw makeHttpError(`FMRL controller dispatch failed (HTTP ${res?.status || 502}).`, res, networkError);
      }
      return {
        execution_id: requestId,
        request_id: requestId,
        tier: 'D_FMRL_LAST_RESORT',
        provider: 'github',
        alias: selected.alias,
        ci_execution_provider: 'fmrl_disposable_workspace',
        fmrl_workspace_account: fmrlWorkspaceAccount,
        target_repository: repo,
        target_ref: sha,
        capability: 'ci_cd',
        status: 'dispatch_accepted_not_executed',
        external_run_id: requestId,
        fmrl_authorization_audit: fmrlAuthCheck.audit,
        cleanup_verified: false,
        rate_limit_remaining: rateLimit?.rateLimitRemaining ?? null,
        rate_limit_limit: rateLimit?.rateLimitLimit ?? null,
        rate_limit_reset_at: rateLimit?.rateLimitResetAt ?? null,
        dispatchedAt,
      };
    }

    const repo = String(request.repository || '').trim();
    const workflow = String(request.workflow || 'ci.yml').trim();
    const { res, data, networkError, rateLimit } = await fetchJsonWithTimeout(
      fetcher,
      `https://api.github.com/repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ ref: branch, inputs: request.parameters || {} }),
      }
    );
    if (!res?.ok) {
      throw makeHttpError(
        `GitHub Actions workflow dispatch failed (HTTP ${res?.status || 502}) for ${repo}/${workflow} via account ${selected.alias}.`,
        res,
        networkError,
        data
      );
    }
    return {
      execution_id: `gha-${randomUuid()}`,
      tier: 'C_GITHUB_ACTIONS',
      provider: 'github',
      ci_execution_provider: 'github_actions',
      fmrl_workspace_account: null,
      alias: selected.alias,
      capability: 'ci_cd',
      status: 'dispatched',
      external_run_id: null,
      rate_limit_remaining: rateLimit?.rateLimitRemaining ?? null,
      rate_limit_limit: rateLimit?.rateLimitLimit ?? null,
      rate_limit_reset_at: rateLimit?.rateLimitResetAt ?? null,
      dispatchedAt,
    };
  }

  throw new Error(`Remote CI dispatch not implemented for provider: ${selected.provider}`);
}

/**
 * Inspect live status/conclusion of a previously dispatched remote CI/CD execution.
 */
export async function inspectRemoteCi(executionRecord = {}, credentialEntry = null, fetcher = fetch) {
  const provider = String(executionRecord.provider || '').toLowerCase();
  const alias = String(executionRecord.alias || '').toUpperCase();
  if (provider === 'local_runtime') {
    return {
      execution_id: executionRecord.execution_id,
      provider,
      ci_execution_provider: 'local_runtime',
      fmrl_workspace_account: null,
      alias,
      status: executionRecord.status || 'completed',
      conclusion: 'local_verified',
      checkedAt: new Date().toISOString(),
    };
  }
  if (!credentialEntry?.token) {
    throw new Error(`No Vault credential available for ${provider}:${alias}`);
  }
  const meta = credentialEntry.metadata || {};
  const headers = providerAuthHeaders(provider, credentialEntry.token, meta);
  const runId = String(executionRecord.external_run_id || executionRecord.execution_id || '').trim();
  const checkedAt = new Date().toISOString();

  if (provider === 'circleci') {
    const { res, data } = await fetchJsonWithTimeout(
      fetcher,
      `https://circleci.com/api/v2/pipeline/${encodeURIComponent(runId)}/workflow`,
      { method: 'GET', headers }
    );
    if (!res?.ok) throw new Error(`CircleCI workflow inspect failed (HTTP ${res?.status || 502}).`);
    const workflows = Array.isArray(data?.items) ? data.items : [];
    const primary = workflows[0] || null;
    return {
      execution_id: runId,
      provider,
      ci_execution_provider: 'circleci',
      alias,
      status: primary?.status || 'running',
      workflows: workflows.map((w) => ({ id: w.id, name: w.name, status: w.status, created_at: w.created_at, stopped_at: w.stopped_at })),
      checkedAt,
    };
  }

  if (provider === 'azure_devops') {
    const org = String(executionRecord.org || meta.org || credentialEntry.accountId || '').trim();
    const project = String(executionRecord.project || meta.project || '').trim();
    const pipelineId = String(executionRecord.pipelineId ?? executionRecord.definitionId ?? meta.default_pipeline_id ?? '').trim();
    const { res, data } = await fetchJsonWithTimeout(
      fetcher,
      `https://dev.azure.com/${encodeURIComponent(org)}/${encodeURIComponent(project)}/_apis/pipelines/${encodeURIComponent(pipelineId)}/runs/${encodeURIComponent(runId)}?api-version=7.1`,
      { method: 'GET', headers }
    );
    if (!res?.ok) throw new Error(`Azure Pipelines inspect failed (HTTP ${res?.status || 502}).`);
    return {
      execution_id: runId,
      provider,
      ci_execution_provider: 'azure_devops',
      alias,
      status: data?.state || 'unknown',
      conclusion: data?.result || null,
      external_url: data?._links?.web?.href || null,
      checkedAt,
    };
  }

  if (provider === 'buildkite') {
    const orgSlug = String(executionRecord.orgSlug || executionRecord.org || meta.org_slug || meta.org || credentialEntry.accountId || '').trim();
    const pipelineSlug = String(executionRecord.pipelineSlug || executionRecord.pipeline || meta.default_pipeline_slug || meta.pipeline_slug || '').trim();
    const { res, data } = await fetchJsonWithTimeout(
      fetcher,
      `https://api.buildkite.com/v2/organizations/${encodeURIComponent(orgSlug)}/pipelines/${encodeURIComponent(pipelineSlug)}/builds/${encodeURIComponent(runId)}`,
      { method: 'GET', headers }
    );
    if (!res?.ok) throw new Error(`Buildkite build inspect failed (HTTP ${res?.status || 502}).`);
    return {
      execution_id: runId,
      provider,
      ci_execution_provider: 'buildkite',
      alias,
      status: data?.state || 'unknown',
      conclusion: data?.state || null,
      external_url: data?.web_url || null,
      checkedAt,
    };
  }

  if (provider === 'semaphore') {
    const orgSlug = String(executionRecord.orgSlug || executionRecord.org || meta.org_slug || meta.org || credentialEntry.accountId || '').trim();
    const base = String(meta.base_url || (orgSlug ? `https://${orgSlug}.semaphoreci.com` : '')).replace(/\/+$/, '');
    const { res, data } = await fetchJsonWithTimeout(
      fetcher,
      `${base}/api/v1alpha/pipelines/${encodeURIComponent(runId)}`,
      { method: 'GET', headers }
    );
    if (!res?.ok) throw new Error(`Semaphore pipeline inspect failed (HTTP ${res?.status || 502}).`);
    const ppl = data?.pipeline || data || {};
    return {
      execution_id: runId,
      provider,
      ci_execution_provider: 'semaphore',
      alias,
      status: ppl.state || 'unknown',
      conclusion: ppl.result || null,
      checkedAt,
    };
  }

  if (provider === 'appveyor') {
    const accountName = String(executionRecord.accountName || meta.account_name || credentialEntry.accountId || '').trim();
    const projectSlug = String(executionRecord.projectSlug || executionRecord.project || meta.project_slug || '').trim();
    const { res, data } = await fetchJsonWithTimeout(
      fetcher,
      `https://ci.appveyor.com/api/projects/${encodeURIComponent(accountName)}/${encodeURIComponent(projectSlug)}/build/${encodeURIComponent(runId)}`,
      { method: 'GET', headers }
    );
    if (!res?.ok) throw new Error(`AppVeyor build inspect failed (HTTP ${res?.status || 502}).`);
    const build = data?.build || data || {};
    return {
      execution_id: runId,
      provider,
      ci_execution_provider: 'appveyor',
      alias,
      status: build.status || 'unknown',
      conclusion: build.status || null,
      checkedAt,
    };
  }

  if (provider === 'gitea') {
    const base = String(meta.base_url || 'https://gitea.com').replace(/\/+$/, '');
    const repo = String(executionRecord.repository || '').trim();
    const parts = repo.split('/').filter(Boolean);
    const owner = parts.length >= 2 ? parts[0] : String(meta.owner || credentialEntry.accountId || '').trim();
    const repoName = parts[parts.length - 1] || repo;
    const { res, data } = await fetchJsonWithTimeout(
      fetcher,
      `${base}/api/v1/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}/actions/tasks`,
      { method: 'GET', headers }
    );
    if (!res?.ok) throw new Error(`Gitea Actions inspect failed (HTTP ${res?.status || 502}).`);
    const runs = Array.isArray(data?.workflow_runs) ? data.workflow_runs : [];
    const matched = runs.find((r) => String(r?.id) === runId) || runs[0] || null;
    return {
      execution_id: runId,
      provider,
      ci_execution_provider: 'gitea',
      alias,
      status: matched?.status || 'unknown',
      conclusion: matched?.status || null,
      external_url: matched?.url || null,
      checkedAt,
    };
  }

  if (provider === 'gitlab') {
    const base = String(meta.base_url || 'https://gitlab.com').replace(/\/+$/, '');
    const projectId = String(executionRecord.projectId || executionRecord.repository || '').trim();
    const { res, data } = await fetchJsonWithTimeout(
      fetcher,
      `${base}/api/v4/projects/${encodeURIComponent(projectId)}/pipelines/${encodeURIComponent(runId)}`,
      { method: 'GET', headers }
    );
    if (!res?.ok) throw new Error(`GitLab pipeline inspect failed (HTTP ${res?.status || 502}).`);
    return {
      execution_id: runId,
      provider,
      ci_execution_provider: 'gitlab',
      alias,
      status: data?.status || 'unknown',
      conclusion: data?.status || null,
      duration_seconds: data?.duration ?? null,
      external_url: data?.web_url || null,
      checkedAt,
    };
  }

  if (provider === 'bitbucket') {
    const repo = String(executionRecord.repository || '').trim();
    const parts = repo.split('/').filter(Boolean);
    const ws = parts.length >= 2 ? parts[0] : String(meta.workspace || credentialEntry.accountId || '').trim();
    const slug = parts[parts.length - 1] || repo;
    const { res, data } = await fetchJsonWithTimeout(
      fetcher,
      `https://api.bitbucket.org/2.0/repositories/${encodeURIComponent(ws)}/${encodeURIComponent(slug)}/pipelines/${encodeURIComponent(runId)}`,
      { method: 'GET', headers }
    );
    if (!res?.ok) throw new Error(`Bitbucket pipeline inspect failed (HTTP ${res?.status || 502}).`);
    return {
      execution_id: runId,
      provider,
      ci_execution_provider: 'bitbucket',
      alias,
      status: data?.state?.name || 'unknown',
      conclusion: data?.state?.result?.name || null,
      build_seconds_used: data?.build_seconds_used ?? null,
      checkedAt,
    };
  }

  if (provider === 'google_cloud') {
    const projectId = String(executionRecord.projectId || meta.project_id || credentialEntry.accountId || '').trim();
    const { res, data } = await fetchJsonWithTimeout(
      fetcher,
      `https://cloudbuild.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/builds/${encodeURIComponent(runId)}`,
      { method: 'GET', headers }
    );
    if (!res?.ok) throw new Error(`Cloud Build inspect failed (HTTP ${res?.status || 502}).`);
    return {
      execution_id: runId,
      provider,
      ci_execution_provider: 'google_cloud',
      alias,
      status: data?.status || 'UNKNOWN',
      external_url: data?.logUrl || null,
      checkedAt,
    };
  }

  if (provider === 'github') {
    const isFmrl =
      executionRecord.tier === 'D_FMRL_LAST_RESORT' ||
      Boolean(executionRecord.pool_repository) ||
      (/^[a-f0-9-]{36}$/i.test(runId) && Boolean(executionRecord.db));

    if (isFmrl) {
      let poolRepository = executionRecord.pool_repository || null;
      let poolExpiresAt = executionRecord.pool_expires_at || null;
      let poolId = executionRecord.pool_id || null;
      if ((!poolRepository || !poolId) && executionRecord.db && typeof executionRecord.db.rpc === 'function') {
        const record = await executionRecord.db.rpc('atax_fmrl_run_get_v1', { request_id_in: runId });
        if (record) {
          poolRepository = poolRepository || record.repository_full_name;
          poolExpiresAt = record.pool_expires_at ?? poolExpiresAt;
          poolId = poolId || record.pool_id || null;
        }
      }
      if (poolRepository) {
        const { res, data } = await fetchJsonWithTimeout(
          fetcher,
          `https://api.github.com/repos/${poolRepository}/actions/workflows/fmrl-pool.yml/runs?event=workflow_dispatch&per_page=100`,
          { method: 'GET', headers }
        );
        if (!res?.ok) throw new Error(`FMRL pooled run list failed (HTTP ${res?.status || 502}).`);
        const run = (data?.workflow_runs || []).find((x) =>
          String(x.name || x.display_title || '').includes(runId)
        );
        if (!run) {
          return {
            execution_id: runId,
            request_id: runId,
            tier: 'D_FMRL_LAST_RESORT',
            provider: 'github',
            ci_execution_provider: 'fmrl_disposable_workspace',
            fmrl_workspace_account: { provider: 'github', alias },
            alias,
            pool_repository: poolRepository,
            pool_expires_at: poolExpiresAt,
            status: 'awaiting_github_run_discovery',
            cleanup_attempted: false,
            cleanup_verified: false,
            checkedAt,
          };
        }
        const runStatus = String(run.status || 'unknown').toLowerCase();
        const runConclusion = run.conclusion ? String(run.conclusion).toLowerCase() : null;
        const isTerminal =
          runStatus === 'completed' ||
          runStatus === 'failed' ||
          runStatus === 'cancelled' ||
          runStatus === 'canceled' ||
          runStatus === 'timed_out' ||
          Boolean(runConclusion);

        let cleanupAttempted = false;
        let cleanupVerified = false;
        if (isTerminal) {
          cleanupAttempted = true;
          let checkoutCleaned = false;
          try {
            const jobsRes = await fetchJsonWithTimeout(
              fetcher,
              `https://api.github.com/repos/${poolRepository}/actions/runs/${run.id}/jobs?per_page=50`,
              { method: 'GET', headers }
            );
            if (jobsRes.res?.ok) {
              const steps = (jobsRes.data?.jobs || []).flatMap((j) => j.steps || []);
              const cleanupStep = steps.find((s) => {
                const name = String(s.name || '').toLowerCase();
                return name.includes('remove private checkout') || name.includes('cleanup') || name.includes('teardown');
              });
              if (cleanupStep) {
                checkoutCleaned = String(cleanupStep.conclusion || '').toLowerCase() === 'success';
              } else if ((runConclusion === 'cancelled' || runConclusion === 'canceled') && steps.length === 0) {
                checkoutCleaned = true;
              }
            }
          } catch {
            checkoutCleaned = false;
          }

          // If a disposable bridge repo is tracked, independently verify HTTP 404 before marking verified.
          let bridgeAbsentVerified = true;
          if (executionRecord.bridge_repository) {
            bridgeAbsentVerified = false;
            try {
              const bridgeCheck = await fetchJsonWithTimeout(
                fetcher,
                `https://api.github.com/repos/${executionRecord.bridge_repository}`,
                { method: 'GET', headers }
              );
              bridgeAbsentVerified = bridgeCheck.res?.status === 404;
            } catch {
              bridgeAbsentVerified = false;
            }
          }

          cleanupVerified = checkoutCleaned && bridgeAbsentVerified;

          if (poolId && executionRecord.db && typeof executionRecord.db.rpc === 'function') {
            await releaseGithubFmrlPool({
              db: executionRecord.db,
              fetcher,
              selected: { alias, token: credentialEntry.token },
              poolId,
              requestId: runId,
              repositoryFullName: poolRepository,
              outcome: runConclusion || 'failure',
              checkoutCleaned: cleanupVerified,
            }).catch(() => {});
          }
        }

        if (executionRecord.db && typeof executionRecord.db.rpc === 'function') {
          await executionRecord.db.rpc('atax_fmrl_run_update_v1', {
            request_id_in: runId,
            status_in: run.status || 'unknown',
            github_run_id_in: run.id,
            conclusion_in: run.conclusion || null,
          });
        }
        return {
          execution_id: runId,
          request_id: runId,
          tier: 'D_FMRL_LAST_RESORT',
          provider: 'github',
          ci_execution_provider: 'fmrl_disposable_workspace',
          fmrl_workspace_account: { provider: 'github', alias },
          alias,
          pool_repository: poolRepository,
          pool_expires_at: poolExpiresAt,
          run_id: run.id,
          status: run.status || 'unknown',
          conclusion: run.conclusion || null,
          external_url: run.html_url || null,
          cleanup_attempted: cleanupAttempted,
          cleanup_verified: cleanupVerified,
          checkedAt,
        };
      }
    }

    if (executionRecord.repository && runId && /^\d+$/.test(runId)) {
      const { res, data } = await fetchJsonWithTimeout(
        fetcher,
        `https://api.github.com/repos/${executionRecord.repository}/actions/runs/${runId}`,
        { method: 'GET', headers }
      );
      if (!res?.ok) throw new Error(`GitHub Actions inspect failed (HTTP ${res?.status || 502}).`);
      return {
        execution_id: runId,
        provider,
        ci_execution_provider: 'github_actions',
        alias,
        status: data?.status || 'unknown',
        conclusion: data?.conclusion || null,
        external_url: data?.html_url || null,
        checkedAt,
      };
    }
  }

  return {
    execution_id: runId,
    provider,
    alias,
    status: executionRecord.status || 'unknown',
    checkedAt,
  };
}


const NON_CHAT_CATALOGUE_PATTERN =
  /(embed|embedding|tts|whisper|stt|transcrib|speech|audio|imagen|veo|lyria|video|image-gen|image-preview|-image(?:\b|-)|computer-use|antigravity|native-audio|robotics|deep-research|flux|sdxl|stable-diffusion|diffusion|dall-e|rerank|moderation|shieldgemma|prompt-guard|llama-guard|guard|bark|kokoro|chatterbox|suno|music|:batch|aqa$|text-bison|chat-bison|code-bison|bge-|e5-|nomic-embed)/i;

const INFERENCE_CATALOGUE_ENDPOINTS = Object.freeze({
  google: 'https://generativelanguage.googleapis.com/v1beta/models',
  groq: 'https://api.groq.com/openai/v1/models',
  cerebras: 'https://api.cerebras.ai/v1/models',
  together: 'https://api.together.xyz/v1/models',
  nvidia: 'https://integrate.api.nvidia.com/v1/models',
  vercel_ai: 'https://ai-gateway.vercel.sh/v1/models',
  zai: 'https://api.z.ai/api/paas/v4/models',
  openrouter: 'https://openrouter.ai/api/v1/models',
  huggingface: 'https://router.huggingface.co/v1/models',
  openai: 'https://api.openai.com/v1/models',
  anthropic: 'https://api.anthropic.com/v1/models',
});

function sanitizeCatalogueErrorMessage(message, token = '') {
  let out = String(message || '').trim();
  if (token && token.length >= 6) {
    out = out.split(token).join('[REDACTED]');
  }
  out = out.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}\b/gi, '$1[REDACTED]');
  out = out.replace(/\b(sk-[A-Za-z0-9_-]{8,}|gsk_[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{12,}|hf_[A-Za-z0-9_-]{8,}|csk-[A-Za-z0-9_-]{8,}|nvapi-[A-Za-z0-9_-]{8,}|vck_[A-Za-z0-9_-]{8,})\b/g, '[REDACTED]');
  return out.slice(0, 240);
}

function classifyCatalogueModel(provider, item, runtimeModelId, displayName) {
  const combined = `${runtimeModelId} ${displayName}`.trim();
  const modalities = new Set();
  const capabilities = new Set();
  let chatCapable = true;

  if (provider === 'google') {
    const methods = Array.isArray(item?.supportedGenerationMethods)
      ? item.supportedGenerationMethods.map((m) => String(m).trim())
      : [];
    if (methods.length > 0) {
      const supportsGenerate = methods.some((m) => m === 'generateContent' || m === 'streamGenerateContent');
      if (!supportsGenerate) chatCapable = false;
      if (methods.includes('embedContent') || methods.includes('batchEmbedContents')) {
        capabilities.add('embedding');
        modalities.add('embedding');
      }
      if (supportsGenerate) {
        capabilities.add('chat');
        capabilities.add('text');
        modalities.add('text');
      }
    }
  } else if (provider === 'together' || provider === 'vercel_ai') {
    const t = String(item?.type || '').trim().toLowerCase();
    if (t) {
      if (['embedding', 'image', 'video', 'moderation', 'rerank', 'audio'].includes(t)) {
        chatCapable = false;
        capabilities.add(t);
        modalities.add(t);
      } else if (['chat', 'language', 'code'].includes(t)) {
        capabilities.add('chat');
        capabilities.add('text');
        modalities.add('text');
      }
    }
  } else if (provider === 'openrouter') {
    const mod = String(item?.architecture?.modality || '').toLowerCase();
    if (mod) {
      if (mod.includes('->text') || mod.includes('text->')) {
        modalities.add('text');
        capabilities.add('chat');
      }
      if (mod.includes('image')) modalities.add('vision');
      if (mod.includes('audio')) modalities.add('audio');
      if (!mod.includes('text')) chatCapable = false;
    }
  } else if (provider === 'cloudflare') {
    const taskName = String(item?.task?.name || '').toLowerCase();
    if (taskName && !taskName.includes('text generation')) {
      chatCapable = false;
      modalities.add(taskName.replace(/\s+/g, '_'));
    } else if (taskName) {
      capabilities.add('chat');
      capabilities.add('text');
      modalities.add('text');
    }
  }

  if (NON_CHAT_CATALOGUE_PATTERN.test(combined)) {
    chatCapable = false;
    if (/embed/i.test(combined)) {
      capabilities.add('embedding');
      modalities.add('embedding');
    } else if (/whisper|tts|stt|speech|audio|bark|kokoro|music|suno/i.test(combined)) {
      capabilities.add('audio');
      modalities.add('audio');
    } else if (/imagen|flux|sdxl|diffusion|dall-e|image-gen/i.test(combined)) {
      capabilities.add('image');
      modalities.add('image');
    } else if (/veo|video/i.test(combined)) {
      capabilities.add('video');
      modalities.add('video');
    } else if (/rerank/i.test(combined)) {
      capabilities.add('rerank');
    } else if (/moderation|guard/i.test(combined)) {
      capabilities.add('moderation');
    }
  }

  if (chatCapable) {
    capabilities.add('chat');
    capabilities.add('text');
    if (modalities.size === 0) modalities.add('text');
  } else {
    capabilities.delete('chat');
  }

  return {
    chatCapable,
    capabilities: [...capabilities],
    modalities: [...modalities],
  };
}

function buildCatalogueFailure({
  provider,
  alias,
  statusCode = null,
  catalogueStatus = 'provider_error',
  code = 'CATALOGUE_DISCOVERY_FAILED',
  message = 'Model catalogue discovery failed.',
  retryable = false,
  rateLimited = false,
  quotaExhausted = false,
  timeout = false,
  testedAt,
  traceId = null,
  token = '',
}) {
  return {
    code,
    stage: 'catalogue_discovery',
    providerId: provider,
    accountAlias: alias,
    modelId: null,
    httpStatus: statusCode,
    catalogueStatus,
    retryable,
    rateLimited,
    quotaExhausted,
    timeout,
    message: sanitizeCatalogueErrorMessage(message, token),
    testedAt,
    traceId,
  };
}

/** Fetch the live model catalog exposed by an authenticated inference provider account. */
export async function listInferenceModels(
  { provider, alias, token, metadata = {}, timeoutMs = 10000, traceId = null },
  fetcher = fetch
) {
  const normalizedProvider = String(provider || '').trim().toLowerCase();
  const normalizedAlias = String(alias || 'DEFAULT').trim().toUpperCase();
  const discoveredAt = new Date().toISOString();
  const cleanToken = typeof token === 'string' ? token.trim() : '';

  if (!normalizedProvider) {
    const failure = buildCatalogueFailure({
      provider: '',
      alias: normalizedAlias,
      statusCode: 400,
      catalogueStatus: 'unsupported',
      code: 'CATALOGUE_PROVIDER_MISSING',
      message: 'Inference provider ID is required for model catalogue discovery.',
      testedAt: discoveredAt,
      traceId,
    });
    return {
      ok: false,
      provider: '',
      providerId: '',
      alias: normalizedAlias,
      accountAlias: normalizedAlias,
      catalogueStatus: 'unsupported',
      catalogueEndpoint: null,
      discoveredAt,
      models: [],
      chatCapableModels: [],
      nonChatModels: [],
      statusCode: 400,
      summary: failure.message,
      failure,
    };
  }

  // Cloudflare Workers AI: REST catalogue requires both accountId and API token.
  // Native Workers AI bindings do not expose a REST model catalogue endpoint.
  let url = '';
  if (normalizedProvider === 'cloudflare') {
    const accountId = String(metadata?.accountId || metadata?.account_id || '').trim();
    if (!cleanToken || !accountId) {
      const reason = metadata?.binding
        ? 'Cloudflare Workers AI native binding does not expose a live model catalogue REST endpoint.'
        : 'Cloudflare Workers AI catalogue discovery requires both accountId and API token.';
      const failure = buildCatalogueFailure({
        provider: normalizedProvider,
        alias: normalizedAlias,
        statusCode: 501,
        catalogueStatus: 'unsupported',
        code: 'CATALOGUE_UNSUPPORTED',
        message: reason,
        retryable: false,
        testedAt: discoveredAt,
        traceId,
        token: cleanToken,
      });
      return {
        ok: false,
        provider: normalizedProvider,
        providerId: normalizedProvider,
        alias: normalizedAlias,
        accountAlias: normalizedAlias,
        catalogueStatus: 'unsupported',
        catalogueEndpoint: null,
        discoveredAt,
        models: [],
        chatCapableModels: [],
        nonChatModels: [],
        statusCode: 501,
        summary: reason,
        failure,
      };
    }
    url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/models/search?task=Text+Generation`;
  } else {
    url = INFERENCE_CATALOGUE_ENDPOINTS[normalizedProvider] || '';
    if (!url) {
      const manifest = getProviderManifest(normalizedProvider);
      url = manifest?.capability_contracts?.inference?.models_probe || manifest?.account_health_probe?.url || '';
    }
  }

  if (!url) {
    const failure = buildCatalogueFailure({
      provider: normalizedProvider,
      alias: normalizedAlias,
      statusCode: 501,
      catalogueStatus: 'unsupported',
      code: 'CATALOGUE_UNSUPPORTED',
      message: `No inference model catalogue endpoint is registered for provider "${normalizedProvider}".`,
      retryable: false,
      testedAt: discoveredAt,
      traceId,
      token: cleanToken,
    });
    return {
      ok: false,
      provider: normalizedProvider,
      providerId: normalizedProvider,
      alias: normalizedAlias,
      accountAlias: normalizedAlias,
      catalogueStatus: 'unsupported',
      catalogueEndpoint: null,
      discoveredAt,
      models: [],
      chatCapableModels: [],
      nonChatModels: [],
      statusCode: 501,
      summary: failure.message,
      failure,
    };
  }

  if (!cleanToken) {
    const failure = buildCatalogueFailure({
      provider: normalizedProvider,
      alias: normalizedAlias,
      statusCode: 401,
      catalogueStatus: 'auth_failed',
      code: 'CREDENTIALS_MISSING',
      message: `Missing credentials for ${normalizedProvider}:${normalizedAlias}.`,
      retryable: false,
      testedAt: discoveredAt,
      traceId,
    });
    return {
      ok: false,
      provider: normalizedProvider,
      providerId: normalizedProvider,
      alias: normalizedAlias,
      accountAlias: normalizedAlias,
      catalogueStatus: 'auth_failed',
      catalogueEndpoint: url,
      discoveredAt,
      models: [],
      chatCapableModels: [],
      nonChatModels: [],
      statusCode: 401,
      summary: failure.message,
      failure,
    };
  }

  const headers = providerAuthHeaders(normalizedProvider, cleanToken, metadata);
  const { res, data, networkError, timedOut } = await fetchJsonWithTimeout(
    fetcher,
    url,
    { method: 'GET', headers },
    Number(timeoutMs) || 10000
  );

  if (networkError || !res) {
    const catalogueStatus = timedOut ? 'timeout' : 'provider_error';
    const message = timedOut
      ? `Inference model catalogue probe timed out for ${normalizedProvider}:${normalizedAlias}.`
      : `Inference model catalogue endpoint could not be reached for ${normalizedProvider}:${normalizedAlias}.`;
    const failure = buildCatalogueFailure({
      provider: normalizedProvider,
      alias: normalizedAlias,
      statusCode: timedOut ? 504 : 502,
      catalogueStatus,
      code: timedOut ? 'CATALOGUE_TIMEOUT' : 'CATALOGUE_UNREACHABLE',
      message,
      retryable: true,
      timeout: Boolean(timedOut),
      testedAt: discoveredAt,
      traceId,
      token: cleanToken,
    });
    return {
      ok: false,
      provider: normalizedProvider,
      providerId: normalizedProvider,
      alias: normalizedAlias,
      accountAlias: normalizedAlias,
      catalogueStatus,
      catalogueEndpoint: url,
      discoveredAt,
      models: [],
      chatCapableModels: [],
      nonChatModels: [],
      statusCode: timedOut ? 504 : 502,
      summary: failure.message,
      failure,
    };
  }

  if (!res.ok) {
    const httpStatus = Number(res.status) || 500;
    const providerDetail =
      (typeof data?.error === 'string' ? data.error : data?.error?.message) ||
      data?.message ||
      '';
    let catalogueStatus = 'provider_error';
    let code = `CATALOGUE_HTTP_${httpStatus}`;
    let retryable = httpStatus >= 500;
    let rateLimited = false;
    let quotaExhausted = false;
    if (httpStatus === 401 || httpStatus === 403) {
      catalogueStatus = 'auth_failed';
      code = 'AUTH_FAILED';
      retryable = false;
    } else if (httpStatus === 402) {
      catalogueStatus = 'quota_exhausted';
      code = 'QUOTA_EXHAUSTED';
      retryable = false;
      quotaExhausted = true;
    } else if (httpStatus === 429) {
      catalogueStatus = 'rate_limited';
      code = 'RATE_LIMITED';
      retryable = true;
      rateLimited = true;
    } else if (httpStatus === 404 || httpStatus === 405 || httpStatus === 501) {
      catalogueStatus = 'unsupported';
      code = 'CATALOGUE_UNSUPPORTED';
      retryable = false;
    }
    const baseMsg = `Inference model catalogue rejected request (HTTP ${httpStatus})${providerDetail ? `: ${providerDetail}` : ''}.`;
    const failure = buildCatalogueFailure({
      provider: normalizedProvider,
      alias: normalizedAlias,
      statusCode: httpStatus,
      catalogueStatus,
      code,
      message: baseMsg,
      retryable,
      rateLimited,
      quotaExhausted,
      testedAt: discoveredAt,
      traceId,
      token: cleanToken,
    });
    return {
      ok: false,
      provider: normalizedProvider,
      providerId: normalizedProvider,
      alias: normalizedAlias,
      accountAlias: normalizedAlias,
      catalogueStatus,
      catalogueEndpoint: url,
      discoveredAt,
      models: [],
      chatCapableModels: [],
      nonChatModels: [],
      statusCode: httpStatus,
      summary: failure.message,
      failure,
    };
  }

  // Extract raw model list and detect malformed payloads
  let raw = null;
  if (normalizedProvider === 'google') {
    raw = Array.isArray(data?.models) ? data.models : null;
  } else if (normalizedProvider === 'cloudflare') {
    raw = Array.isArray(data?.result) ? data.result : null;
  } else if (Array.isArray(data?.data)) {
    raw = data.data;
  } else if (Array.isArray(data)) {
    raw = data;
  } else if (Array.isArray(data?.models)) {
    raw = data.models;
  }

  if (!Array.isArray(raw)) {
    const failure = buildCatalogueFailure({
      provider: normalizedProvider,
      alias: normalizedAlias,
      statusCode: res.status,
      catalogueStatus: 'provider_error',
      code: 'CATALOGUE_MALFORMED_RESPONSE',
      message: `Provider ${normalizedProvider} returned a malformed model catalogue response.`,
      retryable: true,
      testedAt: discoveredAt,
      traceId,
      token: cleanToken,
    });
    return {
      ok: false,
      provider: normalizedProvider,
      providerId: normalizedProvider,
      alias: normalizedAlias,
      accountAlias: normalizedAlias,
      catalogueStatus: 'provider_error',
      catalogueEndpoint: url,
      discoveredAt,
      models: [],
      chatCapableModels: [],
      nonChatModels: [],
      statusCode: res.status,
      summary: failure.message,
      failure,
    };
  }

  const seenIds = new Set();
  const models = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rawId = normalizedProvider === 'cloudflare'
      ? String(item.name || item.id || item.modelId || '').trim()
      : String(item.id || item.name || item.modelId || '').trim();
    const runtimeModelId = normalizedProvider === 'google'
      ? rawId.replace(/^models\//, '').trim()
      : rawId;
    if (!runtimeModelId || seenIds.has(runtimeModelId)) continue;
    seenIds.add(runtimeModelId);

    const displayName = String(item.displayName || item.display_name || item.name || runtimeModelId)
      .replace(/^models\//, '')
      .trim();
    const classification = classifyCatalogueModel(normalizedProvider, item, runtimeModelId, displayName);
    const pricingPrompt = item?.pricing?.prompt;
    const pricingCompletion = item?.pricing?.completion;
    const isFree = normalizedProvider === 'openrouter'
      ? (runtimeModelId === 'openrouter/free' || runtimeModelId.endsWith(':free') || (String(pricingPrompt) === '0' && String(pricingCompletion) === '0'))
      : undefined;

    models.push({
      modelId: runtimeModelId,
      runtimeModelId,
      canonicalModelId: `${normalizedProvider}/${runtimeModelId}`,
      displayName,
      provider: normalizedProvider,
      providerId: normalizedProvider,
      alias: normalizedAlias,
      accountAlias: normalizedAlias,
      chatCapable: classification.chatCapable,
      capabilities: classification.capabilities,
      modalities: classification.modalities,
      ...(typeof isFree === 'boolean' ? { isFree } : {}),
      source: 'live_provider_catalogue',
      discoveredAt,
    });
  }

  const chatCapableModels = models.filter((m) => m.chatCapable);
  const nonChatModels = models.filter((m) => !m.chatCapable);

  return {
    ok: true,
    provider: normalizedProvider,
    providerId: normalizedProvider,
    alias: normalizedAlias,
    accountAlias: normalizedAlias,
    catalogueStatus: 'available',
    catalogueEndpoint: url,
    discoveredAt,
    models,
    chatCapableModels,
    nonChatModels,
    statusCode: res.status,
    summary: `Fetched ${models.length} models (${chatCapableModels.length} chat-capable) from ${normalizedProvider}:${normalizedAlias}.`,
    failure: null,
  };
}
