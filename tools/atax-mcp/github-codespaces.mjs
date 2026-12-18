/**
 * tools/atax-mcp/github-codespaces.mjs
 * Area A: First-class GitHub Codespaces provider REST API lifecycle client.
 *
 * Implements the 7 official GitHub Codespaces lifecycle endpoints:
 *   - POST   /repos/{owner}/{repo}/codespaces          (create)
 *   - GET    /user/codespaces                          (list)
 *   - GET    /user/codespaces/{name}                   (inspect / verify 404 deletion)
 *   - POST   /user/codespaces/{name}/start             (start)
 *   - POST   /user/codespaces/{name}/stop              (stop)
 *   - DELETE /user/codespaces/{name}                   (delete)
 *   - POST   /user/codespaces/{name}/publish           (publish)
 * Plus machine discovery (GET /repos/{owner}/{repo}/codespaces/machines) and readiness polling.
 *
 * Pure ES module (zero external dependencies). Never returns or logs credentials.
 */

const API = 'https://api.github.com';
const FULL_NAME = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/;
const CODESPACE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{1,127}$/;

export const CODESPACE_MIN_DELETE_AGE_DAYS = 3;
export const CODESPACE_MIN_DELETE_AGE_HOURS = CODESPACE_MIN_DELETE_AGE_DAYS * 24;
export const CODESPACE_MIN_DELETE_AGE_MINUTES = CODESPACE_MIN_DELETE_AGE_HOURS * 60;
export const CODESPACE_MIN_DELETE_AGE_MS = CODESPACE_MIN_DELETE_AGE_MINUTES * 60 * 1000;

export const CODESPACES_FREE_TIER_QUOTA = Object.freeze({
  plan: 'personal_free',
  compute_core_hours_monthly: 120,
  storage_gb_month: 15,
  default_idle_timeout_minutes: 30,
  min_delete_age_days: CODESPACE_MIN_DELETE_AGE_DAYS,
  min_delete_age_hours: CODESPACE_MIN_DELETE_AGE_HOURS,
  payment_card_required: false,
  separate_from_github_actions: true,
  two_core_approx_active_hours: 60,
  required_permissions: [
    'Codespaces: write (create and delete)',
    'Codespaces lifecycle admin: write (start and stop)',
    'Repository access to source repository',
  ],
});

export function evaluateCodespaceDeleteEligibility(
  codespace,
  { nowMs = Date.now(), minAgeMs = CODESPACE_MIN_DELETE_AGE_MS } = {}
) {
  const effectiveMinAgeMs = Math.max(CODESPACE_MIN_DELETE_AGE_MS, Number(minAgeMs) || 0);
  const createdAtRaw = codespace?.created_at || null;
  const createdMs = createdAtRaw ? Date.parse(createdAtRaw) : NaN;
  if (!Number.isFinite(createdMs)) {
    return {
      eligible: false,
      created_at: createdAtRaw,
      age_hours: null,
      remaining_hours: CODESPACE_MIN_DELETE_AGE_HOURS,
      earliest_delete_at: null,
      reason: 'codespace_created_at_unknown_cannot_verify_min_delete_age',
    };
  }
  const ageMs = Math.max(0, nowMs - createdMs);
  const ageHours = Number((ageMs / 3_600_000).toFixed(2));
  const earliestDeleteAt = new Date(createdMs + effectiveMinAgeMs).toISOString();
  if (ageMs < effectiveMinAgeMs) {
    const remainingHours = Number(((effectiveMinAgeMs - ageMs) / 3_600_000).toFixed(2));
    return {
      eligible: false,
      created_at: new Date(createdMs).toISOString(),
      age_hours: ageHours,
      remaining_hours: remainingHours,
      earliest_delete_at: earliestDeleteAt,
      reason: 'codespace_below_minimum_delete_age_72h',
    };
  }
  return {
    eligible: true,
    created_at: new Date(createdMs).toISOString(),
    age_hours: ageHours,
    remaining_hours: 0,
    earliest_delete_at: earliestDeleteAt,
    reason: 'codespace_meets_minimum_delete_age_72h',
  };
}

