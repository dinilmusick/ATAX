/**
 * Direct REST App-Runner Adapters for Render and Fly.io (FRNES-pattern native execution).
 * Runs Node.js servers, web apps, and Docker containers directly from the Cloudflare Worker
 * without needing an external FRNES gateway server.
 * Never logs or returns provider credentials.
 */

const RENDER_API_BASE = 'https://api.render.com/v1';
const FLY_MACHINES_API_BASE = 'https://api.machines.dev/v1';
const FLY_GRAPHQL_URL = 'https://api.fly.io/graphql';

const SAFE_ID_RE = /^[a-zA-Z0-9._-]{1,128}$/;
const FLY_APP_NAME_RE = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
const REPO_URL_RE = /^https:\/\/(github\.com|gitlab\.com|bitbucket\.org)\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+(\.git)?$/i;

function assertSafeId(value, label) {
  const s = String(value || '').trim();
  if (!SAFE_ID_RE.test(s)) {
    throw new Error(`Invalid ${label}`);
  }
  return s;
}

function assertFlyAppName(value) {
  const s = String(value || '').trim().toLowerCase();
  if (!FLY_APP_NAME_RE.test(s)) {
    throw new Error('Invalid Fly.io app name (use 3-63 lowercase letters, digits, or hyphens)');
  }
  return s;
}

export function normalizeGitRepoUrl(repo) {
  const raw = String(repo || '').trim();
  if (!raw) throw new Error('Repository URL or owner/repo is required');
  if (/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(raw)) {
    return `https://github.com/${raw}`;
  }
  if (!REPO_URL_RE.test(raw)) {
    throw new Error('Repository must be a valid HTTPS GitHub/GitLab/Bitbucket URL or owner/repo');
  }
  return raw;
}

async function fetchJson(fetcher, url, init = {}) {
  const response = await fetcher(url, {
    redirect: 'manual',
    signal: AbortSignal.timeout(30000),
    ...init,
  });
  if (response.status >= 300 && response.status < 400) {
    throw new Error(`Unexpected redirect (HTTP ${response.status}) from provider API`);
  }
  const text = await response.text();
  let json = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = { raw: text.slice(0, 500) };
    }
  }
  return { ok: response.ok, status: response.status, json };
}

function renderHeaders(token) {
  return {
    authorization: `Bearer ${token}`,
    accept: 'application/json',
    'content-type': 'application/json',
  };
}

function flyHeaders(token) {
  const auth = token.startsWith('FlyV1 ') || token.startsWith('Bearer ')
    ? token
    : `Bearer ${token}`;
  return {
    authorization: auth,
    accept: 'application/json',
    'content-type': 'application/json',
  };
}

function extractErrorDetail(json, fallback) {
  if (!json || typeof json !== 'object') return fallback;
  const msg = json.message || json.error || json.errors?.[0]?.message;
  return typeof msg === 'string' && msg.trim() ? msg.trim().slice(0, 240) : fallback;
}

// ============================================================================
// Render REST API v1 Adapter (https://api.render.com/v1)
// ============================================================================

export async function renderResolveOwnerId(token, fetcher, explicitOwnerId) {
  if (explicitOwnerId && String(explicitOwnerId).trim()) {
    return assertSafeId(explicitOwnerId, 'Render ownerId');
  }
  const res = await fetchJson(fetcher, `${RENDER_API_BASE}/owners?limit=1`, {
    method: 'GET',
    headers: renderHeaders(token),
  });
  if (!res.ok) {
    throw new Error(`Render owner lookup failed (HTTP ${res.status}): ${extractErrorDetail(res.json, 'unauthorized')}`);
  }
  const first = Array.isArray(res.json) ? res.json[0] : null;
  const ownerId = first?.owner?.id || first?.id;
  if (!ownerId) {
    throw new Error('No Render workspace owner found for this API token');
  }
  return String(ownerId);
}

