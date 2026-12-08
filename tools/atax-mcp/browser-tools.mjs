import {resolveProviderAccount} from './provider-accounts.mjs';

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

async function browserRender(a, _db, p, ctx) {
  const selected = resolveProviderAccount(ctx.env, p, 'cloudflare', a.account);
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
];
