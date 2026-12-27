/**
 * tools/atax-mcp/remote-messaging-llm.mjs
 *
 * Server-side @model mention routing, 10-prior / 10-forward message context
 * windowing, rich Markdown/HTML/Poll response parsing, and inference execution
 * for both the ATAX Web Messaging tab and ATAX Remote mobile/desktop apps.
 *
 * Never exposes raw vault API keys to clients.
 */

import {
  MENTION_RESOURCE_KINDS,
  parseResourceMentions,
  evaluateMentionAuthorization,
  revokeMentionGrant,
  assertMentionGrantAuthorized,
} from '../../shared/mention-authorization-contract.mjs';
import { loadMcpRuntimeConfig } from './ledger-config.mjs';
import {
  AI_PROVIDER_ENDPOINTS,
  INFERENCE_PROVIDER_IDS,
  configuredInferenceAccounts,
  executeWeightedInference,
} from './inference-tools.mjs';
import { isOwnerPrincipal } from './provider-accounts.mjs';
import { getBrainState, listBrains, listWorkingBrains } from './brain-store.mjs';
import { openControlPlaneLedger } from './data-api-ledger.mjs';
import {
  extractModelReadiness,
  filterVerifiedReadyModels,
  loadNotWorkingInferenceAccounts,
} from './model-readiness.mjs';

const PROVIDER_LABELS = Object.freeze({
  google: 'Google AI Studio',
  groq: 'Groq',
  cerebras: 'Cerebras',
  openrouter: 'OpenRouter',
  huggingface: 'Hugging Face',
  together: 'Together AI',
  nvidia: 'NVIDIA NIM',
  vercel_ai: 'Vercel AI Gateway',
  zai: 'Z.ai',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
});

export const CHAT_CONTEXT_PRIOR_LIMIT = 10;
export const CHAT_CONTEXT_FORWARD_LIMIT = 10;
export const MENTION_ENTITY_KINDS = MENTION_RESOURCE_KINDS;
export { parseResourceMentions, evaluateMentionAuthorization, revokeMentionGrant, assertMentionGrantAuthorized };