export async function renderListServices(token, fetcher, { name, limit = 20 } = {}) {
  const params = new URLSearchParams({ limit: String(Math.min(Math.max(Number(limit) || 20, 1), 100)) });
  if (name && String(name).trim()) params.set('name', String(name).trim());
  const res = await fetchJson(fetcher, `${RENDER_API_BASE}/services?${params.toString()}`, {
    method: 'GET',
    headers: renderHeaders(token),
  });
  if (!res.ok) {
    throw new Error(`Render list services failed (HTTP ${res.status}): ${extractErrorDetail(res.json, 'request failed')}`);
  }
  const rows = Array.isArray(res.json) ? res.json : [];
  return rows.map((row) => {
    const svc = row?.service || row || {};
    return {
      provider: 'render',
      id: svc.id || null,
      name: svc.name || null,
      type: svc.type || null,
      runtime: svc.serviceDetails?.runtime || svc.serviceDetails?.env || null,
      plan: svc.serviceDetails?.plan || null,
      region: svc.serviceDetails?.region || null,
      url: svc.serviceDetails?.url || null,
      suspended: svc.suspended || null,
      repo: svc.repo || null,
      branch: svc.branch || null,
      updatedAt: svc.updatedAt || null,
    };
  });
}

export async function renderCreateAndDeployService(token, fetcher, spec) {
  const ownerId = await renderResolveOwnerId(token, fetcher, spec.ownerId);
  const name = String(spec.name || '').trim();
  if (!name) throw new Error('App name is required');
  const repo = normalizeGitRepoUrl(spec.repo);
  const runtime = String(spec.runtime || 'node').toLowerCase();
  const branch = String(spec.branch || 'main').trim() || 'main';
  const plan = String(spec.plan || 'free').trim() || 'free';
  const region = String(spec.region || 'oregon').trim() || 'oregon';
  const serviceType = spec.serviceType === 'background_worker' ? 'background_worker' : 'web_service';

  const envSpecificDetails = runtime === 'docker'
    ? {
        ...(spec.dockerfilePath ? { dockerfilePath: String(spec.dockerfilePath).trim() } : {}),
        ...(spec.dockerContext ? { dockerContext: String(spec.dockerContext).trim() } : {}),
      }
    : {
        buildCommand: String(spec.buildCommand || 'npm install').trim(),
        startCommand: String(spec.startCommand || 'npm start').trim(),
      };

  const envVars = Array.isArray(spec.envVars)
    ? spec.envVars
        .filter((e) => e && typeof e.key === 'string' && e.key.trim())
        .map((e) => ({ key: e.key.trim(), value: String(e.value ?? '') }))
    : [];

  const body = {
    type: serviceType,
    name,
    ownerId,
    repo,
    branch,
    autoDeploy: spec.autoDeploy === false ? 'no' : 'yes',
    ...(spec.rootDir ? { rootDir: String(spec.rootDir).trim() } : {}),
    ...(envVars.length > 0 ? { envVars } : {}),
    serviceDetails: {
      runtime,
      plan,
      region,
      envSpecificDetails,
      ...(spec.healthCheckPath ? { healthCheckPath: String(spec.healthCheckPath).trim() } : {}),
    },
  };

  const res = await fetchJson(fetcher, `${RENDER_API_BASE}/services`, {
    method: 'POST',
    headers: renderHeaders(token),
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`Render create service failed (HTTP ${res.status}): ${extractErrorDetail(res.json, 'request failed')}`);
  }
  const svc = res.json?.service || res.json || {};
  return {
    provider: 'render',
    id: svc.id || null,
    deployId: res.json?.deployId || null,
    name: svc.name || name,
    type: svc.type || serviceType,
    runtime,
    plan,
    region,
    url: svc.serviceDetails?.url || null,
    repo,
    branch,
    status: 'deploying',
  };
}

export async function renderGetServiceStatus(token, fetcher, serviceId) {
  const id = assertSafeId(serviceId, 'Render serviceId');
  const [svcRes, depRes] = await Promise.all([
    fetchJson(fetcher, `${RENDER_API_BASE}/services/${encodeURIComponent(id)}`, {
      method: 'GET',
      headers: renderHeaders(token),
    }),
    fetchJson(fetcher, `${RENDER_API_BASE}/services/${encodeURIComponent(id)}/deploys?limit=1`, {
      method: 'GET',
      headers: renderHeaders(token),
    }),
  ]);
  if (!svcRes.ok) {
    throw new Error(`Render inspect service failed (HTTP ${svcRes.status}): ${extractErrorDetail(svcRes.json, 'not found')}`);
  }
  const svc = svcRes.json?.service || svcRes.json || {};
  const latestDeployRow = depRes.ok && Array.isArray(depRes.json) ? depRes.json[0] : null;
  const latestDeploy = latestDeployRow?.deploy || latestDeployRow || null;
  return {
    provider: 'render',
    id: svc.id || id,
    name: svc.name || null,
    type: svc.type || null,
    url: svc.serviceDetails?.url || null,
    suspended: svc.suspended || null,
    latestDeploy: latestDeploy
      ? {
          id: latestDeploy.id || null,
          status: latestDeploy.status || null,
          commit: latestDeploy.commit?.id || null,
          createdAt: latestDeploy.createdAt || null,
          finishedAt: latestDeploy.finishedAt || null,
        }
      : null,
  };
}

