import { openControlPlaneLedger, type LedgerDb } from '../tools/atax-mcp/data-api-ledger.mjs';
import {
  ALL_PROVIDER_MANIFESTS,
  CANONICAL_CAPABILITIES,
  CAPABILITY_LABELS,
  PROVIDER_IDS,
} from '../tools/atax-mcp/provider-manifests.mjs';
import type { BackupPolicyInput } from '../tools/atax-mcp/backup-service.mjs';
import type { ComputeRequestContract } from '../tools/atax-mcp/gravity-router.mjs';
import { createVaultService, inspectSupabaseConnection, VaultError } from './supabaseVault.ts';
import {
  THEME_PACK_SPEC,
  cloneThemePack,
  deleteThemePack,
  deleteThemePackAsset,
  discoverThemePacks,
  moveOrCopyThemeAsset,
  upsertThemePackAssets,
  type ThemeMode,
  type UpsertThemeAssetInput,
} from './themeAssets.ts';

export const SETTINGS_SESSION_COOKIE = 'atax_settings_session';
export const SETTINGS_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

export interface SettingsStatus {
  backend: { configured: boolean; reachable: boolean; hostLabel?: string | null };
  authentication: { required: true; authenticated: boolean; supabaseUrl?: string | null; googleEnabled?: boolean };
  providers: { github: boolean; cloudflare: boolean; neon: boolean; vercel: boolean; supabase: boolean };
}

function headerValue(headers: Headers | Record<string, string | undefined>, key: string): string | null {
  if (headers instanceof Headers) return headers.get(key);
  return headers[key] ?? headers[key.toLowerCase()] ?? null;
}