function getSupabaseRestConfig(env) {
  const url = String(env?.ATAX_SUPABASE_URL || env?.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = String(env?.ATAX_SUPABASE_SECRET_KEY || env?.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url.startsWith('https://') || key.length < 20) return null;
  return { url, key };
}

async function hydrateRuntimeEnv(env, fetcher = fetch) {
  let runtimeEnv = { ...(env && typeof env === 'object' ? env : {}) };
  const owner = String(runtimeEnv.MCP_ATAX_OWNER_JWT_SUBJECT || '').trim();
  const hasAnyProviderKey = INFERENCE_PROVIDER_IDS.some(
    (pid) => configuredInferenceAccounts(runtimeEnv, pid).size > 0
  );
  if ((!owner || !hasAnyProviderKey) && !runtimeEnv.__localWorkerMemoryStore && getSupabaseRestConfig(runtimeEnv)) {
    try {
      const hydrated = await loadMcpRuntimeConfig(runtimeEnv);
      if (hydrated && typeof hydrated === 'object') {
        runtimeEnv = { ...runtimeEnv, ...hydrated };
      }
    } catch {
      // Fall back to existing env if runtime config hydration is unavailable.
    }
  }
  return runtimeEnv;
}

function canonicalHandleFromModelId(modelId) {
  return String(modelId || '')
    .trim()
    .replace(/^models\//i, '')
    .replace(/\s+/g, '-');
}

function shortAliasFromModelId(modelId) {
  const cleaned = canonicalHandleFromModelId(modelId);
  const lastSegment = cleaned.includes('/') ? cleaned.split('/').pop() : cleaned;
  return String(lastSegment || cleaned).replace(/:free$/i, '').trim();
}

function humanizeModelName(modelId, displayName) {
  const explicit = String(displayName || '').trim();
  if (explicit && explicit !== modelId) return explicit;
  return canonicalHandleFromModelId(modelId);
}

/**
 * List @-mentionable models from registered, enabled ATAX inference providers.
 * Reads live catalog rows from Supabase when available and always includes
 * each configured provider's default model as a guaranteed fallback.
 */
export async function listChatMentionModels(
  env,
  fetcher = fetch,
  { query = '', limit = 60, includeUnavailable = false } = {}
) {
  const runtimeEnv = await hydrateRuntimeEnv(env, fetcher);
  const { notWorkingKeys } = await loadNotWorkingInferenceAccounts(runtimeEnv, fetcher);

  const accountCountByProvider = new Map();
  const workingProviders = new Set();
  for (const providerId of INFERENCE_PROVIDER_IDS) {
    const accounts = configuredInferenceAccounts(runtimeEnv, providerId);
    if (accounts.size > 0) {
      let workingCount = 0;
      for (const acc of accounts.values()) {
        if (!notWorkingKeys.has(`${providerId}:${acc.alias.toLowerCase()}`)) {
          workingCount += 1;
        }
      }
      if (workingCount > 0 || includeUnavailable) {
        accountCountByProvider.set(providerId, workingCount > 0 ? workingCount : accounts.size);
        if (workingCount > 0) workingProviders.add(providerId);
      }
    }
  }

  const catalogRows = [];
  const testedProviders = new Set();
  const sb = getSupabaseRestConfig(runtimeEnv);
  if (sb && !runtimeEnv.__localWorkerMemoryStore) {
    try {
      const res = await fetcher(
        `${sb.url}/rest/v1/atax_intelligence_models?enabled=eq.true&select=model_id,provider_id,runtime_model_id,display_name,confidence,dimensions,capabilities,enabled,provider_model_metadata&order=confidence.desc,display_name.asc&limit=500`,
        {
          method: 'GET',
          headers: {
            apikey: sb.key,
            authorization: `Bearer ${sb.key}`,
            accept: 'application/json',
          },
          signal: AbortSignal.timeout(10_000),
        }
      );
      if (res.ok) {
        const rows = await res.json().catch(() => []);
        if (Array.isArray(rows)) {
          for (const r of rows) {
            const pid = String(r?.provider_id || '').trim().toLowerCase();
            const rd = extractModelReadiness(r);
            if (pid && (rd.status === 'ready' || rd.status === 'unavailable')) {
              testedProviders.add(pid);
            }
          }
          const verifiedRows = filterVerifiedReadyModels(rows, {
            includeUnavailable,
            notWorkingAccountKeys: notWorkingKeys,
            workingProviders: includeUnavailable ? null : workingProviders,
          });
          for (const row of verifiedRows) {
            const providerId = String(row?.provider_id || '').trim().toLowerCase();
            const modelId = String(row?.runtime_model_id || row?.model_id || '').trim();
            if (!providerId || !modelId) continue;
            if (!accountCountByProvider.has(providerId)) continue;
            const dims = row?.dimensions && typeof row.dimensions === 'object'
              ? Object.values(row.dimensions).map(Number).filter(Number.isFinite)
              : [];
            const avgDim = dims.length > 0 ? dims.reduce((a, b) => a + b, 0) / dims.length : 0;
            const conf = Number.isFinite(Number(row?.confidence)) ? Number(row.confidence) : 0;
            const score = avgDim > 0 ? Math.round(avgDim * 100) / 100 : Math.round(conf * 100);
            const readiness = extractModelReadiness(row);
            catalogRows.push({
              providerId,
              modelId,
              displayName: humanizeModelName(modelId, row?.display_name),
              intelligenceScore: score,
              readinessStatus: readiness.status,
              readinessTestedAt: readiness.testedAt,
              readinessLatencyMs: readiness.latencyMs,
            });
          }
        }
      }
    } catch {
      // Fall back to configured provider defaults below.
    }
  }

  // Only inject default model fallback for working providers that have NOT yet been readiness-tested.
  const seenKey = new Set(catalogRows.map((r) => `${r.providerId}::${r.modelId.toLowerCase()}`));
  for (const [providerId] of accountCountByProvider.entries()) {
    if (!includeUnavailable && testedProviders.has(providerId)) continue;
    const spec = AI_PROVIDER_ENDPOINTS[providerId];
    if (!spec?.defaultModel) continue;
    const key = `${providerId}::${spec.defaultModel.toLowerCase()}`;
    if (!seenKey.has(key)) {
      seenKey.add(key);
      catalogRows.push({
        providerId,
        modelId: spec.defaultModel,
        displayName: humanizeModelName(spec.defaultModel, ''),
        intelligenceScore: 50,
        readinessStatus: 'untested',
        readinessTestedAt: null,
        readinessLatencyMs: null,
      });
    }
  }

  // Detect duplicate short handles across providers so handles stay unique.
  const handleCounts = new Map();
  for (const row of catalogRows) {
    const base = canonicalHandleFromModelId(row.modelId).toLowerCase();
    handleCounts.set(base, (handleCounts.get(base) || 0) + 1);
  }

  const normalized = catalogRows.map((row) => {
    const cleanModel = canonicalHandleFromModelId(row.modelId);
    const isDuplicate = (handleCounts.get(cleanModel.toLowerCase()) || 0) > 1;
    const handle = isDuplicate ? `${row.providerId}/${cleanModel}` : cleanModel;
    const providerLabel = PROVIDER_LABELS[row.providerId] || row.providerId;
    return {
      handle,
      modelId: row.modelId,
      providerId: row.providerId,
      providerLabel,
      displayName: row.displayName,
      shortName: shortAliasFromModelId(row.modelId),
      accountCount: accountCountByProvider.get(row.providerId) || 1,
      intelligenceScore: row.intelligenceScore,
      isFreeTier: Boolean(AI_PROVIDER_ENDPOINTS[row.providerId]?.isFreeTier),
      readinessStatus: row.readinessStatus || 'untested',
      readinessTestedAt: row.readinessTestedAt || null,
      readinessLatencyMs: row.readinessLatencyMs ?? null,
    };
  });

  normalized.sort((a, b) => {
    if (b.intelligenceScore !== a.intelligenceScore) return b.intelligenceScore - a.intelligenceScore;
    if (b.accountCount !== a.accountCount) return b.accountCount - a.accountCount;
    return a.handle.localeCompare(b.handle);
  });

  const q = String(query || '').trim().toLowerCase().replace(/^@+/, '');
  const filtered = q
    ? normalized.filter((item) => {
        const hay = `${item.handle} ${item.modelId} ${item.displayName} ${item.providerId} ${item.providerLabel}`.toLowerCase();
        return hay.includes(q);
      })
    : normalized;

  const cap = Math.max(1, Math.min(200, Number(limit) || 60));
  return {
    models: filtered.slice(0, cap),
    total: filtered.length,
    providers: Array.from(accountCountByProvider.keys()),
  };
}

/**
 * Resolve an @model mention from explicit fields or inline @handle syntax.
 */
export function parseModelMention(body, availableModels = [], explicit = {}) {
  const rawBody = String(body || '');
  const models = Array.isArray(availableModels) ? availableModels : [];

  const explicitModelId = String(explicit?.mentionModelId || explicit?.modelId || '').trim();
  const explicitProviderId = String(explicit?.mentionProviderId || explicit?.providerId || '')
    .trim()
    .toLowerCase();

  if (explicitModelId) {
    const match =
      models.find(
        (m) =>
          (m.modelId.toLowerCase() === explicitModelId.toLowerCase() ||
            m.handle.toLowerCase() === explicitModelId.toLowerCase()) &&
          (!explicitProviderId || m.providerId === explicitProviderId)
      ) ||
      (explicitProviderId
        ? {
            handle: canonicalHandleFromModelId(explicitModelId),
            modelId: explicitModelId,
            providerId: explicitProviderId,
            providerLabel: PROVIDER_LABELS[explicitProviderId] || explicitProviderId,
            displayName: humanizeModelName(explicitModelId, ''),
          }
        : null);

    if (match) {
      const stripped = rawBody
        .replace(new RegExp(`@${escapeRegex(match.handle)}\\b`, 'i'), '')
        .replace(new RegExp(`@${escapeRegex(match.modelId)}\\b`, 'i'), '')
        .trim();
      return {
        matched: true,
        model: match,
        mentionToken: `@${match.handle}`,
        question: stripped || rawBody.trim(),
      };
    }
  }

  // Scan inline @mentions (e.g. @gemini-2.5-flash, @groq/llama-3.3-70b-versatile)
  const mentionRegex = /(^|\s)@([A-Za-z0-9._:/-]{2,128})/g;
  let regexMatch;
  while ((regexMatch = mentionRegex.exec(rawBody)) !== null) {
    const token = regexMatch[2].replace(/[.,!?;:)]+$/, '');
    const lower = token.toLowerCase();

    // 1. Exact handle, modelId, or provider/modelId match
    let found = models.find(
      (m) =>
        m.handle.toLowerCase() === lower ||
        m.modelId.toLowerCase() === lower ||
        `${m.providerId}/${m.modelId}`.toLowerCase() === lower ||
        m.shortName?.toLowerCase() === lower
    );

    // 2. Prefix match if no exact match
    if (!found && lower.length >= 3) {
      found = models.find(
        (m) =>
          m.handle.toLowerCase().startsWith(lower) ||
          m.modelId.toLowerCase().startsWith(lower) ||
          (m.shortName && m.shortName.toLowerCase().startsWith(lower))
      );
    }

    if (found) {
      const cleanedQuestion = rawBody
        .replace(new RegExp(`(^|\\s)@${escapeRegex(token)}(?=$|\\s|[.,!?;:)])`, 'i'), ' ')
        .replace(/\s{2,}/g, ' ')
        .trim();
      return {
        matched: true,
        model: found,
        mentionToken: `@${token}`,
        question: cleanedQuestion || rawBody.trim(),
      };
    }
  }

  return { matched: false, model: null, mentionToken: null, question: rawBody.trim() };
}

function escapeRegex(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function cleanEntityHandlePart(value) {
  return String(value || '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^A-Za-z0-9._:/-]/g, '')
    .slice(0, 96);
}

/**
 * List mentionable ATAX workspace entities: Brains (Working & Long-Term),
 * Visions, Goals, and Tasks from both the Brain store and Supabase work_nodes.
 */
export async function listChatMentionEntities(
  env,
  fetcher = fetch,
  { query = '', kind = null, limit = 120 } = {}
) {
  const runtimeEnv = await hydrateRuntimeEnv(env, fetcher);
  const cleanKind = kind ? String(kind).trim().toLowerCase() : null;
  const entities = [];
  const seen = new Set();

  const pushEntity = (item) => {
    if (!item || !item.id || !item.kind) return;
    const dedupeKey = `${item.kind}::${String(item.id).toLowerCase()}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    entities.push(item);
  };

  // 1. Working Brains & Long-Term Brains from Brain store
  if (!cleanKind || cleanKind === 'brain') {
    try {
      const working = listWorkingBrains();
      for (const wb of Array.isArray(working) ? working : []) {
        if (!wb?.id) continue;
        const handle = `brain:${cleanEntityHandlePart(wb.id)}`;
        pushEntity({
          id: wb.id,
          kind: 'brain',
          subkind: 'working',
          handle,
          mentionToken: `@${handle}`,
          title: String(wb.name || wb.id).trim(),
          subtitle: wb.isActive ? 'Working Brain (Active)' : 'Working Brain',
          description: String(wb.description || '').trim().slice(0, 320),
          status: wb.isActive ? 'active' : 'working',
          nodeKey: wb.id,
          scopeKey: wb.scopeKey || null,
          tags: Array.isArray(wb.tags) ? wb.tags.slice(0, 8) : [],
        });
      }
    } catch {
      // ignore Brain store errors
    }

    try {
      const longTerm = listBrains();
      for (const b of Array.isArray(longTerm) ? longTerm : []) {
        if (!b?.id) continue;
        const handle = `brain:${cleanEntityHandlePart(b.id)}`;
        pushEntity({
          id: b.id,
          kind: 'brain',
          subkind: 'long_term',
          handle,
          mentionToken: `@${handle}`,
          title: String(b.name || b.id).trim(),
          subtitle: b.isGuardrail ? 'Guardrail Brain' : 'Long-Term Brain',
          description: String(b.description || '').trim().slice(0, 320),
          status: b.isGuardrail ? 'guardrail' : 'long_term',
          nodeKey: b.id,
          scopeKey: b.scopeKey || null,
          tags: Array.isArray(b.tags) && b.tags.length > 0 ? b.tags.slice(0, 8) : (Array.isArray(b.topTags) ? b.topTags.slice(0, 8) : []),
        });
      }
    } catch {
      // ignore Brain store errors
    }
  }

  // 2. Custom Visions, Goals, and Capability Workflows from Brain store
  if (!cleanKind || cleanKind === 'vision' || cleanKind === 'goal' || cleanKind === 'capability_workflow') {
    try {
      const vs = getBrainState();
      const customNodes = Array.isArray(vs?.customDomainNodes) ? vs.customDomainNodes : [];
      for (const node of customNodes) {
        const nk = String(node?.domainKind || '').toLowerCase();
        if (nk !== 'vision' && nk !== 'goal' && nk !== 'capability_workflow') continue;
        if (cleanKind && nk !== cleanKind) continue;
        const keyPart = cleanEntityHandlePart(node.readableKey || node.id);
        const handle = `${nk}:${keyPart}`;
        pushEntity({
          id: String(node.id),
          kind: nk,
          subkind: 'canvas',
          handle,
          mentionToken: `#${handle}`,
          title: String(node.title || node.readableKey || node.id).trim(),
          subtitle: `${nk.charAt(0).toUpperCase() + nk.slice(1)}${node.status ? ` · ${node.status}` : ''}`,
          description: String(node.description || '').trim().slice(0, 320),
          status: String(node.status || 'active'),
          nodeKey: String(node.readableKey || node.id),
          scopeKey: node.scopeKey || null,
          tags: Array.isArray(node.domainTags) ? node.domainTags.slice(0, 8) : [],
        });
      }
    } catch {
      // ignore Brain store errors
    }
  }

  // 3. Canonical Visions, Goals, and Tasks from Supabase work_nodes
  const sb = getSupabaseRestConfig(runtimeEnv);
  if (
    sb &&
    !runtimeEnv.__localWorkerMemoryStore &&
    (!cleanKind || cleanKind === 'vision' || cleanKind === 'goal' || cleanKind === 'capability_workflow')
  ) {
    try {
      const levelFilter = cleanKind ? `level=eq.${encodeURIComponent(cleanKind)}&` : '';
      const res = await fetcher(
        `${sb.url}/rest/v1/work_nodes?${levelFilter}select=id,node_key,level,parent_id,system_key,title,description,status,progress&order=updated_at.desc&limit=200`,
        {
          method: 'GET',
          headers: {
            apikey: sb.key,
            authorization: `Bearer ${sb.key}`,
            accept: 'application/json',
          },
          signal: AbortSignal.timeout(8_000),
        }
      );
      if (res.ok) {
        const rows = await res.json().catch(() => []);
        if (Array.isArray(rows)) {
          for (const row of rows) {
            const nk = String(row?.level || '').toLowerCase();
            if (nk !== 'vision' && nk !== 'goal' && nk !== 'capability_workflow') continue;
            if (cleanKind && nk !== cleanKind) continue;
            const nodeKey = String(row.node_key || row.id || '').trim();
            const handle = `${nk}:${cleanEntityHandlePart(nodeKey || row.id)}`;
            const progressStr = Number.isFinite(Number(row.progress)) ? ` (${Math.round(Number(row.progress))}%)` : '';
            pushEntity({
              id: String(row.id),
              kind: nk,
              subkind: 'substrate',
              handle,
              mentionToken: `#${handle}`,
              title: String(row.title || nodeKey || row.id).trim(),
              subtitle: `${nk.charAt(0).toUpperCase() + nk.slice(1)}${row.status ? ` · ${row.status}` : ''}${progressStr}`,
              description: String(row.description || '').trim().slice(0, 320),
              status: String(row.status || 'active'),
              nodeKey,
              scopeKey: row.system_key ? `system:${row.system_key}` : null,
              tags: row.system_key ? [String(row.system_key)] : [],
            });
          }
        }
      }
    } catch {
      // Graceful fallback if work_nodes query fails
    }
  }

  const q = String(query || '').trim().toLowerCase().replace(/^[@#]+/, '');
  const filtered = q
    ? entities.filter((e) => {
        const hay = `${e.handle} ${e.id} ${e.nodeKey || ''} ${e.title} ${e.description} ${e.kind} ${(e.tags || []).join(' ')}`.toLowerCase();
        return hay.includes(q);
      })
    : entities;

  const kindOrder = { agent: 0, atax: 1, brain: 2, vision: 3, goal: 4, storage_volume: 5, capability_workflow: 6 };
  filtered.sort((a, b) => {
    const ka = kindOrder[a.kind] ?? 9;
    const kb = kindOrder[b.kind] ?? 9;
    if (ka !== kb) return ka - kb;
    return a.title.localeCompare(b.title);
  });

  const cap = Math.max(1, Math.min(250, Number(limit) || 120));
  return {
    entities: filtered.slice(0, cap),
    total: filtered.length,
  };
}

/**
 * Unified mention catalog for Slack-like chat autocomplete & MCP discovery:
 * returns registered LLM models + Brains, Visions, Goals, and Tasks.
 */
export async function listChatMentionsCatalog(
  env,
  fetcher = fetch,
  { query = '', kind = null, limit = 120 } = {}
) {
  const cleanKind = kind ? String(kind).trim().toLowerCase() : null;
  const wantModels = !cleanKind || cleanKind === 'all' || cleanKind === 'model' || cleanKind === 'models';
  const wantEntities =
    !cleanKind ||
    cleanKind === 'all' ||
    MENTION_ENTITY_KINDS.includes(cleanKind) ||
    ['agents', 'brains', 'visions', 'goals', 'storage_volumes', 'volumes', 'workflows', 'capability_workflows'].includes(cleanKind);
  const entityKindFilter =
    cleanKind && cleanKind !== 'all' && cleanKind !== 'model' && cleanKind !== 'models'
      ? cleanKind.replace(/s$/, '')
      : null;

  const [modelsRes, entitiesRes] = await Promise.all([
    wantModels
      ? listChatMentionModels(env, fetcher, { query, limit: Math.min(limit, 100) }).catch(() => ({
          models: [],
          total: 0,
          providers: [],
        }))
      : Promise.resolve({ models: [], total: 0, providers: [] }),
    wantEntities
      ? listChatMentionEntities(env, fetcher, { query, kind: entityKindFilter, limit }).catch(() => ({
          entities: [],
          total: 0,
        }))
      : Promise.resolve({ entities: [], total: 0 }),
  ]);

  const entities = Array.isArray(entitiesRes.entities) ? entitiesRes.entities : [];
  const models = Array.isArray(modelsRes.models) ? modelsRes.models : [];
  const counts = {
    models: models.length,
    brains: entities.filter((e) => e.kind === 'brain').length,
    visions: entities.filter((e) => e.kind === 'vision').length,
    goals: entities.filter((e) => e.kind === 'goal').length,
    storage_volumes: entities.filter((e) => e.kind === 'storage_volume').length,
    capability_workflows: entities.filter((e) => e.kind === 'capability_workflow').length,
    total: models.length + entities.length,
  };

  return {
    models,
    entities,
    providers: modelsRes.providers || [],
    counts,
  };
}

/**
 * Parse inline @kind:id / #kind:id / #nodeKey entity references and explicit
 * mention selections against the available ATAX entity catalog.
 */
export function parseEntityMentions(body, availableEntities = [], explicitMentions = []) {
  const rawBody = String(body || '');
  const list = Array.isArray(availableEntities) ? availableEntities : [];
  const byHandle = new Map();
  const byId = new Map();
  const byNodeKey = new Map();

  for (const ent of list) {
    if (!ent || !ent.id || !ent.kind) continue;
    byHandle.set(String(ent.handle || `${ent.kind}:${ent.id}`).toLowerCase(), ent);
    byId.set(String(ent.id).toLowerCase(), ent);
    if (ent.nodeKey) byNodeKey.set(String(ent.nodeKey).toLowerCase(), ent);
  }

  const resolved = [];
  const seen = new Set();
  const addMatch = (ent) => {
    if (!ent || !ent.id || !ent.kind) return;
    const key = `${ent.kind}::${String(ent.id).toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    resolved.push({
      id: ent.id,
      kind: ent.kind,
      subkind: ent.subkind || null,
      handle: ent.handle || `${ent.kind}:${ent.id}`,
      title: ent.title || ent.id,
      status: ent.status || null,
      nodeKey: ent.nodeKey || null,
      description: String(ent.description || '').slice(0, 280),
      tags: Array.isArray(ent.tags) ? ent.tags.slice(0, 6) : [],
    });
  };

  // 1. Explicit mentions supplied by UI or MCP caller
  for (const item of Array.isArray(explicitMentions) ? explicitMentions : []) {
    if (!item) continue;
    if (typeof item === 'string') {
      const clean = item.trim().replace(/^[@#]+/, '').toLowerCase();
      const hit = byHandle.get(clean) || byId.get(clean) || byNodeKey.get(clean);
      if (hit) addMatch(hit);
      continue;
    }
    if (typeof item === 'object') {
      const handleKey = String(item.handle || (item.kind && item.id ? `${item.kind}:${item.id}` : '')).toLowerCase();
      const idKey = String(item.id || '').toLowerCase();
      const hit = byHandle.get(handleKey) || byId.get(idKey) || byNodeKey.get(idKey);
      if (hit) {
        addMatch(hit);
      } else if (item.id && item.kind && MENTION_ENTITY_KINDS.includes(String(item.kind).toLowerCase())) {
        addMatch({
          id: String(item.id),
          kind: String(item.kind).toLowerCase(),
          handle: item.handle || `${String(item.kind).toLowerCase()}:${item.id}`,
          title: String(item.title || item.id),
          status: item.status || null,
          nodeKey: item.nodeKey || null,
          description: String(item.description || ''),
          tags: Array.isArray(item.tags) ? item.tags : [],
        });
      }
    }
  }

  // 2. Inline @kind:token, #kind:token, #nodeKey, or @id tokens
  const tokenRegex = /(^|\s)[@#]([A-Za-z0-9._:/-]{2,128})/g;
  let match;
  while ((match = tokenRegex.exec(rawBody)) !== null) {
    const token = match[2].replace(/[.,!?;:)]+$/, '');
    const lower = token.toLowerCase();
    let hit = byHandle.get(lower) || byId.get(lower) || byNodeKey.get(lower);
    if (!hit && lower.includes(':')) {
      const [prefix, rest] = lower.split(':');
      if (MENTION_ENTITY_KINDS.includes(prefix) && rest) {
        hit = list.find(
          (e) =>
            e.kind === prefix &&
            (String(e.id).toLowerCase() === rest ||
              String(e.nodeKey || '').toLowerCase() === rest ||
              String(e.handle).toLowerCase() === lower)
        );
      }
    }
    if (hit) addMatch(hit);
    if (resolved.length >= 16) break;
  }

  return resolved.slice(0, 16);
}

/**
 * Convenience helper: resolves entity mentions for an outgoing message only when
 * inline @/# tokens or explicit mention arrays are present.
 */
export async function resolveMessageEntityMentions(
  env,
  fetcher = fetch,
  body = '',
  explicitMentions = []
) {
  const rawBody = String(body || '');
  const hasExplicit = Array.isArray(explicitMentions) && explicitMentions.length > 0;
  const hasInlineToken = /(^|\s)[@#][A-Za-z0-9._:/-]{2,128}/.test(rawBody);
  if (!hasExplicit && !hasInlineToken) return [];
  try {
    const { entities } = await listChatMentionEntities(env, fetcher, { limit: 250 });
    return parseEntityMentions(rawBody, entities, explicitMentions);
  } catch {
    return parseEntityMentions(rawBody, [], explicitMentions);
  }
}

/**
 * Build a bounded conversation context window of up to 10 messages prior
 * and up to 10 messages forward around the anchor message.
 */
export function buildChatContextWindow(
  allMessages = [],
  anchorMessageId = null,
  { prior = CHAT_CONTEXT_PRIOR_LIMIT, forward = CHAT_CONTEXT_FORWARD_LIMIT } = {}
) {
  const list = Array.isArray(allMessages) ? allMessages : [];
  if (list.length === 0) {
    return {
      anchor: null,
      anchorIndex: -1,
      priorMessages: [],
      forwardMessages: [],
      priorCount: 0,
      forwardCount: 0,
      transcript: '',
    };
  }

  let anchorIndex = -1;
  if (anchorMessageId) {
    anchorIndex = list.findIndex((m) => String(m?.id || '') === String(anchorMessageId));
  }
  if (anchorIndex === -1) {
    anchorIndex = list.length - 1;
  }

  const startIdx = Math.max(0, anchorIndex - Math.max(0, Number(prior) || 0));
  const endIdx = Math.min(list.length, anchorIndex + 1 + Math.max(0, Number(forward) || 0));

  const priorMessages = list.slice(startIdx, anchorIndex);
  const anchor = list[anchorIndex] || null;
  const forwardMessages = list.slice(anchorIndex + 1, endIdx);

  const formatMsg = (m, tag) => {
    const who = m?.senderLabel || m?.senderType || 'user';
    const role = m?.senderType === 'mcp_agent' ? 'assistant' : m?.senderType || 'user';
    const ts = m?.createdAt ? ` @ ${m.createdAt}` : '';
    const body = String(m?.body || '').slice(0, 1200);
    const extras = [];
    const polls = Array.isArray(m?.metadata?.polls) ? m.metadata.polls : [];
    for (const poll of polls) {
      const opts = Array.isArray(poll?.options)
        ? poll.options.map((o) => `${o.label} (${Array.isArray(o.votes) ? o.votes.length : 0})`).join(', ')
        : '';
      if (poll?.question) extras.push(`  [Poll ${poll.id}: "${poll.question}" -> ${opts}]`);
    }
    const questionnaires = Array.isArray(m?.metadata?.questionnaires) ? m.metadata.questionnaires : [];
    for (const qnr of questionnaires) {
      const subs = Array.isArray(qnr?.submissions) ? qnr.submissions : [];
      const qList = Array.isArray(qnr?.questions)
        ? qnr.questions.map((q) => `${q.id}:${q.prompt}`).join(' | ')
        : '';
      const subSummary = subs
        .slice(-6)
        .map((s) => `${s.respondentLabel || s.respondentId}=${JSON.stringify(s.answers || {})}`)
        .join('; ');
      if (qnr?.title) {
        extras.push(
          `  [Questionnaire ${qnr.id}: "${qnr.title}" (${subs.length} responses) Questions: ${qList}${subSummary ? ` | Answers: ${subSummary}` : ''}]`
        );
      }
    }
    return `[${tag}] (${role}: ${who}${ts}): ${body}${extras.length ? '\n' + extras.join('\n') : ''}`;
  };

  const lines = [];
  if (priorMessages.length > 0) {
    lines.push(`--- PRIOR MESSAGES (${priorMessages.length}, up to ${prior}) ---`);
    priorMessages.forEach((m, i) => lines.push(formatMsg(m, `PRIOR -${priorMessages.length - i}`)));
  }
  if (anchor) {
    lines.push('--- TARGET / ANCHOR MESSAGE ---');
    lines.push(formatMsg(anchor, 'ANCHOR'));
  }
  if (forwardMessages.length > 0) {
    lines.push(`--- FORWARD MESSAGES (${forwardMessages.length}, up to ${forward}) ---`);
    forwardMessages.forEach((m, i) => lines.push(formatMsg(m, `FORWARD +${i + 1}`)));
  }

  return {
    anchor,
    anchorIndex,
    priorMessages,
    forwardMessages,
    priorCount: priorMessages.length,
    forwardCount: forwardMessages.length,
    transcript: lines.join('\n'),
  };
}

const QUESTIONNAIRE_TYPES = new Set(['single_choice', 'multi_choice', 'text', 'rating', 'boolean']);

/**
 * Normalize structured poll definitions supplied by UI, MCP tools, or fenced blocks.
 */
export function normalizeChatPolls(rawPolls = [], nowMs = Date.now()) {
  const list = Array.isArray(rawPolls) ? rawPolls : [];
  const normalized = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const question = String(raw.question || '').trim().slice(0, 280);
    const rawOptions = Array.isArray(raw.options) ? raw.options : [];
    const options = rawOptions
      .map((opt, idx) => {
        const label = typeof opt === 'string' ? opt.trim() : String(opt?.label || '').trim();
        if (!label) return null;
        return {
          id: String((typeof opt === 'object' && opt?.id) || `opt_${idx + 1}`).trim().slice(0, 48),
          label: label.slice(0, 160),
          votes: Array.isArray(opt?.votes) ? opt.votes : [],
        };
      })
      .filter(Boolean)
      .slice(0, 10);
    if (!question || options.length < 2) continue;
    normalized.push({
      id: String(raw.id || `poll_${normalized.length + 1}_${nowMs.toString(36)}`).trim().slice(0, 64),
      question,
      allowMultiple: Boolean(raw.allowMultiple),
      options,
    });
    if (normalized.length >= 4) break;
  }
  return normalized;
}

/**
 * Normalize structured questionnaire definitions for planning & multi-agent alignment.
 */
export function normalizeChatQuestionnaires(rawQuestionnaires = [], nowMs = Date.now()) {
  const list = Array.isArray(rawQuestionnaires) ? rawQuestionnaires : [];
  const normalized = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const title = String(raw.title || '').trim().slice(0, 200);
    const description = String(raw.description || '').trim().slice(0, 600);
    const rawQuestions = Array.isArray(raw.questions) ? raw.questions : [];
    const questions = [];
    for (let i = 0; i < rawQuestions.length && questions.length < 12; i += 1) {
      const q = rawQuestions[i];
      if (!q || typeof q !== 'object') continue;
      const prompt = String(q.prompt || q.question || '').trim().slice(0, 320);
      if (!prompt) continue;
      const rawType = String(q.type || 'text').trim().toLowerCase();
      const type = QUESTIONNAIRE_TYPES.has(rawType) ? rawType : 'text';
      const options =
        type === 'single_choice' || type === 'multi_choice'
          ? (Array.isArray(q.options) ? q.options : [])
              .map((o) => (typeof o === 'string' ? o.trim() : String(o?.label || '').trim()))
              .filter(Boolean)
              .map((o) => o.slice(0, 140))
              .slice(0, 10)
          : undefined;
      if ((type === 'single_choice' || type === 'multi_choice') && (!options || options.length < 2)) {
        continue;
      }
      const scaleMin = type === 'rating' ? Math.max(0, Math.min(5, Number(q.scaleMin ?? 1) || 1)) : undefined;
      const scaleMax = type === 'rating' ? Math.max((scaleMin || 1) + 1, Math.min(10, Number(q.scaleMax ?? 5) || 5)) : undefined;
      questions.push({
        id: String(q.id || `q_${questions.length + 1}`).trim().slice(0, 48),
        prompt,
        type,
        required: Boolean(q.required),
        ...(options ? { options } : {}),
        ...(type === 'rating' ? { scaleMin, scaleMax } : {}),
        ...(q.placeholder ? { placeholder: String(q.placeholder).trim().slice(0, 160) } : {}),
      });
    }
    if (!title || questions.length === 0) continue;
    normalized.push({
      id: String(raw.id || `qnr_${normalized.length + 1}_${nowMs.toString(36)}`).trim().slice(0, 64),
      title,
      ...(description ? { description } : {}),
      status: raw.status === 'closed' ? 'closed' : 'open',
      questions,
      submissions: Array.isArray(raw.submissions) ? raw.submissions : [],
    });
    if (normalized.length >= 3) break;
  }
  return normalized;
}

/**
 * Detect whether raw pasted or generated text is a standalone HTML fragment/document.
 */
export function detectHtmlContent(rawText) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return false;
  if (/^<!doctype\s+html\b/i.test(trimmed) || /^<html\b/i.test(trimmed)) return true;
  if (
    /^<(?:div|section|article|table|header|footer|main|aside|nav|ul|ol|dl|h[1-6]|p|blockquote|figure|details|fieldset|form|pre|hr)\b[^>]*>/i.test(
      trimmed
    ) &&
    /<\/[a-z][a-z0-9-]*>\s*$/i.test(trimmed)
  ) {
    return true;
  }
  return false;
}

/**
 * Parse a chat message or LLM reply into rich Markdown/HTML content plus
 * optional structured interactive polls (```atax-poll```) and questionnaires
 * (```atax-questionnaire```).
 */
export function parseRichAiResponse(rawText, { explicitPolls = [], explicitQuestionnaires = [], preferredFormat = null } = {}) {
  const source = String(rawText || '').trim();
  const nowMs = Date.now();
  const extractedPolls = [];
  const extractedQuestionnaires = [];

  const pollRegex = /```atax-poll\s*([\s\S]*?)```/gi;
  let cleaned = source.replace(pollRegex, (fullMatch, jsonBlock) => {
    try {
      const parsed = JSON.parse(String(jsonBlock || '').trim());
      const norm = normalizeChatPolls([parsed], nowMs + extractedPolls.length);
      if (norm.length > 0) {
        extractedPolls.push(norm[0]);
        return '';
      }
    } catch {
      // Leave malformed poll fence untouched so user can still read it.
    }
    return fullMatch;
  });

  const qnrRegex = /```atax-questionnaire\s*([\s\S]*?)```/gi;
  cleaned = cleaned.replace(qnrRegex, (fullMatch, jsonBlock) => {
    try {
      const parsed = JSON.parse(String(jsonBlock || '').trim());
      const norm = normalizeChatQuestionnaires([parsed], nowMs + extractedQuestionnaires.length);
      if (norm.length > 0) {
        extractedQuestionnaires.push(norm[0]);
        return '';
      }
    } catch {
      // Leave malformed questionnaire fence untouched so user can still read it.
    }
    return fullMatch;
  });

  const polls = [...normalizeChatPolls(explicitPolls, nowMs), ...extractedPolls].slice(0, 4);
  const questionnaires = [
    ...normalizeChatQuestionnaires(explicitQuestionnaires, nowMs),
    ...extractedQuestionnaires,
  ].slice(0, 3);

  cleaned = cleaned.replace(/\n{3,}/g, '\n\n').trim();
  if (!cleaned && polls.length > 0) {
    cleaned = `**Poll:** ${polls[0].question}`;
  } else if (!cleaned && questionnaires.length > 0) {
    cleaned = `**Questionnaire:** ${questionnaires[0].title}`;
  }

  const looksLikeHtml = detectHtmlContent(cleaned);
  const contentFormat =
    preferredFormat === 'html' || looksLikeHtml ? 'html' : 'markdown';

  return {
    body: cleaned,
    contentFormat,
    polls,
    questionnaires,
  };
}

const MAX_CHAT_MCP_ROUNDS = 6;
const MAX_CHAT_TOOL_RESULT_CHARS = 14000;

function buildOwnerChatPrincipal(runtimeEnv, owner) {
  const scopes = new Set(['atax:read', 'atax:write', 'atax:verify', 'atax:admin']);
  if (typeof runtimeEnv?.MCP_AUTH_OWNER_SCOPES === 'string') {
    for (const s of runtimeEnv.MCP_AUTH_OWNER_SCOPES.split(/\s+/)) {
      if (s.trim()) scopes.add(s.trim());
    }
  }
  return {
    authMethod: 'jwt',
    id: owner,
    clientId: 'atax-chat-agent',
    scopes,
  };
}

function parseFallbackMcpCalls(text) {
  if (!text || typeof text !== 'string') return [];
  const calls = [];
  const re = /```atax-mcp-call\s*([\s\S]*?)```/gi;
  let match;
  while ((match = re.exec(text)) !== null) {
    try {
      const parsed = JSON.parse(match[1].trim());
      if (parsed && typeof parsed === 'object' && typeof parsed.name === 'string' && parsed.name.trim()) {
        calls.push({
          id: `fcall_${Date.now()}_${calls.length}`,
          name: parsed.name.trim(),
          arguments: parsed.arguments && typeof parsed.arguments === 'object' ? parsed.arguments : {},
        });
      }
    } catch {
      // Ignore malformed fallback block
    }
  }
  return calls;
}

function stripFallbackMcpBlocks(text) {
  return String(text || '').replace(/```atax-mcp-call\s*[\s\S]*?```/gi, '').trim();
}

function extractRpcToolResultText(rpcReply) {
  if (!rpcReply || typeof rpcReply !== 'object') {
    return JSON.stringify({ error: 'Empty MCP response' });
  }
  if (rpcReply.error) {
    return JSON.stringify({ error: rpcReply.error.message || 'MCP error', code: rpcReply.error.code });
  }
  const content = rpcReply.result?.content;
  if (Array.isArray(content) && content.length > 0) {
    const joined = content
      .map((item) => (typeof item?.text === 'string' ? item.text : JSON.stringify(item)))
      .join('\n');
    return joined.length > MAX_CHAT_TOOL_RESULT_CHARS
      ? `${joined.slice(0, MAX_CHAT_TOOL_RESULT_CHARS)}\n...[truncated]`
      : joined;
  }
  const serialized = JSON.stringify(rpcReply.result ?? {});
  return serialized.length > MAX_CHAT_TOOL_RESULT_CHARS
    ? `${serialized.slice(0, MAX_CHAT_TOOL_RESULT_CHARS)}...[truncated]`
    : serialized;
}

export function buildRichChatSystemPrompt(
  model,
  contextWindow,
  { groupInfo = null, mentionedEntities = [], mcpTools = [], boardSummary = null } = {}
) {
  const lines = [
    `You are ${model.displayName} (${model.providerId}), an AI agent summoned via @mention inside an ATAX Messaging conversation.`,
    'Participants include the ATAX owner (Web Dashboard), ATAX Remote app users (Android/iOS/Desktop), MCP client agents, and other registered AI models collaborating in text.',
    `You have visibility into up to ${CHAT_CONTEXT_PRIOR_LIMIT} messages prior and ${CHAT_CONTEXT_FORWARD_LIMIT} messages forward around the referenced message (${contextWindow.priorCount} prior, ${contextWindow.forwardCount} forward provided).`,
  ];
  if (groupInfo) {
    lines.push(
      `This conversation is a Group Chat channel named "${groupInfo.name}" (${groupInfo.groupId})${groupInfo.topic ? ` — Topic: ${groupInfo.topic}` : ''}. Member remotes: ${(groupInfo.memberWorkerIds || []).join(', ') || 'none'}.`
    );
  }
  if (Array.isArray(mentionedEntities) && mentionedEntities.length > 0) {
    lines.push(
      `The message references ${mentionedEntities.length} ATAX workspace entity/entities (Brains, Visions, Goals, Capability Workflows, or Storage Volumes). Treat their exact IDs, handles, node keys, titles, and descriptions as authoritative references; do not silently drop or replace them.`
    );
    for (const entity of mentionedEntities) {
      lines.push(
        `- ${String(entity.kind || 'entity').toUpperCase()} ${entity.title || entity.id} | id=${entity.id} | handle=${entity.handle || 'n/a'} | subtype=${entity.subkind || 'n/a'} | nodeKey=${entity.nodeKey || 'n/a'} | scopeKey=${entity.scopeKey || 'n/a'}${entity.description ? ` | description=${String(entity.description).slice(0, 320)}` : ''}`
      );
    }
    lines.push(
      'Resolve the referenced entities through the live ATAX MCP tools when their full graph or workspace content is needed. A mention summary is a pointer, not a substitute for reading the referenced entity.'
    );
  }
  if (typeof boardSummary === 'string' && boardSummary.trim()) {
    lines.push(
      '',
      'Current Collaborate Board Snapshot (read-only summary; emit ```atax-board-ops to modify or expand):',
      boardSummary.trim().slice(0, 3500)
    );
  }
  if (Array.isArray(mcpTools) && mcpTools.length > 0) {
    lines.push(
      '',
      'ATAX MCP Tool Access (Live Canonical Pipeline):',
      'You have direct access to the exact same ATAX MCP module tools as an external MCP client. Whenever the user asks about Brains, Visions, Goals, Tasks, Sticky Notes, WorkSockets, Workers, Models, Skills, Workflows, Accounts, or Settings, CALL the appropriate ATAX MCP tool instead of guessing or saying you cannot access ATAX:',
      'MANDATORY SESSION BOOTSTRAP — before any context-bearing or operational tool call, call atax_module_brains with arguments {operation:"atax_session_brain_options",input:{}}; inspect the returned options, then call atax_module_brains with {operation:"atax_session_brain_select",input:{working_brain_id:"..."}} for an existing Brain or {operation:"atax_session_brain_select",input:{create:{name,description,domain_tags}}} to create and bind one. If the tool list exposes the session operations directly on a legacy surface, call those standalone tools instead. Prefer reusing the most relevant existing Working Brain; create a new topic-specific Working Brain only when none is suitable. Never assume a default or infer a global active Working Brain. This selection is scoped to your own chat MCP session.',
      'If a referenced Brain is a Working Brain (subkind=working), select that exact Working Brain for this chat session through atax_module_brains/atax_session_brain_select. If multiple Working Brains are mentioned, bind only the one most relevant to this request; if no clear choice exists, ask the user rather than silently switching. If a referenced Brain is a Persistent Brain (subkind=long_term), select a suitable Working Brain first, then call atax_module_brains with operation=atax_brain_working_mount and the exact brain_id to mount/reference that Persistent Brain in the selected workspace. Resolve each #vision, #goal, #capability_workflow, and #storage_volume by its exact entity ID or node key under the explicitly authorized scoped mention grants. Never assume ambient full-surface tool access. Do not treat a display name alone as an entity identifier.',
      ...mcpTools.map((t) => `- ${t.name}: ${t.description}`),
      'Each module tool takes `{ "operation": "<op_name>", "input": { ... } }`. Useful starting operations:',
      '- Brains & Visions (`atax_module_brains`): `state.get`, `operations.list`, `atax_brain_list`, `atax_brain_working_list`, `atax_brain_viewport_get`, `atax_query_graph`, `atax_domain_space_search`',
      '- WorkSockets (`atax_module_worksockets`): `state.get`, `operations.list`',
      '- Workers & Deployments (`atax_module_workers`): `state.get`, `operations.list`',
      '- Models & Intelligence (`atax_module_intelligence`): `state.get`, `operations.list`, `atax_intelligence_models`, `atax_inference_models_test`',
      '- Capabilities/Skills (`atax_module_skills`), Workflows (`atax_module_workflows`), Settings/Accounts (`atax_module_settings`): `state.get`, `operations.list`',
      'Use native function calling when available; otherwise you may emit a fenced ```atax-mcp-call block containing JSON `{"name":"atax_module_brains","arguments":{"operation":"atax_brain_list","input":{}}}` and you will receive the live result before writing your final reply.'
    );
  }
  lines.push(
    '',
    'Rich rendering & planning capabilities:',
    '- Your responses are rendered with full Markdown support (headings, bold/italic, lists, checklists, tables, blockquotes, inline code, fenced code blocks, and HTTPS links).',
    '- You may also output clean, safe HTML fragments (no <script>, <iframe>, or inline event handlers) when structured cards or layouts improve clarity.',
    '- Whenever the user asks for a poll, vote, or quick decision among choices, include a fenced ```atax-poll block with valid JSON:',
    '```atax-poll',
    '{"question":"Your poll question?","allowMultiple":false,"options":["Option 1","Option 2","Option 3"]}',
    '```',
    '- Whenever planning requires structured input across multiple questions (requirements, priorities, trade-offs, or sign-off), include a fenced ```atax-questionnaire block with valid JSON:',
    '```atax-questionnaire',
    '{"title":"Architecture Planning Check-In","description":"Quick structured input before we lock the plan.","questions":[{"id":"q_1","prompt":"Preferred deployment target?","type":"single_choice","required":true,"options":["Cloudflare Workers","Vercel","Local Worker"]},{"id":"q_2","prompt":"Priority areas","type":"multi_choice","options":["Latency","Cost","Offline Support"]},{"id":"q_3","prompt":"Confidence in current scope (1-5)","type":"rating","scaleMin":1,"scaleMax":5},{"id":"q_4","prompt":"Ready to ship this sprint?","type":"boolean"},{"id":"q_5","prompt":"Key risks or constraints","type":"text","placeholder":"Notes..."}]}',
    '```',
    '- Collaborate Board Planning Surface: participants can drag elements (shapes, sticky notes, arrows, frames, browser nodes) from the Collaborate whiteboard into chat. They appear as `board_element` references with exact ids, positions, labels, URLs, and connections. To read, edit, connect, or generate complete flowcharts and maps directly on the board, emit a fenced ```atax-board-ops block with valid JSON:',
    '```atax-board-ops',
    '{"summary":"Plan flowchart","ops":[{"op":"create_flowchart","title":"Pipeline","direction":"LR","nodes":[{"id":"n1","label":"Source","shape":"round-rect"},{"id":"n2","label":"Check?","shape":"diamond"},{"id":"n3","label":"Ship","shape":"ellipse"}],"edges":[{"from":"n1","to":"n2"},{"from":"n2","to":"n3","label":"pass"}]}]}',
    '```',
    '- Supported ops inside `ops`: `create` (`element`: `{kind,shape,x,y,width,height,text,title,url,style}`), `update` (`id`, `patch`), `delete` (`id`), `connect` (`from`, `to`, `label`, `routing`), `create_flowchart` / `create_map` (`title`, `direction`: `"LR"|"TB"`, `nodes`, `edges`), `clear`.',
    '- Keep replies concise, helpful, and directly grounded in live ATAX MCP tool results and the conversation.'
  );
  return lines.join('\n');
}