export async function renderControlService(token, fetcher, serviceId, action, { clearCache = false } = {}) {
  const id = assertSafeId(serviceId, 'Render serviceId');
  if (action === 'redeploy' || action === 'deploy') {
    const res = await fetchJson(fetcher, `${RENDER_API_BASE}/services/${encodeURIComponent(id)}/deploys`, {
      method: 'POST',
      headers: renderHeaders(token),
      body: JSON.stringify({ clearCache: clearCache ? 'clear' : 'do_not_clear' }),
    });
    if (!res.ok) {
      throw new Error(`Render deploy trigger failed (HTTP ${res.status}): ${extractErrorDetail(res.json, 'request failed')}`);
    }
    return { provider: 'render', id, action: 'redeploy', deployId: res.json?.id || null, status: res.json?.status || 'created' };
  }
  if (action === 'stop' || action === 'suspend') {
    const res = await fetchJson(fetcher, `${RENDER_API_BASE}/services/${encodeURIComponent(id)}/suspend`, {
      method: 'POST',
      headers: renderHeaders(token),
    });
    if (!res.ok) {
      throw new Error(`Render suspend failed (HTTP ${res.status}): ${extractErrorDetail(res.json, 'request failed')}`);
    }
    return { provider: 'render', id, action: 'suspend', status: 'suspended' };
  }
  if (action === 'start' || action === 'resume') {
    const res = await fetchJson(fetcher, `${RENDER_API_BASE}/services/${encodeURIComponent(id)}/resume`, {
      method: 'POST',
      headers: renderHeaders(token),
    });
    if (!res.ok) {
      throw new Error(`Render resume failed (HTTP ${res.status}): ${extractErrorDetail(res.json, 'request failed')}`);
    }
    return { provider: 'render', id, action: 'resume', status: 'resumed' };
  }
  throw new Error(`Unsupported Render action: ${action}`);
}

export async function renderDeleteService(token, fetcher, serviceId) {
  const id = assertSafeId(serviceId, 'Render serviceId');
  const delRes = await fetchJson(fetcher, `${RENDER_API_BASE}/services/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: renderHeaders(token),
  });
  if (!delRes.ok && delRes.status !== 404) {
    throw new Error(`Render delete failed (HTTP ${delRes.status}): ${extractErrorDetail(delRes.json, 'request failed')}`);
  }
  const verifyRes = await fetchJson(fetcher, `${RENDER_API_BASE}/services/${encodeURIComponent(id)}`, {
    method: 'GET',
    headers: renderHeaders(token),
  });
  return {
    provider: 'render',
    id,
    deleted: verifyRes.status === 404,
    verified404: verifyRes.status === 404,
    verifyStatus: verifyRes.status,
  };
}

// ============================================================================
// Fly.io Machines REST API v1 Adapter (https://api.machines.dev/v1)
// ============================================================================

export async function flyResolveOrgSlug(token, fetcher, explicitOrgSlug) {
  if (explicitOrgSlug && String(explicitOrgSlug).trim()) {
    return assertSafeId(explicitOrgSlug, 'Fly orgSlug');
  }
  try {
    const res = await fetchJson(fetcher, FLY_GRAPHQL_URL, {
      method: 'POST',
      headers: flyHeaders(token),
      body: JSON.stringify({ query: 'query { currentUser { organizations { nodes { slug } } } }' }),
    });
    const slug = res.json?.data?.currentUser?.organizations?.nodes?.[0]?.slug;
    if (typeof slug === 'string' && slug.trim()) return slug.trim();
  } catch {
    // Fall back to canonical personal org slug when GraphQL is unavailable
  }
  return 'personal';
}

export async function flyListApps(token, fetcher, { orgSlug } = {}) {
  const org = await flyResolveOrgSlug(token, fetcher, orgSlug);
  const res = await fetchJson(
    fetcher,
    `${FLY_MACHINES_API_BASE}/apps?org_slug=${encodeURIComponent(org)}`,
    { method: 'GET', headers: flyHeaders(token) }
  );
  if (!res.ok) {
    throw new Error(`Fly.io list apps failed (HTTP ${res.status}): ${extractErrorDetail(res.json, 'request failed')}`);
  }
  const apps = Array.isArray(res.json?.apps) ? res.json.apps : [];
  return apps.map((app) => ({
    provider: 'fly',
    id: app.id || app.name || null,
    name: app.name || null,
    orgSlug: org,
    status: app.status || null,
    machineCount: typeof app.machine_count === 'number' ? app.machine_count : null,
    url: app.name ? `https://${app.name}.fly.dev` : null,
  }));
}

