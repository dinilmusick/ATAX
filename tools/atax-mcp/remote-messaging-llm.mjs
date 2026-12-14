/**
 * tools/atax-mcp/remote-messaging-llm.mjs
 *
 * Server-side @model mention routing, 10-prior / 10-forward message context
 * windowing, rich Markdown/HTML/Poll response parsing, and inference execution
 * for both the ATAX Web Messaging tab and ATAX Remote mobile/desktop apps.
 *
 * Never exposes raw vault API keys to clients.
 */

import { loadMcpRuntimeConfig } from './ledger-config.mjs';
import {
  AI_PROVIDER_ENDPOINTS,
  INFERENCE_PROVIDER_IDS,
  configuredInferenceAccounts,
  executeWeightedInference,
} from './inference-tools.mjs';
import { isOwnerPrincipal } from './provider-accounts.mjs';
import { getVisualState, listBrains, listWorkingBrains } from './visual-store.mjs';

const PROVIDER_LABELS = Object.freeze({
  google: 'Google AI Studio',
  groq: 'Groq',
  cerebras: 'Cerebras',
  openrouter: 'OpenRouter',
  huggingface: 'Hugging Face',
  together: 'Together AI',
  nvidia: 'NVIDIA NIM',
  openai: 'OpenAI',
  anthropic: 'Anthropic',
});

export const CHAT_CONTEXT_PRIOR_LIMIT = 10;
export const CHAT_CONTEXT_FORWARD_LIMIT = 10;
export const MENTION_ENTITY_KINDS = Object.freeze(['brain', 'vision', 'goal', 'task']);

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
  { query = '', limit = 60 } = {}
) {
  const runtimeEnv = await hydrateRuntimeEnv(env, fetcher);

  const accountCountByProvider = new Map();
  for (const providerId of INFERENCE_PROVIDER_IDS) {
    const accounts = configuredInferenceAccounts(runtimeEnv, providerId);
    if (accounts.size > 0) {
      accountCountByProvider.set(providerId, accounts.size);
    }
  }

  const catalogRows = [];
  const sb = getSupabaseRestConfig(runtimeEnv);
  if (sb && !runtimeEnv.__localWorkerMemoryStore) {
    try {
      const res = await fetcher(
        `${sb.url}/rest/v1/atax_intelligence_models?enabled=eq.true&select=model_id,provider_id,runtime_model_id,display_name,confidence,dimensions,enabled&order=confidence.desc,display_name.asc&limit=500`,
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
          for (const row of rows) {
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
            catalogRows.push({
              providerId,
              modelId,
              displayName: humanizeModelName(modelId, row?.display_name),
              intelligenceScore: score,
            });
          }
        }
      }
    } catch {
      // Fall back to configured provider defaults below.
    }
  }

  // Ensure each configured provider has at least its default model available.
  const seenKey = new Set(catalogRows.map((r) => `${r.providerId}::${r.modelId.toLowerCase()}`));
  for (const [providerId] of accountCountByProvider.entries()) {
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
 * Visions, Goals, and Tasks from both the visual brain store and Supabase work_nodes.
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

  // 1. Working Brains & Long-Term Brains from visual-store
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
      // ignore visual store errors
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
      // ignore visual store errors
    }
  }

  // 2. Custom Visions, Goals, and Tasks from visual-store
  if (!cleanKind || cleanKind === 'vision' || cleanKind === 'goal' || cleanKind === 'task') {
    try {
      const vs = getVisualState();
      const customNodes = Array.isArray(vs?.customDomainNodes) ? vs.customDomainNodes : [];
      for (const node of customNodes) {
        const nk = String(node?.domainKind || '').toLowerCase();
        if (nk !== 'vision' && nk !== 'goal' && nk !== 'task') continue;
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
      // ignore visual store errors
    }
  }

  // 3. Canonical Visions, Goals, and Tasks from Supabase work_nodes
  const sb = getSupabaseRestConfig(runtimeEnv);
  if (
    sb &&
    !runtimeEnv.__localWorkerMemoryStore &&
    (!cleanKind || cleanKind === 'vision' || cleanKind === 'goal' || cleanKind === 'task')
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
            if (nk !== 'vision' && nk !== 'goal' && nk !== 'task') continue;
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

  const kindOrder = { brain: 0, vision: 1, goal: 2, task: 3 };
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
    ['brains', 'visions', 'goals', 'tasks'].includes(cleanKind);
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
    tasks: entities.filter((e) => e.kind === 'task').length,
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

function buildRichChatSystemPrompt(model, contextWindow, { groupInfo = null, mentionedEntities = [] } = {}) {
  const lines = [
    `You are ${model.displayName} (${model.providerId}), an AI assistant summoned via @mention inside an ATAX Messaging conversation.`,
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
      `The message references ${mentionedEntities.length} ATAX workspace entity/entities (Brains, Visions, Goals, or Tasks). Use their attached context directly in your answer.`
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
    '- Keep replies concise, helpful, and directly grounded in the conversation and referenced ATAX workspace context.'
  );
  return lines.join('\n');
}

/**
 * Detect whether a posted chat message mentions a registered LLM model and,
 * if so, invoke that model with 10-prior / 10-forward message context and
 * persist its rich Markdown/HTML/Poll reply into the same worker chat thread.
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
}) {
  if (!triggerMessage?.body || !workerId || !controlStore) {
    return { invoked: false };
  }

  const runtimeEnv = await hydrateRuntimeEnv(env, fetcher);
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
  const principal = { authMethod: 'jwt', id: owner };
  if (!isOwnerPrincipal(runtimeEnv, principal)) {
    return {
      invoked: true,
      error: 'Inference principal is not authorized for chat LLM execution.',
      model: parsedMention.model,
    };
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

  try {
    const completion = await executeWeightedInference(
      {
        providerId: parsedMention.model.providerId,
        model: parsedMention.model.modelId,
        system: buildRichChatSystemPrompt(parsedMention.model, contextWindow, {
          groupInfo: resolvedGroupInfo,
          mentionedEntities: resolvedEntities,
        }),
        prompt: userPromptParts.join('\n'),
        temperature: 0.6,
        maxTokens: 2048,
        includePaid: true,
      },
      principal,
      runtimeEnv,
      fetcher,
      db || runtimeEnv.__ledgerDb || null,
      null,
      workerId
    );

    const rich = parseRichAiResponse(completion.text);
    const aiReply = await controlStore.postMessage(workerId, {
      senderType: 'mcp_agent',
      senderLabel: `${parsedMention.model.displayName} (${parsedMention.model.providerId})`,
      body: rich.body,
      contentFormat: rich.contentFormat,
      metadata: {
        contentFormat: rich.contentFormat,
        aiModel: {
          handle: parsedMention.model.handle,
          modelId: completion.model || parsedMention.model.modelId,
          providerId: completion.providerId || parsedMention.model.providerId,
          displayName: parsedMention.model.displayName,
          alias: completion.alias || null,
        },
        replyToMessageId: triggerMessage.id,
        anchorMessageId: targetAnchorId,
        contextWindow: {
          priorCount: contextWindow.priorCount,
          forwardCount: contextWindow.forwardCount,
          priorLimit: CHAT_CONTEXT_PRIOR_LIMIT,
          forwardLimit: CHAT_CONTEXT_FORWARD_LIMIT,
        },
        ...(rich.polls.length > 0 ? { polls: rich.polls } : {}),
        ...(rich.questionnaires.length > 0 ? { questionnaires: rich.questionnaires } : {}),
      },
    });

    return {
      invoked: true,
      model: parsedMention.model,
      aiReply,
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
