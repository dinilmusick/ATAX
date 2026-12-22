/**
 * Automated AI Inference Live Provider Discovery, Model Readiness & Availability Verification.
 *
 * Pipeline:
 *   Stage A (Discovery): Enumerates configured inference provider accounts, checks auth/reachability,
 *     fetches live model catalogues via `listInferenceModels`, normalizes IDs, classifies chat vs
 *     non-chat modalities, and explicitly records unsupported catalogue endpoints without ever
 *     treating provider defaults as verified discovered models.
 *   Stage B (Inference Verification): Sends a deterministic live readiness prompt to each discovered
 *     chat-capable `providerId + accountAlias + runtimeModelId`, validates a non-empty completion,
 *     measures latency, classifies HTTP/provider failures with secret redaction, and persists
 *     freshness-stamped readiness to `atax_intelligence_models.provider_model_metadata` and account
 *     health snapshots via `atax_mcp_upsert_capability_usage_v1`.
 */
import {
  AI_PROVIDER_ENDPOINTS,
  INFERENCE_PROVIDER_IDS,
  callInferenceProvider,
  configuredInferenceAccounts,
} from './inference-tools.mjs';
import { listInferenceModels } from './provider-adapters.mjs';
import { isOwnerPrincipal } from './provider-accounts.mjs';
import { openControlPlaneLedger, parseDataApiConfig } from './data-api-ledger.mjs';
import { redactSecretFields } from '../../shared/capability-workflow-contract.mjs';

export const READINESS_PROMPT_TEMPLATE =
  "this is a test message. Respond with '{model_name} is ready!' if you can read this message";

export const READINESS_STATUSES = Object.freeze([
  'untested',
  'ready',
  'stale',
  'unavailable',
  'entitlement_denied',
  'auth_failed',
  'rate_limited',
  'quota_exhausted',
  'timeout',
  'provider_error',
]);

export const DEFAULT_READINESS_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

const NON_CHAT_MODEL_PATTERN =
  /(embed|embedding|tts|whisper|stt|transcrib|speech|audio|imagen|veo|lyria|video|image-gen|image-preview|-image(?:\b|-)|computer-use|antigravity|native-audio|robotics|deep-research|flux|sdxl|stable-diffusion|diffusion|dall-e|rerank|moderation|shieldgemma|prompt-guard|llama-guard|guard|bark|kokoro|chatterbox|suno|music|:batch|aqa$|text-bison|chat-bison|code-bison|bge-|e5-|nomic-embed)/i;

const DEFAULT_MAX_MODELS_PER_PROVIDER = 12;
const DEFAULT_SINGLE_PROVIDER_MAX_MODELS = 25;
const DEFAULT_CONCURRENCY = 4;
const DEFAULT_PROBE_TIMEOUT_MS = 12000;

function generateTraceId() {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `neura_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    }
  } catch {
    // Fallback below
  }
  return `neura_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Redacts raw tokens, bearer headers, and known provider API key patterns from diagnostic strings.
 */
export function sanitizeDiagnosticText(text, secretTokens = []) {
  let out = String(text || '').trim();
  if (!out) return '';
  for (const secret of Array.isArray(secretTokens) ? secretTokens : []) {
    const clean = typeof secret === 'string' ? secret.trim() : '';
    if (clean.length >= 6) {
      out = out.split(clean).join('[REDACTED]');
    }
  }
  out = out.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}\b/gi, '$1[REDACTED]');
  out = out.replace(/\b(x-goog-api-key|x-api-key|authorization)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]');
  out = out.replace(
    /\b(sk-[A-Za-z0-9_-]{8,}|gsk_[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{12,}|hf_[A-Za-z0-9_-]{8,}|csk-[A-Za-z0-9_-]{8,}|nvapi-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9_-]{12,}|sbp_[A-Za-z0-9_-]{12,})\b/g,
    '[REDACTED]'
  );
  return out.slice(0, 260);
}

/**
 * Classifies any provider/HTTP/network/validation failure into the canonical redacted ProviderFailure shape.
 */
export function classifyProviderFailure({
  providerId = null,
  accountAlias = null,
  modelId = null,
  stage = 'inference_probe',
  err = null,
  httpStatus = null,
  code = null,
  message = null,
  testedAt = new Date().toISOString(),
  traceId = null,
  secretTokens = [],
} = {}) {
  const status = Number.isFinite(Number(httpStatus ?? err?.status ?? err?.httpStatus))
    ? Number(httpStatus ?? err?.status ?? err?.httpStatus)
    : null;
  const rawMessage = String(message || err?.message || err || 'Provider operation failed');
  const lower = rawMessage.toLowerCase();

  const providerErrorCode = err?.providerErrorCode ?? err?.errorCode ?? null;
  const providerErrorCodeStr = providerErrorCode !== null && providerErrorCode !== undefined ? String(providerErrorCode) : '';
  const isEntitlementDenied =
    providerErrorCodeStr === '5035' ||
    /\b5035\b/.test(rawMessage) ||
    lower.includes('workers free') ||
    lower.includes('free plan') ||
    lower.includes('not available on your plan') ||
    lower.includes('requires a paid plan') ||
    lower.includes('plan entitlement') ||
    lower.includes('upgrade your plan');

  let readinessStatus = 'provider_error';
  let errorCode = code || 'PROVIDER_ERROR';
  let retryable = false;
  let rateLimited = false;
  let quotaExhausted = false;
  let entitlementDenied = false;
  let timeout = false;

  if (isEntitlementDenied) {
    readinessStatus = 'entitlement_denied';
    errorCode = code || 'ENTITLEMENT_DENIED';
    retryable = false;
    entitlementDenied = true;
  } else if (
    err?.name === 'AbortError' ||
    status === 408 ||
    status === 504 ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('aborted')
  ) {
    readinessStatus = 'timeout';
    errorCode = code || 'PROVIDER_TIMEOUT';
    retryable = true;
    timeout = true;
  } else if (
    status === 401 ||
    status === 403 ||
    lower.includes('unauthorized') ||
    lower.includes('invalid api key') ||
    lower.includes('invalid_api_key') ||
    lower.includes('revoked') ||
    lower.includes('authentication') ||
    lower.includes('missing credentials')
  ) {
    readinessStatus = 'auth_failed';
    errorCode = code || 'AUTH_FAILED';
    retryable = false;
  } else if (
    status === 402 ||
    lower.includes('quota') ||
    lower.includes('insufficient_quota') ||
    lower.includes('insufficient balance') ||
    lower.includes('credit') ||
    lower.includes('billing') ||
    lower.includes('payment required')
  ) {
    readinessStatus = 'quota_exhausted';
    errorCode = code || 'QUOTA_EXHAUSTED';
    retryable = false;
    quotaExhausted = true;
  } else if (status === 429 || lower.includes('rate limit') || lower.includes('too many requests')) {
    readinessStatus = 'rate_limited';
    errorCode = code || 'RATE_LIMITED';
    retryable = true;
    rateLimited = true;
  } else if (
    status === 404 ||
    status === 400 ||
    lower.includes('model not found') ||
    lower.includes('does not exist') ||
    lower.includes('empty response') ||
    lower.includes('empty completion') ||
    lower.includes('empty text') ||
    lower.includes('returned empty') ||
    lower.includes('unexpected readiness response') ||
    lower.includes('malformed') ||
    lower.includes('not chat-capable')
  ) {
    readinessStatus = 'unavailable';
    errorCode =
      code ||
      (lower.includes('empty')
        ? 'EMPTY_COMPLETION'
        : lower.includes('malformed')
          ? 'MALFORMED_RESPONSE'
          : status === 404
            ? 'MODEL_NOT_FOUND'
            : 'MODEL_UNAVAILABLE');
    retryable = false;
  } else if (status !== null && status >= 500) {
    readinessStatus = 'provider_error';
    errorCode = code || `PROVIDER_HTTP_${status}`;
    retryable = true;
  } else {
    readinessStatus = 'provider_error';
    errorCode = code || 'PROVIDER_ERROR';
    retryable = lower.includes('network') || lower.includes('fetch') || lower.includes('unreachable');
  }

  return {
    code: String(errorCode),
    stage: String(stage || 'inference_probe'),
    readinessStatus,
    providerId: providerId ? String(providerId).trim().toLowerCase() : (err?.providerId ? String(err.providerId).trim().toLowerCase() : null),
    accountAlias: accountAlias ? String(accountAlias).trim().toUpperCase() : (err?.alias ? String(err.alias).trim().toUpperCase() : null),
    modelId: modelId ? String(modelId).trim() : (err?.model ? String(err.model).trim() : null),
    httpStatus: status,
    ...(providerErrorCode !== null && providerErrorCode !== undefined ? { providerErrorCode } : {}),
    retryable,
    rateLimited,
    quotaExhausted,
    entitlementDenied,
    timeout,
    message: sanitizeDiagnosticText(rawMessage, secretTokens),
    testedAt,
    traceId: traceId || null,
  };
}