export function validateRepositoryName(repo) {
  const value = String(repo || '').trim();
  if (!FULL_NAME.test(value)) {
    throw new Error('Invalid GitHub repository owner/name');
  }
  return value;
}

export function validateCodespaceName(name) {
  const value = String(name || '').trim();
  if (!CODESPACE_NAME.test(value) || value.includes('..')) {
    throw new Error('Invalid GitHub Codespace name');
  }
  return value;
}

export function estimateCoreHoursPerHour(machineName = 'basicLinux32gb', cpus = null) {
  if (Number.isFinite(Number(cpus)) && Number(cpus) > 0) {
    return Number(cpus);
  }
  const lower = String(machineName || '').toLowerCase();
  if (lower.includes('32core') || lower.includes('32-core')) return 32;
  if (lower.includes('16core') || lower.includes('16-core') || lower.includes('premium')) return 16;
  if (lower.includes('8core') || lower.includes('8-core') || lower.includes('large')) return 8;
  if (lower.includes('4core') || lower.includes('4-core') || lower.includes('standard')) return 4;
  return 2; // basicLinux32gb (2-core default)
}

export function normalizeCodespace(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const machine = raw.machine && typeof raw.machine === 'object' ? raw.machine : null;
  const cpus = machine?.cpus ?? null;
  const coreHoursPerActiveHour = estimateCoreHoursPerHour(machine?.name, cpus);
  return {
    name: raw.name || null,
    display_name: raw.display_name || null,
    state: raw.state || 'Unknown',
    repository: raw.repository?.full_name || null,
    repository_private: typeof raw.repository?.private === 'boolean' ? raw.repository.private : null,
    branch: raw.git_status?.ref || null,
    sha: raw.git_status?.sha || null,
    has_uncommitted_changes: Boolean(raw.git_status?.has_uncommitted_changes),
    has_unpushed_changes: Boolean(raw.git_status?.has_unpushed_changes),
    machine: machine
      ? {
          name: machine.name || null,
          display_name: machine.display_name || null,
          cpus,
          memory_in_bytes: machine.memory_in_bytes ?? null,
          storage_in_bytes: machine.storage_in_bytes ?? null,
          core_hours_per_active_hour: coreHoursPerActiveHour,
          approx_free_tier_hours: Number((CODESPACES_FREE_TIER_QUOTA.compute_core_hours_monthly / coreHoursPerActiveHour).toFixed(1)),
        }
      : null,
    location: raw.location || null,
    idle_timeout_minutes: raw.idle_timeout_minutes ?? CODESPACES_FREE_TIER_QUOTA.default_idle_timeout_minutes,
    retention_period_minutes: raw.retention_period_minutes ?? null,
    created_at: raw.created_at || null,
    updated_at: raw.updated_at || null,
    last_used_at: raw.last_used_at || null,
    web_url: raw.web_url || null,
    machines_url: raw.machines_url || null,
    pending_operation: Boolean(raw.pending_operation),
    pending_operation_disabled_reason: raw.pending_operation_disabled_reason || null,
  };
}

function isAllowedCodespacesUrl(url) {
  return (
    url === `${API}/user/codespaces` ||
    url.startsWith(`${API}/user/codespaces?`) ||
    url.startsWith(`${API}/user/codespaces/`) ||
    /^https:\/\/api\.github\.com\/repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/codespaces(?:\/machines)?(?:\?.*)?$/.test(url)
  );
}

