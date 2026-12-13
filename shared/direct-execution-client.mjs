/**
 * ATAX MCP Client Direct Execution Library (Phase 3)
 *
 * Enables MCP clients and external agents to:
 * 1. Discover whether a provider operation supports direct delegated execution (Mode A),
 *    direct signed-operation execution (Mode B), or requires mediated execution (Mode C).
 * 2. Request a short-lived provider-native grant from ATAX control plane once.
 * 3. Cache reusable timed grants locally in memory (never written to disk, Cortex, or logs)
 *    for the authorized window and execute rapid sequences of direct provider HTTP calls
 *    without round-tripping through the Cloudflare Worker on every operation.
 * 4. Automatically renew renewable grants when nearing expiration, revoke grants on demand,
 *    and fall back transparently to mediated ATAX execution when direct mode is unavailable.
 */

import {
  EXECUTION_MODES,
  findProviderCapability,
  listProviderCapabilities,
} from './provider-capability-registry.mjs';

const DEFAULT_RENEWAL_BUFFER_MS = 15_000;
const DEFAULT_MAX_CACHED_GRANTS = 128;

function normalizeMethod(method) {
  return String(method || 'GET').trim().toUpperCase();
}

function buildCacheKey({ provider, operation, resource, accountAlias = '', actorId = '' }) {
  return [
    String(provider || '').toLowerCase(),
    String(operation || '').toLowerCase(),
    String(resource || ''),
    String(accountAlias || '').toLowerCase(),
    String(actorId || ''),
  ].join('::');
}

function isGrantUsable(entry, nowMs, renewalBufferMs = 0) {
  if (!entry || entry.revoked) return false;
  const expiresAtMs = Date.parse(entry.grant.expiresAt);
  if (!Number.isFinite(expiresAtMs)) return false;
  if (nowMs >= expiresAtMs - renewalBufferMs) return false;
  const maxUses = entry.grant.maxUses;
  if (typeof maxUses === 'number' && maxUses > 0 && entry.localUseCount >= maxUses) {
    return false;
  }
  return true;
}