export function buildReadinessPrompt(modelName) {
  const cleanName = String(modelName || '').trim() || 'model';
  return `this is a test message. Respond with '${cleanName} is ready!' if you can read this message`;
}

export function isChatCapableModelRow(row) {
  if (!row || typeof row !== 'object') return false;
  if (row.enabled === false) return false;
  if (row.chatCapable === false) return false;
  const modelId = String(row.model_id || row.modelId || '').trim();
  const runtimeId = String(row.runtime_model_id || row.runtimeModelId || '').trim();
  const displayName = String(row.display_name || row.displayName || '').trim();
  const combined = `${modelId} ${runtimeId} ${displayName}`;
  if (!combined.trim()) return false;
  if (NON_CHAT_MODEL_PATTERN.test(combined)) return false;

  const caps = Array.isArray(row.capabilities) ? row.capabilities.map((c) => String(c).toLowerCase()) : [];
  if (
    caps.length > 0 &&
    caps.every((c) =>
      ['embedding', 'embeddings', 'tts', 'stt', 'audio', 'image', 'image_generation', 'video', 'rerank', 'moderation'].includes(c)
    )
  ) {
    return false;
  }
  return true;
}

export function verifyReadinessReply(replyText, modelName = '', runtimeModelId = '') {
  const raw = String(replyText || '').trim();
  if (!raw) {
    return { ready: false, reason: 'Empty response from model' };
  }
  const normalized = raw.toLowerCase().replace(/\s+/g, ' ');
  if (normalized.includes('is ready')) {
    return { ready: true, reason: 'Matched readiness confirmation' };
  }
  const cleanName = String(modelName || '').trim().toLowerCase();
  const cleanRuntime = String(runtimeModelId || '').trim().toLowerCase();
  if (
    (cleanName && normalized.includes(cleanName) && normalized.includes('ready')) ||
    (cleanRuntime && normalized.includes(cleanRuntime) && normalized.includes('ready'))
  ) {
    return { ready: true, reason: 'Matched model name + ready confirmation' };
  }
  return {
    ready: false,
    reason: `Unexpected readiness response: ${raw.slice(0, 120)}`,
  };
}

export function isReadinessFresh(readiness, options = {}) {
  if (!readiness || typeof readiness !== 'object') return false;
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const ttlMs = Number.isFinite(Number(options.freshnessTtlMs ?? options.maxAgeMs))
    ? Math.max(0, Number(options.freshnessTtlMs ?? options.maxAgeMs))
    : DEFAULT_READINESS_TTL_MS;

  if (readiness.expiresAt) {
    const expMs = Date.parse(String(readiness.expiresAt));
    if (Number.isFinite(expMs)) {
      return expMs > nowMs;
    }
  }
  if (!readiness.testedAt) return false;
  const testedMs = Date.parse(String(readiness.testedAt));
  if (!Number.isFinite(testedMs)) return false;
  return nowMs - testedMs <= ttlMs;
}

export function extractModelReadiness(row, options = {}) {
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const ttlMs = Number.isFinite(Number(options.freshnessTtlMs ?? options.maxAgeMs))
    ? Math.max(0, Number(options.freshnessTtlMs ?? options.maxAgeMs))
    : DEFAULT_READINESS_TTL_MS;

  const meta =
    row?.provider_model_metadata && typeof row.provider_model_metadata === 'object'
      ? row.provider_model_metadata
      : row?.providerModelMetadata && typeof row.providerModelMetadata === 'object'
        ? row.providerModelMetadata
        : null;
  const raw =
    (meta?.readiness && typeof meta.readiness === 'object' ? meta.readiness : null) ||
    (row?.readiness && typeof row.readiness === 'object' ? row.readiness : null);

  let rawStatus = 'untested';
  let testedAt = null;
  let expiresAt = null;
  let latencyMs = null;
  let workingAliases = [];
  let failedAliases = [];
  let byAccount = {};
  let responseExcerpt = null;
  let error = null;
  let httpStatus = null;
  let failure = null;
  let source = null;
  let traceId = null;

  if (raw && typeof raw.status === 'string') {
    const candidateStatus = String(raw.status).trim().toLowerCase();
    rawStatus = READINESS_STATUSES.includes(candidateStatus) ? candidateStatus : 'untested';
    testedAt = raw.testedAt || raw.tested_at || null;
    expiresAt = raw.expiresAt || raw.expires_at || null;
    latencyMs = Number.isFinite(Number(raw.latencyMs ?? raw.latency_ms))
      ? Number(raw.latencyMs ?? raw.latency_ms)
      : null;
    workingAliases = Array.isArray(raw.workingAliases)
      ? raw.workingAliases.map((a) => String(a).toUpperCase())
      : [];
    failedAliases = Array.isArray(raw.failedAliases)
      ? raw.failedAliases.map((a) => String(a).toUpperCase())
      : [];
    byAccount = raw.byAccount && typeof raw.byAccount === 'object' ? raw.byAccount : {};
    responseExcerpt = typeof raw.responseExcerpt === 'string' ? raw.responseExcerpt : null;
    error = typeof raw.error === 'string' ? raw.error : null;
    httpStatus = Number.isFinite(Number(raw.httpStatus)) ? Number(raw.httpStatus) : null;
    failure = raw.failure && typeof raw.failure === 'object' ? raw.failure : null;
    source = typeof raw.source === 'string' ? raw.source : null;
    traceId = typeof raw.traceId === 'string' ? raw.traceId : null;
  } else {
    const fallbackStatus = String(row?.readinessStatus || row?.readiness_status || '').trim().toLowerCase();
    if (READINESS_STATUSES.includes(fallbackStatus) && fallbackStatus !== 'untested') {
      rawStatus = fallbackStatus;
      testedAt = row?.readinessTestedAt || row?.readiness_tested_at || null;
      expiresAt = row?.readinessExpiresAt || row?.readiness_expires_at || null;
      latencyMs = Number.isFinite(Number(row?.readinessLatencyMs)) ? Number(row?.readinessLatencyMs) : null;
      workingAliases = Array.isArray(row?.readinessWorkingAliases)
        ? row.readinessWorkingAliases.map((a) => String(a).toUpperCase())
        : [];
      failedAliases = Array.isArray(row?.readinessFailedAliases)
        ? row.readinessFailedAliases.map((a) => String(a).toUpperCase())
        : [];
      error = row?.readinessError || null;
    }
  }

  let effectiveStatus = rawStatus;
  let isFresh = false;
  if (rawStatus === 'ready') {
    isFresh = isReadinessFresh({ testedAt, expiresAt }, { nowMs, freshnessTtlMs: ttlMs });
    if (!isFresh) {
      effectiveStatus = 'stale';
    }
  } else if (rawStatus !== 'untested' && rawStatus !== 'stale') {
    isFresh = isReadinessFresh({ testedAt, expiresAt }, { nowMs, freshnessTtlMs: ttlMs });
  }

  return {
    status: effectiveStatus,
    rawStatus,
    isFresh,
    isVerifiedReady: effectiveStatus === 'ready' && isFresh,
    testedAt,
    expiresAt,
    latencyMs,
    workingAliases,
    failedAliases,
    byAccount,
    responseExcerpt,
    error,
    httpStatus,
    failure,
    source,
    traceId,
  };
}

/**
 * Canonical filter for verified available models.
 *
 * Rules:
 * - Models with any failed/unavailable/stale readiness state are always excluded (unless `includeUnavailable`).
 * - Fresh `ready` models pass only if they have at least one working alias not in `notWorkingAccountKeys`.
 * - When `requireVerified: true`, ONLY fresh `ready` models pass (untested and stale models are excluded).
 * - For providers with at least one tested model, untested models are excluded even when `requireVerified` is false.
 */
