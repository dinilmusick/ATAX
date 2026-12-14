/**
 * Automated AI Inference Model Readiness & Availability Verification.
 *
 * Sends a deterministic live readiness prompt to candidate chat models across
 * configured inference provider keys, persists per-model readiness to
 * `atax_intelligence_models.provider_model_metadata`, tags keys with zero
 * responding models as `not_working` in `atax_mcp_upsert_capability_usage_v1`,
 * and exports canonical filtering helpers consumed by:
 *   - Chat `@model` mention listing & invocation
 *   - Agent spawning (`spawnAndRoamAgents`)
 *   - Socket / handoff model candidate listing (`listAvailableModelsForSocket`)
 */
import {
  AI_PROVIDER_ENDPOINTS,
  INFERENCE_PROVIDER_IDS,
  callInferenceProvider,
  configuredInferenceAccounts,
} from './inference-tools.mjs';
import { isOwnerPrincipal } from './provider-accounts.mjs';
import { openControlPlaneLedger, parseDataApiConfig } from './data-api-ledger.mjs';

export const READINESS_PROMPT_TEMPLATE =
  "this is a test message. Respond with '{model_name} is ready!' if you can read this message";

const NON_CHAT_MODEL_PATTERN =
  /(embed|embedding|tts|whisper|stt|transcrib|speech|audio|imagen|veo|lyria|video|image-gen|flux|sdxl|stable-diffusion|diffusion|dall-e|rerank|moderation|shieldgemma|prompt-guard|llama-guard|guard|bark|kokoro|chatterbox|suno|music|:batch|aqa$|text-bison|chat-bison|code-bison)/i;

const DEFAULT_MAX_MODELS_PER_PROVIDER = 12;
const DEFAULT_SINGLE_PROVIDER_MAX_MODELS = 25;
const DEFAULT_CONCURRENCY = 4;
const DEFAULT_PROBE_TIMEOUT_MS = 12000;

export function buildReadinessPrompt(modelName) {
  const cleanName = String(modelName || '').trim() || 'model';
  return `this is a test message. Respond with '${cleanName} is ready!' if you can read this message`;
}

