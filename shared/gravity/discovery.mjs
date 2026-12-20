/**
 * ATAX Gravity Engine — Provider-Independent Resource Discovery Registry
 *
 * Discovers normalized ResourceDescriptors from pluggable, vendor-neutral
 * ResourceSource adapters with parallel execution, per-source timeouts,
 * fault isolation, deterministic deduplication, schema quarantine, and TTL cache.
 */

import {
  GRAVITY_DOMAIN_LIST,
  normalizeResourceDescriptor,
  parseTimestampMs,
  validateResourceDescriptor,
} from './contract.mjs';

const DEFAULT_SOURCE_TIMEOUT_MS = 5000;
const DEFAULT_CACHE_TTL_MS = 0;

function withTimeout(promise, timeoutMs, label) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise;
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`Discovery source "${label}" timed out after ${timeoutMs}ms.`);
      err.code = 'DISCOVERY_TIMEOUT';
      reject(err);
    }, timeoutMs);
    if (typeof timer?.unref === 'function') timer.unref();
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer !== null) clearTimeout(timer);
  });
}

function sourceMatchesDomain(source, domain) {
  if (!domain) return true;
  if (!Array.isArray(source.domains) || source.domains.length === 0) return true;
  return source.domains.includes('*') || source.domains.includes(domain);
}

/**
 * Create a provider-independent ResourceDiscoveryRegistry.
 */