export function filterVerifiedReadyModels(models = [], options = {}) {
  const list = Array.isArray(models) ? models : [];
  const includeUnavailable = options.includeUnavailable === true;
  const requireVerified = options.requireVerified === true;
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const freshnessTtlMs = Number.isFinite(Number(options.freshnessTtlMs ?? options.maxAgeMs))
    ? Number(options.freshnessTtlMs ?? options.maxAgeMs)
    : DEFAULT_READINESS_TTL_MS;
  const notWorkingKeys =
    options.notWorkingAccountKeys instanceof Set
      ? options.notWorkingAccountKeys
      : new Set(
          Array.isArray(options.notWorkingAccountKeys)
            ? options.notWorkingAccountKeys.map((k) => String(k).toLowerCase())
            : []
        );
  const workingProviders =
    options.workingProviders instanceof Set ? options.workingProviders : null;

  const testedProviders = new Set();
  for (const row of list) {
    const pid = String(row?.provider_id || row?.providerId || '').trim().toLowerCase();
    const readiness = extractModelReadiness(row, { nowMs, freshnessTtlMs });
    if (pid && readiness.rawStatus !== 'untested') {
      testedProviders.add(pid);
    }
  }

  return list.filter((row) => {
    if (!row || row.enabled === false) return false;
    const pid = String(row.provider_id || row.providerId || '').trim().toLowerCase();
    const readiness = extractModelReadiness(row, { nowMs, freshnessTtlMs });

    const isFailedState =
      readiness.status === 'unavailable' ||
      readiness.status === 'auth_failed' ||
      readiness.status === 'rate_limited' ||
      readiness.status === 'quota_exhausted' ||
      readiness.status === 'timeout' ||
      readiness.status === 'provider_error' ||
      readiness.status === 'stale';

    if (!includeUnavailable && isFailedState) {
      return false;
    }

    if (workingProviders && pid && !workingProviders.has(pid)) {
      return false;
    }

    if (readiness.isVerifiedReady) {
      if (readiness.workingAliases.length > 0 && notWorkingKeys.size > 0) {
        const hasWorkingAlias = readiness.workingAliases.some(
          (alias) => !notWorkingKeys.has(`${pid}:${String(alias).toLowerCase()}`)
        );
        if (!hasWorkingAlias) return false;
      }
      return true;
    }

    if (requireVerified) return false;

    if (pid && testedProviders.has(pid)) {
      return false;
    }

    return isChatCapableModelRow(row);
  });
}

function getSupabaseRestConfig(env) {
  let cfg = null;
  try {
    cfg = parseDataApiConfig(env);
  } catch {
    return null;
  }
  if (!cfg?.url || !cfg?.apiKey) return null;
  const baseUrl = String(cfg.url).replace(/\/+$/, '');
  return {
    baseUrl,
    headers: {
      apikey: cfg.apiKey,
      authorization: `Bearer ${cfg.apiKey}`,
      'content-type': 'application/json',
      accept: 'application/json',
    },
  };
}

/**
 * Loads the set of inference account keys (`provider:alias` lowercase) tagged
 * `health_state === 'not_working'` in Supabase capability usage snapshots.
 */
export async function loadNotWorkingInferenceAccounts(env, fetcher = fetch) {
  const notWorkingKeys = new Set();
  const details = [];
  const owner = String(env?.MCP_ATAX_OWNER_JWT_SUBJECT || env?.MCP_SHARED_SUBJECT || 'atax-mcp-operator').trim();
  try {
    const db = env?.__ledgerDb || (await openControlPlaneLedger(env));
    if (!db || typeof db.rpc !== 'function') {
      return { notWorkingKeys, details };
    }
    const rows = await db
      .rpc('atax_mcp_list_capability_usage_v1', {
        owner_subject_in: owner,
        provider_in: null,
        capability_in: 'inference',
      })
      .catch(() => []);
    for (const row of Array.isArray(rows) ? rows : []) {
      const snap = row?.snapshot && typeof row.snapshot === 'object' ? row.snapshot : row;
      const health = String(snap?.health_state || row?.health_state || '').toLowerCase();
      const provider = String(row?.provider || snap?.provider || '').trim().toLowerCase();
      const alias = String(row?.alias || snap?.alias || '').trim().toUpperCase();
      if (!provider || !alias) continue;
      if (health === 'not_working') {
        notWorkingKeys.add(`${provider}:${alias.toLowerCase()}`);
        details.push({
          provider,
          alias,
          health_state: 'not_working',
          note: snap?.note || row?.note || null,
          testedAt: snap?.readiness_tested_at || snap?.observed_at || row?.observed_at || null,
        });
      }
    }
  } catch {
    // Non-fatal: fall back to empty set when usage snapshots cannot be read
  }
  void fetcher;
  return { notWorkingKeys, details };
}

async function fetchCatalogModelsForReadiness(env, fetcher, providerFilter = null, db = null) {
  const rest = getSupabaseRestConfig(env);
  if (rest) {
    const params = new URLSearchParams({
      select: 'model_id,provider_id,runtime_model_id,display_name,capabilities,enabled,provider_model_metadata',
      enabled: 'eq.true',
      limit: '2000',
    });
    if (providerFilter) {
      params.set('provider_id', `eq.${providerFilter}`);
    }
    const res = await fetcher(`${rest.baseUrl}/rest/v1/atax_intelligence_models?${params.toString()}`, {
      method: 'GET',
      headers: rest.headers,
    });
    if (res.ok) {
      const rows = await res.json().catch(() => []);
      if (Array.isArray(rows)) return rows;
    }
  }
  const ledger = db || env?.__ledgerDb || (await openControlPlaneLedger(env).catch(() => null));
  if (!ledger || typeof ledger.rpc !== 'function') return [];
  try {
    const raw = await ledger.rpc('atax_intelligence_model_catalog_v2', {});
    const rows = Array.isArray(raw) ? raw : [];
    const normalizedFilter = providerFilter ? String(providerFilter).trim().toLowerCase() : null;
    return rows
      .filter((r) => r && typeof r === 'object' && (!normalizedFilter || String(r.provider_id || '').trim().toLowerCase() === normalizedFilter))
      .map((r) => ({
        model_id: r.model_id,
        provider_id: r.provider_id,
        runtime_model_id: r.runtime_model_id || r.model_id,
        display_name: r.display_name || r.runtime_model_id || r.model_id,
        capabilities: Array.isArray(r.capabilities) ? r.capabilities : ['chat', 'text'],
        enabled: r.enabled !== false,
        provider_model_metadata: r.provider_model_metadata && typeof r.provider_model_metadata === 'object' ? r.provider_model_metadata : {},
      }));
  } catch {
    return [];
  }
}

async function persistModelReadinessViaRpc(db, entries) {
  if (!db || typeof db.rpc !== 'function' || !Array.isArray(entries) || entries.length === 0) {
    return { ok: false, updatedRows: 0, failedRows: entries?.length || 0, error: 'Canonical Supabase RPC ledger unavailable.' };
  }
  const rpcEntries = entries.map(({ row, readiness }) => {
    const existingMeta =
      row?.provider_model_metadata && typeof row.provider_model_metadata === 'object'
        ? row.provider_model_metadata
        : {};
    const providerId = String(row.provider_id || '').trim().toLowerCase();
    const rawModelId = String(row.runtime_model_id || row.model_id || '').trim();
    const runtimeModelId = rawModelId.toLowerCase().startsWith(`${providerId}/`)
      ? rawModelId.slice(providerId.length + 1)
      : rawModelId;
    return {
      provider_id: providerId,
      model_id: runtimeModelId,
      display_name: String(row.display_name || runtimeModelId || row.model_id).trim(),
      capabilities: Array.isArray(row.capabilities) && row.capabilities.length > 0 ? row.capabilities : ['chat', 'text'],
      metadata: {
        ...existingMeta,
        readiness: redactSecretFields(readiness),
      },
    };
  });
  try {
    const res = await db.rpc('atax_intelligence_model_catalog_live_sync_v2', {
      entries_in: rpcEntries,
      probed_providers_in: [],
    });
    const seen = Number.isFinite(Number(res?.seen)) ? Number(res.seen) : rpcEntries.length;
    const failed = Math.max(0, rpcEntries.length - seen);
    return {
      ok: failed === 0 && seen > 0,
      updatedRows: seen,
      failedRows: failed,
      error: failed > 0 ? `Supabase RPC catalog sync persisted ${seen}/${rpcEntries.length} model readiness rows.` : null,
    };
  } catch (err) {
    return {
      ok: false,
      updatedRows: 0,
      failedRows: rpcEntries.length,
      error: sanitizeDiagnosticText(err?.message || 'Supabase RPC readiness persistence failed'),
    };
  }
}

