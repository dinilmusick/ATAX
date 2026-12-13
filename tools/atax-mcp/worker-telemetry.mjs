/**
 * ATAX Cloudflare Worker Performance & 503 Instrumentation (Phase 4)
 *
 * Collects structured, secret-redacted telemetry for every Worker request and MCP operation:
 * - requestId, operation, executionMode (direct_delegated | direct_signed_operation | mediated | control_plane)
 * - provider, accountAlias
 * - workerDurationMs, subrequestCount, providerLatencyMs, grantIssuanceLatencyMs, contextPrepMs
 * - status, errorClass (specifically classifying 503 root causes without guessing)
 *
 * Security invariant: Never records authorization headers, bearer tokens, JWTs, signed URL
 * query strings, API keys, or raw request/response bodies.
 */

const MAX_RETAINED_EVENTS = 500;

const SECRET_KEY_RE = /(token|secret|password|apikey|api_key|authorization|cookie|jwt|signature|credential|x-amz-signature|sig|key)/i;
const SECRET_VALUE_RE = /\b(Bearer\s+[A-Za-z0-9._~+/=-]{8,}|gh[pousr]_[A-Za-z0-9_]{10,}|github_pat_[A-Za-z0-9_]{10,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|sb_secret_[A-Za-z0-9_-]{10,}|AIza[0-9A-Za-z_-]{20,})\b/g;

export function redactTelemetryValue(value) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    // Strip query strings from URLs so presigned parameters never leak into telemetry
    const strippedUrls = value.replace(/(https?:\/\/[^\s?#]+)\?[^\s#]*/gi, '$1?[REDACTED_QUERY]');
    return strippedUrls.replace(SECRET_VALUE_RE, '[REDACTED]');
  }
  if (Array.isArray(value)) {
    return value.map(redactTelemetryValue);
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SECRET_KEY_RE.test(k) ? '[REDACTED]' : redactTelemetryValue(v);
    }
    return out;
  }
  return value;
}

/**
 * Classify HTTP 503 and 5xx failures into concrete, actionable root-cause buckets
 * rather than treating all 503s as a single cause.
 */
export function classifyWorkerError({ status = 200, errorMessage = '', subrequestCount = 0, workerDurationMs = 0 }) {
  if (status < 400 && !errorMessage) return null;
  const msg = String(errorMessage || '').toLowerCase();

  if (status === 503 || msg.includes('503') || msg.includes('service unavailable')) {
    if (msg.includes('too many subrequests') || subrequestCount >= 45) {
      return '503_subrequest_budget_exhausted';
    }
    if (msg.includes('exceeded cpu') || msg.includes('cpu time') || workerDurationMs >= 25_000) {
      return '503_worker_cpu_or_wall_timeout';
    }
    if (msg.includes('exceeded memory') || msg.includes('memory limit')) {
      return '503_worker_memory_limit';
    }
    if (msg.includes('supabase') || msg.includes('postgrest') || msg.includes('postgres')) {
      return '503_upstream_supabase_unavailable';
    }
    if (msg.includes('upstream') || msg.includes('fetch failed') || msg.includes('timeout')) {
      return '503_upstream_provider_unavailable';
    }
    return '503_unclassified_service_unavailable';
  }
  if (status === 429 || msg.includes('rate limit') || msg.includes('too many requests')) {
    return '429_rate_limited';
  }
  if (status === 502 || status === 504) {
    return `${status}_upstream_gateway_error`;
  }
  if (status >= 500) {
    return '5xx_internal_error';
  }
  if (status >= 400) {
    return `4xx_client_error_${status}`;
  }
  return 'runtime_exception';
}

function percentile(sortedNumbers, p) {
  if (!sortedNumbers.length) return 0;
  const idx = Math.min(
    sortedNumbers.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedNumbers.length) - 1),
  );
  return Number(sortedNumbers[idx].toFixed(2));
}

export class WorkerTelemetryCollector {
  constructor({ maxEvents = MAX_RETAINED_EVENTS, now = () => Date.now() } = {}) {
    this.maxEvents = Math.max(10, maxEvents);
    this.now = now;
    this.events = [];
  }