function joinUrl(base, path = '') {
  if (!path) return base;
  if (/^https?:\/\//i.test(path)) return path;
  const normalizedBase = base.endsWith('/') ? base.slice(0, -1) : base;
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${normalizedBase}${normalizedPath}`;
}

export class DirectExecutionClient {
  /**
   * @param {object} options
   * @param {(req: object) => Promise<object>} options.requestGrant - Control-plane grant issuer (e.g. MCP tool or HTTP call to ATAX)
   * @param {(grantId: string, req?: object) => Promise<object>} [options.renewGrant] - Control-plane grant renewer
   * @param {(grantId: string, reason?: string) => Promise<object>} [options.revokeGrant] - Control-plane grant revoker
   * @param {(req: object) => Promise<object>} [options.executeMediated] - Mediated ATAX Worker fallback executor
   * @param {typeof fetch} [options.fetchImpl] - Fetch implementation for direct provider HTTP calls
   * @param {() => number} [options.now] - Clock function returning epoch ms
   * @param {number} [options.renewalBufferMs] - Proactive renewal window before expiry
   * @param {number} [options.maxCachedGrants] - Bounded in-memory grant cache size
   * @param {(event: object) => void} [options.onTelemetry] - Optional secret-free client telemetry callback
   */
  constructor(options = {}) {
    if (typeof options.requestGrant !== 'function') {
      throw new Error('DirectExecutionClient requires a requestGrant control-plane callback.');
    }
    this.requestGrant = options.requestGrant;
    this.renewGrant = options.renewGrant || null;
    this.revokeGrant = options.revokeGrant || null;
    this.executeMediated = options.executeMediated || null;
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.now = options.now || (() => Date.now());
    this.renewalBufferMs = Number.isFinite(options.renewalBufferMs)
      ? Math.max(0, options.renewalBufferMs)
      : DEFAULT_RENEWAL_BUFFER_MS;
    this.maxCachedGrants = Number.isFinite(options.maxCachedGrants)
      ? Math.max(1, options.maxCachedGrants)
      : DEFAULT_MAX_CACHED_GRANTS;
    this.onTelemetry = typeof options.onTelemetry === 'function' ? options.onTelemetry : null;

    /** @type {Map<string, { grant: object, localUseCount: number, revoked: boolean, cachedAtMs: number }>} */
    this.grantCache = new Map();
    this.stats = {
      directCalls: 0,
      signedCalls: 0,
      mediatedCalls: 0,
      grantIssuances: 0,
      grantCacheHits: 0,
      grantRenewals: 0,
      grantRevocations: 0,
      fallbackCount: 0,
    };
  }

  /**
   * Discover capabilities from the canonical Provider Capability Registry.
   */
  discoverCapabilities(filters = {}) {
    return listProviderCapabilities(filters);
  }

  /**
   * Determine the recommended execution mode for a provider operation before calling ATAX.
   */
  resolveExecutionMode(provider, operation) {
    const cap = findProviderCapability(provider, operation);
    if (!cap) {
      return {
        mode: EXECUTION_MODES.MEDIATED,
        capability: null,
        reason: `Operation "${provider}:${operation}" is not registered for direct delegation; defaulting to mediated execution.`,
      };
    }
    return {
      mode: cap.defaultMode,
      capability: cap,
      reason:
        cap.defaultMode === EXECUTION_MODES.MEDIATED
          ? cap.grantRequirements?.securityBoundary || 'Provider operation requires server-side mediation.'
          : `Provider supports ${cap.defaultMode} via ${cap.requiredAccountIdentity || cap.defaultMode}.`,
    };
  }

  /**
   * Obtain a usable grant from local cache, proactively renew if near expiry, or request a fresh grant.
   */
  async acquireGrant(request) {
    const cacheKey = buildCacheKey(request);
    const nowMs = this.now();
    const existing = this.grantCache.get(cacheKey);

    if (existing && isGrantUsable(existing, nowMs, this.renewalBufferMs)) {
      this.stats.grantCacheHits += 1;
      return { grant: existing.grant, cacheHit: true, renewed: false };
    }

    if (
      existing &&
      !existing.revoked &&
      existing.grant?.renewable &&
      typeof this.renewGrant === 'function' &&
      isGrantUsable(existing, nowMs, 0)
    ) {
      try {
        const renewed = await this.renewGrant(existing.grant.grantId, {
          ttlSeconds: request.ttlSeconds,
          actorId: request.actorId,
        });
        if (renewed && renewed.grantId) {
          this.stats.grantRenewals += 1;
          this.#putCache(cacheKey, {
            grant: renewed,
            localUseCount: 0,
            revoked: false,
            cachedAtMs: nowMs,
          });
          return { grant: renewed, cacheHit: false, renewed: true };
        }
      } catch {
        // Renewal failed; fall through to fresh issuance.
        this.grantCache.delete(cacheKey);
      }
    }

    const issued = await this.requestGrant(request);
    this.stats.grantIssuances += 1;
    if (issued && issued.grantId && issued.mode !== EXECUTION_MODES.MEDIATED) {
      this.#putCache(cacheKey, {
        grant: issued,
        localUseCount: 0,
        revoked: false,
        cachedAtMs: nowMs,
      });
    }
    return { grant: issued, cacheHit: false, renewed: false };
  }

  /**
   * Execute a provider operation using the safest viable execution mode:
   * - Mode A (direct_delegated) or Mode B (direct_signed_operation): acquire/reuse grant, call provider directly.
   * - Mode C (mediated) or direct failure with fallback enabled: route to ATAX mediated executor.
   */
  async execute(params) {
    const {
      provider,
      operation,
      resource,
      method = 'GET',
      path = '',
      headers = {},
      body,
      accountAlias,
      actorId,
      ttlSeconds,
      maxUses,
      renewable = true,
      allowMediatedFallback = true,
      mediatedPayload,
    } = params;

    const startedAt = this.now();
    const normalizedMethod = normalizeMethod(method);
    const resolution = this.resolveExecutionMode(provider, operation);

    if (resolution.mode === EXECUTION_MODES.MEDIATED) {
      return this.#runMediated({
        params,
        startedAt,
        reason: resolution.reason,
        fallback: false,
      });
    }

    let grantResult;
    try {
      grantResult = await this.acquireGrant({
        provider,
        operation,
        resource,
        methods: [normalizedMethod],
        accountAlias,
        actorId,
        ttlSeconds,
        maxUses,
        renewable,
      });
    } catch (err) {
      if (allowMediatedFallback && typeof this.executeMediated === 'function') {
        this.stats.fallbackCount += 1;
        return this.#runMediated({
          params,
          startedAt,
          reason: `Grant issuance failed (${err instanceof Error ? err.message : String(err)}); falling back to mediated execution.`,
          fallback: true,
        });
      }
      throw err;
    }

    const grant = grantResult.grant;
    if (!grant || grant.mode === EXECUTION_MODES.MEDIATED || !grant.authorization) {
      return this.#runMediated({
        params,
        startedAt,
        reason: grant?.mediationReason || 'Control plane selected mediated execution.',
        fallback: true,
      });
    }

    // Validate method against grant
    if (
      Array.isArray(grant.allowedMethods) &&
      grant.allowedMethods.length > 0 &&
      !grant.allowedMethods.map(normalizeMethod).includes(normalizedMethod)
    ) {
      throw new Error(
        `HTTP method "${normalizedMethod}" is not authorized by grant ${grant.grantId} (allowed: ${grant.allowedMethods.join(', ')}).`,
      );
    }

    // Build direct provider request
    const targetUrl =
      grant.authorization.signedUrl ||
      joinUrl(grant.endpoint, path);

    const requestHeaders = {
      ...(grant.authorization.headers || {}),
      ...headers,
    };

    const fetchOptions = {
      method: normalizedMethod,
      headers: requestHeaders,
    };
    if (body !== undefined && normalizedMethod !== 'GET' && normalizedMethod !== 'HEAD') {
      fetchOptions.body =
        typeof body === 'string' || body instanceof Uint8Array || body instanceof ArrayBuffer
          ? body
          : JSON.stringify(body);
      if (!requestHeaders['Content-Type'] && !requestHeaders['content-type'] && typeof body === 'object' && !(body instanceof Uint8Array) && !(body instanceof ArrayBuffer)) {
        fetchOptions.headers['Content-Type'] = 'application/json';
      }
    }

    const providerStart = this.now();
    const response = await this.fetchImpl(targetUrl, fetchOptions);
    const providerLatencyMs = Math.max(0, this.now() - providerStart);

    // Update local use count and evict single-use grants immediately
    const cacheKey = buildCacheKey({ provider, operation, resource, accountAlias, actorId });
    const cached = this.grantCache.get(cacheKey);
    if (cached && cached.grant.grantId === grant.grantId) {
      cached.localUseCount += 1;
      if (typeof grant.maxUses === 'number' && grant.maxUses > 0 && cached.localUseCount >= grant.maxUses) {
        this.grantCache.delete(cacheKey);
      }
    }

    const isSignedMode = grant.mode === EXECUTION_MODES.DIRECT_SIGNED_OPERATION || Boolean(grant.authorization.signedUrl);
    if (isSignedMode) {
      this.stats.signedCalls += 1;
    } else {
      this.stats.directCalls += 1;
    }

    const totalLatencyMs = Math.max(0, this.now() - startedAt);
    this.#emitTelemetry({
      provider,
      operation,
      executionMode: isSignedMode ? EXECUTION_MODES.DIRECT_SIGNED_OPERATION : EXECUTION_MODES.DIRECT_DELEGATED,
      grantId: grant.grantId,
      cacheHit: grantResult.cacheHit,
      renewed: grantResult.renewed,
      status: response.status,
      ok: response.ok,
      providerLatencyMs,
      totalLatencyMs,
      workerInvocations: grantResult.cacheHit ? 0 : 1,
    });

    return {
      mode: isSignedMode ? EXECUTION_MODES.DIRECT_SIGNED_OPERATION : EXECUTION_MODES.DIRECT_DELEGATED,
      grantId: grant.grantId,
      cacheHit: grantResult.cacheHit,
      status: response.status,
      ok: response.ok,
      response,
      providerLatencyMs,
      totalLatencyMs,
      workerInvocations: grantResult.cacheHit ? 0 : 1,
      mediatedPayloadUsed: false,
      ...(mediatedPayload ? {} : {}),
    };
  }

  /**
   * Revoke a grant both in the local cache and on the ATAX control plane.
   */
  async revoke(grantId, reason = 'client_requested') {
    for (const [key, entry] of this.grantCache.entries()) {
      if (entry.grant?.grantId === grantId) {
        entry.revoked = true;
        this.grantCache.delete(key);
      }
    }
    this.stats.grantRevocations += 1;
    if (typeof this.revokeGrant === 'function') {
      return this.revokeGrant(grantId, reason);
    }
    return { grantId, revoked: true, reason };
  }

  /**
   * Clear all cached grants from client memory (e.g. on session end or logout).
   */
  clearCache() {
    this.grantCache.clear();
  }

  getStats() {
    return {
      ...this.stats,
      cachedGrantCount: this.grantCache.size,
    };
  }

  #putCache(key, entry) {
    if (this.grantCache.size >= this.maxCachedGrants && !this.grantCache.has(key)) {
      const oldestKey = this.grantCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.grantCache.delete(oldestKey);
      }
    }
    this.grantCache.set(key, entry);
  }

  async #runMediated({ params, startedAt, reason, fallback }) {
    if (typeof this.executeMediated !== 'function') {
      throw new Error(`Mediated execution required (${reason}), but no executeMediated handler was configured.`);
    }
    const result = await this.executeMediated({
      provider: params.provider,
      operation: params.operation,
      resource: params.resource,
      method: normalizeMethod(params.method),
      path: params.path,
      body: params.body,
      accountAlias: params.accountAlias,
      actorId: params.actorId,
      payload: params.mediatedPayload,
    });
    this.stats.mediatedCalls += 1;
    const totalLatencyMs = Math.max(0, this.now() - startedAt);
    this.#emitTelemetry({
      provider: params.provider,
      operation: params.operation,
      executionMode: EXECUTION_MODES.MEDIATED,
      fallback,
      reason,
      status: result?.status ?? 200,
      ok: result?.ok ?? true,
      totalLatencyMs,
      workerInvocations: 1,
    });
    return {
      mode: EXECUTION_MODES.MEDIATED,
      fallback,
      reason,
      result,
      totalLatencyMs,
      workerInvocations: 1,
    };
  }

  #emitTelemetry(event) {
    if (!this.onTelemetry) return;
    try {
      this.onTelemetry(event);
    } catch {
      // Never fail execution due to telemetry sink errors.
    }
  }
}

export function createDirectExecutionClient(options) {
  return new DirectExecutionClient(options);
}