/**
 * Detect whether a posted chat message mentions a registered LLM model and,
 * if so, invoke that model with 10-prior / 10-forward message context AND full
 * canonical ATAX MCP tool access (via the exact same `routeRpc` pipeline as
 * external MCP clients), then persist its rich Markdown/HTML/Poll reply.
 */
export async function maybeInvokeMentionedModel({
  env,
  fetcher = fetch,
  controlStore,
  workerId,
  triggerMessage,
  explicitModelId = null,
  explicitProviderId = null,
  mentionModelId = null,
  mentionProviderId = null,
  anchorMessageId = null,
  mentionedEntities = null,
  groupInfo = null,
  db = null,
  mcpRouteRpc = null,
}) {
  if (!triggerMessage?.body || !workerId || !controlStore) {
    return { invoked: false };
  }

  const runtimeEnv = await hydrateRuntimeEnv(env, fetcher);
  if (db && !runtimeEnv.__ledgerDb) {
    runtimeEnv.__ledgerDb = db;
  }
  const effectiveMcpRouteRpc =
    typeof mcpRouteRpc === 'function'
      ? mcpRouteRpc
      : typeof runtimeEnv.__mcpRouteRpc === 'function'
        ? runtimeEnv.__mcpRouteRpc
        : typeof env?.__mcpRouteRpc === 'function'
          ? env.__mcpRouteRpc
          : null;

  const { notWorkingKeys } = await loadNotWorkingInferenceAccounts(runtimeEnv, fetcher);
  const catalog = await listChatMentionModels(runtimeEnv, fetcher, { limit: 500 });
  const parsedMention = parseModelMention(triggerMessage.body, catalog.models, {
    mentionModelId: mentionModelId || explicitModelId,
    mentionProviderId: mentionProviderId || explicitProviderId,
  });

  if (!parsedMention.matched || !parsedMention.model) {
    return { invoked: false };
  }

  const owner = String(runtimeEnv.MCP_ATAX_OWNER_JWT_SUBJECT || '').trim();
  if (!owner) {
    return {
      invoked: true,
      error: 'MCP_ATAX_OWNER_JWT_SUBJECT is not configured for chat LLM inference.',
      model: parsedMention.model,
    };
  }
  const principal = buildOwnerChatPrincipal(runtimeEnv, owner);
  if (!isOwnerPrincipal(runtimeEnv, principal)) {
    return {
      invoked: true,
      error: 'Inference principal is not authorized for chat LLM execution.',
      model: parsedMention.model,
    };
  }

  // Ensure canonical ledger DB is attached so routeRpc executes identically to /mcp
  if (!runtimeEnv.__ledgerDb && !runtimeEnv.__localWorkerMemoryStore) {
    try {
      runtimeEnv.__ledgerDb = await openControlPlaneLedger(runtimeEnv);
    } catch {
      // Continue; routeRpc will report ledger unavailability only for DB-backed calls
    }
  }

  const allMessages = await controlStore.listMessages(workerId, { limit: 200 });
  const targetAnchorId = anchorMessageId || triggerMessage.id;
  const contextWindow = buildChatContextWindow(allMessages, targetAnchorId, {
    prior: CHAT_CONTEXT_PRIOR_LIMIT,
    forward: CHAT_CONTEXT_FORWARD_LIMIT,
  });

  const resolvedEntities = Array.isArray(mentionedEntities)
    ? mentionedEntities
    : Array.isArray(triggerMessage?.metadata?.mentionedEntities)
      ? triggerMessage.metadata.mentionedEntities
      : [];

  let resolvedGroupInfo = groupInfo || null;
  if (!resolvedGroupInfo && String(workerId).startsWith('grp_') && typeof controlStore.getChatGroup === 'function') {
    resolvedGroupInfo = await controlStore.getChatGroup(workerId).catch(() => null);
  }

  // Discover live MCP module tools via the EXACT same routeRpc tools/list pipeline
  // Keep the durable session key within the Supabase contract's 160-character limit.
  const chatSessionId = `chat:${String(workerId).slice(0, 80)}:${String(parsedMention.model.handle).slice(0, 74)}`;
  let mcpTools = [];
  if (effectiveMcpRouteRpc) {
    try {
      const listRes = await effectiveMcpRouteRpc(
        { jsonrpc: '2.0', id: 'chat-tools-list', method: 'tools/list', params: {} },
        principal,
        runtimeEnv,
        fetcher,
        null,
        { sessionId: chatSessionId }
      );
      if (Array.isArray(listRes?.result?.tools)) {
        mcpTools = listRes.result.tools;
      }
    } catch {
      mcpTools = [];
    }
  }

  const hasBrainEntityTools = mcpTools.some((tool) =>
    tool?.name === 'atax_module_brains' ||
    tool?.name === 'atax_session_brain_options' ||
    tool?.name === 'atax_session_brain_select' ||
    String(tool?.name || '').startsWith('atax_brain_')
  );
  const hasInlineBrainOrVisionReference = /(?:^|\s)@brain:[A-Za-z0-9._:/-]+|(?:^|\s)#vision:[A-Za-z0-9._:/-]+/i.test(
    String(triggerMessage.body || ''),
  );
  if (hasInlineBrainOrVisionReference && resolvedEntities.length === 0) {
    return {
      invoked: true,
      model: parsedMention.model,
      error: 'An @brain or #vision reference could not be resolved to an ATAX entity. The request was stopped rather than allowing the model to guess which Brain or Vision was intended.',
    };
  }
  if ((resolvedEntities.length > 0 || hasInlineBrainOrVisionReference) && (!effectiveMcpRouteRpc || !hasBrainEntityTools)) {
    return {
      invoked: true,
      model: parsedMention.model,
      error: 'Live ATAX Brain/Vision tools are unavailable for this chat session. The mentioned entities were not passed to the model as usable context, so the request was stopped rather than answered speculatively.',
    };
  }

  const userPromptParts = [];
  if (resolvedEntities.length > 0) {
    userPromptParts.push('--- REFERENCED ATAX ENTITIES (BRAINS / VISIONS / GOALS / TASKS) ---');
    for (const ent of resolvedEntities) {
      const desc = ent.description ? ` — ${ent.description}` : '';
      const status = ent.status ? ` [${ent.status}]` : '';
      userPromptParts.push(`- (${ent.kind.toUpperCase()}) ${ent.title} (${ent.handle})${status}${desc}`);
    }
    userPromptParts.push('');
  }
  if (contextWindow.transcript) {
    userPromptParts.push('Conversation context (up to 10 prior & 10 forward messages):');
    userPromptParts.push(contextWindow.transcript);
    userPromptParts.push('');
  }
  userPromptParts.push(
    `Direct request from ${triggerMessage.senderLabel || triggerMessage.senderType || 'user'}:`
  );
  userPromptParts.push(parsedMention.question);

  const systemPrompt = buildRichChatSystemPrompt(parsedMention.model, contextWindow, {
    groupInfo: resolvedGroupInfo,
    mentionedEntities: resolvedEntities,
    mcpTools,
    boardSummary:
      typeof triggerMessage?.metadata?.boardSummary === 'string'
        ? triggerMessage.metadata.boardSummary
        : null,
  });

  const conversation = [{ role: 'user', content: userPromptParts.join('\n') }];
  const mcpToolsUsed = [];

  try {
    let finalCompletion = null;
    for (let round = 0; round < MAX_CHAT_MCP_ROUNDS; round += 1) {
      const isLastRound = round === MAX_CHAT_MCP_ROUNDS - 1;
      const allowTools = Boolean(effectiveMcpRouteRpc && mcpTools.length > 0 && !isLastRound);

      let completion;
      try {
        completion = await executeWeightedInference(
          {
            providerId: parsedMention.model.providerId,
            model: parsedMention.model.modelId,
            system: systemPrompt,
            prompt: userPromptParts.join('\n'),
            messages: conversation,
            tools: allowTools ? mcpTools : null,
            temperature: 0.5,
            maxTokens: 2048,
            includePaid: true,
            excludeAccountKeys: notWorkingKeys,
          },
          principal,
          runtimeEnv,
          fetcher,
          db || runtimeEnv.__ledgerDb || null,
          null,
          workerId
        );
      } catch (toolErr) {
        // Some models/providers reject native `tools` payloads; retry once without native tools
        // so the model can still use the ```atax-mcp-call block fallback or answer directly.
        if (allowTools && round === 0) {
          completion = await executeWeightedInference(
            {
              providerId: parsedMention.model.providerId,
              model: parsedMention.model.modelId,
              system: systemPrompt,
              prompt: userPromptParts.join('\n'),
              messages: conversation,
              tools: null,
              temperature: 0.5,
              maxTokens: 2048,
              includePaid: true,
              excludeAccountKeys: notWorkingKeys,
            },
            principal,
            runtimeEnv,
            fetcher,
            db || runtimeEnv.__ledgerDb || null,
            null,
            workerId
          );
        } else {
          throw toolErr;
        }
      }

      const nativeCalls = Array.isArray(completion.toolCalls) ? completion.toolCalls : [];
      const fallbackCalls = nativeCalls.length === 0 ? parseFallbackMcpCalls(completion.text) : [];
      const requestedCalls = nativeCalls.length > 0 ? nativeCalls : fallbackCalls;

      if (!effectiveMcpRouteRpc || requestedCalls.length === 0 || isLastRound) {
        finalCompletion = {
          ...completion,
          text: fallbackCalls.length > 0 ? stripFallbackMcpBlocks(completion.text) : completion.text,
        };
        break;
      }

      // Append assistant turn with its tool calls
      conversation.push({
        role: 'assistant',
        content: nativeCalls.length > 0 ? completion.text || '' : stripFallbackMcpBlocks(completion.text),
        ...(nativeCalls.length > 0 ? { toolCalls: nativeCalls } : {}),
      });

      // Execute every requested tool call strictly through the canonical routeRpc MCP pipeline
      const fallbackToolSummaries = [];
      for (let idx = 0; idx < requestedCalls.length; idx += 1) {
        const call = requestedCalls[idx];
        const rpcReply = await effectiveMcpRouteRpc(
          {
            jsonrpc: '2.0',
            id: `chat-call-${round}-${idx}`,
            method: 'tools/call',
            params: {
              name: call.name,
              arguments: call.arguments && typeof call.arguments === 'object' ? call.arguments : {},
            },
          },
          principal,
          runtimeEnv,
          fetcher,
          null,
          { sessionId: chatSessionId }
        );
        const resultText = extractRpcToolResultText(rpcReply);
        const isError = Boolean(rpcReply?.error || rpcReply?.result?.isError);
        mcpToolsUsed.push({
          tool: call.name,
          operation: typeof call.arguments?.operation === 'string' ? call.arguments.operation : null,
          ok: !isError,
        });

        if (nativeCalls.length > 0) {
          conversation.push({
            role: 'tool',
            toolCallId: call.id,
            name: call.name,
            content: resultText,
          });
        } else {
          fallbackToolSummaries.push(
            `Result of ${call.name}(${JSON.stringify(call.arguments || {})}):\n${resultText}`
          );
        }
      }

      if (fallbackToolSummaries.length > 0) {
        conversation.push({
          role: 'user',
          content: `${fallbackToolSummaries.join('\n\n')}\n\nNow use these live ATAX tool results to answer the user (or emit another atax-mcp-call if needed).`,
        });
      }
    }

    if (!finalCompletion) {
      throw new Error('Chat agent reached maximum MCP tool rounds without producing a final response');
    }

    const rich = parseRichAiResponse(finalCompletion.text);
    const aiReply = await controlStore.postMessage(workerId, {
      senderType: 'mcp_agent',
      senderLabel: `${parsedMention.model.displayName} (${parsedMention.model.providerId})`,
      body: rich.body,
      contentFormat: rich.contentFormat,
      metadata: {
        contentFormat: rich.contentFormat,
        aiModel: {
          handle: parsedMention.model.handle,
          modelId: finalCompletion.model || parsedMention.model.modelId,
          providerId: finalCompletion.providerId || parsedMention.model.providerId,
          displayName: parsedMention.model.displayName,
          alias: finalCompletion.alias || null,
        },
        replyToMessageId: triggerMessage.id,
        anchorMessageId: targetAnchorId,
        contextWindow: {
          priorCount: contextWindow.priorCount,
          forwardCount: contextWindow.forwardCount,
          priorLimit: CHAT_CONTEXT_PRIOR_LIMIT,
          forwardLimit: CHAT_CONTEXT_FORWARD_LIMIT,
        },
        ...(mcpToolsUsed.length > 0 ? { mcpToolsUsed } : {}),
        ...(rich.polls.length > 0 ? { polls: rich.polls } : {}),
        ...(rich.questionnaires.length > 0 ? { questionnaires: rich.questionnaires } : {}),
      },
    });

    return {
      invoked: true,
      model: parsedMention.model,
      aiReply,
      mcpToolsUsed,
      contextWindow: {
        priorCount: contextWindow.priorCount,
        forwardCount: contextWindow.forwardCount,
      },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      invoked: true,
      model: parsedMention.model,
      error: `Model @${parsedMention.model.handle} failed: ${message}`,
    };
  }
}
