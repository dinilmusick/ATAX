import {availableAccounts, resolveProviderAccount} from './provider-accounts.mjs';

/**
 * Browser-environment UI debugging, console inspection & rendering tools for ATAX MCP.
 * - atax_browser_render: Loads an HTTPS URL into Cloudflare Browser Rendering (headless Chromium)
 *   to inspect rendered DOM HTML, markdown, links, CSS-selected elements, or screenshots.
 * - atax_browser_test_dispatch: Dispatches a Playwright headless Chromium UI debug probe workflow
 *   (.github/workflows/browser-probe.yml) to capture full browser console logs, uncaught pageerror
 *   stack traces, failed network requests, HTTP >= 400 responses, DOM/layout health, and screenshots.
 * - atax_browser_probe_report: Reads the latest or specific browser-probe.yml run and extracts
 *   the structured JSON console/pageerror/network/DOM report directly from Playwright step logs.
 */

const CF_API = 'https://api.cloudflare.com/client/v4';
const GH_API = 'https://api.github.com';
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const FULL_NAME = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/;
const tool = (name, description, scope, inputSchema, invoke) => ({name, description, scope, inputSchema, invoke});
const schema = (properties = {}, required = []) => ({type: 'object', properties, required, additionalProperties: false});

function assertPublicHttpsUrl(raw) {
  let u;
  try {
    u = new URL(String(raw || '').trim());
  } catch {
    throw new Error('Valid HTTPS URL is required');
  }
  if (u.protocol !== 'https:' || !u.hostname || u.username || u.password) {
    throw new Error('Only public HTTPS URLs without embedded credentials are permitted');
  }
  const host = u.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.)/.test(host) ||
    host === '[::1]'
  ) {
    throw new Error('Private or loopback hostnames are not permitted');
  }
  return u.toString();
}

async function resolveCloudflareAccountId(ctx, selected, requestedAccountId) {
  const configured = ctx.env['CLOUDFLARE_ACCOUNT_ID_' + selected.alias];
  const id = requestedAccountId || configured;
  if (id) {
    if (!ID.test(id)) throw new Error('Invalid Cloudflare account ID');
    if (configured && requestedAccountId && id !== configured) {
      throw new Error('Cloudflare account ID differs from configured account binding');
    }
    return id;
  }
  const res = await ctx.fetcher(`${CF_API}/accounts?page=1&per_page=5`, {
    method: 'GET',
    redirect: 'manual',
    headers: {
      authorization: `Bearer ${selected.token}`,
      accept: 'application/json',
      'user-agent': 'atax-mcp-control-plane',
    },
  });
  if (!res.ok) throw new Error(`Cloudflare account discovery failed (HTTP ${res.status})`);
  const payload = await res.json();
  if (payload?.success !== true || !Array.isArray(payload.result) || payload.result.length === 0) {
    throw new Error('Cloudflare account ID required; pass account_id or configure CLOUDFLARE_ACCOUNT_ID_<ALIAS>');
  }
  return payload.result[0].id;
}

function resolveCloudflareBrowserAccount(env, principal, requestedAccount) {
  if (typeof requestedAccount === 'string' && requestedAccount.trim()) {
    return resolveProviderAccount(env, principal, 'cloudflare', requestedAccount.trim());
  }
  const aliases = availableAccounts(env, principal, 'cloudflare');
  if (aliases.length === 0) {
    return resolveProviderAccount(env, principal, 'cloudflare', undefined);
  }
  const withBoundId = aliases.find(
    (alias) => typeof env?.[`CLOUDFLARE_ACCOUNT_ID_${alias}`] === 'string' && env[`CLOUDFLARE_ACCOUNT_ID_${alias}`].trim().length > 0
  );
  const chosen = withBoundId || (aliases.includes('TODADJP') ? 'TODADJP' : aliases[0]);
  return resolveProviderAccount(env, principal, 'cloudflare', chosen);
}