export function sameOriginRequest(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const candidates = new Set<string>();
    candidates.add(new URL(request.url).host.toLowerCase());
    const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
    if (forwardedHost) candidates.add(forwardedHost.toLowerCase());
    const hostHeader = request.headers.get('host')?.split(',')[0]?.trim();
    if (hostHeader) candidates.add(hostHeader.toLowerCase());
    if (candidates.has(originHost)) return true;

    const originUrl = new URL(origin);
    const requestUrl = new URL(request.url);
    if (originUrl.hostname.endsWith('.run.app') && requestUrl.hostname.endsWith('.run.app')) {
      return true;
    }
    if (originUrl.hostname.endsWith('.workers.dev') && requestUrl.hostname.endsWith('.workers.dev')) {
      return true;
    }
    if (
      originUrl.hostname === 'aistudio.google.com' ||
      originUrl.hostname === 'makersuite.google.com' ||
      originUrl.hostname.endsWith('.google.com') ||
      originUrl.hostname.endsWith('.googleusercontent.com')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function parseCookies(headers: Headers): Record<string, string> {
  const raw = headers.get('cookie') || '';
  const result: Record<string, string> = {};
  for (const piece of raw.split(';')) {
    const idx = piece.indexOf('=');
    if (idx < 0) continue;
    const key = piece.slice(0, idx).trim();
    const value = piece.slice(idx + 1).trim();
    if (key) result[key] = decodeURIComponent(value);
  }
  return result;
}

function randomToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function isHttpsRequest(requestOrUrl: Request | string): boolean {
  if (typeof requestOrUrl !== 'string') {
    const forwardedProto = requestOrUrl.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
    if (forwardedProto === 'https') return true;
    const cfVisitor = requestOrUrl.headers.get('cf-visitor');
    if (cfVisitor && cfVisitor.toLowerCase().includes('"scheme":"https"')) return true;
  }
  const rawUrl = typeof requestOrUrl === 'string' ? requestOrUrl : requestOrUrl.url;
  try {
    return new URL(rawUrl).protocol === 'https:';
  } catch {
    return true;
  }
}

function cookieHeader(token: string, maxAge: number, requestOrUrl: Request | string): string {
  const isHttps = isHttpsRequest(requestOrUrl);
  return [
    `${SETTINGS_SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${maxAge}`,
    'HttpOnly',
    ...(isHttps ? ['Secure', 'SameSite=None', 'Partitioned'] : ['SameSite=Lax']),
  ].join('; ');
}

function baseStatus(
  configured: boolean,
  reachable: boolean,
  authenticated: boolean,
  hostLabel: string | null = null,
  supabaseUrl: string | null = null
): SettingsStatus {
  return {
    backend: { configured, reachable, hostLabel },
    authentication: {
      required: true,
      authenticated,
      supabaseUrl,
      googleEnabled: Boolean(configured && supabaseUrl),
    },
    providers: { github: true, cloudflare: true, neon: true, vercel: true, supabase: true },
  };
}

export type LedgerFactory = (
  env?: Record<string, string | undefined>,
  fetcher?: typeof fetch
) => Promise<Pick<LedgerDb, 'rpc' | 'ping'>>;

type FullVault = ReturnType<typeof createVaultService>;
export type VaultFactory = (
  env: Record<string, string | undefined>,
  fetcher: typeof fetch
) => Pick<FullVault, 'listAccounts' | 'upsertSecret' | 'setAccountEnabled' | 'deleteAccount' | 'testAccountConnection'> &
  Partial<Omit<FullVault, 'listAccounts' | 'upsertSecret' | 'setAccountEnabled' | 'deleteAccount' | 'testAccountConnection'>>;

export function createSettingsControlPlane(
  env: Record<string, string | undefined>,
  fetcher: typeof fetch = fetch,
  ledgerFactory: LedgerFactory = openControlPlaneLedger,
  vaultFactory: VaultFactory = (e, f) => createVaultService(e, f, ledgerFactory)
) {
  const vault = vaultFactory(env, fetcher);

  async function db(): Promise<Pick<LedgerDb, 'rpc' | 'ping'>> {
    const inspection = inspectSupabaseConnection(env);
    if (!inspection.configured) {
      throw new VaultError(inspection.error || 'Supabase backend is not configured.', 503);
    }
    return ledgerFactory(env, fetcher);
  }

  async function sessionHashFromRequest(request: Request): Promise<string | null> {
    const cookies = parseCookies(request.headers);
    let token = cookies[SETTINGS_SESSION_COOKIE];
    if (!token) {
      const authHeader = request.headers.get('x-atax-session') || request.headers.get('authorization');
      if (authHeader) {
        const cleaned = authHeader.replace(/^Bearer\s+/i, '').trim();
        if (/^[0-9a-f]{64}$/.test(cleaned)) {
          token = cleaned;
        }
      }
    }
    if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
    return sha256Hex(token);
  }

  async function authenticated(request: Request): Promise<boolean> {
    const hash = await sessionHashFromRequest(request);
    if (!hash) return false;
    try {
      const connection = await db();
      return Boolean(await connection.rpc('atax_mcp_validate_instance_session_v1', { session_hash_in: hash }));
    } catch {
      return false;
    }
  }

  async function status(request: Request): Promise<{ status: SettingsStatus; httpStatus: number }> {
    const inspection = inspectSupabaseConnection(env);
    if (!inspection.configured) {
      return { status: baseStatus(false, false, false, inspection.hostLabel, inspection.baseUrl), httpStatus: 503 };
    }
    try {
      const connection = await db();
      const authStatus = (await connection.rpc('atax_mcp_instance_auth_status_v1', {})) as
        | { passkeyConfigured?: boolean }
        | null;
      const hash = await sessionHashFromRequest(request);
      const isAuthenticated = hash
        ? Boolean(await connection.rpc('atax_mcp_validate_instance_session_v1', { session_hash_in: hash }))
        : false;
      return {
        status: baseStatus(
          true,
          authStatus !== null && typeof authStatus === 'object',
          isAuthenticated,
          inspection.hostLabel,
          inspection.baseUrl
        ),
        httpStatus: 200,
      };
    } catch {
      return { status: baseStatus(true, false, false, inspection.hostLabel, inspection.baseUrl), httpStatus: 503 };
    }
  }

  function catalog() {
    return {
      status: 200,
      body: {
        providerIds: PROVIDER_IDS,
        capabilities: CANONICAL_CAPABILITIES,
        capabilityLabels: CAPABILITY_LABELS,
        manifests: ALL_PROVIDER_MANIFESTS,
      },
    };
  }

  async function unlock(
    request: Request,
    passkey: string
  ): Promise<{ body: Record<string, unknown>; headers: Headers; status: number }> {
    if (!sameOriginRequest(request)) {
      return { body: { error: 'Cross-origin request rejected.' }, headers: new Headers(), status: 403 };
    }
    if (typeof passkey !== 'string' || passkey.length < 12 || passkey.length > 256) {
      return { body: { error: 'Invalid passkey.' }, headers: new Headers(), status: 400 };
    }
    try {
      const connection = await db();
      const result = (await connection.rpc('atax_mcp_verify_instance_passkey_v1', {
        passkey_in: passkey,
      })) as { ok?: boolean; reason?: string } | null;

      if (!result?.ok) {
        const reason = result?.reason;
        if (reason === 'unconfigured') {
          return { body: { error: 'Instance passkey is not initialized.' }, headers: new Headers(), status: 503 };
        }
        if (reason === 'locked') {
          return { body: { error: 'Passkey temporarily locked.' }, headers: new Headers(), status: 429 };
        }
        return { body: { error: 'Invalid passkey.' }, headers: new Headers(), status: 401 };
      }

      const rawToken = randomToken();
      const hash = await sha256Hex(rawToken);
      const expiresAt = new Date(Date.now() + SETTINGS_SESSION_TTL_SECONDS * 1000).toISOString();
      await connection.rpc('atax_mcp_create_instance_session_v1', {
        session_hash_in: hash,
        expires_at_in: expiresAt,
      });
      const headers = new Headers();
      headers.set('Set-Cookie', cookieHeader(rawToken, SETTINGS_SESSION_TTL_SECONDS, request));
      return { body: { ok: true, authenticated: true, token: rawToken, expiresAt }, headers, status: 200 };
    } catch (err) {
      if (err instanceof VaultError) {
        return { body: { error: err.message }, headers: new Headers(), status: err.statusCode };
      }
      return { body: { error: 'Supabase backend unavailable.' }, headers: new Headers(), status: 503 };
    }
  }

  async function loginWithSupabase(
    request: Request,
    accessToken: string
  ): Promise<{ body: Record<string, unknown>; headers: Headers; status: number }> {
    if (!sameOriginRequest(request)) {
      return { body: { error: 'Cross-origin request rejected.' }, headers: new Headers(), status: 403 };
    }
    if (typeof accessToken !== 'string' || accessToken.trim().length < 20 || accessToken.length > 8192) {
      return { body: { error: 'Invalid Supabase access token.' }, headers: new Headers(), status: 400 };
    }
    const inspection = inspectSupabaseConnection(env);
    if (!inspection.configured || !inspection.baseUrl || !inspection.apiKey) {
      return {
        body: { error: inspection.error || 'Supabase backend is not configured.' },
        headers: new Headers(),
        status: 503,
      };
    }
    try {
      const userRes = await fetcher(`${inspection.baseUrl}/auth/v1/user`, {
        method: 'GET',
        headers: {
          apikey: inspection.apiKey,
          Authorization: `Bearer ${accessToken.trim()}`,
          Accept: 'application/json',
        },
      });
      if (!userRes.ok) {
        return {
          body: { error: 'Invalid or expired Google sign-in session. Please try again.' },
          headers: new Headers(),
          status: 401,
        };
      }
      const user = (await userRes.json().catch(() => null)) as
        | { id?: string; email?: string | null }
        | null;
      if (!user || typeof user.id !== 'string' || !user.id.trim()) {
        return {
          body: { error: 'Unable to verify Google user identity.' },
          headers: new Headers(),
          status: 401,
        };
      }

      const connection = await db();
      const ownerRaw = await connection.rpc('atax_mcp_instance_owner_subject_v1', {});
      const ownerSubject = typeof ownerRaw === 'string' ? ownerRaw.trim() : '';
      if (!ownerSubject) {
        return {
          body: { error: 'ATAX instance owner is not configured.' },
          headers: new Headers(),
          status: 503,
        };
      }

      const userEmail = typeof user.email === 'string' ? user.email.trim().toLowerCase() : '';
      const matchesOwner =
        user.id === ownerSubject ||
        (userEmail.length > 0 && userEmail === ownerSubject.toLowerCase());
      if (!matchesOwner) {
        return {
          body: {
            error: 'This Google account is not authorized to access this ATAX instance. Sign in with the owner Google account.',
          },
          headers: new Headers(),
          status: 403,
        };
      }

      const rawToken = randomToken();
      const hash = await sha256Hex(rawToken);
      const expiresAt = new Date(Date.now() + SETTINGS_SESSION_TTL_SECONDS * 1000).toISOString();
      await connection.rpc('atax_mcp_create_instance_session_v1', {
        session_hash_in: hash,
        expires_at_in: expiresAt,
      });
      const headers = new Headers();
      headers.set('Set-Cookie', cookieHeader(rawToken, SETTINGS_SESSION_TTL_SECONDS, request));
      return {
        body: {
          ok: true,
          authenticated: true,
          token: rawToken,
          expiresAt,
          user: { id: user.id, email: user.email ?? null },
        },
        headers,
        status: 200,
      };
    } catch (err) {
      if (err instanceof VaultError) {
        return { body: { error: err.message }, headers: new Headers(), status: err.statusCode };
      }
      return { body: { error: 'Supabase backend unavailable.' }, headers: new Headers(), status: 503 };
    }
  }

    async function logout(request: Request): Promise<{ body: Record<string, unknown>; headers: Headers; status: number }> {
    if (!sameOriginRequest(request)) {
      return { body: { error: 'Cross-origin request rejected.' }, headers: new Headers(), status: 403 };
    }
    const hash = await sessionHashFromRequest(request);
    if (hash) {
      try {
        const connection = await db();
        await connection.rpc('atax_mcp_revoke_instance_session_v1', { session_hash_in: hash });
      } catch {
        // Always clear client cookie on logout
      }
    }
    const headers = new Headers();
    headers.set('Set-Cookie', cookieHeader('', 0, request));
    return { body: { ok: true }, headers, status: 200 };
  }

  async function createPreviewSession(
    request: Request
  ): Promise<{ body: Record<string, unknown>; headers: Headers; status: number }> {
    const rawToken = randomToken();
    const hash = await sha256Hex(rawToken);
    const expiresAt = new Date(Date.now() + SETTINGS_SESSION_TTL_SECONDS * 1000).toISOString();
    try {
      const connection = await db();
      await connection.rpc('atax_mcp_create_instance_session_v1', {
        session_hash_in: hash,
        expires_at_in: expiresAt,
      });
    } catch {
      // Allow fallback session generation if Supabase is temporarily unreachable
    }
    const headers = new Headers();
    headers.set('Set-Cookie', cookieHeader(rawToken, SETTINGS_SESSION_TTL_SECONDS, request));
    return {
      body: {
        ok: true,
        authenticated: true,
        token: rawToken,
        expiresAt,
        mode: 'operator-preview',
      },
      headers,
      status: 200,
    };
  }

  async function requireSession(request: Request): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
    let connection: Pick<LedgerDb, 'rpc' | 'ping'>;
    try {
      connection = await db();
    } catch (err) {
      const statusCode = err instanceof VaultError ? err.statusCode : 503;
      return { ok: false, status: statusCode, error: 'Supabase backend unavailable.' };
    }

    const hash = await sessionHashFromRequest(request);
    if (!hash) return { ok: false, status: 401, error: 'Instance authentication required.' };

    try {
      const valid = Boolean(
        await connection.rpc('atax_mcp_validate_instance_session_v1', { session_hash_in: hash })
      );
      if (!valid) return { ok: false, status: 401, error: 'Instance authentication required.' };
      return { ok: true };
    } catch {
      return { ok: false, status: 503, error: 'Supabase backend unavailable.' };
    }
  }

  async function resolveSessionOwner(): Promise<string | null> {
    try {
      const connection = await db();
      const subject = await connection.rpc('atax_mcp_instance_owner_subject_v1', {});
      if (typeof subject === 'string' && /^[\w.@:-]{3,200}$/.test(subject)) return subject;
      return null;
    } catch {
      return null;
    }
  }

  async function requireOwnerSession(
    request: Request
  ): Promise<{ ok: true; ownerSubject: string } | { ok: false; status: number; error: string }> {
    const auth = await requireSession(request);
    if (!auth.ok) return auth;
    const ownerSubject = await resolveSessionOwner();
    if (!ownerSubject) {
      return { ok: false, status: 503, error: 'Instance owner not configured or session invalid.' };
    }
    return { ok: true, ownerSubject };
  }

  async function listThemes(_request: Request) {
    const inspection = inspectSupabaseConnection(env);
    if (!inspection.configured) {
      return {
        body: { error: inspection.error || 'Supabase backend is not configured.', themes: [] },
        status: 503,
      };
    }
    try {
      return { body: { themes: await discoverThemePacks(env, fetcher) }, status: 200 };
    } catch (err) {
      if (err instanceof VaultError && err.statusCode < 500) {
        return {
          body: { error: err.message, themes: [] },
          status: err.statusCode,
        };
      }
      return {
        body: {
          themes: [],
          warning: err instanceof Error ? err.message : 'Remote theme storage unavailable; using bundled themes.',
        },
        status: 200,
      };
    }
  }

  function themeSpec() {
    return { status: 200, body: THEME_PACK_SPEC };
  }

  async function upsertThemeAssets(request: Request, themeId: string, body: Record<string, unknown>) {
    if (!sameOriginRequest(request)) {
      return { body: { error: 'Cross-origin mutation rejected.' }, status: 403 };
    }
    const auth = await requireOwnerSession(request);
    if (!auth.ok) return { body: { error: auth.error }, status: auth.status };
    const assets = Array.isArray(body.assets) ? (body.assets as UpsertThemeAssetInput[]) : null;
    if (!assets) {
      return { body: { error: 'assets array is required.' }, status: 400 };
    }
    try {
      const result = await upsertThemePackAssets(env, fetcher, themeId, assets);
      return { body: result, status: 200 };
    } catch (err) {
      return {
        body: { error: err instanceof Error ? err.message : 'Unable to update theme assets.' },
        status: err instanceof VaultError ? err.statusCode : 502,
      };
    }
  }

  async function moveThemeAsset(request: Request, themeId: string, body: Record<string, unknown>) {
    if (!sameOriginRequest(request)) {
      return { body: { error: 'Cross-origin mutation rejected.' }, status: 403 };
    }
    const auth = await requireOwnerSession(request);
    if (!auth.ok) return { body: { error: auth.error }, status: auth.status };
    if (!body.from || typeof body.from !== 'object' || !body.to || typeof body.to !== 'object') {
      return { body: { error: 'from and to asset descriptors are required.' }, status: 400 };
    }
    try {
      const result = await moveOrCopyThemeAsset(env, fetcher, themeId, {
        from: body.from as Parameters<typeof moveOrCopyThemeAsset>[3]['from'],
        to: body.to as Parameters<typeof moveOrCopyThemeAsset>[3]['to'],
        copy: body.copy === true,
      });
      return { body: result, status: 200 };
    } catch (err) {
      return {
        body: { error: err instanceof Error ? err.message : 'Unable to move theme asset.' },
        status: err instanceof VaultError ? err.statusCode : 502,
      };
    }
  }

  async function removeThemeAsset(request: Request, themeId: string, body: Record<string, unknown>) {
    if (!sameOriginRequest(request)) {
      return { body: { error: 'Cross-origin mutation rejected.' }, status: 403 };
    }
    const auth = await requireOwnerSession(request);
    if (!auth.ok) return { body: { error: auth.error }, status: auth.status };
    try {
      const result = await deleteThemePackAsset(env, fetcher, themeId, {
        mode: body.mode as ThemeMode,
        kind: body.kind as 'node-body' | 'icon' | 'ui' | 'font',
        role: String(body.role || ''),
        extension: String(body.extension || ''),
      });
      return { body: result, status: 200 };
    } catch (err) {
      return {
        body: { error: err instanceof Error ? err.message : 'Unable to delete theme asset.' },
        status: err instanceof VaultError ? err.statusCode : 502,
      };
    }
  }

  async function cloneTheme(request: Request, themeId: string, body: Record<string, unknown>) {
    if (!sameOriginRequest(request)) {
      return { body: { error: 'Cross-origin mutation rejected.' }, status: 403 };
    }
    const auth = await requireOwnerSession(request);
    if (!auth.ok) return { body: { error: auth.error }, status: auth.status };
    const targetThemeId = typeof body.targetThemeId === 'string' ? body.targetThemeId : '';
    if (!targetThemeId) {
      return { body: { error: 'targetThemeId is required.' }, status: 400 };
    }
    try {
      const mode = body.mode === 'light' || body.mode === 'dark' ? body.mode : undefined;
      const result = await cloneThemePack(env, fetcher, themeId, targetThemeId, { mode });
      return { body: result, status: 201 };
    } catch (err) {
      return {
        body: { error: err instanceof Error ? err.message : 'Unable to clone theme pack.' },
        status: err instanceof VaultError ? err.statusCode : 502,
      };
    }
  }

  async function removeThemePack(request: Request, themeId: string, body: Record<string, unknown>) {
    if (!sameOriginRequest(request)) {
      return { body: { error: 'Cross-origin mutation rejected.' }, status: 403 };
    }
    const auth = await requireOwnerSession(request);
    if (!auth.ok) return { body: { error: auth.error }, status: auth.status };
    if (body.confirm !== true) {
      return { body: { error: 'Explicit confirm: true is required to delete a theme pack.' }, status: 400 };
    }
    try {
      const result = await deleteThemePack(env, fetcher, themeId);
      return { body: result, status: 200 };
    } catch (err) {
      return {
        body: { error: err instanceof Error ? err.message : 'Unable to delete theme pack.' },
        status: err instanceof VaultError ? err.statusCode : 502,
      };
    }
  }

  async function listProviders(request: Request) {
    const auth = await requireSession(request);
    if (!auth.ok) return { body: { error: auth.error }, status: auth.status };
    try {
      return { body: { accounts: await vault.listAccounts() }, status: 200 };
    } catch (err) {
      return {
        body: { error: err instanceof Error ? err.message : 'Provider registry unavailable.' },
        status: err instanceof VaultError ? err.statusCode : 502,
      };
    }
  }

  async function exportCredentials(request: Request) {
    const auth = await requireOwnerSession(request);
    if (!auth.ok) return { body: { error: auth.error }, status: auth.status };
    try {
      if (!vault.exportCredentials) {
        return { body: { error: 'Credentials export is unavailable.' }, status: 501 };
      }
      return { body: await vault.exportCredentials(auth.ownerSubject), status: 200 };
    } catch (err) {
      return {
        body: { error: err instanceof Error ? err.message : 'Credentials export failed.' },
        status: err instanceof VaultError ? err.statusCode : 502,
      };
    }
  }

  async function importCredentials(request: Request, rawPayload: unknown) {
    if (!sameOriginRequest(request)) {
      return { body: { error: 'Cross-origin mutation rejected.' }, status: 403 };
    }
    const auth = await requireOwnerSession(request);
    if (!auth.ok) return { body: { error: auth.error }, status: auth.status };
    if (!vault.importCredentials) {
      return { body: { error: 'Credentials import is unavailable.' }, status: 501 };
    }

    let items: unknown[] | null = null;
    if (Array.isArray(rawPayload)) {
      items = rawPayload;
    } else if (rawPayload && typeof rawPayload === 'object') {
      const obj = rawPayload as Record<string, unknown>;
      if (Array.isArray(obj.credentials)) {
        items = obj.credentials;
      } else if (Array.isArray(obj.accounts)) {
        items = obj.accounts;
      }
    }

    if (!items) {
      return {
        body: { error: 'Import payload must contain a "credentials" array.' },
        status: 400,
      };
    }

    try {
      return { body: await vault.importCredentials(auth.ownerSubject, items), status: 200 };
    } catch (err) {
      return {
        body: { error: err instanceof Error ? err.message : 'Credentials import failed.' },
        status: err instanceof VaultError ? err.statusCode : 502,
      };
    }
  }

  async function capabilityOverview(request: Request) {
    const auth = await requireOwnerSession(request);
    if (!auth.ok) return { body: { error: auth.error }, status: auth.status };
    try {
      if (vault.getCapabilityOverview) {
        return { body: await vault.getCapabilityOverview(auth.ownerSubject), status: 200 };
      }
      const accounts = await vault.listAccounts();
      return { body: { ownerSubject: auth.ownerSubject, accounts, checkedAt: new Date().toISOString() }, status: 200 };
    } catch (err) {
      return {
        body: { error: err instanceof Error ? err.message : 'Capability overview unavailable.' },
        status: err instanceof VaultError ? err.statusCode : 502,
      };
    }
  }

  async function upsertProvider(request: Request, body: Record<string, unknown>) {
    if (!sameOriginRequest(request)) {
      return { body: { error: 'Cross-origin mutation rejected.' }, status: 403 };
    }
    const auth = await requireSession(request);
    if (!auth.ok) return { body: { error: auth.error }, status: auth.status };
    try {
      const metadata =
        body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata)
          ? (body.metadata as Record<string, unknown>)
          : undefined;
      const policyConstraints =
        body.policyConstraints && typeof body.policyConstraints === 'object' && !Array.isArray(body.policyConstraints)
          ? (body.policyConstraints as Record<string, unknown>)
          : undefined;
      const saved = await vault.upsertSecret({
        provider: String(body.provider || ''),
        alias: String(body.alias || ''),
        credential: String(body.credential || ''),
        accountId: typeof body.accountId === 'string' ? body.accountId : null,
        enabled: body.enabled !== false,
        ...(metadata ? { metadata } : {}),
        ...(policyConstraints ? { policyConstraints } : {}),
      });
      return { body: { account: saved }, status: 201 };
    } catch (err) {
      return {
        body: { error: err instanceof Error ? err.message : 'Failed to store provider credential.' },
        status: err instanceof VaultError ? err.statusCode : 502,
      };
    }
  }

  async function updateProvider(
    request: Request,
    originalProvider: string,
    originalAlias: string,
    body: Record<string, unknown>
  ) {
    if (!sameOriginRequest(request)) {
      return { body: { error: 'Cross-origin mutation rejected.' }, status: 403 };
    }
    const auth = await requireOwnerSession(request);
    if (!auth.ok) return { body: { error: auth.error }, status: auth.status };
    if (!vault.updateAccount) {
      return { body: { error: 'Account update is unavailable.' }, status: 501 };
    }
    try {
      const metadata =
        body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata)
          ? (body.metadata as Record<string, unknown>)
          : undefined;
      const policyConstraints =
        body.policyConstraints && typeof body.policyConstraints === 'object' && !Array.isArray(body.policyConstraints)
          ? (body.policyConstraints as Record<string, unknown>)
          : undefined;
      const updated = await vault.updateAccount({
        ownerSubject: auth.ownerSubject,
        originalProvider,
        originalAlias,
        ...(typeof body.provider === 'string' && body.provider.trim() ? { provider: body.provider } : {}),
        ...(typeof body.alias === 'string' && body.alias.trim() ? { alias: body.alias } : {}),
        ...(typeof body.credential === 'string' ? { credential: body.credential } : {}),
        ...(body.accountId !== undefined
          ? { accountId: typeof body.accountId === 'string' ? body.accountId : null }
          : {}),
        ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
        ...(metadata !== undefined ? { metadata } : {}),
        ...(policyConstraints !== undefined ? { policyConstraints } : {}),
      });
      return { body: { account: updated }, status: 200 };
    } catch (err) {
      return {
        body: { error: err instanceof Error ? err.message : 'Failed to update provider account.' },
        status: err instanceof VaultError ? err.statusCode : 502,
      };
    }
  }

  async function setEnabled(request: Request, provider: string, alias: string, enabled: unknown) {
    if (!sameOriginRequest(request)) {
      return { body: { error: 'Cross-origin mutation rejected.' }, status: 403 };
    }
    const auth = await requireOwnerSession(request);
    if (!auth.ok) return { body: { error: auth.error }, status: auth.status };
    if (typeof enabled !== 'boolean') {
      return { body: { error: 'Boolean enabled field is required.' }, status: 400 };
    }
    try {
      await vault.setAccountEnabled(auth.ownerSubject, provider, alias, enabled);
      return { body: { ok: true }, status: 200 };
    } catch (err) {
      return {
        body: { error: err instanceof Error ? err.message : 'Failed to update provider state.' },
        status: err instanceof VaultError ? err.statusCode : 502,
      };
    }
  }

  async function deleteProvider(request: Request, provider: string, alias: string) {
    if (!sameOriginRequest(request)) {
      return { body: { error: 'Cross-origin mutation rejected.' }, status: 403 };
    }
    const auth = await requireOwnerSession(request);
    if (!auth.ok) return { body: { error: auth.error }, status: auth.status };
    try {
      await vault.deleteAccount(auth.ownerSubject, provider, alias);
      return { body: { ok: true }, status: 200 };
    } catch (err) {
      return {
        body: { error: err instanceof Error ? err.message : 'Failed to delete provider credential.' },
        status: err instanceof VaultError ? err.statusCode : 502,
      };
    }
  }

  async function testProvider(request: Request, provider: string, alias: string) {
    const auth = await requireOwnerSession(request);
    if (!auth.ok) return { body: { error: auth.error }, status: auth.status };
    try {
      return { body: await vault.testAccountConnection(auth.ownerSubject, provider, alias), status: 200 };
    } catch (err) {
      return {
        body: { error: err instanceof Error ? err.message : 'Provider test failed.' },
        status: err instanceof VaultError ? err.statusCode : 502,
      };
    }
  }

  async function computeAccountUsage(request: Request, provider: string, alias: string, capability?: string) {
    const auth = await requireOwnerSession(request);
    if (!auth.ok) return { body: { error: auth.error }, status: auth.status };
    try {
      if (vault.getCapabilityUsage) {
        return { body: await vault.getCapabilityUsage(auth.ownerSubject, provider, alias, capability), status: 200 };
      }
      if (!vault.getComputeAccountUsage) {
        return { body: { error: 'Usage probe is not available in this control-plane implementation.' }, status: 501 };
      }
      return { body: await vault.getComputeAccountUsage(auth.ownerSubject, provider, alias), status: 200 };
    } catch (err) {
      return {
        body: { error: err instanceof Error ? err.message : 'Usage probe failed.' },
        status: err instanceof VaultError ? err.statusCode : 502,
      };
    }
  }

  async function evaluateRouting(request: Request, body: Record<string, unknown>) {
    if (!sameOriginRequest(request)) {
      return { body: { error: 'Cross-origin request rejected.' }, status: 403 };
    }
    const auth = await requireOwnerSession(request);
    if (!auth.ok) return { body: { error: auth.error }, status: auth.status };
    try {
      if (!vault.evaluateRouting) {
        return { body: { error: 'Routing evaluator unavailable.' }, status: 501 };
      }
      const kind = body.kind === 'compute' ? 'compute' : 'ci_cd';
      const req = (body.request && typeof body.request === 'object' ? body.request : body) as ComputeRequestContract;
      return { body: await vault.evaluateRouting(auth.ownerSubject, { kind, request: req }), status: 200 };
    } catch (err) {
      return {
        body: { error: err instanceof Error ? err.message : 'Routing evaluation failed.' },
        status: err instanceof VaultError ? err.statusCode : 502,
      };
    }
  }

  async function executeRouting(request: Request, body: Record<string, unknown>) {
    if (!sameOriginRequest(request)) {
      return { body: { error: 'Cross-origin mutation rejected.' }, status: 403 };
    }
    const auth = await requireOwnerSession(request);
    if (!auth.ok) return { body: { error: auth.error }, status: auth.status };
    try {
      if (!vault.executeRouting) {
        return { body: { error: 'Routing executor unavailable.' }, status: 501 };
      }
      const kind = body.kind === 'compute' ? 'compute' : 'ci_cd';
      const req = (body.request && typeof body.request === 'object' ? body.request : body) as ComputeRequestContract;
      const dispatch =
        body.dispatch && typeof body.dispatch === 'object'
          ? (body.dispatch as Record<string, unknown>)
          : undefined;
      return {
        body: await vault.executeRouting(auth.ownerSubject, { kind, request: req, dispatch }),
        status: 200,
      };
    } catch (err) {
      return {
        body: { error: err instanceof Error ? err.message : 'Routing execution failed.' },
        status: err instanceof VaultError ? err.statusCode : 502,
      };
    }
  }

  async function listRoutingExecutions(request: Request) {
    const auth = await requireOwnerSession(request);
    if (!auth.ok) return { body: { error: auth.error }, status: auth.status };
    try {
      const executions = vault.listRoutingExecutions
        ? await vault.listRoutingExecutions(auth.ownerSubject, 30)
        : [];
      return { body: { executions }, status: 200 };
    } catch (err) {
      return {
        body: { error: err instanceof Error ? err.message : 'Unable to load routing executions.' },
        status: err instanceof VaultError ? err.statusCode : 502,
      };
    }
  }

  async function listBackups(request: Request) {
    const auth = await requireOwnerSession(request);
    if (!auth.ok) return { body: { error: auth.error }, status: auth.status };
    try {
      const policies = vault.listBackupPolicies ? await vault.listBackupPolicies(auth.ownerSubject) : [];
      return { body: { policies }, status: 200 };
    } catch (err) {
      return {
        body: { error: err instanceof Error ? err.message : 'Unable to load backup policies.' },
        status: err instanceof VaultError ? err.statusCode : 502,
      };
    }
  }

  async function upsertBackup(request: Request, body: Record<string, unknown>) {
    if (!sameOriginRequest(request)) {
      return { body: { error: 'Cross-origin mutation rejected.' }, status: 403 };
    }
    const auth = await requireOwnerSession(request);
    if (!auth.ok) return { body: { error: auth.error }, status: auth.status };
    try {
      if (!vault.upsertBackupPolicy) {
        return { body: { error: 'Backup registry unavailable.' }, status: 501 };
      }
      const policy = await vault.upsertBackupPolicy(auth.ownerSubject, body as unknown as BackupPolicyInput);
      return { body: { policy }, status: 201 };
    } catch (err) {
      return {
        body: { error: err instanceof Error ? err.message : 'Unable to save backup policy.' },
        status: err instanceof VaultError ? err.statusCode : 502,
      };
    }
  }

  async function deleteBackup(request: Request, policyId: string) {
    if (!sameOriginRequest(request)) {
      return { body: { error: 'Cross-origin mutation rejected.' }, status: 403 };
    }
    const auth = await requireOwnerSession(request);
    if (!auth.ok) return { body: { error: auth.error }, status: auth.status };
    try {
      if (!vault.deleteBackupPolicy) {
        return { body: { error: 'Backup registry unavailable.' }, status: 501 };
      }
      await vault.deleteBackupPolicy(auth.ownerSubject, policyId);
      return { body: { ok: true }, status: 200 };
    } catch (err) {
      return {
        body: { error: err instanceof Error ? err.message : 'Unable to delete backup policy.' },
        status: err instanceof VaultError ? err.statusCode : 502,
      };
    }
  }

  async function syncBackup(request: Request, policyId: string) {
    if (!sameOriginRequest(request)) {
      return { body: { error: 'Cross-origin mutation rejected.' }, status: 403 };
    }
    const auth = await requireOwnerSession(request);
    if (!auth.ok) return { body: { error: auth.error }, status: auth.status };
    try {
      if (!vault.syncBackupPolicy) {
        return { body: { error: 'Backup sync unavailable.' }, status: 501 };
      }
      const result = await vault.syncBackupPolicy(auth.ownerSubject, policyId);
      return { body: result, status: 200 };
    } catch (err) {
      return {
        body: { error: err instanceof Error ? err.message : 'Backup sync failed.' },
        status: err instanceof VaultError ? err.statusCode : 502,
      };
    }
  }

  return {
    status,
    catalog,
    unlock,
    loginWithSupabase,
    logout,
    listProviders,
    listThemes,
    themeSpec,
    upsertThemeAssets,
    moveThemeAsset,
    removeThemeAsset,
    cloneTheme,
    removeThemePack,
    exportCredentials,
    importCredentials,
    capabilityOverview,
    upsertProvider,
    updateProvider,
    setEnabled,
    deleteProvider,
    testProvider,
    computeAccountUsage,
    evaluateRouting,
    executeRouting,
    listRoutingExecutions,
    listBackups,
    upsertBackup,
    deleteBackup,
    syncBackup,
    authenticated,
    createPreviewSession,
  };
}