async function persistModelReadinessRow(rest, fetcher, row, readiness) {
  const existingMeta =
    row?.provider_model_metadata && typeof row.provider_model_metadata === 'object'
      ? row.provider_model_metadata
      : {};
  const nextMeta = {
    ...existingMeta,
    readiness: redactSecretFields(readiness),
  };
  const nowIso = new Date().toISOString();
  const isReady = readiness?.status === 'ready';
  const liveVerifiedAt = isReady ? (readiness.testedAt || nowIso) : undefined;

  if (row._synthetic) {
    const providerId = String(row.provider_id || '').trim().toLowerCase();
    const runtimeModelId = String(row.runtime_model_id || row.model_id || '').trim();
    const displayName = String(row.display_name || runtimeModelId || row.model_id).trim();
    const capabilities = Array.isArray(row.capabilities) && row.capabilities.length > 0
      ? row.capabilities
      : ['chat', 'text'];
    const upsertBody = {
      model_id: String(row.model_id),
      provider_id: providerId,
      runtime_model_id: runtimeModelId,
      display_name: displayName,
      dimensions: { reasoning: 70, planning: 65, tool_use: 65, context: 70, execution: 70 },
      intelligence_score: 68,
      capabilities,
      confidence: 0.7,
      score_version: 'live-readiness-v1',
      evidence: { source: readiness?.source || 'live_provider_catalogue', traceId: readiness?.traceId || null },
      enabled: true,
      live_verified_at: readiness?.testedAt || nowIso,
      live_source: 'authenticated-provider-model-probe',
      provider_model_metadata: nextMeta,
      updated_at: nowIso,
    };
    const res = await fetcher(`${rest.baseUrl}/rest/v1/atax_intelligence_models?on_conflict=model_id`, {
      method: 'POST',
      headers: {
        ...rest.headers,
        prefer: 'resolution=merge-duplicates,return=minimal',
      },
      body: JSON.stringify(upsertBody),
    });
    if (!res.ok) {
      return { ok: false, status: res.status, modelId: row.model_id };
    }
    return { ok: true, status: res.status, modelId: row.model_id, upserted: true };
  }

  const encodedId = encodeURIComponent(String(row.model_id));
  const patchBody = {
    provider_model_metadata: nextMeta,
    updated_at: nowIso,
    ...(liveVerifiedAt
      ? {
          enabled: true,
          live_verified_at: liveVerifiedAt,
          live_source: 'authenticated-provider-model-probe',
        }
      : {}),
  };
  const res = await fetcher(`${rest.baseUrl}/rest/v1/atax_intelligence_models?model_id=eq.${encodedId}`, {
    method: 'PATCH',
    headers: {
      ...rest.headers,
      prefer: 'return=minimal',
    },
    body: JSON.stringify(patchBody),
  });
  if (!res.ok) {
    return { ok: false, status: res.status, modelId: row.model_id };
  }
  return { ok: true, status: res.status, modelId: row.model_id };
}

async function persistAccountReadinessStatus(
  db,
  owner,
  { provider, alias, working, testedCount, readyCount, sampleError, catalogueStatus, testedAt, traceId }
) {
  if (!db || typeof db.rpc !== 'function') return { ok: false, skipped: true };
  const healthState = working ? 'healthy' : 'not_working';
  const safeError = sampleError ? sanitizeDiagnosticText(sampleError) : null;
  const note = working
    ? `Readiness verified: ${readyCount}/${testedCount} models responded ready.`
    : `Not working: 0/${testedCount} models responded to readiness test${safeError ? ` (${safeError.slice(0, 140)})` : ''}.`;
  try {
    await db.rpc('atax_mcp_upsert_capability_usage_v1', {
      owner_subject_in: owner,
      provider_in: provider,
      alias_in: alias,
      capability_in: 'inference',
      snapshot_in: {
        capability: 'inference',
        unit: 'requests',
        observed_at: testedAt,
        source: 'model_readiness_test',
        confidence: working ? 'fresh' : 'error',
        health_state: healthState,
        consecutive_errors: working ? 0 : Math.max(1, testedCount),
        note,
        readiness_status: working ? 'working' : 'not_working',
        readiness_tested_at: testedAt,
        catalogue_status: catalogueStatus || null,
        ready_model_count: readyCount,
        tested_model_count: testedCount,
        trace_id: traceId || null,
      },
    });
    return { ok: true, skipped: false };
  } catch (err) {
    return { ok: false, skipped: false, error: sanitizeDiagnosticText(err?.message || 'Account snapshot persistence failed') };
  }
}

async function mapWithConcurrency(items, concurrency, fn) {
  const limit = Math.max(1, Math.min(10, Number(concurrency) || DEFAULT_CONCURRENCY));
  const results = new Array(items.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx], idx);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

/**
 * Stage A — Canonical live provider & model catalogue discovery across configured accounts.
 * Never exposes credentials and never represents a provider default model as a verified discovered model.
 */
export async function discoverLiveProviderModels({
  env,
  principal,
  fetcher = fetch,
  providerId = null,
  alias = null,
  includePaid = false,
  timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
  concurrency = DEFAULT_CONCURRENCY,
  traceId = null,
} = {}) {
  const effectiveTraceId = traceId || generateTraceId();
  const discoveredAt = new Date().toISOString();
  const normalizedProvider = providerId ? String(providerId).trim().toLowerCase() : null;
  const normalizedAlias = alias ? String(alias).trim().toUpperCase() : null;

  if (normalizedProvider && !Object.prototype.hasOwnProperty.call(AI_PROVIDER_ENDPOINTS, normalizedProvider)) {
    throw new Error(`Unsupported inference provider: ${normalizedProvider}`);
  }

  const targetProviders = normalizedProvider ? [normalizedProvider] : [...INFERENCE_PROVIDER_IDS];
  const skippedPaidProviders = [];
  const accountTasks = [];

  for (const pid of targetProviders) {
    const endpointMeta = AI_PROVIDER_ENDPOINTS[pid];
    const isPaid = endpointMeta?.isFreeTier === false;
    if (isPaid && includePaid !== true) {
      skippedPaidProviders.push({
        providerId: pid,
        reason: 'Paid provider discovery/probing requires explicit includePaid: true opt-in.',
      });
      continue;
    }
    const configured = configuredInferenceAccounts(env, pid, principal);
    for (const acc of configured.values()) {
      if (normalizedAlias && acc.alias !== normalizedAlias) continue;
      accountTasks.push({ providerId: pid, account: acc });
    }
  }

  const accountResults = await mapWithConcurrency(accountTasks, concurrency, async ({ providerId: pid, account }) => {
    const res = await listInferenceModels(
      {
        provider: pid,
        alias: account.alias,
        token: account.token || '',
        metadata: {
          ...(account.metadata || {}),
          ...(account.accountId ? { accountId: account.accountId } : {}),
          ...(account.binding || account.source === 'workers_ai_binding' ? { binding: true } : {}),
        },
        timeoutMs,
        traceId: effectiveTraceId,
      },
      fetcher
    );
    return {
      providerId: pid,
      accountAlias: account.alias,
      ok: Boolean(res.ok),
      catalogueStatus: res.catalogueStatus || (res.ok ? 'available' : 'provider_error'),
      catalogueEndpoint: res.catalogueEndpoint || null,
      statusCode: res.statusCode ?? null,
      discoveredAt: res.discoveredAt || discoveredAt,
      modelCount: Array.isArray(res.models) ? res.models.length : 0,
      chatCapableCount: Array.isArray(res.chatCapableModels) ? res.chatCapableModels.length : 0,
      nonChatCount: Array.isArray(res.nonChatModels) ? res.nonChatModels.length : 0,
      models: Array.isArray(res.models) ? res.models : [],
      chatCapableModels: Array.isArray(res.chatCapableModels) ? res.chatCapableModels : [],
      nonChatModels: Array.isArray(res.nonChatModels) ? res.nonChatModels : [],
      summary: sanitizeDiagnosticText(res.summary || '', [account.token]),
      failure: res.failure || null,
    };
  });

  const allModels = [];
  const allChatModels = [];
  let nonChatCount = 0;
  for (const r of accountResults) {
    allModels.push(...r.models);
    allChatModels.push(...r.chatCapableModels);
    nonChatCount += r.nonChatCount;
  }

  return {
    ok: true,
    traceId: effectiveTraceId,
    discoveredAt,
    includePaid: includePaid === true,
    skippedPaidProviders,
    accountsScanned: accountResults.length,
    accountsAvailable: accountResults.filter((a) => a.catalogueStatus === 'available').length,
    accountsUnsupported: accountResults.filter((a) => a.catalogueStatus === 'unsupported').length,
    accountsFailed: accountResults.filter(
      (a) => a.catalogueStatus !== 'available' && a.catalogueStatus !== 'unsupported'
    ).length,
    discoveredModelCount: allModels.length,
    discoveredChatModelCount: allChatModels.length,
    skippedNonChatCount: nonChatCount,
    accounts: accountResults,
    models: allModels,
    chatCapableModels: allChatModels,
  };
}