async function browserRender(a, _db, p, ctx) {
  const selected = resolveCloudflareBrowserAccount(ctx.env, p, a.account);
  const accountId = await resolveCloudflareAccountId(ctx, selected, a.account_id);
  const targetUrl = assertPublicHttpsUrl(a.url);
  const mode = a.mode || 'content';
  const endpoint = `${CF_API}/accounts/${encodeURIComponent(accountId)}/browser-rendering/${mode}`;
  const body = {url: targetUrl};
  if (a.wait_until) {
    body.gotoOptions = {waitUntil: String(a.wait_until)};
  }
  if (a.wait_for_selector) {
    body.waitForSelector = {selector: String(a.wait_for_selector)};
  }
  if (mode === 'scrape') {
    const selectors = Array.isArray(a.selectors) && a.selectors.length > 0 ? a.selectors : ['title', 'h1', 'body'];
    body.elements = selectors.map(sel => ({selector: String(sel)}));
  }
  const res = await ctx.fetcher(endpoint, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      authorization: `Bearer ${selected.token}`,
      'content-type': 'application/json',
      accept: mode === 'screenshot' ? 'image/png, application/json' : 'application/json',
      'user-agent': 'atax-mcp-control-plane',
    },
    body: JSON.stringify(body),
  });
  if (mode === 'screenshot') {
    if (!res.ok) {
      throw new Error(`Cloudflare Browser Rendering screenshot failed (HTTP ${res.status})`);
    }
    const contentType = res.headers?.get?.('content-type') || 'image/png';
    if (contentType.includes('image/')) {
      const buf = new Uint8Array(await res.arrayBuffer());
      return {
        operation: 'browser_render',
        account: selected.alias,
        cloudflare_account_id: accountId,
        url: targetUrl,
        mode,
        content_type: contentType,
        byte_length: buf.byteLength,
      };
    }
  }
  let payload = null;
  try {
    payload = await res.json();
  } catch {
    throw new Error(`Cloudflare Browser Rendering returned invalid JSON (HTTP ${res.status})`);
  }
  if (!res.ok || payload?.success === false) {
    const msg = payload?.errors?.[0]?.message || `HTTP ${res.status}`;
    throw new Error(`Cloudflare Browser Rendering failed (HTTP ${res.status}: ${String(msg).slice(0, 200)})`);
  }
  let result = payload?.result ?? payload;
  if (typeof result === 'string' && result.length > 24576) {
    result = result.slice(0, 24576) + '\n...[TRUNCATED]';
  } else if (Array.isArray(result)) {
    result = result.slice(0, 100);
  }
  return {
    operation: 'browser_render',
    account: selected.alias,
    cloudflare_account_id: accountId,
    url: targetUrl,
    mode,
    result,
  };
}