export async function flyRunMachine(token, fetcher, spec) {
  const appName = assertFlyAppName(spec.appName || spec.name);
  const image = String(spec.image || '').trim();
  if (!image) throw new Error('Container image is required for Fly.io machine execution (e.g. node:22-alpine)');
  const orgSlug = await flyResolveOrgSlug(token, fetcher, spec.orgSlug);

  // Ensure Fly app exists (idempotent)
  const checkApp = await fetchJson(fetcher, `${FLY_MACHINES_API_BASE}/apps/${encodeURIComponent(appName)}`, {
    method: 'GET',
    headers: flyHeaders(token),
  });
  let appCreated = false;
  if (checkApp.status === 404) {
    const createApp = await fetchJson(fetcher, `${FLY_MACHINES_API_BASE}/apps`, {
      method: 'POST',
      headers: flyHeaders(token),
      body: JSON.stringify({ app_name: appName, org_slug: orgSlug }),
    });
    if (!createApp.ok) {
      throw new Error(`Fly.io create app failed (HTTP ${createApp.status}): ${extractErrorDetail(createApp.json, 'request failed')}`);
    }
    appCreated = true;
  } else if (!checkApp.ok) {
    throw new Error(`Fly.io app lookup failed (HTTP ${checkApp.status}): ${extractErrorDetail(checkApp.json, 'request failed')}`);
  }

  const envMap = {};
  if (Array.isArray(spec.envVars)) {
    for (const item of spec.envVars) {
      if (item && typeof item.key === 'string' && item.key.trim()) {
        envMap[item.key.trim()] = String(item.value ?? '');
      }
    }
  } else if (spec.env && typeof spec.env === 'object') {
    for (const [k, v] of Object.entries(spec.env)) {
      if (k.trim()) envMap[k.trim()] = String(v ?? '');
    }
  }

  const internalPort = spec.internalPort ? Number(spec.internalPort) : null;
  const services = internalPort && internalPort >= 1 && internalPort <= 65535
    ? [
        {
          protocol: 'tcp',
          internal_port: internalPort,
          ports: [
            { port: 80, handlers: ['http'], force_https: true },
            { port: 443, handlers: ['tls', 'http'] },
          ],
          autostop: spec.autoStop === false ? 'off' : 'stop',
          autostart: true,
        },
      ]
    : undefined;

  const machineConfig = {
    image,
    ...(Array.isArray(spec.cmd) && spec.cmd.length > 0 ? { init: { cmd: spec.cmd.map(String) } } : {}),
    ...(Object.keys(envMap).length > 0 ? { env: envMap } : {}),
    ...(services ? { services } : {}),
    auto_destroy: Boolean(spec.autoDestroy),
    guest: {
      cpu_kind: spec.cpuKind === 'performance' ? 'performance' : 'shared',
      cpus: Math.min(Math.max(Number(spec.cpus) || 1, 1), 8),
      memory_mb: Math.min(Math.max(Number(spec.memoryMb) || 256, 256), 16384),
    },
  };

  const createMachine = await fetchJson(
    fetcher,
    `${FLY_MACHINES_API_BASE}/apps/${encodeURIComponent(appName)}/machines`,
    {
      method: 'POST',
      headers: flyHeaders(token),
      body: JSON.stringify({
        ...(spec.machineName ? { name: String(spec.machineName).trim() } : {}),
        ...(spec.region ? { region: String(spec.region).trim() } : {}),
        config: machineConfig,
      }),
    }
  );
  if (!createMachine.ok) {
    throw new Error(`Fly.io launch machine failed (HTTP ${createMachine.status}): ${extractErrorDetail(createMachine.json, 'request failed')}`);
  }
  const machine = createMachine.json || {};
  return {
    provider: 'fly',
    appName,
    appCreated,
    orgSlug,
    machineId: machine.id || null,
    name: machine.name || appName,
    state: machine.state || 'starting',
    region: machine.region || spec.region || null,
    image,
    url: services ? `https://${appName}.fly.dev` : null,
  };
}