export function createResourceDiscoveryRegistry(options = {}) {
  const clock = typeof options.clock === 'function' ? options.clock : () => Date.now();
  const defaultTimeoutMs = Number.isFinite(options.defaultTimeoutMs)
    ? options.defaultTimeoutMs
    : DEFAULT_SOURCE_TIMEOUT_MS;
  const cacheTtlMs = Number.isFinite(options.cacheTtlMs) && options.cacheTtlMs > 0
    ? options.cacheTtlMs
    : DEFAULT_CACHE_TTL_MS;

  /** @type {Map<string, object>} */
  const sources = new Map();
  /** @type {Map<string, { expiresAt: number, report: object }>} */
  const cache = new Map();

  function registerSource(source) {
    if (!source || typeof source !== 'object') {
      throw new TypeError('Discovery source must be an object.');
    }
    if (typeof source.id !== 'string' || !source.id.trim()) {
      throw new TypeError('Discovery source requires a non-empty string id.');
    }
    if (typeof source.discover !== 'function') {
      throw new TypeError(`Discovery source "${source.id}" requires a discover(query, context) function.`);
    }
    const id = source.id.trim();
    const domains = Array.isArray(source.domains)
      ? source.domains.filter((d) => d === '*' || GRAVITY_DOMAIN_LIST.includes(d))
      : ['*'];
    const entry = Object.freeze({
      id,
      domains: Object.freeze(domains.length > 0 ? domains : ['*']),
      priority: Number.isFinite(source.priority) ? source.priority : 0,
      timeoutMs: Number.isFinite(source.timeoutMs) ? source.timeoutMs : defaultTimeoutMs,
      discover: source.discover,
    });
    sources.set(id, entry);
    cache.clear();
    return entry;
  }

  function unregisterSource(sourceId) {
    const deleted = sources.delete(sourceId);
    if (deleted) cache.clear();
    return deleted;
  }

  function listSources() {
    return Array.from(sources.values())
      .map(({ id, domains, priority, timeoutMs }) => ({ id, domains, priority, timeoutMs }))
      .sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
  }

  function clearCache() {
    cache.clear();
  }

  /**
   * Discover resources across all matching registered sources plus optional inline candidates.
   * Returns a deterministic DiscoveryReport with deduplicated valid resources,
   * quarantined invalid resources, and per-source errors.
   */
  async function discover(query = {}, context = {}) {
    const now = clock();
    const domain = query?.domain ?? null;
    const bypassCache = context?.bypassCache === true || query?.refresh === true;
    const inlineCandidates = Array.isArray(query?.inlineCandidates) ? query.inlineCandidates : [];
    const cacheKey = inlineCandidates.length === 0 ? `${domain ?? '*'}:${query?.cacheKey ?? 'default'}` : null;

    if (!bypassCache && cacheTtlMs > 0 && cacheKey) {
      const cached = cache.get(cacheKey);
      if (cached && cached.expiresAt > now) {
        return {
          ...cached.report,
          cacheHit: true,
        };
      }
    }

    const matchingSources = Array.from(sources.values())
      .filter((s) => sourceMatchesDomain(s, domain))
      .sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));

    const sourceErrors = [];
    const rawEntries = [];

    // Inline candidates have highest source priority so caller-supplied snapshots win deterministically.
    for (const candidate of inlineCandidates) {
      rawEntries.push({
        raw: candidate,
        sourceId: 'inline',
        sourcePriority: Number.MAX_SAFE_INTEGER,
      });
    }

    const results = await Promise.allSettled(
      matchingSources.map(async (source) => {
        const started = clock();
        const items = await withTimeout(
          Promise.resolve(source.discover({ domain, ...query }, { now, ...context })),
          source.timeoutMs,
          source.id,
        );
        return {
          source,
          durationMs: Math.max(0, clock() - started),
          items: Array.isArray(items) ? items : [],
        };
      }),
    );

    const sourcesQueried = [];
    for (let i = 0; i < matchingSources.length; i += 1) {
      const source = matchingSources[i];
      const settled = results[i];
      if (settled.status === 'fulfilled') {
        sourcesQueried.push({
          id: source.id,
          status: 'ok',
          count: settled.value.items.length,
          durationMs: settled.value.durationMs,
        });
        for (const item of settled.value.items) {
          rawEntries.push({
            raw: item,
            sourceId: source.id,
            sourcePriority: source.priority,
          });
        }
      } else {
        const err = settled.reason;
        const message = err instanceof Error ? err.message : String(err);
        const code = err?.code || 'DISCOVERY_SOURCE_ERROR';
        sourcesQueried.push({
          id: source.id,
          status: 'error',
          code,
          error: message,
        });
        sourceErrors.push({
          sourceId: source.id,
          code,
          message,
        });
      }
    }

    const invalidResources = [];
    /** @type {Map<string, { resource: object, sourcePriority: number, discoveredAt: number, sourceId: string }>} */
    const deduped = new Map();

    for (const entry of rawEntries) {
      const check = validateResourceDescriptor(entry.raw);
      if (!check.valid) {
        invalidResources.push({
          sourceId: entry.sourceId,
          id: typeof entry.raw?.id === 'string' ? entry.raw.id : null,
          errors: check.errors,
        });
        continue;
      }

      const normalized = normalizeResourceDescriptor({
        ...entry.raw,
        sourceId: entry.raw.sourceId ?? entry.sourceId,
        discoveredAt: entry.raw.discoveredAt ?? now,
      });

      const discoveredAt = parseTimestampMs(normalized.discoveredAt) ?? 0;
      const existing = deduped.get(normalized.id);
      if (!existing) {
        deduped.set(normalized.id, {
          resource: normalized,
          sourcePriority: entry.sourcePriority,
          discoveredAt,
          sourceId: entry.sourceId,
        });
      } else {
        const shouldReplace =
          entry.sourcePriority > existing.sourcePriority ||
          (entry.sourcePriority === existing.sourcePriority && discoveredAt > existing.discoveredAt) ||
          (entry.sourcePriority === existing.sourcePriority &&
            discoveredAt === existing.discoveredAt &&
            entry.sourceId.localeCompare(existing.sourceId) < 0);
        if (shouldReplace) {
          deduped.set(normalized.id, {
            resource: normalized,
            sourcePriority: entry.sourcePriority,
            discoveredAt,
            sourceId: entry.sourceId,
          });
        }
      }
    }

    const resources = Array.from(deduped.values())
      .map((entry) => entry.resource)
      .sort((a, b) => a.id.localeCompare(b.id));

    const report = {
      discoveredAt: new Date(now).toISOString(),
      domain,
      cacheHit: false,
      totalDiscovered: resources.length,
      resources,
      invalidResources,
      sourcesQueried,
      sourceErrors,
    };

    if (cacheTtlMs > 0 && cacheKey && sourceErrors.length === 0) {
      cache.set(cacheKey, {
        expiresAt: now + cacheTtlMs,
        report,
      });
    }

    return report;
  }

  if (Array.isArray(options.sources)) {
    for (const source of options.sources) {
      registerSource(source);
    }
  }

  return {
    registerSource,
    unregisterSource,
    listSources,
    clearCache,
    discover,
  };
}