export function isChatCapableModelRow(row) {
  if (!row || typeof row !== 'object') return false;
  if (row.enabled === false) return false;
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
      ['embedding', 'embeddings', 'tts', 'stt', 'audio', 'image', 'image_generation', 'video', 'rerank'].includes(c)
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

export function extractModelReadiness(row) {
  const meta =
    row?.provider_model_metadata && typeof row.provider_model_metadata === 'object'
      ? row.provider_model_metadata
      : row?.providerModelMetadata && typeof row.providerModelMetadata === 'object'
        ? row.providerModelMetadata
        : null;
  const raw =
    (meta?.readiness && typeof meta.readiness === 'object' ? meta.readiness : null) ||
    (row?.readiness && typeof row.readiness === 'object' ? row.readiness : null);

  if (!raw || typeof raw.status !== 'string') {
    const fallbackStatus = String(row?.readinessStatus || row?.readiness_status || '').toLowerCase();
    if (fallbackStatus === 'ready' || fallbackStatus === 'unavailable') {
      return {
        status: fallbackStatus,
        testedAt: row?.readinessTestedAt || row?.readiness_tested_at || null,
        latencyMs: Number.isFinite(Number(row?.readinessLatencyMs)) ? Number(row.readinessLatencyMs) : null,
        workingAliases: Array.isArray(row?.readinessWorkingAliases) ? row.readinessWorkingAliases : [],
        failedAliases: Array.isArray(row?.readinessFailedAliases) ? row.readinessFailedAliases : [],
        responseExcerpt: null,
        error: row?.readinessError || null,
        httpStatus: null,
      };
    }
    return {
      status: 'untested',
      testedAt: null,
      latencyMs: null,
      workingAliases: [],
      failedAliases: [],
      responseExcerpt: null,
      error: null,
      httpStatus: null,
    };
  }

  const status =
    raw.status === 'ready' || raw.status === 'unavailable' ? raw.status : 'untested';
  return {
    status,
    testedAt: raw.testedAt || raw.tested_at || null,
    latencyMs: Number.isFinite(Number(raw.latencyMs ?? raw.latency_ms))
      ? Number(raw.latencyMs ?? raw.latency_ms)
      : null,
    workingAliases: Array.isArray(raw.workingAliases)
      ? raw.workingAliases.map((a) => String(a).toUpperCase())
      : [],
    failedAliases: Array.isArray(raw.failedAliases)
      ? raw.failedAliases.map((a) => String(a).toUpperCase())
      : [],
    responseExcerpt: typeof raw.responseExcerpt === 'string' ? raw.responseExcerpt : null,
    error: typeof raw.error === 'string' ? raw.error : null,
    httpStatus: Number.isFinite(Number(raw.httpStatus)) ? Number(raw.httpStatus) : null,
  };
}

/**
 * Canonical filter for verified available models.
 *
 * Rules:
 * - Models explicitly marked `unavailable` are always excluded (unless `includeUnavailable`).
 * - For any provider where at least one model has been readiness-tested, ONLY models
 *   with `readiness.status === 'ready'` are returned (eliminating untested/broken models).
 * - If `notWorkingAccountKeys` (Set of `provider:ALIAS`) is provided:
 *   - Models whose `workingAliases` are all in `notWorkingAccountKeys` are excluded.
 *   - Providers whose configured aliases are all in `notWorkingAccountKeys` are excluded.
 * - For providers with zero tested models so far, enabled chat-capable models remain
 *   available until the first readiness run completes (unless `requireVerified: true`).
 */
export function filterVerifiedReadyModels(models = [], options = {}) {
  const list = Array.isArray(models) ? models : [];
  const includeUnavailable = options.includeUnavailable === true;
  const requireVerified = options.requireVerified === true;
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

  // Determine which providers have at least one readiness-tested model
  const testedProviders = new Set();
  for (const row of list) {
    const pid = String(row?.provider_id || row?.providerId || '').trim().toLowerCase();
    const readiness = extractModelReadiness(row);
    if (pid && (readiness.status === 'ready' || readiness.status === 'unavailable')) {
      testedProviders.add(pid);
    }
  }

  return list.filter((row) => {
    if (!row || row.enabled === false) return false;
    const pid = String(row.provider_id || row.providerId || '').trim().toLowerCase();
    const readiness = extractModelReadiness(row);

    if (!includeUnavailable && readiness.status === 'unavailable') {
      return false;
    }

    if (workingProviders && pid && !workingProviders.has(pid)) {
      return false;
    }

    if (readiness.status === 'ready') {
      if (readiness.workingAliases.length > 0 && notWorkingKeys.size > 0) {
        const hasWorkingAlias = readiness.workingAliases.some(
          (alias) => !notWorkingKeys.has(`${pid}:${String(alias).toLowerCase()}`)
        );
        if (!hasWorkingAlias) return false;
      }
      return true;
    }

    if (requireVerified) return false;

    // If this provider already has readiness test data, exclude untested models
    if (pid && testedProviders.has(pid)) {
      return false;
    }

    // Before first readiness test for this provider, allow chat-capable enabled models
    return isChatCapableModelRow(row);
  });
}

function getSupabaseRestConfig(env) {
  const cfg = parseDataApiConfig(env);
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

async function fetchCatalogModelsForReadiness(env, fetcher, providerFilter = null) {
  const rest = getSupabaseRestConfig(env);
  if (!rest) return [];
  const params = new URLSearchParams({
    select: 'model_id,provider_id,runtime_model_id,display_name,capabilities,enabled,provider_model_metadata',
    enabled: 'eq.true',
    limit: '500',
  });
  if (providerFilter) {
    params.set('provider_id', `eq.${providerFilter}`);
  }
  const res = await fetcher(`${rest.baseUrl}/rest/v1/atax_intelligence_models?${params.toString()}`, {
    method: 'GET',
    headers: rest.headers,
  });
  if (!res.ok) return [];
  const rows = await res.json().catch(() => []);
  return Array.isArray(rows) ? rows : [];
}

async function persistModelReadinessRow(rest, fetcher, row, readiness) {
  const existingMeta =
    row?.provider_model_metadata && typeof row.provider_model_metadata === 'object'
      ? row.provider_model_metadata
      : {};
  const nextMeta = {
    ...existingMeta,
    readiness,
  };
  const encodedId = encodeURIComponent(String(row.model_id));
  const res = await fetcher(`${rest.baseUrl}/rest/v1/atax_intelligence_models?model_id=eq.${encodedId}`, {
    method: 'PATCH',
    headers: {
      ...rest.headers,
      prefer: 'return=minimal',
    },
    body: JSON.stringify({
      provider_model_metadata: nextMeta,
      updated_at: new Date().toISOString(),
    }),
  });
  return res.ok;
}

async function persistAccountReadinessStatus(db, owner, { provider, alias, working, testedCount, readyCount, sampleError, testedAt }) {
  if (!db || typeof db.rpc !== 'function') return false;
  const healthState = working ? 'healthy' : 'not_working';
  const note = working
    ? `Readiness verified: ${readyCount}/${testedCount} models responded ready.`
    : `Not working: 0/${testedCount} models responded to readiness test${sampleError ? ` (${String(sampleError).slice(0, 140)})` : ''}.`;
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
        consecutive_errors: working ? 0 : testedCount,
        note,
        readiness_status: working ? 'working' : 'not_working',
        readiness_tested_at: testedAt,
        ready_model_count: readyCount,
        tested_model_count: testedCount,
      },
    });
    return true;
  } catch {
    return false;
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
 * Runs live readiness testing across configured inference provider accounts and
 * their catalog models, persists model readiness + `not_working` key tags to Supabase,
 * and returns a structured report.
 */
export async function runModelReadinessTest({
  env,
  principal,
  fetcher = fetch,
  providerId = null,
  alias = null,
  maxModelsPerProvider = null,
  concurrency = DEFAULT_CONCURRENCY,
  retestOnlyNotWorking = false,
  timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
}) {
  if (!isOwnerPrincipal(env, principal)) {
    throw new Error('Model readiness testing requires owner authorization');
  }

  const normalizedProvider = providerId ? String(providerId).trim().toLowerCase() : null;
  const normalizedAlias = alias ? String(alias).trim().toUpperCase() : null;
  if (normalizedProvider && !Object.prototype.hasOwnProperty.call(AI_PROVIDER_ENDPOINTS, normalizedProvider)) {
    throw new Error(`Unsupported inference provider: ${normalizedProvider}`);
  }

  const testedAt = new Date().toISOString();
  const rest = getSupabaseRestConfig(env);
  const db = env?.__ledgerDb || (await openControlPlaneLedger(env).catch(() => null));
  const owner = String(
    principal?.id || env?.MCP_ATAX_OWNER_JWT_SUBJECT || env?.MCP_SHARED_SUBJECT || 'atax-mcp-operator'
  ).trim();

  const { notWorkingKeys } = await loadNotWorkingInferenceAccounts(env, fetcher);

  const targetProviders = normalizedProvider ? [normalizedProvider] : [...INFERENCE_PROVIDER_IDS];
  const accountsByProvider = new Map();

  for (const pid of targetProviders) {
    const configured = configuredInferenceAccounts(env, pid);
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
    return {
      ok: true,
      testedAt,
      promptTemplate: READINESS_PROMPT_TEMPLATE,
      totalTested: 0,
      readyCount: 0,
      unavailableCount: 0,
      skippedNonChatCount: 0,
      readyModels: [],
      unavailableModels: [],
      accountStatuses: [],
      note: retestOnlyNotWorking
        ? 'No inference accounts are currently tagged not_working.'
        : 'No matching inference accounts configured.',
    };
  }

  const catalogRows = await fetchCatalogModelsForReadiness(env, fetcher, normalizedProvider);
  const perProviderLimit =
    Number.isFinite(Number(maxModelsPerProvider)) && Number(maxModelsPerProvider) > 0
      ? Math.min(50, Math.max(1, Math.floor(Number(maxModelsPerProvider))))
      : normalizedProvider
        ? DEFAULT_SINGLE_PROVIDER_MAX_MODELS
        : DEFAULT_MAX_MODELS_PER_PROVIDER;

  // Build candidate models per provider (chat-capable rows from catalog, or provider defaultModel fallback)
  const modelsByProvider = new Map();
  let skippedNonChatCount = 0;
  for (const [pid] of accountsByProvider.entries()) {
    const providerRows = catalogRows.filter((r) => String(r.provider_id || '').toLowerCase() === pid);
    const chatRows = [];
    for (const row of providerRows) {
      if (isChatCapableModelRow(row)) {
        chatRows.push(row);
      } else {
        skippedNonChatCount += 1;
      }
    }
    const specDefault = AI_PROVIDER_ENDPOINTS[pid]?.defaultModel || '';
    chatRows.sort((a, b) => {
      const aDef = String(a.runtime_model_id || '') === specDefault ? 1 : 0;
      const bDef = String(b.runtime_model_id || '') === specDefault ? 1 : 0;
      if (bDef !== aDef) return bDef - aDef;
      return String(a.model_id || '').localeCompare(String(b.model_id || ''));
    });

    if (chatRows.length === 0 && specDefault) {
      chatRows.push({
        model_id: `${pid}/${specDefault}`,
        provider_id: pid,
        runtime_model_id: specDefault,
        display_name: specDefault,
        enabled: true,
        provider_model_metadata: {},
        _synthetic: true,
      });
    }
    modelsByProvider.set(pid, chatRows.slice(0, perProviderLimit));
  }

  const modelAgg = new Map();
  const accountStatuses = [];

  for (const [pid, accounts] of accountsByProvider.entries()) {
    const providerModels = modelsByProvider.get(pid) || [];
    if (providerModels.length === 0) continue;

    for (const account of accounts) {
      let readyCountForAcct = 0;
      let failedCountForAcct = 0;
      let sampleError = null;
      let consecutiveAuthErrors = 0;

      const probeSingleModel = async (row) => {
        const modelId = String(row.model_id);
        const runtimeModelId =
          String(row.runtime_model_id || '').trim() ||
          (modelId.includes('/') ? modelId.slice(modelId.indexOf('/') + 1) : modelId);
        const displayName = String(row.display_name || runtimeModelId).trim();

        if (!modelAgg.has(modelId)) {
          modelAgg.set(modelId, {
            row,
            modelId,
            providerId: pid,
            runtimeModelId,
            displayName,
            workingAliases: new Set(),
            failedAliases: new Set(),
            bestLatencyMs: null,
            responseExcerpt: null,
            lastError: null,
            lastHttpStatus: null,
          });
        }
        const agg = modelAgg.get(modelId);

        if (consecutiveAuthErrors >= 2) {
          failedCountForAcct += 1;
          agg.failedAliases.add(account.alias);
          if (!agg.lastError) agg.lastError = sampleError || 'Account credential unauthorized';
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
              maxTokens: 64,
              timeoutMs,
            },
            fetcher
          );
          const latencyMs = Math.max(1, Date.now() - startedAt);
          const check = verifyReadinessReply(reply.text, displayName, runtimeModelId);
          if (check.ready) {
            readyCountForAcct += 1;
            agg.workingAliases.add(account.alias);
            if (agg.bestLatencyMs === null || latencyMs < agg.bestLatencyMs) {
              agg.bestLatencyMs = latencyMs;
            }
            if (!agg.responseExcerpt) {
              agg.responseExcerpt = String(reply.text || '').trim().slice(0, 140);
            }
          } else {
            failedCountForAcct += 1;
            agg.failedAliases.add(account.alias);
            agg.lastError = check.reason;
            if (!sampleError) sampleError = check.reason;
          }
        } catch (err) {
          failedCountForAcct += 1;
          const status = Number(err?.status) || null;
          const message = String(err?.message || 'Readiness probe failed').slice(0, 180);
          agg.failedAliases.add(account.alias);
          agg.lastError = message;
          agg.lastHttpStatus = status;
          if (!sampleError) sampleError = message;
          if (status === 401 || status === 403) {
            consecutiveAuthErrors += 1;
          }
        }
      };

      await mapWithConcurrency(providerModels, concurrency, probeSingleModel);

      const testedCountForAcct = readyCountForAcct + failedCountForAcct;
      const working = readyCountForAcct > 0;
      await persistAccountReadinessStatus(db, owner, {
        provider: pid,
        alias: account.alias,
        working,
        testedCount: testedCountForAcct,
        readyCount: readyCountForAcct,
        sampleError,
        testedAt,
      });

      accountStatuses.push({
        provider: pid,
        alias: account.alias,
        status: working ? 'working' : 'not_working',
        testedCount: testedCountForAcct,
        readyCount: readyCountForAcct,
        failedCount: failedCountForAcct,
        sampleError: working ? null : sampleError,
        testedAt,
      });
    }
  }

  const readyModels = [];
  const unavailableModels = [];
  const toPersist = [];

  for (const agg of modelAgg.values()) {
    const isReady = agg.workingAliases.size > 0;
    const readiness = {
      status: isReady ? 'ready' : 'unavailable',
      testedAt,
      latencyMs: agg.bestLatencyMs,
      workingAliases: [...agg.workingAliases].sort(),
      failedAliases: [...agg.failedAliases].sort(),
      responseExcerpt: agg.responseExcerpt,
      error: isReady ? null : agg.lastError,
      httpStatus: isReady ? 200 : agg.lastHttpStatus,
    };
    const summaryItem = {
      modelId: agg.modelId,
      providerId: agg.providerId,
      runtimeModelId: agg.runtimeModelId,
      displayName: agg.displayName,
      ...readiness,
    };
    if (isReady) readyModels.push(summaryItem);
    else unavailableModels.push(summaryItem);

    if (!agg.row._synthetic && rest) {
      toPersist.push({ row: agg.row, readiness });
    }
  }

  if (rest && toPersist.length > 0) {
    await mapWithConcurrency(toPersist, 6, ({ row, readiness }) =>
      persistModelReadinessRow(rest, fetcher, row, readiness).catch(() => false)
    );
  }

  return {
    ok: true,
    testedAt,
    promptTemplate: READINESS_PROMPT_TEMPLATE,
    totalTested: readyModels.length + unavailableModels.length,
    readyCount: readyModels.length,
    unavailableCount: unavailableModels.length,
    skippedNonChatCount,
    notWorkingAccounts: accountStatuses.filter((a) => a.status === 'not_working'),
    workingAccounts: accountStatuses.filter((a) => a.status === 'working'),
    accountStatuses,
    readyModels,
    unavailableModels,
  };
}