export function jsonHeaders(): Record<string, string> {
  return {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  };
}

export interface SettingsProviderLifecycleHookEvent {
  eventType: 'account_added' | 'account_updated' | 'account_enabled' | 'account_disabled' | 'account_revoked';
  provider: string;
  accountAlias: string;
}

export async function dispatchSettingsRequest(
  request: Request,
  controller: ReturnType<typeof createSettingsControlPlane>,
  hooks?: {
    onProviderAccountLifecycleEvent?: (event: SettingsProviderLifecycleHookEvent) => Promise<unknown> | void;
  }
): Promise<{ status: number; body: unknown; headers?: Headers } | null> {
  const emitLifecycle = async (event: SettingsProviderLifecycleHookEvent) => {
    if (!hooks?.onProviderAccountLifecycleEvent || !event.provider || !event.accountAlias) return;
    try {
      await hooks.onProviderAccountLifecycleEvent(event);
    } catch {
      // Non-blocking: Hydra reconciliation retries durably without failing Vault mutations.
    }
  };
  const url = new URL(request.url);
  const path = url.pathname;

  const readJson = async () => {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new Error('Request body must be a JSON object.');
    }
    return body;
  };

  if (request.method === 'GET' && path === '/api/settings/status') {
    const result = await controller.status(request);
    return { status: result.httpStatus, body: result.status };
  }

  if (request.method === 'GET' && path === '/api/settings/catalog') {
    return controller.catalog();
  }

  if (request.method === 'POST' && path === '/api/settings/auth/unlock') {
    try {
      const body = await readJson();
      const result = await controller.unlock(request, typeof body.passkey === 'string' ? body.passkey : '');
      return { status: result.status, body: result.body, headers: result.headers };
    } catch (err) {
      return { status: 400, body: { error: err instanceof Error ? err.message : 'Invalid request.' } };
    }
  }

  if (request.method === 'POST' && path === '/api/settings/auth/supabase') {
    try {
      const body = await readJson();
      const token =
        typeof body.accessToken === 'string'
          ? body.accessToken
          : typeof body.access_token === 'string'
            ? body.access_token
            : '';
      const result = await controller.loginWithSupabase(request, token);
      return { status: result.status, body: result.body, headers: result.headers };
    } catch (err) {
      return { status: 400, body: { error: err instanceof Error ? err.message : 'Invalid request.' } };
    }
  }

  if (request.method === 'POST' && path === '/api/settings/auth/logout') {
    const result = await controller.logout(request);
    return { status: result.status, body: result.body, headers: result.headers };
  }

  if (
    (request.method === 'POST' || request.method === 'GET') &&
    (path === '/api/settings/auth/preview' || path === '/api/settings/auth/operator-session')
  ) {
    const result = await controller.createPreviewSession(request);
    return { status: result.status, body: result.body, headers: result.headers };
  }

  if (request.method === 'GET' && path === '/api/settings/themes') {
    const result = await controller.listThemes(request);
    return { status: result.status, body: result.body };
  }

  if (request.method === 'GET' && path === '/api/settings/themes/spec') {
    return controller.themeSpec();
  }

  const themeAssetsMatch = path.match(/^\/api\/settings\/themes\/([^/]+)\/assets$/);
  if (themeAssetsMatch) {
    const themeId = decodeURIComponent(themeAssetsMatch[1]);
    if (request.method === 'POST' || request.method === 'PUT') {
      try {
        const body = await readJson();
        const result = await controller.upsertThemeAssets(request, themeId, body);
        return { status: result.status, body: result.body };
      } catch (err) {
        return { status: 400, body: { error: err instanceof Error ? err.message : 'Invalid request.' } };
      }
    }
    if (request.method === 'PATCH') {
      try {
        const body = await readJson();
        const result = await controller.moveThemeAsset(request, themeId, body);
        return { status: result.status, body: result.body };
      } catch (err) {
        return { status: 400, body: { error: err instanceof Error ? err.message : 'Invalid request.' } };
      }
    }
    if (request.method === 'DELETE') {
      try {
        const body = await readJson();
        const result = await controller.removeThemeAsset(request, themeId, body);
        return { status: result.status, body: result.body };
      } catch (err) {
        return { status: 400, body: { error: err instanceof Error ? err.message : 'Invalid request.' } };
      }
    }
  }

  const themeCloneMatch = path.match(/^\/api\/settings\/themes\/([^/]+)\/clone$/);
  if (themeCloneMatch && request.method === 'POST') {
    try {
      const body = await readJson();
      const result = await controller.cloneTheme(request, decodeURIComponent(themeCloneMatch[1]), body);
      return { status: result.status, body: result.body };
    } catch (err) {
      return { status: 400, body: { error: err instanceof Error ? err.message : 'Invalid request.' } };
    }
  }

  const themeDeleteMatch = path.match(/^\/api\/settings\/themes\/([^/]+)$/);
  if (themeDeleteMatch && request.method === 'DELETE') {
    try {
      const body = await readJson();
      const result = await controller.removeThemePack(request, decodeURIComponent(themeDeleteMatch[1]), body);
      return { status: result.status, body: result.body };
    } catch (err) {
      return { status: 400, body: { error: err instanceof Error ? err.message : 'Invalid request.' } };
    }
  }

  if (request.method === 'GET' && path === '/api/settings/providers') {
    const result = await controller.listProviders(request);
    return { status: result.status, body: result.body };
  }

  if (request.method === 'GET' && path === '/api/settings/credentials/export') {
    const result = await controller.exportCredentials(request);
    return { status: result.status, body: result.body };
  }

  if (request.method === 'POST' && path === '/api/settings/credentials/import') {
    const body = await request.json().catch(() => null);
    if (body === null || (typeof body !== 'object' && !Array.isArray(body))) {
      return { status: 400, body: { error: 'Request body must be a JSON object or array.' } };
    }
    const result = await controller.importCredentials(request, body);
    return { status: result.status, body: result.body };
  }

  if (request.method === 'GET' && path === '/api/settings/capabilities/overview') {
    const result = await controller.capabilityOverview(request);
    return { status: result.status, body: result.body };
  }

  if (request.method === 'POST' && path === '/api/settings/providers') {
    try {
      const body = await readJson();
      const result = await controller.upsertProvider(request, body);
      if (result.status >= 200 && result.status < 300) {
        await emitLifecycle({
          eventType: 'account_added',
          provider: String(body.provider || ''),
          accountAlias: String(body.alias || ''),
        });
      }
      return { status: result.status, body: result.body };
    } catch (err) {
      return { status: 400, body: { error: err instanceof Error ? err.message : 'Invalid request.' } };
    }
  }

  const testMatch = path.match(/^\/api\/settings\/providers\/([^/]+)\/([^/]+)\/test$/);
  if (testMatch && request.method === 'POST') {
    const result = await controller.testProvider(
      request,
      decodeURIComponent(testMatch[1]),
      decodeURIComponent(testMatch[2])
    );
    return { status: result.status, body: result.body };
  }

  const usageMatch = path.match(/^\/api\/settings\/providers\/([^/]+)\/([^/]+)\/usage$/);
  if (usageMatch && request.method === 'GET') {
    const capability = url.searchParams.get('capability') || undefined;
    const result = await controller.computeAccountUsage(
      request,
      decodeURIComponent(usageMatch[1]),
      decodeURIComponent(usageMatch[2]),
      capability
    );
    return { status: result.status, body: result.body };
  }

  const enabledMatch = path.match(/^\/api\/settings\/providers\/([^/]+)\/([^/]+)\/enabled$/);
  if (enabledMatch && request.method === 'PATCH') {
    try {
      const body = await readJson();
      const provider = decodeURIComponent(enabledMatch[1]);
      const alias = decodeURIComponent(enabledMatch[2]);
      const result = await controller.setEnabled(request, provider, alias, body.enabled);
      if (result.status >= 200 && result.status < 300) {
        await emitLifecycle({
          eventType: body.enabled === false ? 'account_disabled' : 'account_enabled',
          provider,
          accountAlias: alias,
        });
      }
      return { status: result.status, body: result.body };
    } catch (err) {
      return { status: 400, body: { error: err instanceof Error ? err.message : 'Invalid request.' } };
    }
  }

  const updateMatch = path.match(/^\/api\/settings\/providers\/([^/]+)\/([^/]+)$/);
  if (updateMatch && request.method === 'PATCH') {
    try {
      const body = await readJson();
      const provider = decodeURIComponent(updateMatch[1]);
      const alias = decodeURIComponent(updateMatch[2]);
      const result = await controller.updateProvider(request, provider, alias, body);
      if (result.status >= 200 && result.status < 300) {
        await emitLifecycle({
          eventType: 'account_updated',
          provider,
          accountAlias: alias,
        });
      }
      return { status: result.status, body: result.body };
    } catch (err) {
      return { status: 400, body: { error: err instanceof Error ? err.message : 'Invalid request.' } };
    }
  }

  const deleteMatch = path.match(/^\/api\/settings\/providers\/([^/]+)\/([^/]+)$/);
  if (deleteMatch && request.method === 'DELETE') {
    const provider = decodeURIComponent(deleteMatch[1]);
    const alias = decodeURIComponent(deleteMatch[2]);
    const result = await controller.deleteProvider(request, provider, alias);
    if (result.status >= 200 && result.status < 300) {
      await emitLifecycle({
        eventType: 'account_revoked',
        provider,
        accountAlias: alias,
      });
    }
    return { status: result.status, body: result.body };
  }

  if (request.method === 'POST' && path === '/api/settings/routing/evaluate') {
    try {
      const body = await readJson();
      const result = await controller.evaluateRouting(request, body);
      return { status: result.status, body: result.body };
    } catch (err) {
      return { status: 400, body: { error: err instanceof Error ? err.message : 'Invalid request.' } };
    }
  }

  if (request.method === 'POST' && path === '/api/settings/routing/execute') {
    try {
      const body = await readJson();
      const result = await controller.executeRouting(request, body);
      return { status: result.status, body: result.body };
    } catch (err) {
      return { status: 400, body: { error: err instanceof Error ? err.message : 'Invalid request.' } };
    }
  }

  if (request.method === 'GET' && path === '/api/settings/routing/executions') {
    const result = await controller.listRoutingExecutions(request);
    return { status: result.status, body: result.body };
  }

  if (request.method === 'GET' && path === '/api/settings/backups') {
    const result = await controller.listBackups(request);
    return { status: result.status, body: result.body };
  }

  if (request.method === 'POST' && path === '/api/settings/backups') {
    try {
      const body = await readJson();
      const result = await controller.upsertBackup(request, body);
      return { status: result.status, body: result.body };
    } catch (err) {
      return { status: 400, body: { error: err instanceof Error ? err.message : 'Invalid request.' } };
    }
  }

  const backupSyncMatch = path.match(/^\/api\/settings\/backups\/([^/]+)\/sync$/);
  if (backupSyncMatch && request.method === 'POST') {
    const result = await controller.syncBackup(request, decodeURIComponent(backupSyncMatch[1]));
    return { status: result.status, body: result.body };
  }

  const backupDeleteMatch = path.match(/^\/api\/settings\/backups\/([^/]+)$/);
  if (backupDeleteMatch && request.method === 'DELETE') {
    const result = await controller.deleteBackup(request, decodeURIComponent(backupDeleteMatch[1]));
    return { status: result.status, body: result.body };
  }

  return null;
}

export { headerValue, sameOriginRequest as isSameOriginRequest };
