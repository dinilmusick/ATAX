/**
 * tools/atax-mcp/local-worker-routes.mjs
 * Stateless HTTP endpoints for ATAX Remote devices (/api/remote/*).
 * Legacy /api/local-workers/* paths remain accepted for installed runners.
 * Includes:
 * - Device enrollment, pairing, registration, heartbeat, finite compute-job queue
 * - Central Remote configuration fetch & effective-state reporting
 * - Persistent application instance reconciliation & state reporting
 * - Verifiable endpoint registration, health updates & deregistration
 * - Authenticated outbound-relayed application gateway (/api/remote/gateway/:appId/*)
 *   (Supabase stores routing metadata only; application HTTP traffic never enters Supabase.)
 * Runs identically on Cloudflare Workers (no Durable Objects required) and Node.js.
 */
import { createLocalWorkerStore } from './local-worker-store.mjs';
import { defaultWorkflowDispatchStore } from './distributed-workflow-dispatcher.mjs';
import { createRemoteControlStore, isGroupChannelId, REMOTE_MESSAGE_TTL_DAYS } from './remote-control-store.mjs';
import {
  listChatMentionModels,
  listChatMentionsCatalog,
  maybeInvokeMentionedModel,
  parseRichAiResponse,
  resolveMessageEntityMentions,
} from './remote-messaging-llm.mjs';
import { resolveVaultAccountForBroker } from './provider-accounts.mjs';
import { normalizeRemoteWorkerDescriptor } from '../../shared/remote-workflow-protocol.mjs';
import { createExecutionReceipt } from '../../shared/distributed-workflow-contract.mjs';
import {
  extractVaultBindingsFromAppRow,
  isForbiddenAppEnvKey,
  isPublicGatewaySubpathAllowed,
  normalizeMessageContentFormat,
} from '../../shared/atax-remote-contracts.mjs';

const encoder = new TextEncoder();
const MAX_BODY_BYTES = 256 * 1024;
const MAX_GATEWAY_BODY_BYTES = 1024 * 1024;

const safeHeaders = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: safeHeaders });
}

