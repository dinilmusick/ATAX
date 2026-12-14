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
    return `[${tag}] (${role}: ${who}${ts}): ${body}`;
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

/**
 * Parse an LLM reply into rich Markdown/HTML content plus optional structured
 * interactive polls emitted via ```atax-poll { ... } ``` fenced blocks.
 */
export function parseRichAiResponse(rawText) {
  const source = String(rawText || '').trim();
  const polls = [];
  const pollRegex = /```atax-poll\s*([\s\S]*?)```/gi;

  let cleaned = source.replace(pollRegex, (fullMatch, jsonBlock) => {
    try {
      const parsed = JSON.parse(String(jsonBlock || '').trim());
      const question = String(parsed?.question || '').trim().slice(0, 280);
      const rawOptions = Array.isArray(parsed?.options) ? parsed.options : [];
      const options = rawOptions
        .map((opt, idx) => {
          const label = typeof opt === 'string' ? opt.trim() : String(opt?.label || '').trim();
          if (!label) return null;
          return {
            id: `opt_${idx + 1}`,
            label: label.slice(0, 160),
            votes: [],
          };
        })
        .filter(Boolean)
        .slice(0, 8);

      if (question && options.length >= 2) {
        polls.push({
          id: `poll_${polls.length + 1}_${Date.now().toString(36)}`,
          question,
          allowMultiple: Boolean(parsed?.allowMultiple),
          options,
        });
        return '';
      }
    } catch {
      // Leave malformed poll fence untouched so user can still read it.
    }
    return fullMatch;
  });

  cleaned = cleaned.replace(/\n{3,}/g, '\n\n').trim();
  if (!cleaned && polls.length > 0) {
    cleaned = `**Poll:** ${polls[0].question}`;
  }

  const looksLikeHtml =
    /^\s*<(?:div|section|article|table|header|main|ul|ol|h[1-6]|p|blockquote|figure|details)\b/i.test(
      cleaned
    ) && /<\/[a-z][a-z0-9-]*>\s*$/i.test(cleaned);

  return {
    body: cleaned,
    contentFormat: looksLikeHtml ? 'html' : 'markdown',
    polls,
  };
}

function buildRichChatSystemPrompt(model, contextWindow) {
  return [
    `You are ${model.displayName} (${model.providerId}), an AI assistant summoned via @mention inside an ATAX Messaging conversation.`,
    'Participants include the ATAX owner (Web Dashboard) and ATAX Remote app users (Android/iOS/Desktop).',
    `You have visibility into up to ${CHAT_CONTEXT_PRIOR_LIMIT} messages prior and ${CHAT_CONTEXT_FORWARD_LIMIT} messages forward around the referenced message (${contextWindow.priorCount} prior, ${contextWindow.forwardCount} forward provided).`,
    '',
    'Rich rendering capabilities:',
    '- Your responses are rendered with full Markdown support (headings, bold/italic, lists, tables, blockquotes, inline code, fenced code blocks, and HTTPS links).',
    '- You may also output clean, safe HTML fragments (no <script>, <iframe>, or inline event handlers) when structured cards or layouts improve clarity.',
    '- Whenever the user asks for a poll, vote, or quick decision among choices, include a fenced ```atax-poll block with valid JSON:',
    '```atax-poll',
    '{"question":"Your poll question?","allowMultiple":false,"options":["Option 1","Option 2","Option 3"]}',
    '```',
    '- Keep replies concise, helpful, and directly grounded in the conversation context.',
  ].join('\n');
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

  const userPromptParts = [];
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
        system: buildRichChatSystemPrompt(parsedMention.model, contextWindow),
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