function matchesModelFilter(row, modelFilter) {
  if (!modelFilter) return true;
  const target = String(modelFilter).trim().toLowerCase();
  if (!target) return true;
  const candidates = [
    row?.model_id,
    row?.modelId,
    row?.runtime_model_id,
    row?.runtimeModelId,
    row?.canonicalModelId,
    row?.display_name,
    row?.displayName,
  ]
    .filter(Boolean)
    .map((v) => String(v).trim().toLowerCase());
  return candidates.includes(target);
}

/**
 * Runs canonical live discovery + prompt-based readiness testing across configured inference provider accounts,
 * persists freshness-stamped model readiness + `not_working` key tags to Supabase,
 * and returns a structured, redacted report.
 */
export async function runModelReadinessTest({
  env,
  principal,
  fetcher = fetch,
  providerId = null,
  alias = null,
  modelId = null,
  model = null,
  maxModelsPerProvider = null,
  concurrency = DEFAULT_CONCURRENCY,
  retestOnlyNotWorking = false,
  retestFailed = false,
  refreshOnlyStale = false,
  dryRun = false,
  includePaid = false,
  timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
  freshnessTtlMs = DEFAULT_READINESS_TTL_MS,
  traceId = null,
  useLiveDiscovery = true,
} = {}) {
  if (!isOwnerPrincipal(env, principal)) {
    throw new Error('Model readiness testing requires owner authorization');
  }

  const effectiveTraceId = traceId || generateTraceId();
  const normalizedProvider = providerId ? String(providerId).trim().toLowerCase() : null;
  const normalizedAlias = alias ? String(alias).trim().toUpperCase() : null;
  const normalizedModelFilter = String(modelId || model || '').trim() || null;

  if (normalizedProvider && !Object.prototype.hasOwnProperty.call(AI_PROVIDER_ENDPOINTS, normalizedProvider)) {
    throw new Error(`Unsupported inference provider: ${normalizedProvider}`);
  }

  const nowMs = Date.now();
  const testedAt = new Date(nowMs).toISOString();
  const ttlMs = Number.isFinite(Number(freshnessTtlMs)) && Number(freshnessTtlMs) > 0
    ? Number(freshnessTtlMs)
    : DEFAULT_READINESS_TTL_MS;
  const expiresAt = new Date(nowMs + ttlMs).toISOString();

  const rest = getSupabaseRestConfig(env);
  const db = env?.__ledgerDb || (await openControlPlaneLedger(env).catch(() => null));
  const owner = String(
    principal?.id || env?.MCP_ATAX_OWNER_JWT_SUBJECT || env?.MCP_SHARED_SUBJECT || 'atax-mcp-operator'
  ).trim();

  const { notWorkingKeys } = await loadNotWorkingInferenceAccounts(env, fetcher);

  const targetProviders = normalizedProvider ? [normalizedProvider] : [...INFERENCE_PROVIDER_IDS];
  const skippedPaidProviders = [];
  const accountsByProvider = new Map();

  for (const pid of targetProviders) {
    const endpointMeta = AI_PROVIDER_ENDPOINTS[pid];
    if (endpointMeta?.isFreeTier === false && includePaid !== true) {
      skippedPaidProviders.push({
        providerId: pid,
        reason: 'Paid provider probing is opt-in; pass includePaid: true to test paid providers.',
      });
      continue;
    }
    const configured = configuredInferenceAccounts(env, pid, principal);
    const list = [];
    for (const acc of configured.values()) {
      if (normalizedAlias && acc.alias !== normalizedAlias) continue;
      if (retestOnlyNotWorking && !notWorkingKeys.has(`${pid}:${acc.alias.toLowerCase()}`)) {
        continue;
      }
      list.push(acc);
    }
    if (list.length > 0) {
      accountsByProvider.set(pid, list);
    }
  }

  if (accountsByProvider.size === 0) {
    const paidSkippedNote = skippedPaidProviders.length > 0
      ? `Skipped paid provider(s) (${skippedPaidProviders.map((p) => p.providerId).join(', ')}); pass includePaid: true to test them.`
      : null;
    return {
      ok: true,
      traceId: effectiveTraceId,
      testedAt,
      expiresAt,
      freshnessTtlMs: ttlMs,
      dryRun: dryRun === true,
      includePaid: includePaid === true,
      promptTemplate: READINESS_PROMPT_TEMPLATE,
      skippedPaidProviders,
      discovery: {
        accountsScanned: 0,
        accountsAvailable: 0,
        accountsUnsupported: 0,
        accountsFailed: 0,
        discoveredModelCount: 0,
        discoveredChatModelCount: 0,
        skippedNonChatCount: 0,
        accounts: [],
      },
      totalTested: 0,
      readyCount: 0,
      unavailableCount: 0,
      skippedNonChatCount: 0,
      skippedFreshCount: 0,
      notWorkingAccounts: [],
      workingAccounts: [],
      accountStatuses: [],
      readyModels: [],
      unavailableModels: [],
      failures: [],
      persistence: { ok: true, updatedRows: 0, failedRows: 0, accountSnapshotsUpdated: 0, accountSnapshotsFailed: 0, errors: [] },
      note:
        paidSkippedNote ||
        (retestOnlyNotWorking
          ? 'No inference accounts are currently tagged not_working.'
          : 'No matching inference accounts configured.'),
    };
  }

  const catalogRows = await fetchCatalogModelsForReadiness(env, fetcher, normalizedProvider);
  const catalogByKey = new Map();
  for (const row of catalogRows) {
    const pid = String(row.provider_id || '').trim().toLowerCase();
    const mid = String(row.model_id || '').trim().toLowerCase();
    const rid = String(row.runtime_model_id || '').trim().toLowerCase();
    if (mid) catalogByKey.set(`${pid}:${mid}`, row);
    if (rid) catalogByKey.set(`${pid}:${rid}`, row);
  }

  const perProviderLimit =
    Number.isFinite(Number(maxModelsPerProvider)) && Number(maxModelsPerProvider) > 0
      ? Math.min(50, Math.max(1, Math.floor(Number(maxModelsPerProvider))))
      : normalizedProvider
        ? DEFAULT_SINGLE_PROVIDER_MAX_MODELS
        : DEFAULT_MAX_MODELS_PER_PROVIDER;

  // Stage A: Live per-account discovery
  const discoveryByAccountKey = new Map();
  const discoveryAccountsSummary = [];
  let skippedNonChatCount = 0;

  if (useLiveDiscovery) {
    const accountEntries = [];
    for (const [pid, accounts] of accountsByProvider.entries()) {
      for (const account of accounts) {
        accountEntries.push({ pid, account });
      }
    }
    const discoveredList = await mapWithConcurrency(accountEntries, concurrency, async ({ pid, account }) => {
      const res = await listInferenceModels(
        {
          provider: pid,
          alias: account.alias,
          token: account.token || '',
          metadata: {
            ...(account.metadata || {}),
            ...(account.accountId ? { accountId: account.accountId } : {}),
            ...(account.binding || account.source === 'workers_ai_binding' ? { binding: true } : {}),
          },
          timeoutMs,
          traceId: effectiveTraceId,
        },
        fetcher
      );
      return { pid, account, res };
    });

    for (const { pid, account, res } of discoveredList) {
      const acctKey = `${pid}:${account.alias}`;
      discoveryByAccountKey.set(acctKey, res);
      skippedNonChatCount += Array.isArray(res.nonChatModels) ? res.nonChatModels.length : 0;
      discoveryAccountsSummary.push({
        providerId: pid,
        accountAlias: account.alias,
        ok: Boolean(res.ok),
        catalogueStatus: res.catalogueStatus || (res.ok ? 'available' : 'provider_error'),
        catalogueEndpoint: res.catalogueEndpoint || null,
        statusCode: res.statusCode ?? null,
        discoveredAt: res.discoveredAt || testedAt,
        modelCount: Array.isArray(res.models) ? res.models.length : 0,
        chatCapableCount: Array.isArray(res.chatCapableModels) ? res.chatCapableModels.length : 0,
        nonChatCount: Array.isArray(res.nonChatModels) ? res.nonChatModels.length : 0,
        summary: sanitizeDiagnosticText(res.summary || '', [account.token]),
        failure: res.failure || null,
      });
    }
  }

  const discoverySummary = {
    accountsScanned: discoveryAccountsSummary.length,
    accountsAvailable: discoveryAccountsSummary.filter((a) => a.catalogueStatus === 'available').length,
    accountsUnsupported: discoveryAccountsSummary.filter((a) => a.catalogueStatus === 'unsupported').length,
    accountsFailed: discoveryAccountsSummary.filter(
      (a) => a.catalogueStatus !== 'available' && a.catalogueStatus !== 'unsupported'
    ).length,
    discoveredModelCount: discoveryAccountsSummary.reduce((sum, a) => sum + a.modelCount, 0),
    discoveredChatModelCount: discoveryAccountsSummary.reduce((sum, a) => sum + a.chatCapableCount, 0),
    skippedNonChatCount,
    accounts: discoveryAccountsSummary,
  };

  // Dry-run mode: return discovery results without running inference probes or persisting
  if (dryRun === true) {
    return {
      ok: true,
      traceId: effectiveTraceId,
      testedAt,
      expiresAt,
      freshnessTtlMs: ttlMs,
      dryRun: true,
      includePaid: includePaid === true,
      promptTemplate: READINESS_PROMPT_TEMPLATE,
      skippedPaidProviders,
      discovery: discoverySummary,
      totalTested: 0,
      readyCount: 0,
      unavailableCount: 0,
      skippedNonChatCount,
      skippedFreshCount: 0,
      notWorkingAccounts: [],
      workingAccounts: [],
      accountStatuses: [],
      readyModels: [],
      unavailableModels: [],
      failures: discoveryAccountsSummary.map((a) => a.failure).filter(Boolean),
      persistence: { ok: true, updatedRows: 0, failedRows: 0, accountSnapshotsUpdated: 0, accountSnapshotsFailed: 0, errors: [] },
      note: 'Dry-run discovery completed; no inference probes were executed.',
    };
  }

  const modelAgg = new Map();
  const accountStatuses = [];
  const allFailures = [];
  let skippedFreshCount = 0;
  let accountSnapshotsUpdated = 0;
  let accountSnapshotsFailed = 0;
  const persistenceErrors = [];

  for (const [pid, accounts] of accountsByProvider.entries()) {
    const specDefault = AI_PROVIDER_ENDPOINTS[pid]?.defaultModel || '';
    const providerCatalogRows = catalogRows.filter((r) => String(r.provider_id || '').toLowerCase() === pid);

    for (const account of accounts) {
      const acctKey = `${pid}:${account.alias}`;
      const discovery = discoveryByAccountKey.get(acctKey) || null;
      const secretTokens = [account.token].filter(Boolean);

      // Build candidate chat-capable models for THIS account
      let candidateRows = [];
      let discoverySource = 'live_provider_catalogue';

      if (discovery && discovery.catalogueStatus === 'available') {
        const discoveredChat = (discovery.chatCapableModels || []).filter((m) => {
          if (pid === 'openrouter' && includePaid !== true && m.isFree === false) return false;
          return true;
        });
        for (const dm of discoveredChat) {
          const existingRow =
            catalogByKey.get(`${pid}:${dm.runtimeModelId.toLowerCase()}`) ||
            catalogByKey.get(`${pid}:${dm.canonicalModelId.toLowerCase()}`) ||
            null;
          candidateRows.push(
            existingRow
              ? {
                  ...existingRow,
                  runtime_model_id: existingRow.runtime_model_id || dm.runtimeModelId,
                  display_name: existingRow.display_name || dm.displayName,
                  capabilities: existingRow.capabilities?.length ? existingRow.capabilities : dm.capabilities,
                  _discoverySource: 'live_provider_catalogue',
                }
              : {
                  model_id: dm.canonicalModelId,
                  provider_id: pid,
                  runtime_model_id: dm.runtimeModelId,
                  display_name: dm.displayName,
                  capabilities: dm.capabilities,
                  enabled: true,
                  provider_model_metadata: {},
                  _synthetic: true,
                  _discoverySource: 'live_provider_catalogue',
                }
          );
        }
        // If user explicitly asked to test a specific modelId not returned by catalogue, include it so we verify & report accurately
        if (normalizedModelFilter && !candidateRows.some((r) => matchesModelFilter(r, normalizedModelFilter))) {
          const rawRuntime = normalizedModelFilter.startsWith(`${pid}/`)
            ? normalizedModelFilter.slice(pid.length + 1)
            : normalizedModelFilter;
          const existingRow =
            catalogByKey.get(`${pid}:${normalizedModelFilter.toLowerCase()}`) ||
            catalogByKey.get(`${pid}:${rawRuntime.toLowerCase()}`) ||
            null;
          candidateRows.push(
            existingRow || {
              model_id: normalizedModelFilter.includes('/') ? normalizedModelFilter : `${pid}/${rawRuntime}`,
              provider_id: pid,
              runtime_model_id: rawRuntime,
              display_name: rawRuntime,
              capabilities: ['chat'],
              enabled: true,
              provider_model_metadata: {},
              _synthetic: true,
              _discoverySource: 'explicit_model_filter',
            }
          );
        }
      } else if (discovery && discovery.catalogueStatus === 'unsupported') {
        // Explicit unsupported catalogue endpoint (e.g., Cloudflare native Workers AI binding):
        // Never represent provider default as discovered live catalogue; only probe existing catalog rows or explicit filter.
        discoverySource = 'catalog_unsupported_endpoint';
        for (const row of providerCatalogRows) {
          if (isChatCapableModelRow(row)) {
            candidateRows.push({ ...row, _discoverySource: discoverySource });
          } else {
            skippedNonChatCount += 1;
          }
        }
        if (candidateRows.length === 0 && account.source === 'workers_ai_binding' && !normalizedModelFilter) {
          for (const [otherKey, otherDisc] of discoveryByAccountKey.entries()) {
            if (!otherKey.startsWith(`${pid}:`) || otherDisc?.catalogueStatus !== 'available') continue;
            for (const dm of otherDisc.chatCapableModels || []) {
              candidateRows.push({
                model_id: dm.canonicalModelId,
                provider_id: pid,
                runtime_model_id: dm.runtimeModelId,
                display_name: dm.displayName,
                capabilities: dm.capabilities,
                enabled: true,
                provider_model_metadata: {},
                _synthetic: true,
                _discoverySource: 'sibling_account_catalogue',
              });
            }
            if (candidateRows.length > 0) break;
          }
          if (candidateRows.length === 0 && specDefault) {
            candidateRows.push({
              model_id: `${pid}/${specDefault}`,
              provider_id: pid,
              runtime_model_id: specDefault,
              display_name: specDefault,
              capabilities: ['chat'],
              enabled: true,
              provider_model_metadata: {},
              _synthetic: true,
              _discoverySource: 'workers_ai_binding_probe',
            });
          }
        }
        if (normalizedModelFilter && !candidateRows.some((r) => matchesModelFilter(r, normalizedModelFilter))) {
          const rawRuntime = normalizedModelFilter.startsWith(`${pid}/`)
            ? normalizedModelFilter.slice(pid.length + 1)
            : normalizedModelFilter;
          candidateRows.push({
            model_id: normalizedModelFilter.includes('/') ? normalizedModelFilter : `${pid}/${rawRuntime}`,
            provider_id: pid,
            runtime_model_id: rawRuntime,
            display_name: rawRuntime,
            capabilities: ['chat'],
            enabled: true,
            provider_model_metadata: {},
            _synthetic: true,
            _discoverySource: 'explicit_model_filter',
          });
        }
        if (discovery.failure) allFailures.push(discovery.failure);
      } else if (discovery && !discovery.ok) {
        // Live discovery failed (auth_failed, quota_exhausted, rate_limited, timeout, provider_error)
        const failure = discovery.failure || classifyProviderFailure({
          providerId: pid,
          accountAlias: account.alias,
          stage: 'catalogue_discovery',
          httpStatus: discovery.statusCode,
          message: discovery.summary || 'Catalogue discovery failed',
          testedAt,
          traceId: effectiveTraceId,
          secretTokens,
        });
        allFailures.push(failure);
        const snapRes = await persistAccountReadinessStatus(db, owner, {
          provider: pid,
          alias: account.alias,
          working: false,
          testedCount: 0,
          readyCount: 0,
          sampleError: failure.message,
          catalogueStatus: discovery.catalogueStatus,
          testedAt,
          traceId: effectiveTraceId,
        });
        if (snapRes.ok) accountSnapshotsUpdated += 1;
        else if (!snapRes.skipped) {
          accountSnapshotsFailed += 1;
          if (snapRes.error) persistenceErrors.push(snapRes.error);
        }
        accountStatuses.push({
          provider: pid,
          providerId: pid,
          alias: account.alias,
          accountAlias: account.alias,
          status: 'not_working',
          catalogueStatus: discovery.catalogueStatus,
          testedCount: 0,
          readyCount: 0,
          failedCount: 0,
          sampleError: failure.message,
          failure,
          testedAt,
          traceId: effectiveTraceId,
        });
        continue;
      } else {
        // Legacy fallback when useLiveDiscovery === false
        discoverySource = 'supabase_catalog';
        for (const row of providerCatalogRows) {
          if (isChatCapableModelRow(row)) {
            candidateRows.push({ ...row, _discoverySource: discoverySource });
          } else {
            skippedNonChatCount += 1;
          }
        }
      }

      if (normalizedModelFilter) {
        candidateRows = candidateRows.filter((r) => matchesModelFilter(r, normalizedModelFilter));
      }

      const rankCandidateForProbe = (row) => {
        const rid = String(row?.runtime_model_id || '').trim().toLowerCase();
        if (rid && rid === String(specDefault || '').trim().toLowerCase()) return 0;
        if (pid === 'google') {
          if (rid.startsWith('gemini-3.5-')) return 1;
          if (rid.startsWith('gemini-3-') || rid.startsWith('gemini-3.')) return 2;
          if (rid.startsWith('gemini-2.5-pro')) return 3;
          if (rid.startsWith('gemma-')) return 4;
          if (rid.startsWith('gemini-2.5-flash') || rid.includes('-preview') || rid.includes('-exp')) return 8;
          return 5;
        }
        if (pid === 'openrouter') {
          if (rid === 'openrouter/free') return 1;
          if (rid.endsWith(':free')) return 2;
          return 5;
        }
        if (pid === 'nvidia') {
          if (rid === 'meta/llama-3.1-8b-instruct' || rid === 'meta/llama-3.3-70b-instruct') return 1;
          if (rid.startsWith('meta/llama-3') || rid.startsWith('mistralai/') || rid.startsWith('qwen/')) return 2;
          return 5;
        }
        if (pid === 'vercel_ai') {
          if (rid === 'google/gemini-2.5-flash-lite' || rid === 'openai/gpt-oss-20b') return 1;
          if (rid.endsWith('-free') || rid === 'openai/gpt-4o-mini' || rid === 'alibaba/qwen3.7-flash') return 2;
          return 5;
        }
        if (pid === 'zai') {
          if (rid === 'glm-4.7-flash') return 1;
          if (rid.includes('flash')) return 2;
          return 5;
        }
        return 5;
      };
      candidateRows.sort((a, b) => {
        const aRank = rankCandidateForProbe(a);
        const bRank = rankCandidateForProbe(b);
        if (aRank !== bRank) return aRank - bRank;
        return String(a.model_id || '').localeCompare(String(b.model_id || ''));
      });

      const boundedRows = candidateRows.slice(0, perProviderLimit);

      if (boundedRows.length === 0) {
        const emptyMsg =
          discovery?.catalogueStatus === 'available'
            ? `Provider ${pid}:${account.alias} returned an empty chat-capable model catalogue.`
            : discovery?.summary || `No chat-capable models available to probe for ${pid}:${account.alias}.`;
        const failure = classifyProviderFailure({
          providerId: pid,
          accountAlias: account.alias,
          stage: 'catalogue_discovery',
          code: discovery?.catalogueStatus === 'unsupported' ? 'CATALOGUE_UNSUPPORTED' : 'EMPTY_CATALOGUE',
          message: emptyMsg,
          testedAt,
          traceId: effectiveTraceId,
          secretTokens,
        });
        const snapRes = await persistAccountReadinessStatus(db, owner, {
          provider: pid,
          alias: account.alias,
          working: false,
          testedCount: 0,
          readyCount: 0,
          sampleError: emptyMsg,
          catalogueStatus: discovery?.catalogueStatus || 'available',
          testedAt,
          traceId: effectiveTraceId,
        });
        if (snapRes.ok) accountSnapshotsUpdated += 1;
        else if (!snapRes.skipped) {
          accountSnapshotsFailed += 1;
          if (snapRes.error) persistenceErrors.push(snapRes.error);
        }
        accountStatuses.push({
          provider: pid,
          providerId: pid,
          alias: account.alias,
          accountAlias: account.alias,
          status: 'not_working',
          catalogueStatus: discovery?.catalogueStatus || 'available',
          testedCount: 0,
          readyCount: 0,
          failedCount: 0,
          sampleError: emptyMsg,
          failure,
          testedAt,
          traceId: effectiveTraceId,
        });
        continue;
      }

      let readyCountForAcct = 0;
      let failedCountForAcct = 0;
      let sampleError = null;
      let sampleFailure = null;
      let consecutiveAuthErrors = 0;

      const probeSingleModel = async (row) => {
        const currentModelId = String(row.model_id);
        const runtimeModelId =
          String(row.runtime_model_id || '').trim() ||
          (currentModelId.includes('/') ? currentModelId.slice(currentModelId.indexOf('/') + 1) : currentModelId);
        const displayName = String(row.display_name || runtimeModelId).trim();

        const existingReadiness = extractModelReadiness(row, { nowMs, freshnessTtlMs: ttlMs });
        if (refreshOnlyStale && existingReadiness.isVerifiedReady) {
          const acctRec = existingReadiness.byAccount?.[account.alias];
          if (!acctRec || acctRec.status === 'ready') {
            skippedFreshCount += 1;
            readyCountForAcct += 1;
            return;
          }
        }
        if (retestFailed && existingReadiness.isVerifiedReady) {
          skippedFreshCount += 1;
          readyCountForAcct += 1;
          return;
        }

        if (!modelAgg.has(currentModelId)) {
          modelAgg.set(currentModelId, {
            row,
            modelId: currentModelId,
            providerId: pid,
            runtimeModelId,
            displayName,
            discoverySource: row._discoverySource || discoverySource,
            workingAliases: new Set(),
            failedAliases: new Set(),
            byAccount: {},
            bestLatencyMs: null,
            responseExcerpt: null,
            lastError: null,
            lastHttpStatus: null,
            lastStatus: 'unavailable',
            lastFailure: null,
          });
        }
        const agg = modelAgg.get(currentModelId);

        if (consecutiveAuthErrors >= 2) {
          failedCountForAcct += 1;
          agg.failedAliases.add(account.alias);
          const authFailure = classifyProviderFailure({
            providerId: pid,
            accountAlias: account.alias,
            modelId: currentModelId,
            stage: 'inference_probe',
            httpStatus: 401,
            code: 'AUTH_FAILED',
            message: sampleError || 'Account credential unauthorized',
            testedAt,
            traceId: effectiveTraceId,
            secretTokens,
          });
          agg.byAccount[account.alias] = {
            status: authFailure.readinessStatus,
            testedAt,
            expiresAt,
            latencyMs: null,
            httpStatus: authFailure.httpStatus,
            error: authFailure.message,
            failure: authFailure,
          };
          if (!agg.lastError) {
            agg.lastError = authFailure.message;
            agg.lastStatus = authFailure.readinessStatus;
            agg.lastFailure = authFailure;
          }
          return;
        }

        const startedAt = Date.now();
        try {
          const reply = await callInferenceProvider(
            account,
            {
              prompt: buildReadinessPrompt(runtimeModelId),
              model: runtimeModelId,
              temperature: 0,
              maxTokens: 256,
              timeoutMs,
            },
            fetcher,
            env
          );
          const latencyMs = Math.max(1, Date.now() - startedAt);
          const replyText = typeof reply?.text === 'string' ? reply.text : '';
          const check = verifyReadinessReply(replyText, displayName, runtimeModelId);
          if (check.ready) {
            readyCountForAcct += 1;
            agg.workingAliases.add(account.alias);
            if (agg.bestLatencyMs === null || latencyMs < agg.bestLatencyMs) {
              agg.bestLatencyMs = latencyMs;
            }
            const excerpt = sanitizeDiagnosticText(replyText.trim().slice(0, 140), secretTokens);
            if (!agg.responseExcerpt) {
              agg.responseExcerpt = excerpt;
            }
            agg.byAccount[account.alias] = {
              status: 'ready',
              testedAt,
              expiresAt,
              latencyMs,
              httpStatus: 200,
              responseExcerpt: excerpt,
              error: null,
              failure: null,
            };
          } else {
            failedCountForAcct += 1;
            agg.failedAliases.add(account.alias);
            const failure = classifyProviderFailure({
              providerId: pid,
              accountAlias: account.alias,
              modelId: currentModelId,
              stage: 'response_validation',
              httpStatus: 200,
              code: replyText.trim() ? 'INVALID_COMPLETION' : 'EMPTY_COMPLETION',
              message: check.reason,
              testedAt,
              traceId: effectiveTraceId,
              secretTokens,
            });
            agg.byAccount[account.alias] = {
              status: failure.readinessStatus,
              testedAt,
              expiresAt,
              latencyMs,
              httpStatus: 200,
              error: failure.message,
              failure,
            };
            agg.lastError = failure.message;
            agg.lastHttpStatus = 200;
            agg.lastStatus = failure.readinessStatus;
            agg.lastFailure = failure;
            allFailures.push(failure);
            if (!sampleError) {
              sampleError = failure.message;
              sampleFailure = failure;
            }
          }
        } catch (err) {
          failedCountForAcct += 1;
          const latencyMs = Math.max(1, Date.now() - startedAt);
          const failure = classifyProviderFailure({
            providerId: pid,
            accountAlias: account.alias,
            modelId: currentModelId,
            stage: 'inference_probe',
            err,
            testedAt,
            traceId: effectiveTraceId,
            secretTokens,
          });
          agg.failedAliases.add(account.alias);
          agg.byAccount[account.alias] = {
            status: failure.readinessStatus,
            testedAt,
            expiresAt,
            latencyMs,
            httpStatus: failure.httpStatus,
            error: failure.message,
            failure,
          };
          agg.lastError = failure.message;
          agg.lastHttpStatus = failure.httpStatus;
          agg.lastStatus = failure.readinessStatus;
          agg.lastFailure = failure;
          allFailures.push(failure);
          if (!sampleError) {
            sampleError = failure.message;
            sampleFailure = failure;
          }
          if (failure.readinessStatus === 'auth_failed') {
            consecutiveAuthErrors += 1;
          }
        }
      };

      await mapWithConcurrency(boundedRows, concurrency, probeSingleModel);

      const testedCountForAcct = readyCountForAcct + failedCountForAcct;
      const working = readyCountForAcct > 0;
      const snapRes = await persistAccountReadinessStatus(db, owner, {
        provider: pid,
        alias: account.alias,
        working,
        testedCount: testedCountForAcct,
        readyCount: readyCountForAcct,
        sampleError,
        catalogueStatus: discovery?.catalogueStatus || 'available',
        testedAt,
        traceId: effectiveTraceId,
      });
      if (snapRes.ok) accountSnapshotsUpdated += 1;
      else if (!snapRes.skipped) {
        accountSnapshotsFailed += 1;
        if (snapRes.error) persistenceErrors.push(snapRes.error);
      }

      accountStatuses.push({
        provider: pid,
        providerId: pid,
        alias: account.alias,
        accountAlias: account.alias,
        status: working ? 'working' : 'not_working',
        catalogueStatus: discovery?.catalogueStatus || 'available',
        testedCount: testedCountForAcct,
        readyCount: readyCountForAcct,
        failedCount: failedCountForAcct,
        sampleError: working ? null : sampleError,
        failure: working ? null : sampleFailure,
        testedAt,
        traceId: effectiveTraceId,
      });
    }
  }

  const readyModels = [];
  const unavailableModels = [];
  const toPersist = [];

  for (const agg of modelAgg.values()) {
    const isReady = agg.workingAliases.size > 0;
    const status = isReady ? 'ready' : agg.lastStatus || 'unavailable';
    const readiness = {
      status,
      testedAt,
      expiresAt,
      latencyMs: agg.bestLatencyMs,
      workingAliases: [...agg.workingAliases].sort(),
      failedAliases: [...agg.failedAliases].sort(),
      byAccount: agg.byAccount,
      responseExcerpt: agg.responseExcerpt,
      error: isReady ? null : agg.lastError,
      httpStatus: isReady ? 200 : agg.lastHttpStatus,
      failure: isReady ? null : agg.lastFailure,
      source: agg.discoverySource,
      traceId: effectiveTraceId,
    };
    const summaryItem = {
      modelId: agg.modelId,
      providerId: agg.providerId,
      runtimeModelId: agg.runtimeModelId,
      displayName: agg.displayName,
      isFresh: true,
      isVerifiedReady: isReady,
      ...readiness,
    };
    if (isReady) readyModels.push(summaryItem);
    else unavailableModels.push(summaryItem);

    const canPersistCatalog = Boolean(rest || (db && typeof db.rpc === 'function'));
    if (canPersistCatalog && (!agg.row._synthetic || isReady)) {
      toPersist.push({ row: agg.row, readiness });
    }
  }

  const canPersistCatalog = Boolean(rest || (db && typeof db.rpc === 'function'));
  let persistenceChannel = 'none';
  let updatedRows = 0;
  let failedRows = 0;
  if (rest && toPersist.length > 0) {
    persistenceChannel = 'supabase_rest';
    const persistResults = await mapWithConcurrency(toPersist, 6, ({ row, readiness }) =>
      persistModelReadinessRow(rest, fetcher, row, readiness).catch((err) => ({
        ok: false,
        modelId: row.model_id,
        error: sanitizeDiagnosticText(err?.message || 'Supabase readiness persistence failed'),
      }))
    );
    for (const pr of persistResults) {
      if (pr?.ok) updatedRows += 1;
      else {
        failedRows += 1;
        persistenceErrors.push(
          pr?.error || `Failed to persist readiness for ${pr?.modelId || 'unknown'} (HTTP ${pr?.status ?? 'error'}).`
        );
      }
    }
  } else if (db && typeof db.rpc === 'function' && toPersist.length > 0) {
    persistenceChannel = 'supabase_rpc';
    const rpcRes = await persistModelReadinessViaRpc(db, toPersist);
    updatedRows += rpcRes.updatedRows;
    failedRows += rpcRes.failedRows;
    if (rpcRes.error) {
      persistenceErrors.push(rpcRes.error);
    }
  } else if (readyModels.length + unavailableModels.length > 0 && !canPersistCatalog) {
    persistenceErrors.push('Model readiness catalog persistence unavailable (no Supabase REST or canonical RPC ledger configured); readiness is request-scoped only.');
  }
  const durableCatalogPersisted = updatedRows > 0;
  const persistenceScope = durableCatalogPersisted ? 'durable_supabase' : 'request_only';

  return {
    ok: true,
    traceId: effectiveTraceId,
    testedAt,
    expiresAt,
    freshnessTtlMs: ttlMs,
    dryRun: false,
    includePaid: includePaid === true,
    promptTemplate: READINESS_PROMPT_TEMPLATE,
    skippedPaidProviders,
    discovery: discoverySummary,
    totalTested: readyModels.length + unavailableModels.length,
    readyCount: readyModels.length,
    unavailableCount: unavailableModels.length,
    skippedNonChatCount,
    skippedFreshCount,
    notWorkingAccounts: accountStatuses.filter((a) => a.status === 'not_working'),
    workingAccounts: accountStatuses.filter((a) => a.status === 'working'),
    accountStatuses,
    readyModels,
    unavailableModels,
    failures: allFailures,
    persistence: {
      ok:
        failedRows === 0 &&
        accountSnapshotsFailed === 0 &&
        (toPersist.length === 0 || updatedRows > 0) &&
        (readyModels.length + unavailableModels.length === 0 || canPersistCatalog),
      durable: durableCatalogPersisted,
      scope: persistenceScope,
      channel: persistenceChannel,
      updatedRows,
      failedRows,
      accountSnapshotsUpdated,
      accountSnapshotsFailed,
      errors: persistenceErrors,
    },
  };
}