async function browserTestDispatch(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'github', a.account);
  const targetUrl = assertPublicHttpsUrl(a.target_url);
  const owner = String(ctx.env.MCP_GITHUB_OWNER || 'dinilmusick').trim();
  const repo = a.repository ? String(a.repository).trim() : `${owner}/ATAX`;
  if (!FULL_NAME.test(repo)) throw new Error('Invalid GitHub owner/name repository');
  const ref = String(a.ref || 'main').trim();
  const requestId = crypto.randomUUID();
  const inputs = {
    target_url: targetUrl,
    wait_for_selector: a.wait_for_selector ? String(a.wait_for_selector) : '',
    assert_text: a.assert_text ? String(a.assert_text) : '',
    check_console_errors: String(a.check_console_errors !== false),
    viewport: a.viewport ? String(a.viewport) : '1280x720',
    wait_ms: a.wait_ms !== undefined ? String(a.wait_ms) : '4000',
    click_selector: a.click_selector ? String(a.click_selector) : '',
    ...(Array.isArray(a.steps) && a.steps.length > 0 ? { steps_json: JSON.stringify(a.steps.slice(0, 25)) } : {}),
    ...(Array.isArray(a.http_checks) && a.http_checks.length > 0 ? { http_checks_json: JSON.stringify(a.http_checks.slice(0, 15)) } : {}),
    request_id: requestId,
  };
  const url = `${GH_API}/repos/${repo}/actions/workflows/browser-probe.yml/dispatches`;
  const res = await ctx.fetcher(url, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'atax-mcp-control-plane',
      authorization: `Bearer ${selected.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ref, inputs}),
  });
  if (!res.ok) {
    let msg = '';
    try {
      const err = await res.json();
      if (err?.message) msg = `: ${err.message}`;
    } catch {}
    throw new Error(`Browser probe dispatch failed (HTTP ${res.status}${msg})`);
  }
  return {
    operation: 'browser_test_dispatch',
    request_id: requestId,
    account: selected.alias,
    repository: repo,
    workflow: 'browser-probe.yml',
    ref,
    target_url: targetUrl,
    status: 'dispatched',
    next_step: 'Call atax_browser_probe_report to read structured console errors, page errors, failed network requests, and DOM layout diagnostics once the run completes.',
  };
}

function stripTimestampPrefix(line) {
  return String(line || '').replace(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\s+/, '');
}

async function browserProbeReport(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'github', a.account);
  const owner = String(ctx.env.MCP_GITHUB_OWNER || 'dinilmusick').trim();
  const repo = a.repository ? String(a.repository).trim() : `${owner}/ATAX`;
  if (!FULL_NAME.test(repo)) throw new Error('Invalid GitHub owner/name repository');
  const ghHeaders = {
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    'user-agent': 'atax-mcp-control-plane',
    authorization: `Bearer ${selected.token}`,
  };

  let run = null;
  if (a.run_id) {
    const res = await ctx.fetcher(`${GH_API}/repos/${repo}/actions/runs/${a.run_id}`, {
      method: 'GET',
      redirect: 'manual',
      headers: ghHeaders,
    });
    if (!res.ok) throw new Error(`GitHub run lookup failed (HTTP ${res.status})`);
    run = await res.json();
  } else {
    const res = await ctx.fetcher(
      `${GH_API}/repos/${repo}/actions/workflows/browser-probe.yml/runs?per_page=10`,
      {method: 'GET', redirect: 'manual', headers: ghHeaders}
    );
    if (!res.ok) throw new Error(`GitHub browser-probe runs lookup failed (HTTP ${res.status})`);
    const payload = await res.json();
    const runs = Array.isArray(payload?.workflow_runs) ? payload.workflow_runs : [];
    if (runs.length === 0) {
      throw new Error('No browser-probe.yml workflow runs found yet');
    }
    run = runs[0];
  }

  if (run.status !== 'completed') {
    return {
      operation: 'browser_probe_report',
      repository: repo,
      run_id: run.id,
      status: run.status,
      conclusion: run.conclusion ?? null,
      html_url: run.html_url ?? null,
      report: null,
    };
  }

  const jobsRes = await ctx.fetcher(`${GH_API}/repos/${repo}/actions/runs/${run.id}/jobs`, {
    method: 'GET',
    redirect: 'manual',
    headers: ghHeaders,
  });
  if (!jobsRes.ok) throw new Error(`GitHub jobs lookup failed (HTTP ${jobsRes.status})`);
  const jobsPayload = await jobsRes.json();
  const job = Array.isArray(jobsPayload?.jobs) ? jobsPayload.jobs[0] : null;
  if (!job?.id) {
    throw new Error('No job found for browser-probe run');
  }

  const logsRes = await ctx.fetcher(`${GH_API}/repos/${repo}/actions/jobs/${job.id}/logs`, {
    method: 'GET',
    redirect: 'follow',
    headers: ghHeaders,
  });
  if (!logsRes.ok) throw new Error(`GitHub job logs fetch failed (HTTP ${logsRes.status})`);
  const rawLogs = await logsRes.text();
  const lines = rawLogs.split(/\r?\n/).map(stripTimestampPrefix);
  const startIdx = lines.findIndex(l => l.trim() === '=== ATAX_BROWSER_PROBE_REPORT_START ===');
  const endIdx = lines.findIndex((l, idx) => idx > startIdx && l.trim() === '=== ATAX_BROWSER_PROBE_REPORT_END ===');
  let parsedReport = null;
  if (startIdx >= 0 && endIdx > startIdx) {
    const jsonBlock = lines.slice(startIdx + 1, endIdx).join('\n');
    try {
      parsedReport = JSON.parse(jsonBlock);
    } catch {
      parsedReport = {raw_excerpt: jsonBlock.slice(0, 8000)};
    }
  }

  return {
    operation: 'browser_probe_report',
    repository: repo,
    run_id: run.id,
    job_id: job.id,
    status: run.status,
    conclusion: run.conclusion ?? null,
    html_url: run.html_url ?? null,
    report: parsedReport,
  };
}

const CANONICAL_BROWSER_OWNER = 'atax-operator';

async function resolveBrowserControlPlane(ctx, preferredCloudflareAccount) {
  if (typeof ctx.env?.__getBrowserControlPlane === 'function') {
    const runtime = await ctx.env.__getBrowserControlPlane(preferredCloudflareAccount);
    if (runtime?.coordinator) return runtime;
  }
  if (ctx.env?.__browserControlPlane?.coordinator) {
    return ctx.env.__browserControlPlane;
  }
  throw new Error(
    'Hybrid Browser Workspace runtime is not attached to this MCP host. Invoke via the ATAX Worker dashboard gateway (/mcp).'
  );
}

function resolveAppOrigin(ctx) {
  const raw = String(ctx.env?.__appOrigin || ctx.env?.APP_URL || '').trim();
  if (!raw) return 'https://atax.todadjp.workers.dev';
  try {
    return new URL(raw).origin;
  } catch {
    return raw.replace(/\/+$/, '');
  }
}

function buildHandoffUrl(ctx, session, options = {}) {
  const origin = resolveAppOrigin(ctx);
  const params = new URLSearchParams();
  params.set('tab', 'browser');
  params.set('session', session.sessionId);
  if (options.autolive) {
    params.set('autolive', options.autolive === 'view' ? 'view' : 'interact');
  }
  if (session.provider === 'cloudflare_browser_run' && session.providerSessionId) {
    params.set('providerSessionId', session.providerSessionId);
  }
  const startUrl = options.startUrl || session.checkpoint?.url;
  if (startUrl && /^https?:\/\//i.test(startUrl)) {
    params.set('startUrl', startUrl);
  }
  return `${origin}/?${params.toString()}`;
}

async function browserSessionCreate(a, _db, _p, ctx) {
  const runtime = await resolveBrowserControlPlane(ctx, a.account);
  const coordinator = runtime.coordinator;
  const startUrl = a.start_url ? assertPublicHttpsUrl(a.start_url) : undefined;
  const requirements = {
    requireLiveView: a.require_live_view !== false,
    ...(a.require_input_control !== undefined ? { requireInputControl: Boolean(a.require_input_control) } : {}),
    ...(a.require_headful ? { requireHeadful: true } : {}),
    ...(a.require_persistent_profile ? { requirePersistentProfile: true } : {}),
    ...(a.preferred_platform && a.preferred_platform !== 'auto' ? { preferredPlatform: a.preferred_platform } : {}),
    ...(Array.isArray(a.allowed_providers) && a.allowed_providers.length > 0
      ? { allowedProviders: a.allowed_providers }
      : {}),
  };

  let session = await coordinator.createSession({
    ownerSubject: CANONICAL_BROWSER_OWNER,
    workSocketId: a.work_socket_id ? String(a.work_socket_id) : undefined,
    startUrl,
    currentIntent: a.intent ? String(a.intent) : 'Interactive MCP browser session',
    requirements,
    credentialRefs: Array.isArray(a.credential_refs) ? a.credential_refs.map(String) : [],
  });

  // For Cloudflare Browser Run, open startUrl in an active tab so Live View lands directly on the target page.
  let navigationResult = null;
  if (startUrl && session.provider === 'cloudflare_browser_run') {
    const alreadyOpen = Array.isArray(session.tabs) && session.tabs.some((t) => t.url === startUrl);
    if (!alreadyOpen && session.lease?.epoch) {
      navigationResult = await coordinator.executeCommand(CANONICAL_BROWSER_OWNER, {
        commandId: `cmd_${crypto.randomUUID().slice(0, 12)}`,
        sessionId: session.sessionId,
        leaseEpoch: session.lease.epoch,
        type: 'new_tab',
        payload: { url: startUrl },
      });
      if (navigationResult?.tab) {
        const refreshed = coordinator.getSession(session.sessionId, CANONICAL_BROWSER_OWNER);
        session = refreshed.session;
        if (Array.isArray(session.tabs)) {
          const existingIds = new Set(session.tabs.map((t) => t.targetId));
          if (!existingIds.has(navigationResult.tab.targetId)) {
            session.tabs.forEach((t) => { t.active = false; });
            session.tabs.push({ ...navigationResult.tab, active: true });
          }
        }
      }
    }
  }

  const pauseForUser = Boolean(a.pause_for_user || a.intervention_instructions);
  let intervention = null;
  if (pauseForUser) {
    intervention = await coordinator.requestIntervention({
      sessionId: session.sessionId,
      ownerSubject: CANONICAL_BROWSER_OWNER,
      reason: a.intervention_reason || 'authentication',
      instructions:
        a.intervention_instructions ||
        `Please sign in or complete the interactive step at ${startUrl || 'the open page'}, then click Done in ATAX Browser Workspace.`,
      ttlSeconds: typeof a.ttl_seconds === 'number' ? a.ttl_seconds : 600,
    });
  }

  const shouldMintLiveView = a.open_live_view !== undefined ? Boolean(a.open_live_view) : pauseForUser;
  const scope = a.live_view_scope === 'view' ? 'view' : 'interact';
  let liveView = null;
  if (shouldMintLiveView) {
    liveView = await coordinator.mintLiveViewGrant({
      sessionId: session.sessionId,
      ownerSubject: CANONICAL_BROWSER_OWNER,
      scope,
      ttlSeconds: typeof a.ttl_seconds === 'number' ? a.ttl_seconds : 600,
    });
  }

  return {
    operation: 'browser_session_create',
    cloudflare_account: runtime.cloudflareAccountAlias || null,
    session,
    navigation_result: navigationResult,
    intervention,
    live_view: liveView,
    handoff_url: buildHandoffUrl(ctx, session, {
      autolive: shouldMintLiveView ? scope : 'interact',
      startUrl,
    }),
  };
}

async function browserSessionsList(_a, _db, _p, ctx) {
  const runtime = await resolveBrowserControlPlane(ctx);
  const coordinator = runtime.coordinator;
  const sessions = coordinator.listSessions(CANONICAL_BROWSER_OWNER);
  const workers = coordinator.listWorkers();
  return {
    operation: 'browser_sessions_list',
    cloudflare_account: runtime.cloudflareAccountAlias || null,
    cloudflare_available: coordinator.hasCloudflareAdapter(),
    sessions: sessions.map((s) => ({
      ...s,
      handoff_url: buildHandoffUrl(ctx, s, { autolive: 'interact' }),
    })),
    workers,
  };
}

async function browserSessionGet(a, _db, _p, ctx) {
  const runtime = await resolveBrowserControlPlane(ctx);
  const detail = runtime.coordinator.getSession(String(a.session_id), CANONICAL_BROWSER_OWNER);
  return {
    operation: 'browser_session_get',
    ...detail,
    handoff_url: buildHandoffUrl(ctx, detail.session, { autolive: 'interact' }),
  };
}

async function browserSessionCommand(a, _db, _p, ctx) {
  const runtime = await resolveBrowserControlPlane(ctx);
  const coordinator = runtime.coordinator;
  const detail = coordinator.getSession(String(a.session_id), CANONICAL_BROWSER_OWNER);
  const leaseEpoch =
    typeof a.lease_epoch === 'number' ? a.lease_epoch : detail.session.lease?.epoch ?? 0;
  const result = await coordinator.executeCommand(CANONICAL_BROWSER_OWNER, {
    commandId: `cmd_${crypto.randomUUID().slice(0, 12)}`,
    sessionId: String(a.session_id),
    leaseEpoch,
    type: String(a.type),
    payload: a.payload && typeof a.payload === 'object' ? a.payload : {},
    idempotencyKey: a.idempotency_key ? String(a.idempotency_key) : undefined,
  });
  return {
    operation: 'browser_session_command',
    result,
  };
}

async function browserSessionHandoff(a, _db, _p, ctx) {
  const runtime = await resolveBrowserControlPlane(ctx);
  const coordinator = runtime.coordinator;
  const sessionId = String(a.session_id);
  const ttlSeconds = typeof a.ttl_seconds === 'number' ? a.ttl_seconds : 600;
  const intervention = await coordinator.requestIntervention({
    sessionId,
    ownerSubject: CANONICAL_BROWSER_OWNER,
    reason: a.reason || 'authentication',
    instructions: String(a.instructions || 'Please complete the required interactive step in the browser.'),
    ttlSeconds,
  });
  const scope = a.scope === 'view' ? 'view' : 'interact';
  const liveView = await coordinator.mintLiveViewGrant({
    sessionId,
    ownerSubject: CANONICAL_BROWSER_OWNER,
    scope,
    ttlSeconds,
  });
  const detail = coordinator.getSession(sessionId, CANONICAL_BROWSER_OWNER);
  return {
    operation: 'browser_session_handoff',
    session: detail.session,
    intervention,
    live_view: liveView,
    handoff_url: buildHandoffUrl(ctx, detail.session, { autolive: scope }),
  };
}

async function browserSessionResume(a, _db, _p, ctx) {
  const runtime = await resolveBrowserControlPlane(ctx);
  const coordinator = runtime.coordinator;
  const sessionId = String(a.session_id);
  const detail = coordinator.getSession(sessionId, CANONICAL_BROWSER_OWNER);
  const interventionId = a.intervention_id
    ? String(a.intervention_id)
    : detail.interventions.find((i) => i.status === 'pending' || i.status === 'in_progress')?.interventionId;
  if (!interventionId) {
    throw new Error('No pending or in-progress intervention found for this session.');
  }
  const verifiedCheckpoint = a.verified_url
    ? {
        url: assertPublicHttpsUrl(a.verified_url),
        title: a.verified_title ? String(a.verified_title) : detail.session.checkpoint?.title || 'Verified Browser State',
        capturedAt: new Date().toISOString(),
      }
    : undefined;
  const outcome = await coordinator.resolveIntervention({
    sessionId,
    interventionId,
    ownerSubject: CANONICAL_BROWSER_OWNER,
    action: a.action === 'failed' ? 'failed' : 'done',
    note: a.note ? String(a.note) : undefined,
    verifiedCheckpoint,
  });
  return {
    operation: 'browser_session_resume',
    ...outcome,
  };
}

async function browserSessionClose(a, _db, _p, ctx) {
  const runtime = await resolveBrowserControlPlane(ctx);
  const session = await runtime.coordinator.closeSession(
    String(a.session_id),
    CANONICAL_BROWSER_OWNER,
    a.reason ? String(a.reason) : 'closed_from_mcp'
  );
  return {
    operation: 'browser_session_close',
    session,
  };
}

export const browserTools = [
  tool(
    'atax_browser_render',
    'Load a public HTTPS URL into a headless Chromium browser via Cloudflare Browser Rendering to inspect rendered DOM HTML, markdown, links, CSS-selected elements, or screenshots.',
    'atax:cloudflare:read',
    schema(
      {
        account: {type: 'string', maxLength: 48, description: 'Optional named Cloudflare account alias (CF_KEY_<ALIAS>)'},
        account_id: {type: 'string', maxLength: 128, description: 'Optional Cloudflare account ID'},
        url: {type: 'string', minLength: 10, maxLength: 2048, description: 'Public HTTPS URL to load in headless Chromium'},
        mode: {type: 'string', enum: ['content', 'markdown', 'links', 'scrape', 'screenshot'], description: 'Extraction mode (default content)'},
        wait_until: {type: 'string', enum: ['load', 'domcontentloaded', 'networkidle0', 'networkidle2'], description: 'Optional navigation wait condition'},
        wait_for_selector: {type: 'string', maxLength: 256, description: 'Optional CSS selector to wait for before extracting'},
        selectors: {type: 'array', items: {type: 'string', maxLength: 256}, maxItems: 20, description: 'CSS selectors when mode=scrape'},
      },
      ['url']
    ),
    browserRender
  ),
  tool(
    'atax_browser_test_dispatch',
    'Dispatch a Playwright headless Chromium UI debug probe (.github/workflows/browser-probe.yml) against a public HTTPS URL to capture full browser console logs, uncaught pageerror stack traces, failed network requests, HTTP >= 400 responses, DOM layout health, interactive clicks, and screenshots.',
    'atax:github:create',
    schema(
      {
        account: {type: 'string', maxLength: 48, description: 'Optional named GitHub account alias (GH_KEY_<ALIAS>)'},
        repository: {type: 'string', maxLength: 205, description: 'Optional GitHub owner/name repository (defaults to controller repo)'},
        ref: {type: 'string', maxLength: 120, description: 'Git branch or ref containing browser-probe.yml (default main)'},
        target_url: {type: 'string', minLength: 10, maxLength: 2048, description: 'Public HTTPS URL to load and test in Playwright Chromium'},
        wait_for_selector: {type: 'string', maxLength: 256, description: 'Optional CSS selector to assert visible'},
        assert_text: {type: 'string', maxLength: 500, description: 'Optional text substring expected in rendered page body'},
        check_console_errors: {type: 'boolean', description: 'Fail if uncaught pageerror or console.error occurs (default true)'},
        viewport: {type: 'string', maxLength: 32, description: 'Viewport WxH (default 1280x720)'},
        wait_ms: {type: 'integer', minimum: 0, maximum: 20000, description: 'Extra settle time in ms after networkidle (default 4000)'},
        click_selector: {type: 'string', maxLength: 256, description: 'Optional CSS selector to click after initial load to test UI interactions'},
        steps: {
          type: 'array',
          maxItems: 25,
          items: {type: 'object'},
          description: 'Optional declarative Playwright feature-test steps (click, dblclick, fill, select, press, waitForSelector, waitMs, assertVisible, assertText, assertUrl)',
        },
        http_checks: {
          type: 'array',
          maxItems: 15,
          items: {type: 'object'},
          description: 'Optional HTTP API smoke checks ({ path, method, expectStatus, expectIncludes })',
        },
      },
      ['target_url']
    ),
    browserTestDispatch
  ),
  tool(
    'atax_browser_probe_report',
    'Fetch and parse the structured JSON browser console, uncaught pageerror stack traces, failed network requests, HTTP errors, and DOM layout health report from the latest (or specified run_id) browser-probe.yml Playwright run.',
    'atax:github:read',
    schema({
      account: {type: 'string', maxLength: 48, description: 'Optional named GitHub account alias (GH_KEY_<ALIAS>)'},
      repository: {type: 'string', maxLength: 205, description: 'Optional GitHub owner/name repository (defaults to controller repo)'},
      run_id: {type: 'integer', minimum: 1, maximum: 9007199254740991, description: 'Optional exact GitHub Actions workflow run ID (defaults to latest run)'},
    }),
    browserProbeReport
  ),
  tool(
    'atax_browser_session_create',
    'Start an interactive Hybrid Browser Workspace session (on an ATAX Remote worker or Cloudflare Browser Run), open start_url, optionally pause for human sign-in/intervention with a scoped Live View grant, and return a direct handoff_url to the ATAX Browser Workspace.',
    'atax:write',
    schema({
      start_url: {type: 'string', minLength: 10, maxLength: 2048, description: 'Public HTTPS URL to open in the interactive browser session'},
      intent: {type: 'string', maxLength: 280, description: 'Human-readable description of what this browser session is for'},
      preferred_platform: {type: 'string', enum: ['auto', 'cloudflare', 'macos', 'linux', 'windows', 'android'], description: 'Preferred browser runtime platform (default auto)'},
      allowed_providers: {type: 'array', items: {type: 'string', enum: ['atax_remote', 'cloudflare_browser_run']}, maxItems: 2, description: 'Optional provider filter'},
      account: {type: 'string', maxLength: 48, description: 'Optional Cloudflare account alias (CF_KEY_<ALIAS>) for Cloudflare Browser Run'},
      work_socket_id: {type: 'string', maxLength: 128, description: 'Optional WorkSocket ID associated with this browser session'},
      credential_refs: {type: 'array', items: {type: 'string', maxLength: 128}, maxItems: 10, description: 'Optional vault credential references'},
      require_live_view: {type: 'boolean', description: 'Require Live View support (default true)'},
      require_input_control: {type: 'boolean', description: 'Require interactive input control'},
      require_headful: {type: 'boolean', description: 'Require a headful local desktop browser'},
      require_persistent_profile: {type: 'boolean', description: 'Require a persistent local browser profile'},
      pause_for_user: {type: 'boolean', description: 'Immediately pause the session for human interaction/sign-in and mint an interactive Live View grant'},
      intervention_reason: {type: 'string', enum: ['authentication', 'mfa', 'captcha', 'oauth_consent', 'payment_confirmation', 'sensitive_confirmation', 'custom'], description: 'Reason for human intervention when pause_for_user is true'},
      intervention_instructions: {type: 'string', maxLength: 1000, description: 'Instructions shown to the user in ATAX Browser Workspace when paused'},
      open_live_view: {type: 'boolean', description: 'Mint a scoped Live View capability grant (defaults to true when pause_for_user is true)'},
      live_view_scope: {type: 'string', enum: ['view', 'interact'], description: 'Live View scope (default interact)'},
      ttl_seconds: {type: 'integer', minimum: 60, maximum: 1800, description: 'Intervention/Live View TTL in seconds (default 600)'},
    }),
    browserSessionCreate
  ),
  tool(
    'atax_browser_sessions_list',
    'List active and recent Hybrid Browser Workspace sessions and connected browser workers, including direct handoff URLs.',
    'atax:read',
    schema({}),
    browserSessionsList
  ),
  tool(
    'atax_browser_session_get',
    'Inspect a Hybrid Browser Workspace session, its tabs, checkpoint, pending human interventions, and audit events.',
    'atax:read',
    schema({
      session_id: {type: 'string', minLength: 3, maxLength: 128, description: 'Browser session ID (bsess_...)'},
    }, ['session_id']),
    browserSessionGet
  ),
  tool(
    'atax_browser_session_command',
    'Execute a fenced browser command (navigate, new_tab, close_tab, click, type, press, scroll, screenshot, checkpoint) on an active Hybrid Browser Workspace session.',
    'atax:write',
    schema({
      session_id: {type: 'string', minLength: 3, maxLength: 128, description: 'Browser session ID'},
      type: {type: 'string', enum: ['navigate', 'click', 'type', 'press', 'scroll', 'wait', 'screenshot', 'new_tab', 'close_tab', 'checkpoint'], description: 'Browser command type'},
      payload: {type: 'object', description: 'Command payload (e.g. { url } for navigate/new_tab, { selector } for click)'},
      lease_epoch: {type: 'integer', minimum: 1, description: 'Optional lease epoch (defaults to current session lease epoch)'},
      idempotency_key: {type: 'string', maxLength: 128, description: 'Optional idempotency key'},
    }, ['session_id', 'type']),
    browserSessionCommand
  ),
  tool(
    'atax_browser_session_handoff',
    'Pause an active Hybrid Browser Workspace session for human intervention (login, MFA, CAPTCHA, secret entry), mint an interactive Live View grant, and return the direct handoff_url.',
    'atax:write',
    schema({
      session_id: {type: 'string', minLength: 3, maxLength: 128, description: 'Browser session ID'},
      reason: {type: 'string', enum: ['authentication', 'mfa', 'captcha', 'oauth_consent', 'payment_confirmation', 'sensitive_confirmation', 'custom'], description: 'Intervention reason (default authentication)'},
      instructions: {type: 'string', minLength: 3, maxLength: 1000, description: 'Clear instructions for the user'},
      scope: {type: 'string', enum: ['view', 'interact'], description: 'Live View scope (default interact)'},
      ttl_seconds: {type: 'integer', minimum: 60, maximum: 1800, description: 'Handoff TTL in seconds (default 600)'},
    }, ['session_id', 'instructions']),
    browserSessionHandoff
  ),
  tool(
    'atax_browser_session_resume',
    'Resolve a pending human intervention on a Hybrid Browser Workspace session as done (with verified checkpoint) or failed.',
    'atax:write',
    schema({
      session_id: {type: 'string', minLength: 3, maxLength: 128, description: 'Browser session ID'},
      intervention_id: {type: 'string', maxLength: 128, description: 'Optional intervention ID (defaults to active pending/in_progress intervention)'},
      action: {type: 'string', enum: ['done', 'failed'], description: 'Resolution action (default done)'},
      verified_url: {type: 'string', minLength: 10, maxLength: 2048, description: 'Optional verified page URL after human completion'},
      verified_title: {type: 'string', maxLength: 280, description: 'Optional verified page title'},
      note: {type: 'string', maxLength: 500, description: 'Optional handoff resolution note'},
    }, ['session_id']),
    browserSessionResume
  ),
  tool(
    'atax_browser_session_close',
    'Close an active or paused Hybrid Browser Workspace session and release its worker/Cloudflare resources.',
    'atax:write',
    schema({
      session_id: {type: 'string', minLength: 3, maxLength: 128, description: 'Browser session ID'},
      reason: {type: 'string', maxLength: 280, description: 'Optional close reason'},
    }, ['session_id']),
    browserSessionClose
  ),
];