function encodeSse(event, data) {
  return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function timingSafeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function sha256Hex(text) {
  const subtle = globalThis.crypto?.subtle || (await import('node:crypto')).webcrypto.subtle;
  const digest = new Uint8Array(await subtle.digest('SHA-256', encoder.encode(text)));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function verifyPeerDispatchSignature(req, rawBody, env) {
  const sigHeader = String(req.headers.get('x-atax-peer-signature') || '').trim();
  const secret = String(env?.__peerDispatchSecret || env?.ATAX_SUPABASE_SECRET_KEY || env?.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!sigHeader || !secret) return false;
  const match = /^t=(\d+),v1=([0-9a-f]{64})$/i.exec(sigHeader);
  if (!match) return false;
  const ts = Number(match[1]);
  const providedHex = match[2].toLowerCase();
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > 300) return false;
  const subtle = globalThis.crypto?.subtle || (await import('node:crypto')).webcrypto.subtle;
  const key = await subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const expectedBuf = await subtle.sign('HMAC', key, encoder.encode(`${ts}.${rawBody}`));
  const expectedHex = Array.from(new Uint8Array(expectedBuf), (b) => b.toString(16).padStart(2, '0')).join('');
  return timingSafeEqualHex(providedHex, expectedHex);
}

function bytesToBase64(uint8) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < uint8.length; i += chunkSize) {
    binary += String.fromCharCode(...uint8.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  if (!b64) return new Uint8Array(0);
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function authorizeLocalWorker(req, env, fetcher, authenticate, jwksCache, store) {
  const header = req.headers.get('authorization') || '';
  const bearer = /^Bearer [\x21-\x7E]{8,8192}$/.test(header) ? header.slice(7) : '';

  const expectedPlain = String(env?.ATAX_LOCAL_WORKER_TOKEN || '').trim();
  const expectedHash = String(env?.ATAX_LOCAL_WORKER_TOKEN_SHA256 || '').trim().toLowerCase();
  const digest = bearer ? await sha256Hex(bearer) : '';

  if (expectedPlain && bearer) {
    const expectedPlainHash = await sha256Hex(expectedPlain);
    if (timingSafeEqualHex(digest, expectedPlainHash)) return { ok: true, boundWorkerId: null };
  }
  if (expectedHash && digest) {
    if (timingSafeEqualHex(digest, expectedHash)) return { ok: true, boundWorkerId: null };
  }

  if (digest && store && typeof store.verifyWorkerTokenHash === 'function') {
    const tokenHit = await store.verifyWorkerTokenHash(digest).catch(() => null);
    if (tokenHit) return { ok: true, boundWorkerId: tokenHit.worker_id || null };
  }

  if (bearer && typeof authenticate === 'function' && (env?.MCP_SHARED_TOKEN_SHA256 || env?.MCP_AUTH_JWKS_URL)) {
    const principal = await authenticate(req, env, fetcher, jwksCache).catch(() => null);
    if (principal && (!principal.scopes || principal.scopes.has('atax:write') || principal.scopes.has('*'))) {
      return { ok: true, boundWorkerId: null };
    }
  }

  if (
    String(env?.ATAX_LOCAL_WORKER_ALLOW_OPEN || '').toLowerCase() === 'true' &&
    !expectedPlain &&
    !expectedHash &&
    !env?.MCP_SHARED_TOKEN_SHA256 &&
    !env?.MCP_AUTH_JWKS_URL
  ) {
    return { ok: true, boundWorkerId: null };
  }

  return { ok: false, boundWorkerId: null };
}

async function authorizeOwnerForEnrollment(req, env, fetcher, authenticate, jwksCache) {
  if (typeof env?.__isSettingsSessionAuthenticated === 'function') {
    const cookieOk = await env.__isSettingsSessionAuthenticated(req).catch(() => false);
    if (cookieOk) {
      return { authorized: true, actor: 'dashboard-owner' };
    }
  }

  const header = req.headers.get('authorization') || '';
  const bearer = /^Bearer [\x21-\x7E]{8,8192}$/.test(header) ? header.slice(7) : '';
  const ownerSub = String(env?.MCP_ATAX_OWNER_JWT_SUBJECT || '').trim();

  if (bearer && typeof authenticate === 'function') {
    const principal = await authenticate(req, env, fetcher, jwksCache).catch(() => null);
    if (principal) {
      const isSharedOwner = principal.authMethod === 'shared' &&
        (!principal.scopes || principal.scopes.has('atax:write') || principal.scopes.has('*'));
      const isJwtOwner = principal.authMethod === 'jwt' && ownerSub && principal.id === ownerSub;
      if (isSharedOwner || isJwtOwner) {
        return { authorized: true, actor: principal.id };
      }
    }
  }

  if (bearer && ownerSub && typeof env?.__ledgerDb?.getAuthUser === 'function') {
    const user = await env.__ledgerDb.getAuthUser(bearer).catch(() => null);
    if (user && user.id === ownerSub) {
      return { authorized: true, actor: user.email || user.id };
    }
  }

  if (
    String(env?.ATAX_LOCAL_WORKER_ALLOW_OPEN || '').toLowerCase() === 'true' &&
    !env?.MCP_SHARED_TOKEN_SHA256 &&
    !env?.MCP_AUTH_JWKS_URL &&
    !ownerSub
  ) {
    return { authorized: true, actor: 'local-open-owner' };
  }

  return { authorized: false, actor: null };
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isBrowserHtmlRequest(req) {
  if (!req || req.method !== 'GET') return false;
  const accept = String(req.headers.get('accept') || '').toLowerCase();
  return accept.includes('text/html');
}

function renderGatewaySignInHtml(appId) {
  const safeApp = escapeHtml(appId);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Sign in to ATAX · ${safeApp}</title>
  <style>
    :root { color-scheme: dark; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0b1020; color: #e2e8f0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    .card { width: min(400px, calc(100vw - 32px)); background: #111827; border: 1px solid #1f2937; border-radius: 14px; padding: 28px; box-shadow: 0 20px 50px rgba(0,0,0,0.45); }
    h1 { margin: 0 0 6px; font-size: 18px; font-weight: 600; color: #f8fafc; }
    p { margin: 0 0 20px; font-size: 13px; color: #94a3b8; line-height: 1.5; }
    code { color: #93c5fd; background: #1e293b; padding: 2px 6px; border-radius: 6px; font-size: 12px; }
    label { display: block; font-size: 12px; font-weight: 500; color: #cbd5e1; margin-bottom: 6px; }
    input { width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 8px; border: 1px solid #334155; background: #0f172a; color: #f8fafc; font-size: 14px; outline: none; }
    input:focus { border-color: #3b82f6; }
    button { margin-top: 14px; width: 100%; padding: 10px 14px; border-radius: 8px; border: 0; background: #2563eb; color: #fff; font-size: 14px; font-weight: 600; cursor: pointer; }
    button:disabled { opacity: 0.6; cursor: default; }
    .err { margin-top: 12px; font-size: 12px; color: #f87171; min-height: 16px; }
    .foot { margin-top: 16px; display: flex; justify-content: space-between; font-size: 12px; color: #64748b; }
    .foot a { color: #60a5fa; text-decoration: none; }
  </style>
</head>
<body>
  <main class="card">
    <h1>Unlock ATAX Gateway</h1>
    <p>Sign in with your ATAX passkey to open <code>${safeApp}</code>.</p>
    <form id="unlockForm">
      <label for="passkey">ATAX Passkey</label>
      <input id="passkey" name="passkey" type="password" autocomplete="current-password" placeholder="Enter your ATAX passkey" required />
      <button id="submitBtn" type="submit">Unlock &amp; Open ${safeApp}</button>
      <div id="err" class="err" role="alert"></div>
    </form>
    <div class="foot">
      <span>ATAX Application Gateway</span>
      <a href="/">Open Dashboard</a>
    </div>
  </main>
  <script>
    const form = document.getElementById('unlockForm');
    const err = document.getElementById('err');
    const btn = document.getElementById('submitBtn');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      const passkey = document.getElementById('passkey').value;
      btn.disabled = true;
      try {
        const res = await fetch('/api/settings/auth/unlock', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ passkey }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error || ('Sign-in failed (HTTP ' + res.status + ')'));
        }
        window.location.reload();
      } catch (ex) {
        err.textContent = ex && ex.message ? ex.message : 'Unable to authenticate.';
        btn.disabled = false;
      }
    });
  </script>
</body>
</html>`;
}

function renderGatewayUnavailableHtml(appId) {
  const safeApp = escapeHtml(appId);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${safeApp} Unavailable · ATAX</title>
  <style>
    :root { color-scheme: dark; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0b1020; color: #e2e8f0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    .card { width: min(420px, calc(100vw - 32px)); background: #111827; border: 1px solid #1f2937; border-radius: 14px; padding: 28px; box-shadow: 0 20px 50px rgba(0,0,0,0.45); }
    h1 { margin: 0 0 8px; font-size: 18px; color: #f8fafc; }
    p { margin: 0 0 20px; font-size: 13px; color: #94a3b8; line-height: 1.5; }
    code { color: #93c5fd; background: #1e293b; padding: 2px 6px; border-radius: 6px; font-size: 12px; }
    .actions { display: flex; gap: 10px; }
    a, button { padding: 9px 14px; border-radius: 8px; font-size: 13px; font-weight: 600; text-decoration: none; cursor: pointer; border: 0; }
    button { background: #2563eb; color: #fff; }
    a { background: #1e293b; color: #cbd5e1; }
  </style>
</head>
<body>
  <main class="card">
    <h1>${safeApp} is offline</h1>
    <p>No healthy ATAX Remote endpoint is currently online for <code>${safeApp}</code>. Start ATAX Remote on your host machine and try again.</p>
    <div class="actions">
      <button onclick="window.location.reload()">Retry</button>
      <a href="/">Open Dashboard</a>
    </div>
  </main>
</body>
</html>`;
}

async function authorizeGatewayCaller(req, env, fetcher, authenticate, jwksCache) {
  const owner = await authorizeOwnerForEnrollment(req, env, fetcher, authenticate, jwksCache);
  if (owner.authorized) return { authorized: true, actor: owner.actor, isOwner: true };

  const header = req.headers.get('authorization') || '';
  const bearer = /^Bearer [\x21-\x7E]{8,8192}$/.test(header) ? header.slice(7) : '';
  if (bearer && typeof authenticate === 'function' && (env?.MCP_SHARED_TOKEN_SHA256 || env?.MCP_AUTH_JWKS_URL)) {
    const principal = await authenticate(req, env, fetcher, jwksCache).catch(() => null);
    if (principal && (!principal.scopes || principal.scopes.has('atax:read') || principal.scopes.has('atax:write') || principal.scopes.has('*'))) {
      return { authorized: true, actor: principal.id, isOwner: false };
    }
  }

  return { authorized: false, actor: null, isOwner: false };
}

async function readJson(req, maxBytes = MAX_BODY_BYTES) {
  const text = await req.text();
  if (encoder.encode(text).length > maxBytes) {
    throw Object.assign(new Error('Request body too large'), { status: 413 });
  }
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('JSON object required');
    }
    return parsed;
  } catch {
    throw Object.assign(new Error('Invalid JSON payload'), { status: 400 });
  }
}

const GITHUB_HTTPS_REPO_RE = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i;
const GH_VAULT_PREFIXES = ['GH_KEY_', 'GH_TOKEN_'];
const GH_ALIAS_RE = /^[A-Z][A-Z0-9_]{0,47}$/;

function listVaultGithubCandidates(env) {
  const seen = new Set();
  const list = [];
  for (const prefix of GH_VAULT_PREFIXES) {
    for (const key of Object.keys(env || {})) {
      if (!key.startsWith(prefix)) continue;
      const alias = key.slice(prefix.length);
      const token = typeof env[key] === 'string' ? env[key].trim() : '';
      if (!GH_ALIAS_RE.test(alias) || !token || seen.has(alias)) continue;
      seen.add(alias);
      list.push({ alias, token });
    }
  }
  return list.sort((a, b) => a.alias.localeCompare(b.alias));
}

async function resolveVaultGithubAuthForRepo(env, repoUrl, fetcher) {
  const match = String(repoUrl || '').trim().match(GITHUB_HTTPS_REPO_RE);
  if (!match) return { authenticated: false };
  const owner = match[1];
  const repo = match[2];
  if (owner === '.' || owner === '..' || repo === '.' || repo === '..') {
    return { authenticated: false };
  }
  const candidates = listVaultGithubCandidates(env);
  if (candidates.length === 0) return { authenticated: false };
  const ownerUpper = owner.toUpperCase().replace(/[^A-Z0-9_]/g, '');
  const ordered = [
    ...candidates.filter((c) => c.alias === ownerUpper),
    ...candidates.filter((c) => c.alias !== ownerUpper),
  ];
  for (const candidate of ordered) {
    try {
      const res = await fetcher(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, {
        method: 'GET',
        headers: {
          authorization: `Bearer ${candidate.token}`,
          accept: 'application/vnd.github+json',
          'user-agent': 'ATAX-Remote-Git-Auth',
        },
      });
      if (res && res.ok) {
        const b64 = typeof btoa === 'function'
          ? btoa(`x-access-token:${candidate.token}`)
          : Buffer.from(`x-access-token:${candidate.token}`, 'utf8').toString('base64');
        return {
          authenticated: true,
          host: 'https://github.com/',
          extraHeader: `AUTHORIZATION: basic ${b64}`,
          accountAlias: candidate.alias,
          repo: `${owner}/${repo}`,
        };
      }
    } catch {
      // Try next configured Vault GitHub account
    }
  }
  return { authenticated: false };
}

const REMOTE_DOWNLOADS_CACHE_TTL_MS = 5 * 60 * 1000;
const remoteDownloadsCache = new Map();

export async function handleLocalWorkerRequest(req, env, fetcher, authenticate, jwksCache) {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { ...safeHeaders, allow: 'POST, GET, PUT, PATCH, DELETE, OPTIONS' } });
  }

  const url = new URL(req.url);
  // Canonical ATAX Remote route namespace; preserve /api/local-workers/* for installed legacy runners.
  if (url.pathname === '/api/remote' || url.pathname.startsWith('/api/remote/')) {
    url.pathname = url.pathname.replace(/^\/api\/remote(?=\/|$)/, '/api/local-workers');
  }
  const store = createLocalWorkerStore(env, fetcher);
  const controlStore = createRemoteControlStore(env, fetcher);
  const selfOrigin = url.origin.startsWith('https://') ? url.origin.replace(/\/+$/, '') : '';

  try {
    // Public ATAX Remote client download catalog (desktop/CLI on dinilsdesktopapps/apps; mobile APKs/IPAs on dinilsmobileapps/apps)
    if (req.method === 'GET' && url.pathname === '/api/local-workers/downloads') {
      const hasCustomReleasesRepo = Boolean(String(env?.ATAX_REMOTE_RELEASES_REPO || '').trim());
      const repo = String(env?.ATAX_REMOTE_RELEASES_REPO || 'dinilsdesktopapps/apps').trim();
      const desktopRepo = String(env?.ATAX_DESKTOP_APPS_REPO || repo).trim();
      const mobileRepo = String(env?.ATAX_MOBILE_APPS_REPO || 'dinilsmobileapps/apps').trim();
      const desktopPortalUrl = `https://github.com/${desktopRepo}`;
      const baseDownloadUrl = `https://github.com/${repo}/releases/latest/download`;
      const releasesUrl = `https://github.com/${repo}/releases`;
      const cliFallbackDownloadUrl = hasCustomReleasesRepo
        ? `${baseDownloadUrl}/install-atax-remote.sh`
        : 'https://github.com/dinilsdesktopapps/apps/releases/latest/download/install-atax-remote.sh';
      const mobilePortalUrl = `https://github.com/${mobileRepo}`;
      const mobileReleasesUrl = `https://github.com/${mobileRepo}/releases`;
      const macosManifestUrl = `https://raw.githubusercontent.com/${desktopRepo}/main/macos-latest.json`;
      const linuxManifestUrl = `https://raw.githubusercontent.com/${desktopRepo}/main/linux-latest.json`;
      const androidManifestUrl = `https://raw.githubusercontent.com/${mobileRepo}/main/android-latest.json`;
      const iosManifestUrl = `https://raw.githubusercontent.com/${mobileRepo}/main/ios-latest.json`;
      const now = Date.now();
      const cached = remoteDownloadsCache.get(repo);

      let latestVersion = 'latest';
      let publishedAt = null;
      let releaseChecked = false;
      let releaseAssets = new Map();

      const ghCandidates = listVaultGithubCandidates(env);
      const ghToken = String(env?.GITHUB_TOKEN || ghCandidates[0]?.token || '').trim();
      const ghHeaders = {
        accept: 'application/vnd.github+json',
        'user-agent': 'ATAX-MCP-Server',
      };
      if (ghToken) {
        ghHeaders.authorization = `Bearer ${ghToken}`;
      }
      const makeFetchOpts = (headers) => {
        const opts = { headers };
        if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
          opts.signal = AbortSignal.timeout(4000);
        }
        return opts;
      };
      const rawHeaders = { accept: 'application/json', 'user-agent': 'ATAX-MCP-Server' };
      const fetchJsonSafe = async (targetUrl, headers) => {
        try {
          const resp = await fetcher(targetUrl, makeFetchOpts(headers));
          if (resp && resp.ok) return await resp.json();
        } catch {
          // Ignore transient upstream failures so cached/conservative fallbacks remain available
        }
        return null;
      };
      const pickHttpUrl = (...candidates) => {
        for (const value of candidates) {
          if (typeof value === 'string') {
            const trimmed = value.trim();
            if (/^https?:\/\//i.test(trimmed)) return trimmed;
          }
        }
        return null;
      };
      const filenameFromUrl = (targetUrl, fallback) => {
        if (!targetUrl) return fallback;
        const last = String(targetUrl).split('?')[0].split('/').filter(Boolean).pop();
        return last && last.length <= 120 ? last : fallback;
      };

      const effectiveDownloadsCacheTtlMs = Math.min(REMOTE_DOWNLOADS_CACHE_TTL_MS, 60_000);
      const parseIsoMs = (value) => {
        if (!value || typeof value !== 'string') return 0;
        const ms = Date.parse(value);
        return Number.isFinite(ms) ? ms : 0;
      };
      const cleanTagVersion = (tag) => {
        if (!tag || typeof tag !== 'string') return null;
        return tag.trim().replace(/^(?:macos|linux|android|ios)-v/i, '').replace(/^v/i, '') || tag.trim();
      };
      let platformReleases = { macos: null, linux: null };

      if (cached && now - cached.fetchedAt < effectiveDownloadsCacheTtlMs) {
        latestVersion = cached.latestVersion;
        publishedAt = cached.publishedAt;
        releaseChecked = cached.releaseChecked;
        releaseAssets = new Map(cached.releaseAssets);
        platformReleases = cached.platformReleases || { macos: null, linux: null };
      } else {
        try {
          let resp = await fetcher(`https://api.github.com/repos/${repo}/releases?per_page=20`, makeFetchOpts(ghHeaders));
          let rawList = resp && resp.ok ? await resp.json() : null;
          if (!Array.isArray(rawList)) {
            const latestResp = await fetcher(`https://api.github.com/repos/${repo}/releases/latest`, makeFetchOpts(ghHeaders));
            if (latestResp && latestResp.ok) {
              const latestObj = await latestResp.json();
              if (latestObj && typeof latestObj === 'object') {
                resp = latestResp;
                rawList = [latestObj];
              }
            }
          }
          if (Array.isArray(rawList)) {
            const list = rawList.filter((r) => r && !r.draft && !r.prerelease);
            releaseChecked = true;
            if (list.length > 0) {
              if (list[0]?.tag_name) latestVersion = String(list[0].tag_name);
              if (list[0]?.published_at) publishedAt = String(list[0].published_at);
            }
            for (const rel of list) {
              const tag = rel?.tag_name ? String(rel.tag_name) : null;
              const relPublishedAt = rel?.published_at ? String(rel.published_at) : null;
              const assets = Array.isArray(rel?.assets) ? rel.assets : [];
              for (const asset of assets) {
                if (asset?.name && asset?.browser_download_url) {
                  const name = String(asset.name);
                  const entry = {
                    name,
                    url: String(asset.browser_download_url),
                    size: typeof asset.size === 'number' ? asset.size : null,
                    tag,
                    publishedAt: relPublishedAt,
                  };
                  if (!releaseAssets.has(name)) {
                    releaseAssets.set(name, entry);
                  }
                  if (!platformReleases.macos && /^ATAX-Remote-macOS.*\.zip$/i.test(name)) {
                    platformReleases.macos = {
                      filename: name,
                      downloadUrl: entry.url,
                      sizeBytes: entry.size,
                      version: cleanTagVersion(tag),
                      releaseTag: tag,
                      publishedAt: relPublishedAt,
                    };
                  }
                  if (!platformReleases.linux && /^atax-remote-linux\.tar\.gz$/i.test(name)) {
                    const installAsset = assets.find((a) => String(a?.name || '') === 'install-atax-remote.sh' && a?.browser_download_url);
                    platformReleases.linux = {
                      filename: name,
                      downloadUrl: entry.url,
                      sizeBytes: entry.size,
                      installScriptUrl: installAsset ? String(installAsset.browser_download_url) : null,
                      version: cleanTagVersion(tag),
                      releaseTag: tag,
                      publishedAt: relPublishedAt,
                    };
                  }
                }
              }
            }
            remoteDownloadsCache.set(repo, {
              fetchedAt: now,
              latestVersion,
              publishedAt,
              releaseChecked,
              releaseAssets: Array.from(releaseAssets.entries()),
              platformReleases,
            });
          }
        } catch {
          // Keep conservative fallback below so unpublished binaries never 404
        }
      }

      const desktopCacheKey = `desktop:${desktopRepo}`;
      const cachedDesktop = remoteDownloadsCache.get(desktopCacheKey);
      let desktopState = null;
      if (cachedDesktop && now - cachedDesktop.fetchedAt < effectiveDownloadsCacheTtlMs) {
        desktopState = cachedDesktop.state;
      } else {
        const [macosManifest, linuxManifest] = await Promise.all([
          fetchJsonSafe(macosManifestUrl, rawHeaders),
          fetchJsonSafe(linuxManifestUrl, rawHeaders),
        ]);
        desktopState = {
          macosManifest: macosManifest && typeof macosManifest === 'object' ? macosManifest : null,
          linuxManifest: linuxManifest && typeof linuxManifest === 'object' ? linuxManifest : null,
        };
        remoteDownloadsCache.set(desktopCacheKey, { fetchedAt: now, state: desktopState });
      }

      // Fetch public mobile manifests + recent releases from dinilsmobileapps/apps
      const mobileCacheKey = `mobile:${mobileRepo}`;
      const cachedMobile = remoteDownloadsCache.get(mobileCacheKey);
      let mobileState = null;
      if (cachedMobile && now - cachedMobile.fetchedAt < effectiveDownloadsCacheTtlMs) {
        mobileState = cachedMobile.state;
      } else {
        const [androidManifest, iosManifest, mobileReleasesRaw0] = await Promise.all([
          fetchJsonSafe(androidManifestUrl, rawHeaders),
          fetchJsonSafe(iosManifestUrl, rawHeaders),
          fetchJsonSafe(`https://api.github.com/repos/${mobileRepo}/releases?per_page=20`, ghHeaders),
        ]);
        let mobileReleasesRaw = Array.isArray(mobileReleasesRaw0) ? mobileReleasesRaw0 : null;
        if (!mobileReleasesRaw) {
          const mobileLatest = await fetchJsonSafe(`https://api.github.com/repos/${mobileRepo}/releases/latest`, ghHeaders);
          if (mobileLatest && typeof mobileLatest === 'object') {
            mobileReleasesRaw = [mobileLatest];
          }
        }
        const mobileList = (Array.isArray(mobileReleasesRaw) ? mobileReleasesRaw : []).filter(
          (r) => r && !r.draft && !r.prerelease
        );
        const mobileReleaseAssets = [];
        let androidRelease = null;
        let iosRelease = null;
        for (const rel of mobileList) {
          const tag = rel?.tag_name ? String(rel.tag_name) : null;
          const relPublishedAt = rel?.published_at ? String(rel.published_at) : null;
          const assets = Array.isArray(rel?.assets) ? rel.assets : [];
          for (const a of assets) {
            if (!a?.name || !a?.browser_download_url) continue;
            const item = {
              name: String(a.name),
              url: String(a.browser_download_url),
              size: typeof a.size === 'number' ? a.size : null,
              tag,
              publishedAt: relPublishedAt,
            };
            mobileReleaseAssets.push(item);
            if (!androidRelease && /\.apk$/i.test(item.name)) {
              androidRelease = {
                filename: item.name,
                downloadUrl: item.url,
                sizeBytes: item.size,
                version: cleanTagVersion(tag),
                releaseTag: tag,
                publishedAt: relPublishedAt,
              };
            }
            if (!iosRelease && /\.ipa$/i.test(item.name)) {
              iosRelease = {
                filename: item.name,
                downloadUrl: item.url,
                sizeBytes: item.size,
                version: cleanTagVersion(tag),
                releaseTag: tag,
                publishedAt: relPublishedAt,
              };
            }
          }
        }
        mobileState = {
          androidManifest: androidManifest && typeof androidManifest === 'object' ? androidManifest : null,
          iosManifest: iosManifest && typeof iosManifest === 'object' ? iosManifest : null,
          releaseTag: mobileList[0]?.tag_name ? String(mobileList[0].tag_name) : null,
          releaseAssets: mobileReleaseAssets,
          androidRelease,
          iosRelease,
        };
        remoteDownloadsCache.set(mobileCacheKey, { fetchedAt: now, state: mobileState });
      }

      const resolveAsset = (filename, { allowUncheckedFallback = false, fallbackUrl = null } = {}) => {
        const hit = releaseAssets.get(filename);
        if (hit) {
          return {
            filename,
            downloadUrl: hit.url,
            sizeBytes: hit.size ?? null,
            available: true,
          };
        }
        if (!releaseChecked && allowUncheckedFallback) {
          return {
            filename,
            downloadUrl: fallbackUrl || `${baseDownloadUrl}/${filename}`,
            sizeBytes: null,
            available: true,
          };
        }
        return {
          filename,
          downloadUrl: null,
          sizeBytes: null,
          available: false,
        };
      };

      const macosManifest = desktopState?.macosManifest || null;
      const linuxManifest = desktopState?.linuxManifest || null;
      const macosManifestUrlValue = pickHttpUrl(macosManifest?.downloadUrl);
      const linuxManifestUrlValue = pickHttpUrl(linuxManifest?.downloadUrl);
      const linuxInstallScriptUrlValue = pickHttpUrl(linuxManifest?.installScriptUrl);
      const linuxInstallCommandValue =
        typeof linuxManifest?.installCommand === 'string' && linuxManifest.installCommand.trim()
          ? linuxManifest.installCommand.trim()
          : null;

      const linuxRel = platformReleases?.linux || null;
      const preferLinuxRel = Boolean(
        linuxRel?.downloadUrl &&
          (!linuxManifestUrlValue || parseIsoMs(linuxRel.publishedAt) > parseIsoMs(linuxManifest?.publishedAt))
      );
      const cliAsset = preferLinuxRel
        ? {
            filename: linuxRel.filename,
            downloadUrl: linuxRel.downloadUrl,
            sizeBytes: linuxRel.sizeBytes ?? null,
            available: true,
          }
        : linuxManifestUrlValue
          ? {
              filename: filenameFromUrl(linuxManifestUrlValue, 'atax-remote-linux.tar.gz'),
              downloadUrl: linuxManifestUrlValue,
              sizeBytes: linuxRel?.downloadUrl === linuxManifestUrlValue ? (linuxRel.sizeBytes ?? null) : null,
              available: true,
            }
          : resolveAsset('atax-remote-linux.tar.gz').available
            ? resolveAsset('atax-remote-linux.tar.gz')
            : resolveAsset('install-atax-remote.sh', {
                allowUncheckedFallback: true,
                fallbackUrl: cliFallbackDownloadUrl,
              });

      const macosRel = platformReleases?.macos || null;
      const preferMacosRel = Boolean(
        macosRel?.downloadUrl &&
          (!macosManifestUrlValue || parseIsoMs(macosRel.publishedAt) > parseIsoMs(macosManifest?.publishedAt))
      );
      const macosReleaseHit = resolveAsset('ATAX-Remote-macOS.zip').available
        ? resolveAsset('ATAX-Remote-macOS.zip')
        : resolveAsset('ATAX-Remote-macOS-universal.zip');
      const macosAsset = preferMacosRel
        ? {
            filename: macosRel.filename,
            downloadUrl: macosRel.downloadUrl,
            sizeBytes: macosRel.sizeBytes ?? null,
            available: true,
          }
        : macosManifestUrlValue
          ? {
              filename: filenameFromUrl(macosManifestUrlValue, 'ATAX-Remote-macOS-universal.zip'),
              downloadUrl: macosManifestUrlValue,
              sizeBytes: macosRel?.downloadUrl === macosManifestUrlValue ? (macosRel.sizeBytes ?? null) : null,
              available: true,
            }
          : macosReleaseHit.available
            ? macosReleaseHit
            : { filename: 'ATAX-Remote-macOS.zip', downloadUrl: null, sizeBytes: null, available: false };
      const macosVersion = preferMacosRel
        ? (macosRel?.version || (macosManifest?.version ? String(macosManifest.version) : null))
        : (macosManifest?.version ? String(macosManifest.version) : (macosRel?.version || null));
      const macosSha256 = !preferMacosRel && typeof macosManifest?.sha256 === 'string' && macosManifest.sha256.trim()
        ? macosManifest.sha256.trim()
        : null;
      const linuxVersion = preferLinuxRel
        ? (linuxRel?.version || (linuxManifest?.version ? String(linuxManifest.version) : null))
        : (linuxManifest?.version ? String(linuxManifest.version) : (linuxRel?.version || null));
      const linuxSha256 = !preferLinuxRel && typeof linuxManifest?.sha256 === 'string' && linuxManifest.sha256.trim()
        ? linuxManifest.sha256.trim()
        : null;

      const installScriptAsset = resolveAsset('install-atax-remote.sh', {
        allowUncheckedFallback: true,
        fallbackUrl: cliFallbackDownloadUrl,
      });
      const legacyAndroidAsset = resolveAsset('ATAX-Remote-Android.apk');
      const cliUrl =
        (preferLinuxRel ? linuxRel?.installScriptUrl : null) ||
        linuxInstallScriptUrlValue ||
        linuxRel?.installScriptUrl ||
        installScriptAsset.downloadUrl ||
        cliFallbackDownloadUrl;
      const cliCommand =
        (preferLinuxRel && linuxRel?.installScriptUrl ? `curl -fsSL ${linuxRel.installScriptUrl} | bash` : null) ||
        linuxInstallCommandValue ||
        `curl -fsSL ${cliUrl} | bash`;

      const androidManifest = mobileState?.androidManifest || null;
      const iosManifest = mobileState?.iosManifest || null;
      const mobileAssets = Array.isArray(mobileState?.releaseAssets) ? mobileState.releaseAssets : [];
      const mobileApkAsset = mobileAssets.find((a) => /\.apk$/i.test(a.name)) || null;
      const mobileIpaAsset = mobileAssets.find((a) => /\.ipa$/i.test(a.name)) || null;
      const androidRel = mobileState?.androidRelease || null;
      const iosRel = mobileState?.iosRelease || null;

      const manifestAndroidUrl = pickHttpUrl(androidManifest?.downloadUrl, androidManifest?.apkUrl);
      const preferAndroidRel = Boolean(
        androidRel?.downloadUrl &&
          (!manifestAndroidUrl || parseIsoMs(androidRel.publishedAt) > parseIsoMs(androidManifest?.publishedAt))
      );
      const androidDownloadUrl = preferAndroidRel
        ? androidRel.downloadUrl
        : (manifestAndroidUrl || androidRel?.downloadUrl || mobileApkAsset?.url || legacyAndroidAsset.downloadUrl || null);
      const androidAvailable = Boolean(androidDownloadUrl);
      const androidFilename = androidDownloadUrl && /\.apk(?:$|\?)/i.test(androidDownloadUrl)
        ? filenameFromUrl(androidDownloadUrl, 'atax-remote-android.apk')
        : (androidRel?.filename || mobileApkAsset?.name || 'atax-remote-android.apk');
      const androidVersion = preferAndroidRel
        ? (androidRel?.version || (androidManifest?.versionName ? String(androidManifest.versionName) : null))
        : androidManifest?.versionName
          ? String(androidManifest.versionName)
          : androidManifest?.version
            ? String(androidManifest.version)
            : (androidRel?.version || mobileState?.releaseTag || null);
      const androidSha256 = !preferAndroidRel && typeof androidManifest?.sha256 === 'string' && androidManifest.sha256.trim() ? androidManifest.sha256.trim() : null;
      const androidReleaseNotes = typeof androidManifest?.releaseNotes === 'string' && androidManifest.releaseNotes.trim() ? androidManifest.releaseNotes.trim() : null;

      const manifestIosUrl = pickHttpUrl(iosManifest?.downloadUrl, iosManifest?.testFlightUrl, iosManifest?.ipaUrl);
      const preferIosRel = Boolean(
        iosRel?.downloadUrl &&
          (!manifestIosUrl || parseIsoMs(iosRel.publishedAt) > parseIsoMs(iosManifest?.publishedAt))
      );
      const iosDownloadUrl = preferIosRel
        ? iosRel.downloadUrl
        : (manifestIosUrl || iosRel?.downloadUrl || mobileIpaAsset?.url || null);
      const iosAvailable = Boolean(iosDownloadUrl);
      const iosFilename = iosDownloadUrl && /\.ipa(?:$|\?)/i.test(iosDownloadUrl)
        ? filenameFromUrl(iosDownloadUrl, 'atax-remote-ios.ipa')
        : (iosRel?.filename || mobileIpaAsset?.name || 'atax-remote-ios.ipa');
      const iosVersion = preferIosRel
        ? (iosRel?.version || (iosManifest?.version ? String(iosManifest.version) : null))
        : (iosManifest?.version ? String(iosManifest.version) : (iosRel?.version || mobileState?.releaseTag || null));
      const iosSha256 = typeof iosManifest?.sha256 === 'string' && iosManifest.sha256.trim() ? iosManifest.sha256.trim() : null;
      const iosReleaseNotes =
        typeof (iosManifest?.releaseNotes ?? iosManifest?.notes) === 'string' && String(iosManifest.releaseNotes ?? iosManifest.notes).trim()
          ? String(iosManifest.releaseNotes ?? iosManifest.notes).trim()
          : null;

      return json({
        ok: true,
        repository: repo,
        releasesUrl,
        desktopRepository: desktopRepo,
        desktopPortalUrl,
        mobileRepository: mobileRepo,
        mobilePortalUrl,
        mobileReleasesUrl,
        latestVersion,
        publishedAt,
        releaseChecked,
        serverUrl: selfOrigin || url.origin,
        downloads: [
          {
            id: 'macos',
            platform: 'macOS',
            title: 'macOS Desktop App',
            badge: macosVersion ? `Universal (Intel + Apple Silicon) · v${macosVersion}` : 'Universal (Intel + Apple Silicon)',
            subtitle: macosAsset.available
              ? 'Native menu bar app · Auto-starts daemon · Shows active hosted apps'
              : 'Install via the macOS shell script while the prebuilt .app bundle is pending release',
            ...macosAsset,
            repository: desktopRepo,
            portalUrl: desktopPortalUrl,
            releasesUrl,
            manifestUrl: macosManifestUrl,
            ...(macosVersion ? { version: macosVersion } : {}),
            ...(macosSha256 ? { sha256: macosSha256 } : {}),
            ...(!macosAsset.available
              ? {
                  fallbackDownloadUrl: cliUrl,
                  fallbackFilename: 'install-atax-remote.sh',
                  cliCommand,
                  unavailableReason: `Prebuilt macOS .app zip is not published in ${latestVersion} yet — use the macOS installer script below.`,
                }
              : {}),
            steps: macosAsset.available
              ? [
                  'Unzip and drag ATAX Remote.app into /Applications.',
                  'Open ATAX Remote.app — it starts the daemon automatically and appears in your top menu bar.',
                  'Add to System Settings → Login Items (or toggle "Start ATAX Remote at Login" from the menu bar icon).',
                ]
              : [
                  'Run the one-line installer command in Terminal (or download install-atax-remote.sh).',
                  'The installer sets up the ATAX Remote daemon via launchd and pairs this Mac with your ATAX server.',
                ],
          },
          {
            id: 'android',
            platform: 'Android',
            title: 'Android App (APK)',
            badge: androidVersion ? `Android 8.0+ · v${androidVersion}` : 'Android 8.0+',
            subtitle: androidAvailable
              ? `Native Android ATAX Remote client · Published in ${mobileRepo}`
              : `Public mobile release channel hosted in ${mobileRepo}`,
            filename: androidFilename,
            downloadUrl: androidDownloadUrl,
            sizeBytes: mobileApkAsset?.size ?? legacyAndroidAsset.sizeBytes ?? null,
            available: androidAvailable,
            repository: mobileRepo,
            portalUrl: mobilePortalUrl,
            releasesUrl: mobileReleasesUrl,
            manifestUrl: androidManifestUrl,
            ...(androidVersion ? { version: androidVersion } : {}),
            ...(androidSha256 ? { sha256: androidSha256 } : {}),
            ...(!androidAvailable
              ? {
                  unavailableReason:
                    androidReleaseNotes || `Signed Android APK is pending release in ${mobileRepo}.`,
                }
              : {}),
            steps: [
              `Download the signed APK directly (or from ${mobileRepo} Releases).`,
              'Open the APK on your Android device to install (enable Install unknown apps if prompted).',
              'Launch ATAX Remote and pair with your ATAX server.',
            ],
          },
          {
            id: 'ios',
            platform: 'iOS',
            title: 'iOS App (IPA / TestFlight)',
            badge: iosVersion ? `iOS · v${iosVersion}` : 'iOS',
            subtitle: iosAvailable
              ? `Native iOS ATAX Remote client · Published in ${mobileRepo}`
              : `Public mobile release channel hosted in ${mobileRepo}`,
            filename: iosFilename,
            downloadUrl: iosDownloadUrl,
            sizeBytes: mobileIpaAsset?.size ?? null,
            available: iosAvailable,
            repository: mobileRepo,
            portalUrl: mobilePortalUrl,
            releasesUrl: mobileReleasesUrl,
            manifestUrl: iosManifestUrl,
            ...(iosVersion ? { version: iosVersion } : {}),
            ...(iosSha256 ? { sha256: iosSha256 } : {}),
            ...(!iosAvailable
              ? {
                  unavailableReason:
                    iosReleaseNotes || `iOS build / TestFlight link is pending release in ${mobileRepo}.`,
                }
              : {}),
            steps: [
              `Install via TestFlight or download the .ipa from ${mobileRepo} Releases when published.`,
              'Launch ATAX Remote and pair with your ATAX server.',
            ],
          },
          {
            id: 'linux',
            platform: 'Linux / CLI',
            title: 'Linux & Headless CLI Installer',
            badge: linuxVersion ? `Bash / systemd / launchd · v${linuxVersion}` : 'Bash / systemd / launchd',
            subtitle: 'One-command installer for Linux servers, Raspberry Pi, or headless macOS',
            ...cliAsset,
            repository: desktopRepo,
            portalUrl: desktopPortalUrl,
            releasesUrl,
            manifestUrl: linuxManifestUrl,
            ...(linuxVersion ? { version: linuxVersion } : {}),
            ...(linuxSha256 ? { sha256: linuxSha256 } : {}),
            cliCommand,
            steps: [
              'Run the one-line installer in your terminal or download the script.',
              'Approve the pairing link in your browser when prompted.',
            ],
          },
        ],
      });
    }

    // Public initiation of ATAX Remote pairing (returns no owner credentials; only pairSecret to caller)
    if (req.method === 'POST' && url.pathname === '/api/local-workers/enroll/start') {
      const body = await readJson(req);
      const created = await store.createEnrollment(body);
      const discovered = await store.listFleetUrls().catch(() => []);
      const fleetUrls = Array.from(new Set([...(selfOrigin ? [selfOrigin] : []), ...discovered]));
      const verificationOrigin = selfOrigin || fleetUrls[0] || url.origin;
      const verificationUrl = `${verificationOrigin}/worker/pair?code=${encodeURIComponent(created.userCode)}`;
      return json({
        ok: true,
        ...created,
        verificationUrl,
        fleetUrls,
      });
    }

    // Public non-secret summary lookup for /worker/pair browser confirmation UI
    if (req.method === 'GET' && url.pathname === '/api/local-workers/enroll/info') {
      const code = String(url.searchParams.get('code') || '').trim();
      if (!code) return json({ error: 'code query parameter is required' }, 400);
      const enrollment = await store.getEnrollmentByCode(code);
      if (!enrollment) return json({ error: 'Pairing code not found' }, 404);
      return json({
        ok: true,
        enrollment,
        ownerAuthConfigured: Boolean(env?.MCP_ATAX_OWNER_JWT_SUBJECT),
      });
    }

    // Zero-polling Supabase Realtime SSE stream authenticated by the device's pairSecret
    if (req.method === 'GET' && url.pathname === '/api/local-workers/enroll/events') {
      const sessionId = String(url.searchParams.get('sessionId') || '').trim();
      const pairSecret = String(
        req.headers.get('x-atax-pair-secret') || url.searchParams.get('pairSecret') || ''
      ).trim();
      if (!sessionId || !pairSecret) {
        return json({ error: 'sessionId and x-atax-pair-secret are required' }, 400);
      }
      const checked = await store.getEnrollmentWithSecretCheck(sessionId, pairSecret);
      if (!checked) {
        return json({ error: 'Unauthorized or unknown enrollment session' }, 401);
      }

      const discovered = await store.listFleetUrls().catch(() => []);
      const fleetUrls = Array.from(new Set([...(selfOrigin ? [selfOrigin] : []), ...discovered]));
      const useRealtime = typeof env?.__ledgerDb?.openRealtimeChannel === 'function' && !env?.__localWorkerMemoryStore;

      let closed = false;
      let keepaliveId = null;
      let expiryId = null;
      let realtimeSub = null;
      let memoryUnsub = null;

      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (keepaliveId !== null) {
          clearInterval(keepaliveId);
          keepaliveId = null;
        }
        if (expiryId !== null) {
          clearTimeout(expiryId);
          expiryId = null;
        }
        if (realtimeSub) {
          try { realtimeSub.close(); } catch {}
          realtimeSub = null;
        }
        if (memoryUnsub) {
          try { memoryUnsub(); } catch {}
          memoryUnsub = null;
        }
      };

      const stream = new ReadableStream({
        async start(controller) {
          const safeSend = (chunk) => {
            if (closed) return;
            try {
              controller.enqueue(chunk);
            } catch {
              cleanup();
            }
          };

          const finishWithEvent = (event, payload) => {
            safeSend(encodeSse(event, payload));
            cleanup();
            try { controller.close(); } catch {}
          };

          const preClaimed = await store.claimEnrollmentToken(sessionId, pairSecret).catch(() => null);
          if (preClaimed?.token) {
            finishWithEvent('approved', {
              ok: true,
              ...preClaimed,
              fleetUrls,
            });
            return;
          }
          if (checked.publicInfo.status === 'denied' || checked.publicInfo.status === 'expired' || checked.publicInfo.status === 'claimed') {
            finishWithEvent(checked.publicInfo.status, checked.publicInfo);
            return;
          }

          req.signal?.addEventListener('abort', () => {
            cleanup();
            try { controller.close(); } catch {}
          }, { once: true });

          keepaliveId = setInterval(() => {
            safeSend(encoder.encode(': keepalive\n\n'));
          }, 25_000);
          keepaliveId.unref?.();

          const expiresMs = checked.publicInfo.expiresAt ? Math.max(1000, Date.parse(checked.publicInfo.expiresAt) - Date.now()) : 600_000;
          expiryId = setTimeout(() => {
            finishWithEvent('expired', { sessionId, status: 'expired' });
          }, Math.min(expiresMs, 600_000));
          expiryId.unref?.();

          const handleEnrollmentChange = async (change) => {
            if (closed || change?.table !== 'atax_worker_enrollments') return;
            const rec = change?.record;
            if (!rec || rec.session_id !== sessionId) return;
            if (rec.status === 'approved') {
              const claimed = await store.claimEnrollmentToken(sessionId, pairSecret).catch(() => null);
              if (claimed?.token) {
                finishWithEvent('approved', {
                  ok: true,
                  ...claimed,
                  fleetUrls,
                });
              }
            } else if (rec.status === 'denied') {
              finishWithEvent('denied', { sessionId, status: 'denied', workerId: rec.worker_id });
            }
          };

          if (useRealtime) {
            try {
              realtimeSub = await env.__ledgerDb.openRealtimeChannel({
                tables: ['atax_worker_enrollments'],
                onOpen: () => {
                  safeSend(encodeSse('pending', {
                    mode: 'supabase_realtime',
                    ...checked.publicInfo,
                    fleetUrls,
                  }));
                },
                onChange: (change) => {
                  handleEnrollmentChange(change).catch(() => {});
                },
                onClose: () => {
                  cleanup();
                  try { controller.close(); } catch {}
                },
                onError: () => {
                  safeSend(encodeSse('stream_error', { message: 'Supabase Realtime disconnected' }));
                  cleanup();
                  try { controller.close(); } catch {}
                },
              });
            } catch (err) {
              safeSend(encodeSse('stream_error', {
                message: err instanceof Error ? err.message : 'Unable to connect to Supabase Realtime',
              }));
              cleanup();
              try { controller.close(); } catch {}
            }
          } else {
            memoryUnsub = store.subscribe((change) => {
              handleEnrollmentChange(change).catch(() => {});
            });
            safeSend(encodeSse('pending', {
              mode: 'memory_events',
              ...checked.publicInfo,
              fleetUrls,
            }));
          }
        },
        cancel() {
          cleanup();
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-content-type-options': 'nosniff',
        },
      });
    }

    // Owner-only device pairing queue, approval / denial & per-device token management
    if (req.method === 'GET' && url.pathname === '/api/local-workers/enroll/pending') {
      const owner = await authorizeOwnerForEnrollment(req, env, fetcher, authenticate, jwksCache);
      if (!owner.authorized) {
        return json({ error: 'Owner Google sign-in or Dashboard passkey required' }, 401);
      }
      const enrollments = await store.listPendingEnrollments();
      return json({ ok: true, count: enrollments.length, enrollments });
    }

    if (req.method === 'POST' && url.pathname === '/api/local-workers/enroll/approve') {
      const owner = await authorizeOwnerForEnrollment(req, env, fetcher, authenticate, jwksCache);
      if (!owner.authorized) {
        return json({ error: 'Owner Google sign-in or Dashboard passkey required' }, 401);
      }
      const body = await readJson(req);
      const res = await store.approveEnrollment({
        sessionId: body.sessionId,
        userCode: body.userCode,
        approvedBy: owner.actor,
      });
      return json(res);
    }

    if (req.method === 'POST' && url.pathname === '/api/local-workers/enroll/deny') {
      const owner = await authorizeOwnerForEnrollment(req, env, fetcher, authenticate, jwksCache);
      if (!owner.authorized) {
        return json({ error: 'Owner Google sign-in or Dashboard passkey required' }, 401);
      }
      const body = await readJson(req);
      const res = await store.denyEnrollment({
        sessionId: body.sessionId,
        userCode: body.userCode,
        deniedBy: owner.actor,
      });
      return json(res);
    }

    if (req.method === 'GET' && url.pathname === '/api/local-workers/tokens') {
      const owner = await authorizeOwnerForEnrollment(req, env, fetcher, authenticate, jwksCache);
      if (!owner.authorized) return json({ error: 'Owner authorization required' }, 401);
      const [tokens, workers] = await Promise.all([
        store.listWorkerTokens(),
        store.listWorkers().catch(() => []),
      ]);
      const workerById = new Map();
      for (const w of Array.isArray(workers) ? workers : []) {
        if (w?.worker_id) workerById.set(w.worker_id, w);
      }
      const seenWorkers = new Set();
      const pairedDevices = [];
      for (const tok of Array.isArray(tokens) ? tokens : []) {
        if (tok.revokedAt) continue;
        const w = workerById.get(tok.workerId);
        if (tok.workerId) seenWorkers.add(tok.workerId);
        pairedDevices.push({
          ...tok,
          authType: 'token',
          online: Boolean(w?.online),
          status: w?.status || (w?.online ? 'idle' : 'offline'),
          lastHeartbeatAt: w?.last_heartbeat_at || null,
          hostname: w?.hostname || tok.deviceName || null,
          arch: w?.arch || null,
        });
      }
      for (const w of Array.isArray(workers) ? workers : []) {
        if (!w?.worker_id || seenWorkers.has(w.worker_id)) continue;
        seenWorkers.add(w.worker_id);
        pairedDevices.push({
          tokenId: null,
          workerId: w.worker_id,
          platform: w.platform || null,
          deviceName: w.hostname || w.worker_id,
          approvedBy: 'legacy key',
          createdAt: w.created_at || w.last_heartbeat_at || null,
          lastUsedAt: w.last_heartbeat_at || null,
          revokedAt: null,
          authType: 'legacy_key',
          online: Boolean(w.online),
          status: w.status || (w.online ? 'idle' : 'offline'),
          lastHeartbeatAt: w.last_heartbeat_at || null,
          hostname: w.hostname || null,
          arch: w.arch || null,
        });
      }
      return json({ ok: true, tokens, workers, pairedDevices });
    }

    if (req.method === 'POST' && url.pathname === '/api/local-workers/tokens/revoke') {
      const owner = await authorizeOwnerForEnrollment(req, env, fetcher, authenticate, jwksCache);
      if (!owner.authorized) return json({ error: 'Owner authorization required' }, 401);
      const body = await readJson(req);
      const res = await store.revokeWorkerToken(body.tokenId);
      return json(res);
    }

    if (req.method === 'POST' && url.pathname === '/api/local-workers/workers/remove') {
      const owner = await authorizeOwnerForEnrollment(req, env, fetcher, authenticate, jwksCache);
      if (!owner.authorized) return json({ error: 'Owner authorization required' }, 401);
      const body = await readJson(req);
      const res = await store.removeWorker(body.workerId);
      return json(res);
    }

    // Authenticated Application Gateway: /api/remote/gateway/:appId[/subpath]
    // Load-balances across healthy verified instances on online Remotes over outbound SSE relay.
    // Application HTTP traffic NEVER passes through Supabase.
    const gatewayRespondMatch = url.pathname.match(/^\/api\/local-workers\/gateway\/respond\/([a-zA-Z0-9_-]+)$/);
    const gatewayMatch = !gatewayRespondMatch && url.pathname.match(/^\/api\/local-workers\/gateway\/([a-zA-Z0-9._-]+)(\/.*)?$/);
    if (gatewayMatch) {
      const appId = gatewayMatch[1];
      const subPath = (gatewayMatch[2] || '/') + (url.search || '');
      const caller = await authorizeGatewayCaller(req, env, fetcher, authenticate, jwksCache);
      const workers = await store.listWorkers();
      const onlineIds = new Set(workers.filter((w) => w.online).map((w) => w.worker_id));
      const selection = await controlStore.selectRoutableEndpoint(appId, onlineIds);
      if (!caller.authorized) {
        const publicAllowed =
          Boolean(selection.selected) &&
          selection.selected.exposure_mode !== 'owner_only' &&
          isPublicGatewaySubpathAllowed(subPath, selection.selected);
        if (!publicAllowed) {
          if (isBrowserHtmlRequest(req)) {
            return new Response(renderGatewaySignInHtml(appId), {
              status: 401,
              headers: {
                'content-type': 'text/html; charset=utf-8',
                'cache-control': 'no-store',
              },
            });
          }
          return json({ error: 'Authenticated ATAX caller required for application gateway' }, 401);
        }
      }
      if (!selection.selected) {
        if (isBrowserHtmlRequest(req)) {
          return new Response(renderGatewayUnavailableHtml(appId), {
            status: 503,
            headers: {
              'content-type': 'text/html; charset=utf-8',
              'cache-control': 'no-store',
            },
          });
        }
        return json({ error: `No healthy verified endpoints available for application "${appId}"`, appId, eligibleCount: 0 }, 503);
      }
      const endpoint = selection.selected;
      if (caller.authorized && endpoint.exposure_mode === 'owner_only' && !caller.isOwner) {
        return json({ error: 'Endpoint exposure policy requires owner authorization' }, 403);
      }

      const rawBytes = ['GET', 'HEAD'].includes(req.method) ? new Uint8Array(0) : new Uint8Array(await req.arrayBuffer());
      if (rawBytes.byteLength > MAX_GATEWAY_BODY_BYTES) {
        return json({ error: 'Gateway request body exceeds 1MB limit' }, 413);
      }
      const forwardHeaders = {};
      for (const [k, v] of req.headers.entries()) {
        const lower = k.toLowerCase();
        // Strip ATAX auth & hop-by-hop headers so caller tokens never leak into hosted apps
        if (['authorization', 'cookie', 'host', 'connection', 'content-length'].includes(lower)) continue;
        forwardHeaders[lower] = v;
      }

      const proxied = await controlStore.dispatchGatewayRequest(endpoint, {
        method: req.method,
        path: subPath,
        headers: forwardHeaders,
        bodyBase64: rawBytes.byteLength > 0 ? bytesToBase64(rawBytes) : null,
      });

      const respHeaders = new Headers();
      for (const [k, v] of Object.entries(proxied.headers || {})) {
        if (['transfer-encoding', 'connection', 'content-length'].includes(k.toLowerCase())) continue;
        respHeaders.set(k, String(v));
      }
      respHeaders.set('x-atax-routed-worker', endpoint.worker_id);
      respHeaders.set('x-atax-routed-instance', endpoint.instance_id);
      respHeaders.set('x-atax-routed-endpoint', endpoint.endpoint_id);
      respHeaders.set('x-atax-gateway-auth', caller.authorized ? 'authenticated' : 'public_scoped');
      return new Response(base64ToBytes(proxied.bodyBase64), {
        status: proxied.status,
        headers: respHeaders,
      });
    }

    // Peer ATAX deployment workflow-chunk/node execution endpoint (/api/remote/dispatches/execute)
    if (req.method === 'POST' && url.pathname === '/api/local-workers/dispatches/execute') {
      const rawBody = await req.text();
      if (encoder.encode(rawBody).byteLength > MAX_BODY_BYTES) {
        return json({ error: 'Payload too large' }, 413);
      }
      const peerSigOk = await verifyPeerDispatchSignature(req, rawBody, env).catch(() => false);
      const authResult = peerSigOk
        ? { ok: true, boundWorkerId: null, peerSigned: true }
        : await authorizeLocalWorker(req, env, fetcher, authenticate, jwksCache, store);
      if (!authResult.ok) {
        return json({ error: 'Unauthorized peer dispatch execution request' }, 401);
      }
      let envelope;
      try {
        envelope = rawBody ? JSON.parse(rawBody) : null;
      } catch {
        return json({ error: 'Invalid JSON body' }, 400);
      }
      if (!envelope || typeof envelope !== 'object') {
        return json({ error: 'Execution envelope object is required' }, 400);
      }

      const selfDeploymentId = String(env?.ATAX_DEPLOYMENT_ID || env?.__workerDeploymentId || '').trim();
      const originDeploymentId = String(
        envelope?.originDeploymentId ||
          envelope?.policy?.originDeploymentId ||
          envelope?.gravity?.originDeploymentId ||
          req.headers.get('x-atax-origin-deployment-id') ||
          ''
      ).trim();

      if (selfDeploymentId && originDeploymentId && selfDeploymentId === originDeploymentId) {
        return json(
          {
            ok: false,
            code: 'ORIGIN_DEPLOYMENT_SELF_EXECUTION_FORBIDDEN',
            error: 'ORIGIN_DEPLOYMENT_SELF_EXECUTION_FORBIDDEN: Originating deployment cannot execute its own workflow workload.',
            originDeploymentId,
            selfDeploymentId,
          },
          409
        );
      }

      const workflowService = env?.__workflowService || null;
      if (!workflowService || typeof workflowService.executeWorkflow !== 'function') {
        return json({ error: 'Peer workflow execution service unavailable' }, 503);
      }

      const startedAt = new Date().toISOString();
      const dispatchDb = env?.__ledgerDb || null;
      const peerWorkerId = selfDeploymentId || String(envelope?.target?.workerId || 'peer-deployment').trim();
      const authedPrincipal = !peerSigOk && typeof authenticate === 'function'
        ? await authenticate(req, env, fetcher, jwksCache).catch(() => null)
        : null;
      const envOwnerJwt = String(env?.MCP_ATAX_OWNER_JWT_SUBJECT || '').trim();
      const envCanonicalOwner = String(env?.MCP_OWNER_SUBJECT || '').trim();
      const envelopeOwner = String(envelope.ownerSubject || '').trim();
      const principalId = envelopeOwner || envOwnerJwt || 'peer-worker';
      const resolvedOwnerSubject = (envOwnerJwt && envCanonicalOwner && principalId === envOwnerJwt)
        ? envCanonicalOwner
        : (envelopeOwner || envCanonicalOwner || 'peer-worker');
      const principal = authedPrincipal || {
        id: principalId,
        ownerSubject: resolvedOwnerSubject,
        authMethod: (envOwnerJwt && principalId === envOwnerJwt) ? 'jwt' : 'shared',
        scopes: new Set([
          'atax:admin',
          'atax:read',
          'atax:write',
          'atax:verify',
          'atax:github:read',
          'atax:github:create',
          'atax:cloudflare:read',
          'atax:neon:read',
          'atax:neon:write',
          'atax:vercel:read',
          'atax:vercel:write',
          'atax:supabase:read',
          'atax:supabase:write',
          'atax:fmrl:execute',
        ]),
      };

      const rawInputs =
        envelope.inputs && typeof envelope.inputs === 'object' && envelope.inputs.mode === 'inline' && 'value' in envelope.inputs
          ? envelope.inputs.value
          : envelope.inputs;
      let definition;
      let workflowInputs = {};
      if (envelope.executionKind === 'workflow_chunk' && Array.isArray(rawInputs?.nodes) && rawInputs.nodes.length > 0) {
        const nodeOrder = Array.isArray(rawInputs.nodeOrder) && rawInputs.nodeOrder.length > 0
          ? rawInputs.nodeOrder
          : rawInputs.nodes.map((n) => n.id);
        definition = {
          name: String(envelope.nodeSpec?.label || envelope.nodeId || 'Peer Workflow Chunk'),
          schemaVersion: 1,
          nodes: rawInputs.nodes,
          edges: Array.isArray(rawInputs.edges) ? rawInputs.edges : [],
          outputNodeId: nodeOrder[nodeOrder.length - 1],
        };
        workflowInputs = rawInputs.workflowInputs && typeof rawInputs.workflowInputs === 'object'
          ? rawInputs.workflowInputs
          : {};
      } else {
        const nodeSpec = envelope.nodeSpec && typeof envelope.nodeSpec === 'object' ? envelope.nodeSpec : {};
        const nodeId = String(envelope.nodeId || 'step_1');
        definition = {
          name: String(nodeSpec.label || nodeId),
          schemaVersion: 1,
          nodes: [
            {
              id: nodeId,
              kind: nodeSpec.kind || 'capability_endpoint',
              capabilityCategory: nodeSpec.capabilityCategory || 'stock',
              ...(nodeSpec.capabilityId ? { capabilityId: nodeSpec.capabilityId } : {}),
              ...(nodeSpec.endpointId ? { endpointId: nodeSpec.endpointId } : {}),
              ...(nodeSpec.operation ? { operation: nodeSpec.operation } : {}),
              input: (() => {
                if (!rawInputs || typeof rawInputs !== 'object') return {};
                const copy = { ...rawInputs };
                if (
                  (nodeSpec.kind || 'capability_endpoint') === 'capability_endpoint' &&
                  nodeSpec.endpointId &&
                  typeof copy.operation === 'string' &&
                  /^(android|remote|fs|shell|git|browser|workflow|compute)\./i.test(copy.operation)
                ) {
                  delete copy.operation;
                }
                return copy;
              })(),
              checkpoints: { output: true, maxBytes: 131072 },
            },
          ],
          edges: [],
          outputNodeId: nodeId,
        };
      }

      try {
        const execResult = await workflowService.executeWorkflow({
          db: dispatchDb,
          principal,
          env,
          fetcher,
          definition,
          inputs: workflowInputs,
          confirmed: envelope.policy?.confirmationSatisfied === true,
          timeoutMs: Number(envelope.timeoutMs) || 30_000,
          awaitCompletion: true,
          executionMode: 'peer_data_plane',
          context: {
            peerExecution: true,
            originDeploymentId: originDeploymentId || null,
            selfDeploymentId: selfDeploymentId || null,
            ...((req.headers.get('mcp-session-id') || envelope?.policy?.sessionId) ? { sessionId: req.headers.get('mcp-session-id') || envelope.policy.sessionId, mcpSessionId: req.headers.get('mcp-session-id') || envelope.policy.sessionId } : {}),
            ...((req.headers.get('x-atax-client-id') || envelope?.policy?.clientId) ? { clientId: req.headers.get('x-atax-client-id') || envelope.policy.clientId } : {}),
            ...(envelope?.policy?.workingBrainId ? { workingBrainId: envelope.policy.workingBrainId } : {}),
          },
        });
        const completedAt = new Date().toISOString();
        const isFailed = execResult?.status === 'failed';
        const fullOutput = execResult?.[Symbol.for('atax.techne.finalOutput')] !== undefined
          ? execResult[Symbol.for('atax.techne.finalOutput')]
          : (execResult?.finalOutputSummary ?? null);
        const receipt = createExecutionReceipt({
          dispatchId: envelope.dispatchId,
          workflowId: envelope.workflowId,
          runId: envelope.runId,
          nodeId: envelope.nodeId,
          workerId: peerWorkerId,
          status: isFailed ? 'failed' : 'succeeded',
          attempt: envelope.attempt || 1,
          fenceToken: envelope.fenceToken || 1,
          startedAt,
          completedAt,
          output: isFailed ? null : fullOutput,
          error: isFailed
            ? {
                code: execResult?.failure?.code || 'PEER_EXECUTION_FAILED',
                message: execResult?.failure?.message || 'Peer deployment execution failed.',
                retryable: false,
              }
            : null,
          evidence: [
            `peer_deployment:${peerWorkerId}`,
            ...(originDeploymentId ? [`origin_excluded:${originDeploymentId}`] : []),
          ],
          gravity: envelope.gravity || null,
        });
        return json(receipt, 200);
      } catch (err) {
        const completedAt = new Date().toISOString();
        const receipt = createExecutionReceipt({
          dispatchId: envelope.dispatchId,
          workflowId: envelope.workflowId,
          runId: envelope.runId,
          nodeId: envelope.nodeId,
          workerId: peerWorkerId,
          status: 'failed',
          attempt: envelope.attempt || 1,
          fenceToken: envelope.fenceToken || 1,
          startedAt,
          completedAt,
          output: null,
          error: {
            code: err?.code || 'PEER_EXECUTION_ERROR',
            message: err instanceof Error ? err.message : String(err),
            retryable: false,
          },
          evidence: [`peer_deployment:${peerWorkerId}`],
          gravity: envelope.gravity || null,
        });
        return json(receipt, 200);
      }
    }

    // Authenticated Remote machine routes below
    const authResult = await authorizeLocalWorker(req, env, fetcher, authenticate, jwksCache, store);
    if (!authResult.ok) {
      return json({ error: 'Unauthorized local worker request' }, 401);
    }

    const assertWorkerIdentity = (claimedWorkerId) => {
      if (authResult.boundWorkerId && claimedWorkerId && authResult.boundWorkerId !== claimedWorkerId) {
        throw Object.assign(new Error('Device token is bound to a different workerId'), { status: 403 });
      }
    };

    if (req.method === 'GET' && url.pathname === '/api/local-workers') {
      const workers = await store.listWorkers();
      const remoteWorkers = (Array.isArray(workers) ? workers : [])
        .map((w) => normalizeRemoteWorkerDescriptor(w))
        .filter(Boolean);
      return json({ providerId: 'local_daemon', workers, remoteWorkers });
    }

    if (req.method === 'GET' && url.pathname === '/api/local-workers/fleet') {
      const discovered = await store.listFleetUrls();
      const fleetUrls = Array.from(new Set([...(selfOrigin ? [selfOrigin] : []), ...discovered]));
      return json({ ok: true, fleetUrls });
    }

    // Remote central configuration fetch & effective-state report
    if (req.method === 'GET' && url.pathname === '/api/local-workers/config') {
      const workerId = String(url.searchParams.get('workerId') || '').trim();
      if (!workerId) return json({ error: 'workerId query parameter is required' }, 400);
      assertWorkerIdentity(workerId);
      const desired = await controlStore.getDesiredConfig(workerId);
      return json({ ok: true, ...desired });
    }

    if (req.method === 'POST' && url.pathname === '/api/local-workers/effective-state') {
      const body = await readJson(req);
      const workerId = String(body.workerId || '').trim();
      if (!workerId) return json({ error: 'workerId is required' }, 400);
      assertWorkerIdentity(workerId);
      const saved = await controlStore.reportEffectiveState(workerId, body);
      return json({ ok: true, effectiveState: saved });
    }

    // Persistent application instances reconciliation & reporting
    if (req.method === 'GET' && url.pathname === '/api/local-workers/apps') {
      const workerId = String(url.searchParams.get('workerId') || '').trim();
      if (!workerId) return json({ error: 'workerId query parameter is required' }, 400);
      assertWorkerIdentity(workerId);
      const instances = await controlStore.listAppInstances({ workerId, includeRemoved: true });
      return json({ ok: true, instances });
    }

    const appStateMatch = url.pathname.match(/^\/api\/local-workers\/apps\/([a-zA-Z0-9_-]+)\/state$/);
    if (req.method === 'POST' && appStateMatch) {
      const body = await readJson(req);
      const workerId = String(body.workerId || '').trim();
      if (!workerId) return json({ error: 'workerId is required' }, 400);
      assertWorkerIdentity(workerId);
      const updated = await controlStore.reportAppInstanceState(workerId, appStateMatch[1], body);
      return json({ ok: true, instance: updated });
    }

    const appEndpointsDeleteMatch = url.pathname.match(/^\/api\/local-workers\/apps\/([a-zA-Z0-9_-]+)\/endpoints$/);
    if (req.method === 'DELETE' && appEndpointsDeleteMatch) {
      const workerId = String(url.searchParams.get('workerId') || '').trim();
      if (!workerId) return json({ error: 'workerId query parameter is required' }, 400);
      assertWorkerIdentity(workerId);
      const res = await controlStore.markInstanceEndpointsStopped(workerId, appEndpointsDeleteMatch[1]);
      return json(res);
    }

    // Endpoint registration & health reporting
    if (req.method === 'POST' && url.pathname === '/api/local-workers/endpoints/register') {
      const body = await readJson(req);
      const workerId = String(body.workerId || '').trim();
      if (!workerId) return json({ error: 'workerId is required' }, 400);
      assertWorkerIdentity(workerId);
      const endpoint = await controlStore.registerEndpoint(workerId, body);
      return json({ ok: true, endpoint });
    }

    const epHealthMatch = url.pathname.match(/^\/api\/local-workers\/endpoints\/([a-zA-Z0-9._-]+)\/health$/);
    if (req.method === 'POST' && epHealthMatch) {
      const body = await readJson(req);
      const workerId = String(body.workerId || '').trim();
      if (!workerId) return json({ error: 'workerId is required' }, 400);
      assertWorkerIdentity(workerId);
      const endpoint = await controlStore.updateEndpointHealth(workerId, epHealthMatch[1], body);
      return json({ ok: true, endpoint });
    }

    // Remote posts back the proxied HTTP response for an outbound gateway request
    if (req.method === 'POST' && gatewayRespondMatch) {
      const body = await readJson(req, MAX_GATEWAY_BODY_BYTES * 2);
      const workerId = String(body.workerId || '').trim();
      if (!workerId) return json({ error: 'workerId is required' }, 400);
      assertWorkerIdentity(workerId);
      const res = await controlStore.completeGatewayResponse(workerId, gatewayRespondMatch[1], body);
      return json(res);
    }

    if (req.method === 'GET' && url.pathname === '/api/local-workers/events') {
      const workerId = String(url.searchParams.get('workerId') || '').trim().slice(0, 80);
      assertWorkerIdentity(workerId);
      const discovered = await store.listFleetUrls();
      const initialFleetUrls = Array.from(new Set([...(selfOrigin ? [selfOrigin] : []), ...discovered]));
      const hasQueuedJob = await store.hasQueuedJob(workerId).catch(() => false);
      const initialGroups = workerId
        ? await controlStore.listChatGroups({ memberWorkerId: workerId }).catch(() => [])
        : [];
      const memberGroupIds = new Set(initialGroups.map((g) => g.groupId));
      const useRealtime = typeof env?.__ledgerDb?.openRealtimeChannel === 'function' && !env?.__localWorkerMemoryStore;

      let closed = false;
      let keepaliveId = null;
      let realtimeSub = null;
      let memoryUnsub = null;

      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (keepaliveId !== null) {
          clearInterval(keepaliveId);
          keepaliveId = null;
        }
        if (realtimeSub) {
          try { realtimeSub.close(); } catch {}
          realtimeSub = null;
        }
        if (memoryUnsub) {
          try { memoryUnsub(); } catch {}
          memoryUnsub = null;
        }
      };

      const stream = new ReadableStream({
        async start(controller) {
          const safeSend = (chunk) => {
            if (closed) return;
            try {
              controller.enqueue(chunk);
            } catch {
              cleanup();
            }
          };

          const handleChange = (change) => {
            const table = change?.table || '';
            const rec = change?.record || null;
            if (table === 'atax_workers') {
              const appUrl = typeof rec?.app_url === 'string' ? rec.app_url.trim().replace(/\/+$/, '') : '';
              if (!appUrl && !rec) return;
              safeSend(encodeSse('fleet_event', {
                table,
                eventType: change.eventType || 'UPDATE',
                appUrl,
                status: rec?.status || null,
                ts: change.commitTimestamp || new Date().toISOString(),
              }));
              return;
            }
            if (table === 'atax_remote_job_cancel') {
              const targetW = rec?.workerId || rec?.worker_id || null;
              if (workerId && targetW && targetW !== workerId) return;
              safeSend(encodeSse('remote_job_cancel', {
                jobId: rec?.jobId || rec?.job_id || null,
                executionId: rec?.executionId || rec?.execution_id || null,
                leaseId: rec?.leaseId || rec?.lease_id || null,
                workerId: targetW,
                workerSessionId: rec?.workerSessionId || rec?.worker_session_id || null,
                reason: rec?.reason || rec?.cancel_reason || 'cancelled_by_request',
                deadline: rec?.deadline || rec?.cancel_deadline_at || null,
                ts: change.commitTimestamp || new Date().toISOString(),
              }));
              return;
            }
            if (table === 'atax_local_worker_jobs') {
              const pref = rec?.preferred_worker_id || null;
              const owner = rec?.worker_id || null;
              if (workerId && pref && pref !== workerId && owner !== workerId) return;
              const isCancelling = Boolean(rec?.cancel_requested) || rec?.status === 'cancelling';
              if (isCancelling && (!workerId || !owner || owner === workerId)) {
                safeSend(encodeSse('remote_job_cancel', {
                  jobId: rec?.job_id || null,
                  executionId: rec?.execution_id || null,
                  leaseId: rec?.lease_id || null,
                  workerId: owner,
                  workerSessionId: rec?.worker_session_id || null,
                  reason: rec?.cancel_reason || 'cancelled_by_request',
                  deadline: rec?.cancel_deadline_at || null,
                  ts: change.commitTimestamp || new Date().toISOString(),
                }));
              }
              safeSend(encodeSse('job_event', {
                table,
                eventType: change.eventType || 'UPDATE',
                jobId: rec?.job_id || null,
                executionId: rec?.execution_id || null,
                leaseId: rec?.lease_id || null,
                workerSessionId: rec?.worker_session_id || null,
                status: rec?.status || null,
                cancelRequested: Boolean(rec?.cancel_requested),
                cancelDeadlineAt: rec?.cancel_deadline_at || null,
                preferredWorkerId: pref,
                workerId: owner,
                ts: change.commitTimestamp || new Date().toISOString(),
              }));
              return;
            }
            if (table === 'atax_local_workers') {
              safeSend(encodeSse('worker_event', {
                table,
                eventType: change.eventType || 'UPDATE',
                workerId: rec?.worker_id || null,
                status: rec?.status || null,
                ts: change.commitTimestamp || new Date().toISOString(),
              }));
              return;
            }
            if (table === 'atax_remote_configs') {
              if (workerId && rec?.worker_id && rec.worker_id !== workerId) return;
              safeSend(encodeSse('remote_config_event', {
                table,
                eventType: change.eventType || 'UPSERT',
                workerId: rec?.worker_id || null,
                revision: rec?.revision || 0,
                ts: change.commitTimestamp || new Date().toISOString(),
              }));
              return;
            }
            if (table === 'atax_remote_app_instances') {
              if (workerId && rec?.worker_id && rec.worker_id !== workerId) return;
              safeSend(encodeSse('app_instance_event', {
                table,
                eventType: change.eventType || 'UPDATE',
                instanceId: rec?.instance_id || null,
                appId: rec?.app_id || null,
                workerId: rec?.worker_id || null,
                desiredState: rec?.desired_state || null,
                deployRevision: rec?.deploy_revision || 1,
                ts: change.commitTimestamp || new Date().toISOString(),
              }));
              return;
            }
            if (table === 'atax_remote_native_launch') {
              if (workerId && rec?.workerId && rec.workerId !== workerId) return;
              safeSend(encodeSse('native_app_event', rec));
              return;
            }
            if (table === 'atax_remote_android_app_install') {
              if (workerId && rec?.workerId && rec.workerId !== workerId) return;
              safeSend(encodeSse('android_app_install', rec));
              return;
            }
            if (table === 'atax_remote_self_update') {
              if (workerId && rec?.workerId && rec.workerId !== workerId) return;
              safeSend(encodeSse('self_update', rec));
              return;
            }
            if (table === 'atax_remote_chat_groups') {
              const gid = rec?.group_id || rec?.groupId || null;
              const members = Array.isArray(rec?.member_worker_ids || rec?.memberWorkerIds)
                ? (rec.member_worker_ids || rec.memberWorkerIds)
                : [];
              if (workerId && gid) {
                if (change.eventType === 'DELETE' || !members.includes(workerId)) {
                  memberGroupIds.delete(gid);
                } else {
                  memberGroupIds.add(gid);
                }
              }
              if (!workerId || (gid && (members.includes(workerId) || change.eventType === 'DELETE'))) {
                safeSend(encodeSse('chat_group_event', {
                  eventType: change.eventType || 'UPDATE',
                  groupId: gid,
                  name: rec?.name || '',
                  topic: rec?.topic || '',
                  memberWorkerIds: members,
                  ts: change.commitTimestamp || new Date().toISOString(),
                }));
              }
              return;
            }
            if (table === 'atax_remote_messages') {
              const msgWorkerId = rec?.worker_id || rec?.workerId || null;
              if (workerId && msgWorkerId && msgWorkerId !== workerId && !memberGroupIds.has(msgWorkerId)) return;
              const meta = rec?.metadata && typeof rec.metadata === 'object' ? rec.metadata : {};
              const contentFormat = normalizeMessageContentFormat(rec?.content_format || rec?.contentFormat, meta);
              safeSend(encodeSse('remote_message', {
                id: rec?.id || null,
                messageId: rec?.id || null,
                workerId: msgWorkerId,
                channelId: msgWorkerId,
                workerSessionId: rec?.worker_session_id || rec?.workerSessionId || meta.workerSessionId || null,
                isGroup: isGroupChannelId(msgWorkerId),
                senderType: rec?.sender_type || rec?.senderType || 'mcp_agent',
                senderLabel: rec?.sender_label || rec?.senderLabel || '',
                body: rec?.body || '',
                contentFormat,
                deliveryStatus: rec?.delivery_status || rec?.deliveryStatus || meta.deliveryStatus || 'dispatched',
                deliveredAt: rec?.delivered_at || rec?.deliveredAt || meta.deliveredAt || null,
                ackAt: rec?.ack_at || rec?.ackAt || meta.ackAt || null,
                attempt: Number(rec?.delivery_attempt ?? rec?.attempt ?? meta.attempt ?? 1) || 1,
                metadata: { ...meta, contentFormat },
                createdAt: rec?.created_at || rec?.createdAt || change.commitTimestamp || new Date().toISOString(),
                expiresAt: rec?.expires_at || rec?.expiresAt || null,
              }));
              return;
            }
            if (table === 'atax_remote_android_commands') {
              const cmdWorkerId = rec?.worker_id || rec?.workerId || null;
              if (workerId && cmdWorkerId && cmdWorkerId !== workerId) return;
              const status = rec?.status || 'queued';
              if (change.eventType !== 'INSERT' && status !== 'queued' && status !== 'dispatched') return;
              safeSend(encodeSse('android_automation_command', {
                commandId: rec?.command_id || rec?.commandId || null,
                workerId: cmdWorkerId,
                action: rec?.action || null,
                args: rec?.args && typeof rec.args === 'object' ? rec.args : {},
                status,
                requestedBy: rec?.requested_by || rec?.requestedBy || 'atax',
                idempotencyKey: rec?.idempotency_key ?? rec?.idempotencyKey ?? null,
                timeoutMs: Number(rec?.timeout_ms ?? rec?.timeoutMs ?? 15000),
                requiresConfirmation: Boolean(rec?.requires_confirmation ?? rec?.requiresConfirmation),
                createdAt: rec?.created_at || rec?.createdAt || change.commitTimestamp || new Date().toISOString(),
                expiresAt: rec?.expires_at || rec?.expiresAt || null,
              }));
              return;
            }
            if (table === 'atax_remote_gateway_request') {
              if (workerId && rec?.workerId && rec.workerId !== workerId) return;
              safeSend(encodeSse('gateway_request', rec));
            }
          };

          req.signal?.addEventListener('abort', () => {
            cleanup();
            try { controller.close(); } catch {}
          }, { once: true });

          keepaliveId = setInterval(() => {
            safeSend(encoder.encode(': keepalive\n\n'));
          }, 25_000);
          keepaliveId.unref?.();

          if (useRealtime) {
            try {
              realtimeSub = await env.__ledgerDb.openRealtimeChannel({
                tables: ['atax_workers', 'atax_local_workers', 'atax_local_worker_jobs', 'atax_remote_configs', 'atax_remote_app_instances', 'atax_remote_messages', 'atax_remote_chat_groups', 'atax_remote_android_commands'],
                onOpen: () => {
                  safeSend(encodeSse('connected', {
                    mode: 'supabase_realtime',
                    workerId: workerId || null,
                    fleetUrls: initialFleetUrls,
                    hasQueuedJob,
                    ts: new Date().toISOString(),
                  }));
                },
                onChange: handleChange,
                onBroadcast: ({ event, payload }) => {
                  if (event === 'atax_remote_gateway_request' && payload) {
                    handleChange({
                      table: 'atax_remote_gateway_request',
                      eventType: 'REQUEST',
                      record: payload,
                      commitTimestamp: new Date().toISOString(),
                    });
                  } else if (event === 'atax_remote_native_launch' && payload) {
                    handleChange({
                      table: 'atax_remote_native_launch',
                      eventType: 'INSERT',
                      record: payload,
                      commitTimestamp: new Date().toISOString(),
                    });
                  } else if (event === 'atax_remote_android_app_install' && payload) {
                    handleChange({
                      table: 'atax_remote_android_app_install',
                      eventType: 'INSERT',
                      record: payload,
                      commitTimestamp: new Date().toISOString(),
                    });
                  } else if (event === 'atax_remote_self_update' && payload) {
                    handleChange({
                      table: 'atax_remote_self_update',
                      eventType: 'INSERT',
                      record: payload,
                      commitTimestamp: new Date().toISOString(),
                    });
                  } else if (event === 'atax_remote_android_command' && payload) {
                    handleChange({
                      table: 'atax_remote_android_commands',
                      eventType: 'INSERT',
                      record: payload,
                      commitTimestamp: new Date().toISOString(),
                    });
                  } else if (event === 'atax_remote_job_cancel' && payload) {
                    handleChange({
                      table: 'atax_remote_job_cancel',
                      eventType: 'INSERT',
                      record: payload,
                      commitTimestamp: new Date().toISOString(),
                    });
                  }
                },
                onClose: () => {
                  cleanup();
                  try { controller.close(); } catch {}
                },
                onError: () => {
                  safeSend(encodeSse('stream_error', {
                    message: 'Supabase Realtime WebSocket disconnected',
                    ts: new Date().toISOString(),
                  }));
                  cleanup();
                  try { controller.close(); } catch {}
                },
              });
            } catch (err) {
              safeSend(encodeSse('stream_error', {
                message: err instanceof Error ? err.message : 'Unable to connect to Supabase Realtime',
                ts: new Date().toISOString(),
              }));
              cleanup();
              try { controller.close(); } catch {}
            }
          } else {
            memoryUnsub = store.subscribe(handleChange);
            safeSend(encodeSse('connected', {
              mode: 'memory_events',
              workerId: workerId || null,
              fleetUrls: initialFleetUrls,
              hasQueuedJob,
              ts: new Date().toISOString(),
            }));
          }
        },
        cancel() {
          cleanup();
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-content-type-options': 'nosniff',
        },
      });
    }

    if (req.method === 'POST' && url.pathname === '/api/local-workers/register') {
      const body = await readJson(req);
      assertWorkerIdentity(body.workerId || body.worker_id);
      const worker = await store.registerWorker(body);
      const discovered = await store.listFleetUrls();
      const fleetUrls = Array.from(new Set([...(selfOrigin ? [selfOrigin] : []), ...discovered]));
      return json({ ok: true, worker, fleetUrls });
    }

    if (req.method === 'POST' && url.pathname === '/api/local-workers/git-auth') {
      const body = await readJson(req);
      if (!body.workerId) return json({ error: 'workerId is required' }, 400);
      if (!body.repoUrl) return json({ error: 'repoUrl is required' }, 400);
      assertWorkerIdentity(String(body.workerId));
      const authResult = await resolveVaultGithubAuthForRepo(env, String(body.repoUrl), fetcher);
      if (authResult.authenticated) {
        try {
          await controlStore.recordAudit({
            workerId: String(body.workerId),
            actor: 'remote_daemon',
            action: 'git_auth_brokered',
            targetType: 'vault',
            targetId: authResult.accountAlias || null,
            details: {
              repo: authResult.repo,
              accountAlias: authResult.accountAlias,
            },
          });
        } catch {
          // Non-fatal audit write
        }
      }
      return json({ ok: true, ...authResult }, 200);
    }

    if (req.method === 'POST' && url.pathname === '/api/local-workers/vault/broker') {
      const body = await readJson(req);
      const workerId = String(body.workerId || '').trim();
      const instanceId = String(body.instanceId || '').trim();
      if (!workerId) return json({ error: 'workerId is required' }, 400);
      if (!instanceId) return json({ error: 'instanceId is required' }, 400);
      assertWorkerIdentity(workerId);

      const instance = await controlStore.getAppInstance(instanceId);
      if (!instance) {
        return json({ error: 'Application instance not found' }, 404);
      }
      if (instance.worker_id !== workerId) {
        return json({ error: 'Application instance does not belong to this ATAX Remote worker' }, 403);
      }

      const bindings = extractVaultBindingsFromAppRow(instance);
      const brokeredEnv = {};
      const bindingSummaries = [];
      const missingRequired = [];

      for (const binding of bindings) {
        const resolved = resolveVaultAccountForBroker(env, binding.provider, binding.alias);
        if (!resolved.found) {
          const entry = {
            provider: binding.provider,
            alias: binding.alias || null,
            status: 'missing',
            reason: resolved.reason,
            required: Boolean(binding.required),
            envKeys: [],
          };
          bindingSummaries.push(entry);
          if (binding.required) {
            missingRequired.push(`${binding.provider}${binding.alias ? `:${binding.alias}` : ''} (${resolved.reason})`);
          }
          continue;
        }

        const acct = resolved.account;
        const injectedKeys = [];
        if (binding.tokenEnvVar && !isForbiddenAppEnvKey(binding.tokenEnvVar)) {
          brokeredEnv[binding.tokenEnvVar] = acct.token;
          injectedKeys.push(binding.tokenEnvVar);
        }
        if (binding.accountIdEnvVar && acct.accountId && !isForbiddenAppEnvKey(binding.accountIdEnvVar)) {
          brokeredEnv[binding.accountIdEnvVar] = String(acct.accountId);
          injectedKeys.push(binding.accountIdEnvVar);
        }
        if (binding.metadataEnvMap && typeof binding.metadataEnvMap === 'object') {
          for (const [metaKey, envKey] of Object.entries(binding.metadataEnvMap)) {
            if (!envKey || isForbiddenAppEnvKey(envKey)) continue;
            const rawVal = acct.metadata ? acct.metadata[metaKey] : undefined;
            if (rawVal !== undefined && rawVal !== null && String(rawVal).trim() !== '') {
              brokeredEnv[envKey] = String(rawVal);
              injectedKeys.push(envKey);
            }
          }
        }

        bindingSummaries.push({
          provider: acct.provider,
          alias: acct.alias,
          status: 'resolved',
          required: Boolean(binding.required),
          envKeys: injectedKeys,
        });
      }

      try {
        await controlStore.recordAudit({
          workerId,
          actor: 'remote_daemon',
          action: 'vault_credentials_brokered',
          targetType: 'app_instance',
          targetId: instanceId,
          outcome: missingRequired.length > 0 ? 'missing_required' : 'ok',
          details: {
            appId: instance.app_id,
            bindings: bindingSummaries,
          },
        });
      } catch {
        // Non-fatal audit write
      }

      if (missingRequired.length > 0) {
        return json(
          {
            ok: false,
            error: `Required ATAX Vault credentials are not configured: ${missingRequired.join(', ')}`,
            instanceId,
            appId: instance.app_id,
            bindings: bindingSummaries,
          },
          424
        );
      }

      return json({
        ok: true,
        instanceId,
        appId: instance.app_id,
        env: brokeredEnv,
        bindings: bindingSummaries,
      });
    }

    if (req.method === 'GET' && url.pathname === '/api/local-workers/chat-groups') {
      const workerId = String(url.searchParams.get('workerId') || authResult.boundWorkerId || '').trim();
      if (workerId) assertWorkerIdentity(workerId);
      const limit = Number(url.searchParams.get('limit') || 100);
      const groups = await controlStore.listChatGroups({
        memberWorkerId: workerId || null,
        limit,
      });
      return json({
        ok: true,
        workerId: workerId || null,
        count: groups.length,
        groups,
      });
    }

    if (req.method === 'GET' && url.pathname === '/api/local-workers/messages') {
      const workerId = String(url.searchParams.get('workerId') || authResult.boundWorkerId || '').trim();
      const groupId = String(url.searchParams.get('groupId') || url.searchParams.get('channelId') || '').trim();
      if (groupId && isGroupChannelId(groupId)) {
        if (workerId) assertWorkerIdentity(workerId);
        const group = await controlStore.getChatGroup(groupId);
        if (!group) return json({ error: `Chat group "${groupId}" not found` }, 404);
        const callerWorker = workerId || authResult.boundWorkerId || '';
        if (callerWorker && !group.memberWorkerIds.includes(callerWorker)) {
          return json({ error: 'Remote worker is not a member of this group chat' }, 403);
        }
        const limit = Number(url.searchParams.get('limit') || 100);
        const since = url.searchParams.get('since') || null;
        const messages = await controlStore.listMessages(groupId, { limit, since });
        return json({
          ok: true,
          workerId: groupId,
          channelId: groupId,
          group,
          retentionDays: REMOTE_MESSAGE_TTL_DAYS,
          count: messages.length,
          messages,
        });
      }
      if (!workerId) return json({ error: 'workerId is required' }, 400);
      assertWorkerIdentity(workerId);
      const limit = Number(url.searchParams.get('limit') || 100);
      const since = url.searchParams.get('since') || null;
      const messages = await controlStore.listMessages(workerId, { limit, since });
      return json({
        ok: true,
        workerId,
        channelId: workerId,
        retentionDays: REMOTE_MESSAGE_TTL_DAYS,
        count: messages.length,
        messages,
      });
    }

    if (req.method === 'GET' && url.pathname === '/api/local-workers/messages/models') {
      const q = String(url.searchParams.get('q') || '').trim();
      const limit = Number(url.searchParams.get('limit') || 60);
      const result = await listChatMentionModels(env, fetcher, { query: q, limit });
      return json({ ok: true, ...result });
    }

    if (req.method === 'GET' && url.pathname === '/api/local-workers/messages/mentions') {
      const q = String(url.searchParams.get('q') || '').trim();
      const kind = String(url.searchParams.get('kind') || '').trim() || null;
      const limit = Number(url.searchParams.get('limit') || 120);
      const result = await listChatMentionsCatalog(env, fetcher, { query: q, kind, limit });
      return json({ ok: true, ...result });
    }

    if (req.method === 'POST' && url.pathname === '/api/local-workers/messages/poll-vote') {
      const body = await readJson(req);
      const workerId = String(body.workerId || authResult.boundWorkerId || '').trim();
      const groupId = String(body.groupId || body.channelId || '').trim();
      const targetChannelId = groupId && isGroupChannelId(groupId) ? groupId : workerId;
      if (!targetChannelId) return json({ error: 'workerId or groupId is required' }, 400);
      if (workerId) assertWorkerIdentity(workerId);
      if (isGroupChannelId(targetChannelId)) {
        const group = await controlStore.getChatGroup(targetChannelId);
        if (!group) return json({ error: `Chat group "${targetChannelId}" not found` }, 404);
        const callerWorker = workerId || authResult.boundWorkerId || '';
        if (callerWorker && !group.memberWorkerIds.includes(callerWorker)) {
          return json({ error: 'Remote worker is not a member of this group chat' }, 403);
        }
      }
      const voterWorker = workerId || authResult.boundWorkerId || targetChannelId;
      const message = await controlStore.voteOnMessagePoll(targetChannelId, body.messageId, {
        pollId: body.pollId,
        optionId: body.optionId,
        voterId: String(body.voterId || `device:${voterWorker}`).trim(),
        voterLabel: String(body.voterLabel || body.senderLabel || voterWorker).trim(),
      });
      return json({ ok: true, message });
    }

    if (req.method === 'POST' && url.pathname === '/api/local-workers/messages/questionnaire-submit') {
      const body = await readJson(req);
      const workerId = String(body.workerId || authResult.boundWorkerId || '').trim();
      const groupId = String(body.groupId || body.channelId || '').trim();
      const targetChannelId = groupId && isGroupChannelId(groupId) ? groupId : workerId;
      if (!targetChannelId) return json({ error: 'workerId or groupId is required' }, 400);
      if (workerId) assertWorkerIdentity(workerId);
      if (isGroupChannelId(targetChannelId)) {
        const group = await controlStore.getChatGroup(targetChannelId);
        if (!group) return json({ error: `Chat group "${targetChannelId}" not found` }, 404);
        const callerWorker = workerId || authResult.boundWorkerId || '';
        if (callerWorker && !group.memberWorkerIds.includes(callerWorker)) {
          return json({ error: 'Remote worker is not a member of this group chat' }, 403);
        }
      }
      const respondentWorker = workerId || authResult.boundWorkerId || targetChannelId;
      const message = await controlStore.submitMessageQuestionnaire(targetChannelId, body.messageId, {
        questionnaireId: body.questionnaireId,
        answers: body.answers || {},
        respondentId: String(body.respondentId || `device:${respondentWorker}`).trim(),
        respondentLabel: String(body.respondentLabel || body.senderLabel || respondentWorker).trim(),
      });
      return json({ ok: true, message });
    }

    if (req.method === 'POST' && url.pathname === '/api/local-workers/messages') {
      const body = await readJson(req);
      const workerId = String(body.workerId || authResult.boundWorkerId || '').trim();
      const groupId = String(body.groupId || body.channelId || '').trim();
      const isGroupTarget = Boolean(groupId && isGroupChannelId(groupId));
      const targetChannelId = isGroupTarget ? groupId : workerId;
      if (!targetChannelId) return json({ error: 'workerId or groupId is required' }, 400);
      if (workerId) assertWorkerIdentity(workerId);
      let groupInfo = null;
      if (isGroupTarget) {
        groupInfo = await controlStore.getChatGroup(groupId);
        if (!groupInfo) return json({ error: `Chat group "${groupId}" not found` }, 404);
        const callerWorker = workerId || authResult.boundWorkerId || '';
        if (callerWorker && !groupInfo.memberWorkerIds.includes(callerWorker)) {
          return json({ error: 'Remote worker is not a member of this group chat' }, 403);
        }
      }
      const extraMeta = body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata)
        ? { ...body.metadata }
        : {};
      if (body.replyToMessageId) extraMeta.replyToMessageId = String(body.replyToMessageId).trim();
      if (body.anchorMessageId) extraMeta.anchorMessageId = String(body.anchorMessageId).trim();
      if (isGroupTarget) {
        extraMeta.groupId = groupId;
        extraMeta.groupName = groupInfo?.name || groupId;
        if (workerId) extraMeta.senderWorkerId = workerId;
      }
      if (body.mentionModelId) {
        extraMeta.mentionedModel = {
          modelId: String(body.mentionModelId).trim(),
          providerId: String(body.mentionProviderId || '').trim().toLowerCase() || undefined,
        };
      }
      const mentionedEntities = await resolveMessageEntityMentions(
        env,
        fetcher,
        body.body,
        Array.isArray(body.mentionedEntities) ? body.mentionedEntities : extraMeta.mentionedEntities
      );
      if (mentionedEntities.length > 0) {
        extraMeta.mentionedEntities = mentionedEntities;
      }
      const richMsg = parseRichAiResponse(body.body || '', {
        explicitPolls: Array.isArray(body.polls) ? body.polls : extraMeta.polls,
        explicitQuestionnaires: Array.isArray(body.questionnaires) ? body.questionnaires : extraMeta.questionnaires,
        preferredFormat: body.contentFormat || null,
      });
      if (richMsg.polls.length > 0) extraMeta.polls = richMsg.polls;
      if (richMsg.questionnaires.length > 0) extraMeta.questionnaires = richMsg.questionnaires;
      const message = await controlStore.postMessage(targetChannelId, {
        senderType: 'device_user',
        senderLabel: body.senderLabel || workerId || 'ATAX Remote',
        body: richMsg.body,
        contentFormat: richMsg.contentFormat,
        metadata: extraMeta,
      });
      const llmOutcome = await maybeInvokeMentionedModel({
        env,
        fetcher,
        controlStore,
        workerId: targetChannelId,
        triggerMessage: message,
        mentionModelId: body.mentionModelId,
        mentionProviderId: body.mentionProviderId,
        anchorMessageId: body.anchorMessageId || body.replyToMessageId || message.id,
        mentionedEntities,
        groupInfo,
      });
      return json({
        ok: true,
        retentionDays: REMOTE_MESSAGE_TTL_DAYS,
        message,
        mentionedEntities,
        aiReply: llmOutcome.aiReply || null,
        aiError: llmOutcome.error || null,
        contextWindow: llmOutcome.contextWindow || null,
      });
    }

    if (req.method === 'GET' && url.pathname === '/api/local-workers/android/commands') {
      const workerId = String(url.searchParams.get('workerId') || authResult.boundWorkerId || '').trim();
      if (!workerId) return json({ error: 'workerId is required' }, 400);
      assertWorkerIdentity(workerId);
      const pendingOnly = String(url.searchParams.get('pendingOnly') || '').toLowerCase() === 'true';
      const status = url.searchParams.get('status') || null;
      const limit = Number(url.searchParams.get('limit') || 25);
      const commands = await controlStore.listAndroidAutomationCommands(workerId, {
        pendingOnly,
        status,
        limit,
      });
      return json({ ok: true, workerId, count: commands.length, commands });
    }

    const androidCmdResultMatch = url.pathname.match(/^\/api\/local-workers\/android\/commands\/([a-zA-Z0-9._-]+)\/result$/);
    if (req.method === 'POST' && androidCmdResultMatch) {
      const body = await readJson(req);
      const workerId = String(body.workerId || authResult.boundWorkerId || '').trim();
      if (!workerId) return json({ error: 'workerId is required' }, 400);
      assertWorkerIdentity(workerId);
      const command = await controlStore.reportAndroidAutomationResult(
        workerId,
        androidCmdResultMatch[1],
        body
      );
      return json({ ok: true, command });
    }

    if (req.method === 'POST' && url.pathname === '/api/local-workers/android/capabilities') {
      const body = await readJson(req);
      const workerId = String(body.workerId || authResult.boundWorkerId || '').trim();
      if (!workerId) return json({ error: 'workerId is required' }, 400);
      assertWorkerIdentity(workerId);
      const capabilities = await controlStore.reportAndroidCapabilities(workerId, body);
      return json({ ok: true, capabilities });
    }

    const msgAckMatch = url.pathname.match(/^\/api\/local-workers\/messages\/([a-zA-Z0-9._-]+)\/ack$/);
    if (req.method === 'POST' && msgAckMatch) {
      const body = await readJson(req);
      const targetWorkerId = String(body.workerId || authResult.boundWorkerId || '').trim();
      if (!targetWorkerId) return json({ error: 'workerId is required' }, 400);
      assertWorkerIdentity(targetWorkerId);
      const message = await controlStore.ackMessageDelivery(targetWorkerId, msgAckMatch[1], {
        status: body.deliveryStatus || body.status || 'received',
        workerSessionId: body.workerSessionId || body.sessionId || null,
        attempt: body.attempt ?? 1,
      });
      return json({ ok: true, message });
    }

    if (req.method === 'POST' && url.pathname === '/api/local-workers/heartbeat') {
      const body = await readJson(req);
      if (!body.workerId) return json({ error: 'workerId is required' }, 400);
      assertWorkerIdentity(String(body.workerId));
      const worker = await store.heartbeatWorker(String(body.workerId), {
        status: body.status,
        sessionId: body.sessionId || body.workerSessionId,
        connectionState: body.connectionState,
        executionState: body.executionState,
        currentJobId: body.currentJobId,
        currentExecutionId: body.currentExecutionId,
        currentPhase: body.currentPhase,
        lastProgressAt: body.lastProgressAt,
        availabilityState: body.availabilityState,
        activeInvocations: body.activeInvocations,
        maxConcurrency: body.maxConcurrency,
        foreground: body.foreground,
        backgroundRestricted: body.backgroundRestricted,
        maxExecutionSeconds: body.maxExecutionSeconds,
        leaseSeconds: body.leaseSeconds,
        metadata: body.metadata,
        installedApps: body.installedApps,
        workspacePolicy: body.workspacePolicy,
        locallyAuthorized: body.locallyAuthorized,
        effectiveConfig: body.effectiveConfig,
        recentNativeLaunchResults: body.recentNativeLaunchResults,
      });
      const pendingSelfUpdates = await controlStore.consumePendingSelfUpdates(String(body.workerId));
      return json({ ok: true, worker, pendingSelfUpdates });
    }

    const nativeResultMatch = url.pathname.match(/^\/api\/local-workers\/native-apps\/([a-zA-Z0-9._-]+)\/result$/);
    if (req.method === 'POST' && nativeResultMatch) {
      const body = await readJson(req);
      const targetWorkerId = String(body.workerId || authResult.boundWorkerId || '').trim();
      if (!targetWorkerId) return json({ error: 'workerId is required' }, 400);
      assertWorkerIdentity(targetWorkerId);
      const entry = await controlStore.recordNativeAppLaunchResult(targetWorkerId, nativeResultMatch[1], body, {
        actor: targetWorkerId,
      });
      await store
        .heartbeatWorker(targetWorkerId, {
          recentNativeLaunchResults: Array.isArray(body.recentNativeLaunchResults)
            ? body.recentNativeLaunchResults
            : [entry],
        })
        .catch(() => {});
      return json({ ok: true, result: entry });
    }

    // --- Distributed Capability Workflow Dispatch Endpoints (/api/remote/dispatches/*) ---
    const dispatchStore = env?.__workflowDispatchStore || defaultWorkflowDispatchStore;
    const dispatchDb = env?.__ledgerDb || null;

    if (req.method === 'POST' && url.pathname === '/api/local-workers/dispatches/poll') {
      const body = await readJson(req);
      const workerId = String(body.workerId || authResult.boundWorkerId || '').trim();
      if (!workerId) return json({ error: 'workerId is required' }, 400);
      assertWorkerIdentity(workerId);
      const targetClasses = Array.isArray(body.targetClasses) && body.targetClasses.length > 0
        ? body.targetClasses
        : ['remote_device'];
      const dispatch =
        typeof dispatchStore.claimDispatchForConsumer === 'function'
          ? await dispatchStore.claimDispatchForConsumer(dispatchDb, {
              consumerId: workerId,
              targetClasses,
              leaseSeconds: body.leaseSeconds,
            })
          : await dispatchStore.claimDispatch(dispatchDb, {
              workerId,
              leaseSeconds: body.leaseSeconds,
            });
      return json({ ok: true, dispatch: dispatch || null, ...(!dispatch ? { empty: true, recommendedBackoffMs: 15000, maxBackoffMs: 60000 } : {}) });
    }

    const dispatchAcceptMatch = url.pathname.match(/^\/api\/local-workers\/dispatches\/([a-zA-Z0-9_-]+)\/accept$/);
    if (req.method === 'POST' && dispatchAcceptMatch) {
      const body = await readJson(req);
      const workerId = String(body.workerId || authResult.boundWorkerId || '').trim();
      if (!workerId) return json({ error: 'workerId is required' }, 400);
      assertWorkerIdentity(workerId);
      const targetClasses = Array.isArray(body.targetClasses) && body.targetClasses.length > 0
        ? body.targetClasses
        : ['remote_device'];
      const dispatch =
        typeof dispatchStore.claimDispatchForConsumer === 'function'
          ? await dispatchStore.claimDispatchForConsumer(dispatchDb, {
              consumerId: workerId,
              targetClasses,
              dispatchId: dispatchAcceptMatch[1],
              leaseSeconds: body.leaseSeconds,
            })
          : await dispatchStore.claimDispatch(dispatchDb, {
              workerId,
              dispatchId: dispatchAcceptMatch[1],
              leaseSeconds: body.leaseSeconds,
            });
      if (!dispatch) return json({ ok: false, error: 'Dispatch unavailable or already claimed' }, 409);
      return json({ ok: true, dispatch });
    }

    const dispatchHbMatch = url.pathname.match(/^\/api\/local-workers\/dispatches\/([a-zA-Z0-9_-]+)\/heartbeat$/);
    if (req.method === 'POST' && dispatchHbMatch) {
      const body = await readJson(req);
      const workerId = String(body.workerId || authResult.boundWorkerId || '').trim();
      if (!workerId) return json({ error: 'workerId is required' }, 400);
      assertWorkerIdentity(workerId);
      const res = await dispatchStore.heartbeatDispatch(dispatchDb, {
        workerId,
        dispatchId: dispatchHbMatch[1],
        fencingToken: body.fenceToken ?? body.fencingToken,
        leaseSeconds: body.leaseSeconds,
        status: body.status || 'running',
      });
      return json(res, res.ok ? 200 : 409);
    }

    const dispatchReceiptMatch = url.pathname.match(/^\/api\/local-workers\/dispatches\/([a-zA-Z0-9_-]+)\/receipt$/);
    if (req.method === 'POST' && dispatchReceiptMatch) {
      const body = await readJson(req);
      const workerId = String(body.workerId || body.receipt?.workerId || authResult.boundWorkerId || '').trim();
      if (!workerId) return json({ error: 'workerId is required' }, 400);
      assertWorkerIdentity(workerId);
      const receipt = body.receipt && typeof body.receipt === 'object' ? body.receipt : body;
      const fencingToken = body.fenceToken ?? body.fencingToken ?? receipt.fenceToken;
      const workflowService = env?.__workflowService || null;
      const existingDispatch = await dispatchStore.getDispatch(dispatchDb, { dispatchId: dispatchReceiptMatch[1] });
      if (
        workflowService &&
        typeof workflowService.reconcileWorkflowDispatchReceipt === 'function' &&
        existingDispatch?.workflowId &&
        existingDispatch?.runId &&
        existingDispatch?.ownerId
      ) {
        try {
          const res = await workflowService.reconcileWorkflowDispatchReceipt({
            db: dispatchDb,
            principal: { id: existingDispatch.ownerId, scopes: ['atax:read', 'atax:write'] },
            workflowId: existingDispatch.workflowId,
            runId: existingDispatch.runId,
            workerId,
            dispatchId: dispatchReceiptMatch[1],
            fencingToken,
            receipt,
          });
          return json(res, res.accepted ? 200 : 409);
        } catch (err) {
          if (err?.code !== 'NOT_FOUND') throw err;
        }
      }
      const res = await dispatchStore.completeDispatch(dispatchDb, {
        workerId,
        dispatchId: dispatchReceiptMatch[1],
        fencingToken,
        receipt,
      });
      return json(res, res.accepted ? 200 : 409);
    }

    if (req.method === 'POST' && url.pathname === '/api/local-workers/dispatches/outbox/poll') {
      const body = await readJson(req);
      const consumerId = String(body.consumerId || body.workerId || authResult.boundWorkerId || '').trim();
      if (!consumerId) return json({ error: 'consumerId is required' }, 400);
      assertWorkerIdentity(consumerId);
      const events = await dispatchStore.pollOutboxEvents(dispatchDb, {
        consumerId,
        targetClasses: Array.isArray(body.targetClasses) ? body.targetClasses : null,
        limit: body.limit,
        leaseSeconds: body.leaseSeconds,
      });
      return json({ ok: true, events, ...((!Array.isArray(events) || events.length === 0) ? { empty: true, recommendedBackoffMs: 15000, maxBackoffMs: 60000 } : {}) });
    }

    const outboxAckMatch = url.pathname.match(/^\/api\/local-workers\/dispatches\/outbox\/([a-zA-Z0-9_-]+)\/ack$/);
    if (req.method === 'POST' && outboxAckMatch) {
      const body = await readJson(req);
      const consumerId = String(body.consumerId || body.workerId || authResult.boundWorkerId || '').trim();
      if (!consumerId) return json({ error: 'consumerId is required' }, 400);
      assertWorkerIdentity(consumerId);
      const res = await dispatchStore.ackOutboxEvent(dispatchDb, {
        consumerId,
        eventId: outboxAckMatch[1],
      });
      return json(res, res.acked ? 200 : 409);
    }

    const dispatchGetMatch = url.pathname.match(/^\/api\/local-workers\/dispatches\/([a-zA-Z0-9_-]+)$/);
    if (req.method === 'GET' && dispatchGetMatch) {
      const dispatch = await dispatchStore.getDispatch(dispatchDb, {
        dispatchId: dispatchGetMatch[1],
      });
      if (!dispatch) return json({ error: 'Dispatch not found' }, 404);
      if (authResult.boundWorkerId && dispatch.targetWorkerId && dispatch.targetWorkerId !== authResult.boundWorkerId) {
        return json({ error: 'Worker not authorized for this dispatch' }, 403);
      }
      return json({ ok: true, dispatch });
    }

    if (req.method === 'POST' && url.pathname === '/api/local-workers/poll') {
      const body = await readJson(req);
      if (!body.workerId) return json({ error: 'workerId is required' }, 400);
      assertWorkerIdentity(String(body.workerId));
      const result = await store.pollNextJob(String(body.workerId), {
        sessionId: body.sessionId || body.workerSessionId || undefined,
        leaseSeconds: body.leaseSeconds,
        supportLeasedState: Boolean(body.supportLeasedState),
      });
      return json({ ok: true, ...result, ...(!result?.job ? { empty: true, recommendedBackoffMs: 15000, maxBackoffMs: 60000 } : {}) });
    }

    const jobStateMatch = url.pathname.match(/^\/api\/local-workers\/jobs\/([a-zA-Z0-9_-]+)\/state$/);
    if (req.method === 'POST' && jobStateMatch) {
      const body = await readJson(req);
      if (!body.workerId) return json({ error: 'workerId is required' }, 400);
      assertWorkerIdentity(String(body.workerId));
      const res = await store.transitionJobState(jobStateMatch[1], String(body.workerId), {
        status: body.status,
        sessionId: body.sessionId || body.workerSessionId || null,
        executionId: body.executionId || null,
        leaseId: body.leaseId || null,
        phase: body.phase || null,
        leaseSeconds: body.leaseSeconds,
      });
      return json(res);
    }

    const cancelAckMatch = url.pathname.match(/^\/api\/local-workers\/jobs\/([a-zA-Z0-9_-]+)\/cancel-ack$/);
    if (req.method === 'POST' && cancelAckMatch) {
      const body = await readJson(req);
      if (!body.workerId) return json({ error: 'workerId is required' }, 400);
      assertWorkerIdentity(String(body.workerId));
      const res = await store.ackCancelJob(cancelAckMatch[1], String(body.workerId), {
        sessionId: body.sessionId || body.workerSessionId || null,
        executionId: body.executionId || null,
        leaseId: body.leaseId || null,
      });
      return json(res);
    }

    const stepMatch = url.pathname.match(/^\/api\/local-workers\/jobs\/([a-zA-Z0-9_-]+)\/step$/);
    if (req.method === 'POST' && stepMatch) {
      const body = await readJson(req);
      if (!body.workerId) return json({ error: 'workerId is required' }, 400);
      assertWorkerIdentity(String(body.workerId));
      const res = await store.recordJobStep(stepMatch[1], String(body.workerId), body);
      return json(res);
    }

    const logMatch = url.pathname.match(/^\/api\/local-workers\/jobs\/([a-zA-Z0-9_-]+)\/log$/);
    if (req.method === 'POST' && logMatch) {
      const body = await readJson(req);
      if (!body.workerId) return json({ error: 'workerId is required' }, 400);
      assertWorkerIdentity(String(body.workerId));
      const res = await store.appendJobLog(logMatch[1], String(body.workerId), body);
      return json(res);
    }

    const completeMatch = url.pathname.match(/^\/api\/local-workers\/jobs\/([a-zA-Z0-9_-]+)\/complete$/);
    if (req.method === 'POST' && completeMatch) {
      const body = await readJson(req);
      if (!body.workerId) return json({ error: 'workerId is required' }, 400);
      assertWorkerIdentity(String(body.workerId));
      const res = await store.completeJob(completeMatch[1], String(body.workerId), body);
      return json({ ok: true, result: res });
    }

    return json({ error: 'Not found' }, 404);
  } catch (err) {
    const status = Number(err?.status) || 400;
    return json({ error: err instanceof Error ? err.message : 'Local worker request failed' }, status);
  }
}