export async function flyGetMachineStatus(token, fetcher, { appName, machineId }) {
  const app = assertFlyAppName(appName);
  const id = assertSafeId(machineId, 'Fly machineId');
  const res = await fetchJson(
    fetcher,
    `${FLY_MACHINES_API_BASE}/apps/${encodeURIComponent(app)}/machines/${encodeURIComponent(id)}`,
    { method: 'GET', headers: flyHeaders(token) }
  );
  if (!res.ok) {
    throw new Error(`Fly.io machine status failed (HTTP ${res.status}): ${extractErrorDetail(res.json, 'not found')}`);
  }
  const m = res.json || {};
  const hasHttp = Array.isArray(m.config?.services) && m.config.services.length > 0;
  return {
    provider: 'fly',
    appName: app,
    machineId: m.id || id,
    name: m.name || null,
    state: m.state || null,
    region: m.region || null,
    instanceId: m.instance_id || null,
    url: hasHttp ? `https://${app}.fly.dev` : null,
    updatedAt: m.updated_at || null,
  };
}

export async function flyControlMachine(token, fetcher, { appName, machineId, action }) {
  const app = assertFlyAppName(appName);
  const id = assertSafeId(machineId, 'Fly machineId');
  if (action !== 'start' && action !== 'stop' && action !== 'restart') {
    throw new Error(`Unsupported Fly.io machine action: ${action}`);
  }
  const endpoint = `${FLY_MACHINES_API_BASE}/apps/${encodeURIComponent(app)}/machines/${encodeURIComponent(id)}/${action}`;
  const res = await fetchJson(fetcher, endpoint, {
    method: 'POST',
    headers: flyHeaders(token),
  });
  if (!res.ok) {
    throw new Error(`Fly.io machine ${action} failed (HTTP ${res.status}): ${extractErrorDetail(res.json, 'request failed')}`);
  }
  return { provider: 'fly', appName: app, machineId: id, action, ok: true };
}

export async function flyDestroyMachine(token, fetcher, { appName, machineId, force = true, deleteApp = false }) {
  const app = assertFlyAppName(appName);
  let machineDeleted = false;
  let verifyStatus = null;

  if (machineId) {
    const id = assertSafeId(machineId, 'Fly machineId');
    const delRes = await fetchJson(
      fetcher,
      `${FLY_MACHINES_API_BASE}/apps/${encodeURIComponent(app)}/machines/${encodeURIComponent(id)}?force=${force ? 'true' : 'false'}`,
      { method: 'DELETE', headers: flyHeaders(token) }
    );
    if (!delRes.ok && delRes.status !== 404) {
      throw new Error(`Fly.io destroy machine failed (HTTP ${delRes.status}): ${extractErrorDetail(delRes.json, 'request failed')}`);
    }
    const verifyRes = await fetchJson(
      fetcher,
      `${FLY_MACHINES_API_BASE}/apps/${encodeURIComponent(app)}/machines/${encodeURIComponent(id)}`,
      { method: 'GET', headers: flyHeaders(token) }
    );
    verifyStatus = verifyRes.status;
    machineDeleted = verifyRes.status === 404 || verifyRes.json?.state === 'destroyed';
  }

  let appDeleted = false;
  if (deleteApp) {
    const delAppRes = await fetchJson(
      fetcher,
      `${FLY_MACHINES_API_BASE}/apps/${encodeURIComponent(app)}`,
      { method: 'DELETE', headers: flyHeaders(token) }
    );
    if (!delAppRes.ok && delAppRes.status !== 404) {
      throw new Error(`Fly.io delete app failed (HTTP ${delAppRes.status}): ${extractErrorDetail(delAppRes.json, 'request failed')}`);
    }
    const verifyApp = await fetchJson(
      fetcher,
      `${FLY_MACHINES_API_BASE}/apps/${encodeURIComponent(app)}`,
      { method: 'GET', headers: flyHeaders(token) }
    );
    appDeleted = verifyApp.status === 404 || verifyApp.json?.status === 'deleted';
  }

  return {
    provider: 'fly',
    appName: app,
    machineId: machineId || null,
    deleted: deleteApp ? appDeleted : machineDeleted,
    machineDeleted,
    appDeleted,
    verifyStatus,
  };
}