function buildPermissionDiagnostic(status, message, operation) {
  if (status === 401) {
    return `${operation} failed (HTTP 401): GitHub token was rejected. Verify the configured GH_KEY_<ALIAS> fine-grained PAT or GitHub App user access token.`;
  }
  if (status === 403) {
    const lower = String(message || '').toLowerCase();
    if (lower.includes('spending limit') || lower.includes('quota') || lower.includes('billing')) {
      return `${operation} blocked (HTTP 403): GitHub Codespaces monthly free allowance (120 core-hours or 15 GB-month storage) is exhausted or billing-blocked. ${message}`;
    }
    return `${operation} forbidden (HTTP 403): Token lacks required GitHub Codespaces permissions (Codespaces: write, Codespaces lifecycle admin: write, and repository access).${message ? ` GitHub: ${message}` : ''}`;
  }
  if (status === 429) {
    return `${operation} rate-limited (HTTP 429): GitHub API rate limit reached; retry after backoff.${message ? ` GitHub: ${message}` : ''}`;
  }
  return `${operation} failed (HTTP ${status}${message ? `: ${message}` : ''})`;
}

export async function codespacesRequest(fetcher, url, token, { method = 'GET', body } = {}) {
  if (!isAllowedCodespacesUrl(url)) {
    throw new Error('Unsupported GitHub Codespaces API endpoint');
  }
  if (!token || typeof token !== 'string') {
    throw new Error('GitHub credential token is required for Codespaces API');
  }
  const headers = {
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    'user-agent': 'atax-mcp-codespaces-provider',
    authorization: `Bearer ${token}`,
  };
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
  }
  const res = await fetcher(url, {
    method,
    headers,
    redirect: 'manual',
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

  if (res.status === 204 || res.status === 202) {
    let data = null;
    if (res.status === 202) {
      try {
        data = await res.json();
      } catch {
        data = null;
      }
    }
    return { ok: true, status: res.status, data };
  }

  let data = null;
  let message = '';
  try {
    data = await res.json();
    if (data && typeof data.message === 'string') {
      message = data.message;
    }
  } catch {
    if (res.ok) {
      throw new Error('GitHub Codespaces API returned invalid JSON');
    }
  }

  if (!res.ok) {
    return { ok: false, status: res.status, message, data };
  }
  return { ok: true, status: res.status, data };
}

export async function listCodespaceMachines({ fetcher, token, repository, ref = null, location = null }) {
  const repo = validateRepositoryName(repository);
  const params = new URLSearchParams();
  if (ref) params.set('ref', String(ref));
  if (location) params.set('location', String(location));
  const qs = params.toString();
  const url = `${API}/repos/${repo}/codespaces/machines${qs ? `?${qs}` : ''}`;
  const res = await codespacesRequest(fetcher, url, token, { method: 'GET' });
  if (!res.ok) {
    throw new Error(buildPermissionDiagnostic(res.status, res.message, 'GitHub Codespaces machines lookup'));
  }
  const machines = (res.data?.machines || []).map((m) => ({
    name: m.name,
    display_name: m.display_name,
    operating_system: m.operating_system || 'linux',
    cpus: m.cpus ?? null,
    memory_in_bytes: m.memory_in_bytes ?? null,
    storage_in_bytes: m.storage_in_bytes ?? null,
    prebuild_availability: m.prebuild_availability || null,
    core_hours_per_active_hour: estimateCoreHoursPerHour(m.name, m.cpus),
  }));
  return {
    operation: 'codespace_machines_list',
    repository: repo,
    total_count: res.data?.total_count ?? machines.length,
    machines,
    free_tier_quota: CODESPACES_FREE_TIER_QUOTA,
  };
}

export async function createCodespace({
  fetcher,
  token,
  repository,
  ref = null,
  machine = null,
  location = null,
  idle_timeout_minutes = CODESPACES_FREE_TIER_QUOTA.default_idle_timeout_minutes,
  retention_period_minutes = null,
  display_name = null,
  devcontainer_path = null,
  working_directory = null,
  multi_repo_permissions_opt_out = false,
}) {
  const repo = validateRepositoryName(repository);
  const body = {
    ...(ref ? { ref: String(ref).trim() } : {}),
    ...(machine ? { machine: String(machine).trim() } : {}),
    ...(location ? { location: String(location).trim() } : {}),
    ...(Number.isInteger(idle_timeout_minutes) ? { idle_timeout_minutes } : {}),
    ...(Number.isInteger(retention_period_minutes) ? { retention_period_minutes } : {}),
    ...(display_name ? { display_name: String(display_name).trim().slice(0, 48) } : {}),
    ...(devcontainer_path ? { devcontainer_path: String(devcontainer_path).trim() } : {}),
    ...(working_directory ? { working_directory: String(working_directory).trim() } : {}),
    ...(multi_repo_permissions_opt_out ? { multi_repo_permissions_opt_out: true } : {}),
  };
  const url = `${API}/repos/${repo}/codespaces`;
  const res = await codespacesRequest(fetcher, url, token, { method: 'POST', body });
  if (!res.ok) {
    throw new Error(buildPermissionDiagnostic(res.status, res.message, 'GitHub Codespace creation'));
  }
  return {
    operation: 'codespace_create',
    execution_plane: 'github_codespaces',
    repository: repo,
    http_status: res.status,
    codespace: normalizeCodespace(res.data),
    quota_policy: CODESPACES_FREE_TIER_QUOTA,
    cleanup_reminder: 'Stop the Codespace after work via atax_github_codespace_stop. Do NOT delete immediately: ATAX enforces a minimum 3-day (72-hour) retention age before deletion to protect GitHub accounts from create-and-delete abuse flags.',
  };
}

export async function listCodespaces({ fetcher, token, per_page = 30, page = 1, repository = null }) {
  const safePerPage = Math.max(1, Math.min(100, Number(per_page) || 30));
  const safePage = Math.max(1, Math.min(1000, Number(page) || 1));
  const url = `${API}/user/codespaces?per_page=${safePerPage}&page=${safePage}`;
  const res = await codespacesRequest(fetcher, url, token, { method: 'GET' });
  if (!res.ok) {
    throw new Error(buildPermissionDiagnostic(res.status, res.message, 'GitHub Codespaces list'));
  }
  let codespaces = (res.data?.codespaces || []).map(normalizeCodespace).filter(Boolean);
  if (repository) {
    const needle = String(repository).trim().toLowerCase();
    codespaces = codespaces.filter((c) => String(c.repository || '').toLowerCase() === needle);
  }
  return {
    operation: 'codespace_list',
    execution_plane: 'github_codespaces',
    total_count: repository ? codespaces.length : (res.data?.total_count ?? codespaces.length),
    codespaces,
    quota_policy: CODESPACES_FREE_TIER_QUOTA,
  };
}

export async function inspectCodespace({ fetcher, token, name }) {
  const safeName = validateCodespaceName(name);
  const url = `${API}/user/codespaces/${encodeURIComponent(safeName)}`;
  const res = await codespacesRequest(fetcher, url, token, { method: 'GET' });
  if (res.status === 404) {
    return {
      operation: 'codespace_inspect',
      execution_plane: 'github_codespaces',
      name: safeName,
      found: false,
      http_status: 404,
      codespace: null,
    };
  }
  if (!res.ok) {
    throw new Error(buildPermissionDiagnostic(res.status, res.message, 'GitHub Codespace inspect'));
  }
  return {
    operation: 'codespace_inspect',
    execution_plane: 'github_codespaces',
    name: safeName,
    found: true,
    http_status: res.status,
    codespace: normalizeCodespace(res.data),
  };
}

export async function startCodespace({ fetcher, token, name }) {
  const safeName = validateCodespaceName(name);
  const url = `${API}/user/codespaces/${encodeURIComponent(safeName)}/start`;
  const res = await codespacesRequest(fetcher, url, token, { method: 'POST' });
  if (!res.ok) {
    throw new Error(buildPermissionDiagnostic(res.status, res.message, 'GitHub Codespace start'));
  }
  return {
    operation: 'codespace_start',
    execution_plane: 'github_codespaces',
    name: safeName,
    http_status: res.status,
    codespace: normalizeCodespace(res.data),
  };
}

export async function stopCodespace({ fetcher, token, name }) {
  const safeName = validateCodespaceName(name);
  const url = `${API}/user/codespaces/${encodeURIComponent(safeName)}/stop`;
  const res = await codespacesRequest(fetcher, url, token, { method: 'POST' });
  if (!res.ok) {
    throw new Error(buildPermissionDiagnostic(res.status, res.message, 'GitHub Codespace stop'));
  }
  return {
    operation: 'codespace_stop',
    execution_plane: 'github_codespaces',
    name: safeName,
    http_status: res.status,
    codespace: normalizeCodespace(res.data),
    storage_quota_warning: 'Stopped Codespaces still consume monthly storage quota (15 GB-month on Free tier), but ATAX requires keeping Codespaces for at least 3 days (72 hours) after creation before deleting them to prevent GitHub account flags.',
  };
}

export async function verifyCodespaceDeleted({ fetcher, token, name, maxAttempts = 4, delayMs = 250, sleepFn = null }) {
  const safeName = validateCodespaceName(name);
  const sleep = sleepFn || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const attempts = [];
  const totalAttempts = Math.max(1, Math.min(10, Number(maxAttempts) || 4));

  for (let i = 1; i <= totalAttempts; i += 1) {
    const url = `${API}/user/codespaces/${encodeURIComponent(safeName)}`;
    const res = await codespacesRequest(fetcher, url, token, { method: 'GET' });
    attempts.push({ attempt: i, http_status: res.status, state: res.data?.state || null });

    // STRICT: Only HTTP 404 proves deletion. Never treat 403/429/5xx as deletion proof!
    if (res.status === 404) {
      return {
        verified: true,
        http_status: 404,
        name: safeName,
        attempts,
        reason: 'independent_get_confirmed_http_404',
      };
    }

    if (res.status === 401 || res.status === 403 || res.status === 429) {
      return {
        verified: false,
        http_status: res.status,
        name: safeName,
        attempts,
        reason: `non_404_verification_blocked_http_${res.status}`,
        error: buildPermissionDiagnostic(res.status, res.message, 'Independent Codespace deletion verification'),
      };
    }

    if (i < totalAttempts && delayMs > 0) {
      await sleep(delayMs);
    }
  }

  const last = attempts[attempts.length - 1] || {};
  return {
    verified: false,
    http_status: last.http_status ?? null,
    name: safeName,
    attempts,
    reason: 'codespace_still_present_or_deleting_after_poll',
    error: `Independent verification did not observe HTTP 404 for Codespace ${safeName} (last HTTP ${last.http_status ?? 'unknown'}, state=${last.state || 'unknown'}).`,
  };
}

export async function deleteCodespace({
  fetcher,
  token,
  name,
  verifyDeletion = true,
  verifyAttempts = 4,
  verifyDelayMs = 250,
  sleepFn = null,
  nowMs = Date.now(),
  minAgeMs = CODESPACE_MIN_DELETE_AGE_MS,
}) {
  const safeName = validateCodespaceName(name);
  const inspected = await inspectCodespace({ fetcher, token, name: safeName });
  if (!inspected.found) {
    return {
      operation: 'codespace_delete',
      execution_plane: 'github_codespaces',
      name: safeName,
      delete_http_status: 404,
      deleted: true,
      blocked_by_min_age_policy: false,
      cleanup_verified: true,
      verification: {
        verified: true,
        http_status: 404,
        name: safeName,
        attempts: [{ attempt: 1, http_status: 404, state: null }],
        reason: 'already_absent_http_404',
      },
    };
  }

  const eligibility = evaluateCodespaceDeleteEligibility(inspected.codespace, { nowMs, minAgeMs });
  if (!eligibility.eligible) {
    return {
      operation: 'codespace_delete',
      execution_plane: 'github_codespaces',
      name: safeName,
      delete_http_status: null,
      deleted: false,
      blocked_by_min_age_policy: true,
      cleanup_verified: false,
      min_delete_age_days: CODESPACE_MIN_DELETE_AGE_DAYS,
      min_delete_age_hours: CODESPACE_MIN_DELETE_AGE_HOURS,
      created_at: eligibility.created_at,
      age_hours: eligibility.age_hours,
      remaining_hours: eligibility.remaining_hours,
      earliest_delete_at: eligibility.earliest_delete_at,
      recommended_action: 'atax_github_codespace_stop',
      reason: `Codespace "${safeName}" cannot be deleted yet: GitHub account-safety policy requires waiting at least ${CODESPACE_MIN_DELETE_AGE_DAYS} days (${CODESPACE_MIN_DELETE_AGE_HOURS} hours) after creation before deletion. Stop the Codespace instead and retry deletion after ${eligibility.earliest_delete_at || '3 days'}.`,
      verification: null,
    };
  }

  const url = `${API}/user/codespaces/${encodeURIComponent(safeName)}`;
  const res = await codespacesRequest(fetcher, url, token, { method: 'DELETE' });

  // 404 on DELETE means already deleted; still run independent GET verification if requested
  if (!res.ok && res.status !== 404) {
    throw new Error(buildPermissionDiagnostic(res.status, res.message, 'GitHub Codespace deletion'));
  }

  let verification = null;
  if (verifyDeletion) {
    verification = await verifyCodespaceDeleted({
      fetcher,
      token,
      name: safeName,
      maxAttempts: verifyAttempts,
      delayMs: verifyDelayMs,
      sleepFn,
    });
  }

  return {
    operation: 'codespace_delete',
    execution_plane: 'github_codespaces',
    name: safeName,
    delete_http_status: res.status,
    deleted: verifyDeletion ? Boolean(verification?.verified) : true,
    cleanup_verified: verifyDeletion ? Boolean(verification?.verified) : false,
    verification,
  };
}

export async function publishCodespace({ fetcher, token, name, repository_name = null, is_private = true }) {
  const safeName = validateCodespaceName(name);
  const url = `${API}/user/codespaces/${encodeURIComponent(safeName)}/publish`;
  const body = {
    ...(repository_name ? { name: String(repository_name).trim() } : {}),
    private: Boolean(is_private),
  };
  const res = await codespacesRequest(fetcher, url, token, { method: 'POST', body });
  if (!res.ok) {
    throw new Error(buildPermissionDiagnostic(res.status, res.message, 'GitHub Codespace publish'));
  }
  return {
    operation: 'codespace_publish',
    execution_plane: 'github_codespaces',
    name: safeName,
    http_status: res.status,
    codespace: normalizeCodespace(res.data),
  };
}

export async function waitForCodespaceReady({
  fetcher,
  token,
  name,
  maxAttempts = 20,
  delayMs = 500,
  sleepFn = null,
}) {
  const safeName = validateCodespaceName(name);
  const sleep = sleepFn || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const totalAttempts = Math.max(1, Math.min(60, Number(maxAttempts) || 20));
  const terminalFailureStates = new Set(['Failed', 'Deleted', 'Unavailable', 'Exporting']);
  const history = [];

  for (let i = 1; i <= totalAttempts; i += 1) {
    const inspected = await inspectCodespace({ fetcher, token, name: safeName });
    const state = inspected.found ? inspected.codespace?.state || 'Unknown' : 'NotFound';
    history.push({ attempt: i, state, http_status: inspected.http_status });

    if (state === 'Available') {
      return {
        ready: true,
        name: safeName,
        state,
        attempts: i,
        history,
        codespace: inspected.codespace,
      };
    }

    if (!inspected.found || terminalFailureStates.has(state)) {
      return {
        ready: false,
        name: safeName,
        state,
        attempts: i,
        history,
        codespace: inspected.codespace,
        error: `Codespace ${safeName} entered non-ready terminal state: ${state}`,
      };
    }

    if (i < totalAttempts && delayMs > 0) {
      await sleep(delayMs);
    }
  }

  return {
    ready: false,
    name: safeName,
    state: history[history.length - 1]?.state || 'Unknown',
    attempts: totalAttempts,
    history,
    codespace: null,
    error: `Timed out waiting for Codespace ${safeName} to reach Available state`,
  };
}