  /**
   * Start a request timer handle to track subrequests, context prep, grant issuance, and provider latency.
   */
  startRequest({
    requestId,
    operation,
    executionMode = 'mediated',
    provider = null,
    accountAlias = null,
  }) {
    const startedAt = this.now();
    const state = {
      requestId: requestId || `req_${startedAt.toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      operation: String(operation || 'unknown'),
      executionMode: String(executionMode || 'mediated'),
      provider: provider ? String(provider) : null,
      accountAlias: accountAlias ? String(accountAlias) : null,
      subrequestCount: 0,
      providerLatencyMs: 0,
      grantIssuanceLatencyMs: 0,
      contextPrepMs: 0,
      startedAt,
    };

    return {
      requestId: state.requestId,
      recordSubrequest: (latencyMs = 0) => {
        state.subrequestCount += 1;
        if (Number.isFinite(latencyMs) && latencyMs > 0) {
          state.providerLatencyMs += latencyMs;
        }
      },
      recordGrantIssuance: (latencyMs) => {
        if (Number.isFinite(latencyMs) && latencyMs >= 0) {
          state.grantIssuanceLatencyMs += latencyMs;
        }
      },
      recordContextPrep: (latencyMs) => {
        if (Number.isFinite(latencyMs) && latencyMs >= 0) {
          state.contextPrepMs += latencyMs;
        }
      },
      setExecutionMode: (mode) => {
        state.executionMode = String(mode);
      },
      setProvider: (p, alias = null) => {
        state.provider = p ? String(p) : null;
        if (alias !== null) state.accountAlias = alias ? String(alias) : null;
      },
      finish: ({ status = 200, errorMessage = null } = {}) => {
        const workerDurationMs = Math.max(0, this.now() - state.startedAt);
        const errorClass = classifyWorkerError({
          status,
          errorMessage,
          subrequestCount: state.subrequestCount,
          workerDurationMs,
        });
        const event = {
          timestamp: new Date(this.now()).toISOString(),
          requestId: state.requestId,
          operation: state.operation,
          executionMode: state.executionMode,
          provider: state.provider,
          accountAlias: state.accountAlias,
          workerDurationMs: Number(workerDurationMs.toFixed(2)),
          subrequestCount: state.subrequestCount,
          providerLatencyMs: Number(state.providerLatencyMs.toFixed(2)),
          grantIssuanceLatencyMs: Number(state.grantIssuanceLatencyMs.toFixed(2)),
          contextPrepMs: Number(state.contextPrepMs.toFixed(2)),
          status,
          errorClass,
          errorMessage: errorMessage ? redactTelemetryValue(String(errorMessage)).slice(0, 300) : null,
        };
        this.record(event);
        return event;
      },
    };
  }

  record(event) {
    const sanitized = redactTelemetryValue(event);
    this.events.push(sanitized);
    if (this.events.length > this.maxEvents) {
      this.events.splice(0, this.events.length - this.maxEvents);
    }
    return sanitized;
  }

  listEvents({ limit = 50, provider = null, executionMode = null, onlyErrors = false } = {}) {
    let filtered = this.events;
    if (provider) filtered = filtered.filter((e) => e.provider === provider);
    if (executionMode) filtered = filtered.filter((e) => e.executionMode === executionMode);
    if (onlyErrors) filtered = filtered.filter((e) => e.status >= 400 || e.errorClass);
    return filtered.slice(-Math.max(1, Math.min(limit, this.maxEvents)));
  }

  summarize({ provider = null, executionMode = null } = {}) {
    let filtered = this.events;
    if (provider) filtered = filtered.filter((e) => e.provider === provider);
    if (executionMode) filtered = filtered.filter((e) => e.executionMode === executionMode);

    const durations = filtered.map((e) => Number(e.workerDurationMs || 0)).sort((a, b) => a - b);
    const subrequests = filtered.map((e) => Number(e.subrequestCount || 0));
    const totalSubrequests = subrequests.reduce((acc, n) => acc + n, 0);

    const byMode = {};
    const byStatus = {};
    const byErrorClass = {};
    let count503 = 0;

    for (const e of filtered) {
      byMode[e.executionMode] = (byMode[e.executionMode] || 0) + 1;
      const statusBucket = String(e.status || 0);
      byStatus[statusBucket] = (byStatus[statusBucket] || 0) + 1;
      if (e.status === 503) count503 += 1;
      if (e.errorClass) {
        byErrorClass[e.errorClass] = (byErrorClass[e.errorClass] || 0) + 1;
      }
    }

    return {
      totalRequests: filtered.length,
      error503Count: count503,
      error503Rate: filtered.length ? Number((count503 / filtered.length).toFixed(4)) : 0,
      avgSubrequestsPerRequest: filtered.length
        ? Number((totalSubrequests / filtered.length).toFixed(2))
        : 0,
      maxSubrequestsInSingleRequest: subrequests.length ? Math.max(...subrequests) : 0,
      workerDurationMs: {
        p50: percentile(durations, 50),
        p95: percentile(durations, 95),
        p99: percentile(durations, 99),
        max: durations.length ? durations[durations.length - 1] : 0,
      },
      byExecutionMode: byMode,
      byStatus,
      byErrorClass,
    };
  }

  reset() {
    this.events.length = 0;
  }
}

export const globalWorkerTelemetry = new WorkerTelemetryCollector();
