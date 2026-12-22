/** Aiko-aligned AI inference providers with usage-based weighted account rotation and failover. */
import { discoverWorkSocketsProjection } from './node-orchestrator.mjs';
import { isOwnerPrincipal, buildUnifiedAccounts, resolveUnifiedCredential } from './provider-accounts.mjs';
import { validateDecompositionFlow, WORK_SOCKET_TYPES } from './intelligence-routing.mjs';
import {
  DEFAULT_ACCOUNT_BLOCK_COOLDOWN_MS,
  getAccountUsage,
  recordAccountUsage,
} from './resource-telemetry.mjs';
import {
  createAtaxGravityRuntime,
  GRAVITY_DOMAINS,
} from '../../shared/gravity/atax-runtime.mjs';
import { createInferenceResourceSource } from './gravity-resource-sources.mjs';

const AI_PREFIX = 'AI_KEY_';
const AI_JSON = 'AI_INFERENCE_ACCOUNTS_JSON';
const ALIAS = /^[A-Z][A-Z0-9_]{0,47}$/;
const MODEL_ID = /^[@A-Za-z0-9._:/-]{1,128}$/;
const REASONING_MODEL_PATTERN = /(glm-4\.7|deepseek-r1|qwq|gpt-oss|\bo[134](?:-|$)|thinking|reasoner)/i;
const MIN_REASONING_MAX_TOKENS = 256;

function effectiveMaxTokensForModel(modelId, maxTokens) {
  if (maxTokens === undefined || maxTokens === null) return undefined;
  const numeric = Number(maxTokens);
  if (!Number.isFinite(numeric)) return maxTokens;
  if (REASONING_MODEL_PATTERN.test(String(modelId || '')) && numeric < MIN_REASONING_MAX_TOKENS) {
    return MIN_REASONING_MAX_TOKENS;
  }
  return numeric;
}

export const AI_PROVIDER_ENDPOINTS = Object.freeze({
  cloudflare: {
    name: 'Cloudflare Workers AI',
    defaultModel: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    apiKeyUrl: 'https://dash.cloudflare.com/?to=/:account/ai/workers-ai',
    format: 'cloudflare',
    isFreeTier: true,
    quotaUnit: 'neurons',
    quotaWindow: 'daily',
    quotaNotes: 'Workers AI quota is measured in neurons; allocation and model availability depend on the current Cloudflare plan.',
  },
  google: {
    name: 'Google AI Studio',
    defaultModel: 'gemini-3.5-flash-lite',
    apiKeyUrl: 'https://aistudio.google.com/apikey',
    format: 'google',
    isFreeTier: true,
  },
  groq: {
    name: 'Groq',
    defaultModel: 'openai/gpt-oss-120b',
    url: 'https://api.groq.com/openai/v1/chat/completions',
    apiKeyUrl: 'https://console.groq.com/keys',
    format: 'openai',
    isFreeTier: true,
  },
  cerebras: {
    name: 'Cerebras',
    defaultModel: 'gpt-oss-120b',
    url: 'https://api.cerebras.ai/v1/chat/completions',
    apiKeyUrl: 'https://cloud.cerebras.ai/',
    format: 'openai',
    isFreeTier: true,
  },
  together: {
    name: 'Together AI',
    defaultModel: 'meta-llama/Llama-3.3-70B-Instruct-Turbo-Free',
    url: 'https://api.together.xyz/v1/chat/completions',
    apiKeyUrl: 'https://api.together.xyz/settings/api-keys',
    format: 'openai',
    isFreeTier: true,
  },
  nvidia: {
    name: 'NVIDIA NIM',
    defaultModel: 'meta/llama-3.1-8b-instruct',
    url: 'https://integrate.api.nvidia.com/v1/chat/completions',
    apiKeyUrl: 'https://build.nvidia.com/',
    format: 'openai',
    isFreeTier: true,
  },
  vercel_ai: {
    name: 'Vercel AI Gateway',
    defaultModel: 'google/gemini-2.5-flash-lite',
    url: 'https://ai-gateway.vercel.sh/v1/chat/completions',
    apiKeyUrl: 'https://vercel.com/ai-gateway',
    format: 'openai',
    isFreeTier: true,
  },
  zai: {
    name: 'Z.ai',
    defaultModel: 'glm-4.7-flash',
    url: 'https://api.z.ai/api/paas/v4/chat/completions',
    apiKeyUrl: 'https://z.ai/manage-apikey/apikey-list',
    format: 'openai',
    isFreeTier: true,
  },
  openrouter: {
    name: 'OpenRouter',
    defaultModel: 'openrouter/free',
    url: 'https://openrouter.ai/api/v1/chat/completions',
    apiKeyUrl: 'https://openrouter.ai/keys',
    format: 'openai',
    isFreeTier: true,
  },
  huggingface: {
    name: 'Hugging Face',
    defaultModel: 'Qwen/Qwen2.5-72B-Instruct',
    url: 'https://router.huggingface.co/v1/chat/completions',
    apiKeyUrl: 'https://huggingface.co/settings/tokens',
    format: 'openai',
    isFreeTier: true,
  },
  anthropic: {
    name: 'Anthropic',
    defaultModel: 'claude-3-5-haiku-latest',
    url: 'https://api.anthropic.com/v1/messages',
    apiKeyUrl: 'https://console.anthropic.com/settings/keys',
    format: 'anthropic',
    isFreeTier: false,
  },
  openai: {
    name: 'OpenAI',
    defaultModel: 'gpt-4o-mini',
    url: 'https://api.openai.com/v1/chat/completions',
    apiKeyUrl: 'https://platform.openai.com/api-keys',
    format: 'openai',
    isFreeTier: false,
  },
});

export const INFERENCE_PROVIDER_IDS = Object.freeze(Object.keys(AI_PROVIDER_ENDPOINTS));

const schema = (properties, required = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const tool = (name, description, scope, inputSchema, invoke) => ({
  name,
  description,
  scope,
  inputSchema,
  invoke,
});

function parseInferenceJsonEntries(env) {
  if (typeof env?.[AI_JSON] !== 'string' || !env[AI_JSON].trim()) return [];
  let parsed;
  try {
    parsed = JSON.parse(env[AI_JSON]);
  } catch {
    throw new Error('Invalid AI inference account configuration');
  }
  if (!Array.isArray(parsed)) throw new Error('Invalid AI inference account configuration');
  return parsed;
}

export function configuredInferenceAccounts(env, providerId, principal = null) {
  if (!Object.prototype.hasOwnProperty.call(AI_PROVIDER_ENDPOINTS, providerId)) {
    throw new Error('Unknown AI inference provider');
  }
  const prefix = AI_PREFIX + providerId.replace(/-/g, '_') + '__';
  const accounts = new Map();
  for (const item of parseInferenceJsonEntries(env)) {
    if (!item || typeof item !== 'object' || item.providerId !== providerId || typeof item.alias !== 'string' || typeof item.token !== 'string') {
      continue;
    }
    const alias = item.alias.toUpperCase();
    if (!ALIAS.test(alias) || !item.token.trim()) continue;
    if (accounts.has(alias)) throw new Error('Duplicate AI inference account alias: ' + alias);
    accounts.set(alias, {
      providerId,
      alias,
      token: item.token,
      weight: typeof item.weight === 'number' && Number.isFinite(item.weight) && item.weight > 0 ? item.weight : 1,
      remainingFraction: typeof item.remainingFraction === 'number' ? item.remainingFraction : null,
      quotaTotal: typeof item.quotaTotal === 'number' ? item.quotaTotal : undefined,
      expectedCallsPerDay: typeof item.expectedCallsPerDay === 'number' ? item.expectedCallsPerDay : undefined,
      safetyFraction: typeof item.safetyFraction === 'number' ? item.safetyFraction : undefined,
      estimatedCostPerCall: typeof item.estimatedCostPerCall === 'number' ? item.estimatedCostPerCall : undefined,
      enabled: typeof item.enabled === 'boolean' ? item.enabled : undefined,
      allowPaid: typeof item.allowPaid === 'boolean' ? item.allowPaid : undefined,
      source: typeof item.source === 'string' ? item.source : undefined,
      sourceUrl: typeof item.sourceUrl === 'string' ? item.sourceUrl : undefined,
      confidence: typeof item.confidence === 'number' ? item.confidence : undefined,
      modelIds: Array.isArray(item.modelIds) ? item.modelIds.filter(x => typeof x === 'string') : undefined,
    });
  }
  if (providerId === 'cloudflare' && typeof env?.AI?.run === 'function' && !accounts.has('WORKERS_AI')) {
    accounts.set('WORKERS_AI', {
      providerId,
      alias: 'WORKERS_AI',
      token: null,
      weight: 1,
      remainingFraction: null,
      enabled: true,
      binding: true,
      source: 'workers_ai_binding',
    });
  }
  for (const key of Object.keys(env || {})) {
    if (!key.startsWith(prefix)) continue;
    const alias = key.slice(prefix.length);
    if (ALIAS.test(alias) && typeof env[key] === 'string' && env[key].trim()) {
      if (accounts.has(alias)) throw new Error('Duplicate AI inference account alias: ' + alias);
      accounts.set(alias, { providerId, alias, token: env[key], weight: 1, remainingFraction: null });
    }
  }

  // Reuse the canonical provider-account vault for Cloudflare credentials.
  // This avoids duplicating a Cloudflare token in AI_INFERENCE_ACCOUNTS_JSON.
  if (providerId === 'cloudflare' && principal && isOwnerPrincipal(env, principal)) {
    for (const account of buildUnifiedAccounts(env, principal)) {
      if (account.provider !== 'cloudflare' || account.enabled === false || account.capabilities?.inference?.supported !== true) continue;
      const credential = resolveUnifiedCredential(env, principal, 'cloudflare', account.alias);
      const existing = accounts.get(account.alias);
      if (existing && existing.token !== credential.token) {
        throw new Error('Conflicting Cloudflare inference credentials for account alias: ' + account.alias);
      }
      accounts.set(account.alias, {
        providerId, alias: account.alias, token: credential.token,
        accountId: credential.accountId || null,
        gatewayId: credential.metadata?.ai_gateway_id || null,
        weight: 1, remainingFraction: null, source: 'provider_account',
      });
    }
  }
  return accounts;
}

export function availableInferenceAccounts(env, principal, providerId) {
  if (!Object.prototype.hasOwnProperty.call(AI_PROVIDER_ENDPOINTS, providerId) || !isOwnerPrincipal(env, principal)) {
    return [];
  }
  return [...configuredInferenceAccounts(env, providerId, principal).keys()].sort();
}

export function listInferenceProviders(env, principal) {
  const authorized = isOwnerPrincipal(env, principal);
  return INFERENCE_PROVIDER_IDS.map((providerId) => {
    const meta = AI_PROVIDER_ENDPOINTS[providerId];
    const aliases = authorized ? availableInferenceAccounts(env, principal, providerId) : [];
    return {
      providerId,
      name: meta.name,
      defaultModel: meta.defaultModel,
      apiKeyUrl: meta.apiKeyUrl,
      isFreeTier: meta.isFreeTier,
      ...(meta.quotaUnit ? { quotaUnit: meta.quotaUnit } : {}),
      ...(meta.quotaWindow ? { quotaWindow: meta.quotaWindow } : {}),
      ...(meta.quotaNotes ? { quotaNotes: meta.quotaNotes } : {}),
      aliases,
      accounts: aliases.map((alias) => {
        const stats = getAccountUsage(providerId, alias);
        return {
          alias,
          totalCalls: stats.totalCalls,
          successfulCalls: stats.successfulCalls,
          failedCalls: stats.failedCalls,
          inCooldown: stats.cooldownUntil > Date.now(),
        };
      }),
    };
  });
}

function parseOptionalIntHeader(headers, names) {
  if (!headers) return null;
  for (const name of names) {
    const raw = headers.get(name);
    if (raw === null || raw === undefined || String(raw).trim() === '') continue;
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return Math.trunc(n);
  }
  return null;
}

function parseResetTimestamp(headers) {
  if (!headers) return null;
  const retryAfter = headers.get('retry-after');
  if (retryAfter && String(retryAfter).trim()) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds > 0) {
      return new Date(Date.now() + seconds * 1000).toISOString();
    }
    const parsedDate = Date.parse(retryAfter);
    if (Number.isFinite(parsedDate) && parsedDate > Date.now()) {
      return new Date(parsedDate).toISOString();
    }
  }
  const isoReset = headers.get('anthropic-ratelimit-requests-reset') || headers.get('anthropic-ratelimit-tokens-reset');
  if (isoReset && String(isoReset).trim()) {
    const parsedIso = Date.parse(isoReset);
    if (Number.isFinite(parsedIso)) return new Date(parsedIso).toISOString();
  }
  return parseResetDuration(headers.get('x-ratelimit-reset-requests') || headers.get('x-ratelimit-reset-tokens'));
}

function extractRateLimitMetadata(headers) {
  return {
    remainingRequests: parseOptionalIntHeader(headers, [
      'x-ratelimit-remaining-requests',
      'anthropic-ratelimit-requests-remaining',
    ]),
    remainingTokens: parseOptionalIntHeader(headers, [
      'x-ratelimit-remaining-tokens',
      'anthropic-ratelimit-tokens-remaining',
    ]),
    resetAt: parseResetTimestamp(headers),
  };
}

function parseResetDuration(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  let seconds = 0;
  const match = value.match(/(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m)?(?:(\d+(?:\.\d+)?)s)?/i);
  if (!match || !match[0]) return null;
  if (match[1]) seconds += Number(match[1]) * 3600;
  if (match[2]) seconds += Number(match[2]) * 60;
  if (match[3]) seconds += Number(match[3]);
  return Number.isFinite(seconds) && seconds > 0 ? new Date(Date.now() + seconds * 1000).toISOString() : null;
}

async function recordInferenceCapacity(db, result, triggerId = null, workerId = null, capacityModelId = null) {
  if (!db || !result?.providerId || !result?.alias || !result?.model) return;
  try {
    await db.rpc('atax_inference_capacity_observe_v1', {
      provider_id_in: result.providerId, account_alias_in: result.alias, model_id_in: capacityModelId || result.model,
      success_in: Boolean(result.ok), http_status_in: result.httpStatus ?? null,
      rate_limited_in: Boolean(result.rateLimited),
      input_tokens_in: Number.isFinite(result.inputTokens) ? result.inputTokens : null,
      output_tokens_in: Number.isFinite(result.outputTokens) ? result.outputTokens : null,
      remaining_requests_in: result.remainingRequests ?? null, remaining_tokens_in: result.remainingTokens ?? null,
      reset_at_in: result.resetAt ?? null, trigger_id_in: triggerId, worker_id_in: workerId,
      metadata_in: { source: 'atax-inference-execute' },
    });
  } catch (error) {
    console.warn('[mcp:inference:capacity-observe]', error instanceof Error ? error.message : String(error));
  }
}

function sanitizeGoogleSchema(schemaObj) {
  if (!schemaObj || typeof schemaObj !== 'object') return { type: 'OBJECT', properties: {} };
  const mapType = (t) => {
    const u = String(t || 'object').toUpperCase();
    return ['STRING', 'NUMBER', 'INTEGER', 'BOOLEAN', 'ARRAY', 'OBJECT'].includes(u) ? u : 'STRING';
  };
  const out = { type: mapType(schemaObj.type || 'object') };
  if (typeof schemaObj.description === 'string' && schemaObj.description.trim()) {
    out.description = schemaObj.description.slice(0, 500);
  }
  if (Array.isArray(schemaObj.enum) && schemaObj.enum.length > 0 && out.type === 'STRING') {
    out.enum = schemaObj.enum.map((v) => String(v)).slice(0, 32);
  }
  if (out.type === 'OBJECT') {
    const props = {};
    if (schemaObj.properties && typeof schemaObj.properties === 'object') {
      for (const [k, v] of Object.entries(schemaObj.properties)) {
        props[k] = sanitizeGoogleSchema(v);
      }
    }
    out.properties = props;
    if (Array.isArray(schemaObj.required) && schemaObj.required.length > 0) {
      out.required = schemaObj.required.filter((k) => typeof k === 'string');
    }
  } else if (out.type === 'ARRAY') {
    out.items = sanitizeGoogleSchema(schemaObj.items || { type: 'string' });
  }
  return out;
}

function buildGoogleContents(messages, fallbackPrompt) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return [{ role: 'user', parts: [{ text: String(fallbackPrompt || '') }] }];
  }
  const contents = [];
  for (const msg of messages) {
    if (!msg || typeof msg !== 'object') continue;
    if (msg.role === 'user') {
      contents.push({ role: 'user', parts: [{ text: String(msg.content || '') }] });
    } else if (msg.role === 'assistant') {
      const parts = [];
      if (msg.content) parts.push({ text: String(msg.content) });
      if (Array.isArray(msg.toolCalls)) {
        for (const tc of msg.toolCalls) {
          parts.push({
            functionCall: {
              name: String(tc.name || ''),
              args: tc.arguments && typeof tc.arguments === 'object' ? tc.arguments : {},
            },
          });
        }
      }
      if (parts.length > 0) contents.push({ role: 'model', parts });
    } else if (msg.role === 'tool') {
      let parsedResp = msg.content;
      if (typeof parsedResp === 'string') {
        try {
          parsedResp = JSON.parse(parsedResp);
        } catch {
          parsedResp = { result: parsedResp };
        }
      }
      if (!parsedResp || typeof parsedResp !== 'object' || Array.isArray(parsedResp)) {
        parsedResp = { result: parsedResp };
      }
      contents.push({
        role: 'user',
        parts: [
          {
            functionResponse: {
              name: String(msg.name || 'tool'),
              response: parsedResp,
            },
          },
        ],
      });
    }
  }
  return contents.length > 0 ? contents : [{ role: 'user', parts: [{ text: String(fallbackPrompt || '') }] }];
}

function buildOpenAiMessages(messages, system, fallbackPrompt) {
  const out = [];
  if (system) out.push({ role: 'system', content: system });
  if (!Array.isArray(messages) || messages.length === 0) {
    out.push({ role: 'user', content: String(fallbackPrompt || '') });
    return out;
  }
  for (const msg of messages) {
    if (!msg || typeof msg !== 'object') continue;
    if (msg.role === 'user') {
      out.push({ role: 'user', content: String(msg.content || '') });
    } else if (msg.role === 'assistant') {
      const entry = { role: 'assistant', content: msg.content ? String(msg.content) : null };
      if (Array.isArray(msg.toolCalls) && msg.toolCalls.length > 0) {
        entry.tool_calls = msg.toolCalls.map((tc, idx) => ({
          id: String(tc.id || `call_${idx}`),
          type: 'function',
          function: {
            name: String(tc.name || ''),
            arguments: JSON.stringify(tc.arguments && typeof tc.arguments === 'object' ? tc.arguments : {}),
          },
        }));
      }
      out.push(entry);
    } else if (msg.role === 'tool') {
      out.push({
        role: 'tool',
        tool_call_id: String(msg.toolCallId || 'call_0'),
        name: String(msg.name || 'tool'),
        content: typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content ?? {}),
      });
    }
  }
  return out;
}

function buildAnthropicMessages(messages, fallbackPrompt) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return [{ role: 'user', content: String(fallbackPrompt || '') }];
  }
  const out = [];
  for (const msg of messages) {
    if (!msg || typeof msg !== 'object') continue;
    if (msg.role === 'user') {
      out.push({ role: 'user', content: String(msg.content || '') });
    } else if (msg.role === 'assistant') {
      const blocks = [];
      if (msg.content) blocks.push({ type: 'text', text: String(msg.content) });
      if (Array.isArray(msg.toolCalls)) {
        for (const tc of msg.toolCalls) {
          blocks.push({
            type: 'tool_use',
            id: String(tc.id || `toolu_${Math.random().toString(36).slice(2, 10)}`),
            name: String(tc.name || ''),
            input: tc.arguments && typeof tc.arguments === 'object' ? tc.arguments : {},
          });
        }
      }
      if (blocks.length > 0) out.push({ role: 'assistant', content: blocks });
    } else if (msg.role === 'tool') {
      out.push({
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: String(msg.toolCallId || 'toolu_0'),
            content: typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content ?? {}),
          },
        ],
      });
    }
  }
  return out.length > 0 ? out : [{ role: 'user', content: String(fallbackPrompt || '') }];
}

function extractOpenAiToolCalls(rawToolCalls) {
  const toolCalls = [];
  if (!Array.isArray(rawToolCalls)) return toolCalls;
  for (let i = 0; i < rawToolCalls.length; i += 1) {
    const tc = rawToolCalls[i];
    const fnName = tc?.function?.name || tc?.name;
    if (typeof fnName !== 'string' || !fnName) continue;
    const rawArgs = tc?.function?.arguments ?? tc?.arguments;
    let parsedArgs = {};
    try {
      parsedArgs = typeof rawArgs === 'string' ? JSON.parse(rawArgs) : rawArgs || {};
    } catch {
      parsedArgs = {};
    }
    toolCalls.push({
      id: String(tc.id || `ocall_${i}`),
      name: fnName,
      arguments: parsedArgs && typeof parsedArgs === 'object' ? parsedArgs : {},
    });
  }
  return toolCalls;
}

export async function callInferenceProvider(
  candidate,
  { prompt, system, model, temperature, maxTokens, messages = null, tools = null, timeoutMs = 45000 },
  fetcher,
  env = {}
) {
  const spec = AI_PROVIDER_ENDPOINTS[candidate.providerId];
  if (!spec) throw new Error('Unsupported AI inference provider');
  const targetModel = model || spec.defaultModel;
  if (!MODEL_ID.test(targetModel)) throw new Error('Invalid model identifier');

  const toolDefs = Array.isArray(tools) && tools.length > 0 ? tools : null;
  const resolvedMaxTokens = effectiveMaxTokensForModel(targetModel, maxTokens);

  if (spec.format === 'cloudflare' && candidate.source === 'workers_ai_binding') {
    if (typeof env?.AI?.run !== 'function') throw new Error('Cloudflare Workers AI binding is unavailable.');
    const cfMessages = buildOpenAiMessages(messages, system, prompt);
    const cfPayload = {
      messages: cfMessages,
      ...(temperature !== undefined ? { temperature } : {}),
      ...(resolvedMaxTokens !== undefined ? { max_tokens: resolvedMaxTokens } : {}),
      ...(toolDefs
        ? {
            tools: toolDefs.map((t) => ({
              type: 'function',
              function: {
                name: String(t.name),
                description: String(t.description || '').slice(0, 512),
                parameters: t.inputSchema || { type: 'object', properties: {} },
              },
            })),
          }
        : {}),
    };
    const gatewayId = String(candidate.gatewayId || env?.CLOUDFLARE_AI_GATEWAY_ID || '').trim();
    const runOptions = gatewayId ? { gateway: { id: gatewayId } } : undefined;
    const result = runOptions
      ? await env.AI.run(targetModel, cfPayload, runOptions)
      : await env.AI.run(targetModel, cfPayload);

    const text = typeof result === 'string'
      ? result
      : String(result?.response ?? result?.result?.response ?? result?.choices?.[0]?.message?.content ?? result?.generated_text ?? '').trim();
    const toolCalls = extractOpenAiToolCalls(result?.tool_calls || result?.choices?.[0]?.message?.tool_calls);
    if (!text && toolCalls.length === 0) throw Object.assign(new Error('Cloudflare Workers AI binding returned an empty completion.'), { emptyCompletion: true, retryable: true });

    const reportedNeurons = Number.isFinite(result?.usage?.neurons) ? result.usage.neurons : null;
    return {
      providerId: candidate.providerId,
      alias: candidate.alias,
      model: targetModel,
      text: text.slice(0, 65536),
      toolCalls,
      ok: true,
      httpStatus: 200,
      rateLimited: false,
      inputTokens: Number.isFinite(result?.usage?.prompt_tokens) ? result.usage.prompt_tokens : null,
      outputTokens: Number.isFinite(result?.usage?.completion_tokens) ? result.usage.completion_tokens : null,
      quotaUnit: 'neurons',
      quotaWindow: 'daily',
      neuronUsage: reportedNeurons,
      quotaUsage: reportedNeurons,
      quotaRemaining: null,
      quotaResetAt: null,
      ...(gatewayId ? { gatewayId } : {}),
    };
  }

  let url;
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json',
    'user-agent': 'atax-mcp-inference',
  };
  let body;

  if (spec.format === 'cloudflare') {
    const accountId = String(candidate.accountId || env?.CLOUDFLARE_ACCOUNT_ID || env?.CF_ACCOUNT_ID || '').trim();
    if (!accountId) throw new Error('CLOUDFLARE_ACCOUNT_ID is required for the Cloudflare REST inference path.');
    if (!candidate.token) throw new Error('A Cloudflare API token is required when the native AI binding is unavailable.');
    url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/v1/chat/completions`;
    headers.authorization = 'Bearer ' + candidate.token;
    const configuredGateway = String(candidate.gatewayId || env?.CLOUDFLARE_AI_GATEWAY_ID || '').trim();
    if (configuredGateway) {
      headers['cf-aig-gateway-id'] = configuredGateway;
    } else if (targetModel.startsWith('@cf/') || targetModel.startsWith('dynamic/')) {
      headers['cf-aig-gateway-id'] = 'default';
    }
    body = {
      model: targetModel,
      messages: buildOpenAiMessages(messages, system, prompt),
      ...(temperature !== undefined ? { temperature } : {}),
      ...(resolvedMaxTokens !== undefined ? { max_tokens: resolvedMaxTokens } : {}),
      ...(toolDefs
        ? {
            tools: toolDefs.map((t) => ({
              type: 'function',
              function: {
                name: String(t.name),
                description: String(t.description || '').slice(0, 512),
                parameters: t.inputSchema || { type: 'object', properties: {} },
              },
            })),
            tool_choice: 'auto',
          }
        : {}),
    };
  } else if (spec.format === 'google') {
    url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(targetModel)}:generateContent`;
    headers['x-goog-api-key'] = candidate.token;
    body = {
      contents: buildGoogleContents(messages, prompt),
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      ...(toolDefs
        ? {
            tools: [
              {
                functionDeclarations: toolDefs.map((t) => ({
                  name: String(t.name),
                  description: String(t.description || '').slice(0, 512),
                  parameters: sanitizeGoogleSchema(t.inputSchema || { type: 'object', properties: {} }),
                })),
              },
            ],
          }
        : {}),
      generationConfig: {
        ...(temperature !== undefined ? { temperature } : {}),
        ...(maxTokens !== undefined ? { maxOutputTokens: maxTokens } : {}),
      },
    };
  } else if (spec.format === 'anthropic') {
    url = spec.url;
    headers['x-api-key'] = candidate.token;
    headers['anthropic-version'] = '2023-06-01';
    body = {
      model: targetModel,
      max_tokens: maxTokens ?? 1024,
      ...(system ? { system } : {}),
      ...(temperature !== undefined ? { temperature } : {}),
      messages: buildAnthropicMessages(messages, prompt),
      ...(toolDefs
        ? {
            tools: toolDefs.map((t) => ({
              name: String(t.name),
              description: String(t.description || '').slice(0, 512),
              input_schema: t.inputSchema || { type: 'object', properties: {} },
            })),
          }
        : {}),
    };
  } else {
    url = spec.url;
    headers.authorization = 'Bearer ' + candidate.token;
    // Z.ai OpenAI-compatible PaaS v4 rejects temperature === 0 when sampling; clamp to 0.1.
    const resolvedTemperature =
      candidate.providerId === 'zai' && temperature === 0 ? 0.1 : temperature;
    body = {
      model: targetModel,
      messages: buildOpenAiMessages(messages, system, prompt),
      ...(resolvedTemperature !== undefined ? { temperature: resolvedTemperature } : {}),
      ...(resolvedMaxTokens !== undefined ? { max_tokens: resolvedMaxTokens } : {}),
      ...(toolDefs
        ? {
            tools: toolDefs.map((t) => ({
              type: 'function',
              function: {
                name: String(t.name),
                description: String(t.description || '').slice(0, 512),
                parameters: t.inputSchema || { type: 'object', properties: {} },
              },
            })),
            tool_choice: 'auto',
          }
        : {}),
    };
  }

  const effectiveTimeout = Math.max(3000, Math.min(60000, Number(timeoutMs) || 45000));
  const res = await fetcher(url, {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(effectiveTimeout),
    headers,
    body: JSON.stringify(body),
  });

  if (res.status >= 300 && res.status < 400) {
    throw Object.assign(new Error('Inference provider redirect rejected'), {
      status: res.status,
      httpStatus: res.status,
      providerId: candidate.providerId,
      alias: candidate.alias,
      model: targetModel,
    });
  }
  const rateMeta = extractRateLimitMetadata(res.headers);
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const firstCfErr = Array.isArray(data?.errors) && data.errors.length > 0 ? data.errors[0] : null;
    const providerErrorCode =
      data?.error?.code ??
      firstCfErr?.code ??
      data?.code ??
      null;
    const providerErrDetail =
      data?.error?.message ||
      firstCfErr?.message ||
      (typeof data?.error === 'string' ? data.error : null) ||
      data?.message ||
      '';
    const codePrefix = providerErrorCode !== null && providerErrorCode !== undefined && !String(providerErrDetail).includes(String(providerErrorCode))
      ? `[${providerErrorCode}] `
      : '';
    const detailSuffix = providerErrDetail ? `: ${codePrefix}${String(providerErrDetail).slice(0, 180)}` : (codePrefix ? `: ${codePrefix.trim()}` : '');
    throw Object.assign(new Error(`Inference provider returned HTTP ${res.status}${detailSuffix}`), {
      status: res.status,
      httpStatus: res.status,
      providerId: candidate.providerId,
      alias: candidate.alias,
      model: targetModel,
      ...(providerErrorCode !== null && providerErrorCode !== undefined ? { providerErrorCode } : {}),
      rateLimited: res.status === 429,
      ...rateMeta,
    });
  }

  let text = '';
  let toolCalls = [];
  let inputTokens = null;
  let outputTokens = null;
  if (spec.format === 'google') {
    const parts = Array.isArray(data?.candidates?.[0]?.content?.parts)
      ? data.candidates[0].content.parts
      : [];
    const textParts = [];
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i];
      if (!part || typeof part !== 'object') continue;
      if (part.thought === true) continue;
      if (typeof part.text === 'string' && part.text.length > 0) {
        textParts.push(part.text);
      }
      if (part.functionCall && typeof part.functionCall.name === 'string') {
        toolCalls.push({
          id: `gcall_${Date.now()}_${i}`,
          name: part.functionCall.name,
          arguments:
            part.functionCall.args && typeof part.functionCall.args === 'object'
              ? part.functionCall.args
              : {},
        });
      }
    }
    text = textParts.join('\n').trim();
    inputTokens = Number.isFinite(data?.usageMetadata?.promptTokenCount) ? data.usageMetadata.promptTokenCount : null;
    outputTokens = Number.isFinite(data?.usageMetadata?.candidatesTokenCount) ? data.usageMetadata.candidatesTokenCount : null;
  } else if (spec.format === 'anthropic') {
    const blocks = Array.isArray(data?.content) ? data.content : [];
    const textParts = [];
    for (const block of blocks) {
      if (block?.type === 'text' && typeof block.text === 'string') {
        textParts.push(block.text);
      } else if (block?.type === 'tool_use' && typeof block.name === 'string') {
        toolCalls.push({
          id: String(block.id || `acall_${toolCalls.length}`),
          name: block.name,
          arguments: block.input && typeof block.input === 'object' ? block.input : {},
        });
      }
    }
    text = textParts.join('\n').trim();
    inputTokens = Number.isFinite(data?.usage?.input_tokens) ? data.usage.input_tokens : null;
    outputTokens = Number.isFinite(data?.usage?.output_tokens) ? data.usage.output_tokens : null;
  } else {
    const msgObj = data?.choices?.[0]?.message || {};
    text = String(msgObj.content ?? '').trim();
    toolCalls = extractOpenAiToolCalls(msgObj.tool_calls);
    inputTokens = Number.isFinite(data?.usage?.prompt_tokens) ? data.usage.prompt_tokens : null;
    outputTokens = Number.isFinite(data?.usage?.completion_tokens) ? data.usage.completion_tokens : null;
  }
  if (!text && toolCalls.length === 0) {
    throw Object.assign(new Error('Inference provider returned empty completion'), {
      emptyCompletion: true,
      retryable: true,
      status: res.status,
      httpStatus: res.status,
      providerId: candidate.providerId,
      alias: candidate.alias,
      model: targetModel,
    });
  }

  const cloudflareQuotaFields = spec.format === 'cloudflare'
    ? {
        quotaUnit: 'neurons',
        quotaWindow: 'daily',
        neuronUsage: Number.isFinite(data?.usage?.neurons) ? data.usage.neurons : null,
        quotaUsage: Number.isFinite(data?.usage?.neurons) ? data.usage.neurons : null,
        quotaRemaining: null,
        quotaResetAt: rateMeta.resetAt ?? null,
      }
    : {};

  return {
    providerId: candidate.providerId,
    alias: candidate.alias,
    model: targetModel,
    text: text.slice(0, 65536),
    toolCalls,
    ok: true,
    httpStatus: res.status,
    rateLimited: false,
    inputTokens,
    outputTokens,
    ...rateMeta,
    ...cloudflareQuotaFields,
  };
}

export async function executeWeightedInference(args, principal, env, fetcher, db = null, triggerId = null, workerId = null) {
  if (!isOwnerPrincipal(env, principal)) {
    throw new Error('Inference account unavailable or not authorized');
  }
  const requestedProvider = args.providerId ? String(args.providerId).trim().toLowerCase() : null;
  const requestedAlias = args.alias ? String(args.alias).trim().toUpperCase() : null;
  if (requestedAlias && !ALIAS.test(requestedAlias)) {
    throw new Error('Invalid inference account alias');
  }

  const providerList = requestedProvider
    ? [requestedProvider]
    : INFERENCE_PROVIDER_IDS.filter((id) => args.includePaid === true || AI_PROVIDER_ENDPOINTS[id].isFreeTier);

  const excludedKeys = new Set(
    Array.isArray(args.excludeAccountKeys)
      ? args.excludeAccountKeys.map((k) => String(k).toLowerCase())
      : args.excludeAccountKeys instanceof Set
        ? [...args.excludeAccountKeys].map((k) => String(k).toLowerCase())
        : []
  );
  const candidates = [];
  for (const pid of providerList) {
    if (!Object.prototype.hasOwnProperty.call(AI_PROVIDER_ENDPOINTS, pid)) {
      throw new Error('Unknown AI inference provider');
    }
    const map = configuredInferenceAccounts(env, pid, principal);
    for (const acc of map.values()) {
      if (requestedAlias && acc.alias !== requestedAlias) continue;
      if (!args.includeNotWorking && excludedKeys.has(`${pid}:${acc.alias.toLowerCase()}`)) continue;
      candidates.push(acc);
    }
  }

  if (candidates.length === 0) {
    throw new Error('No enabled AI inference accounts configured for the requested provider or group');
  }

  const nowMs = Date.now();
  const runtime = createAtaxGravityRuntime();
  runtime.discovery.registerSource(
    createInferenceResourceSource({
      id: 'atax-neura-inference-source',
      accounts: candidates,
      providerEndpoints: AI_PROVIDER_ENDPOINTS,
      requestedModel: args.model || null,
      nowMs,
    })
  );

  const candidateByKey = new Map(
    candidates.map((c) => [`${String(c.providerId).toLowerCase()}:${String(c.alias).toUpperCase()}`, c])
  );

  const failoverChain = [];
  let lastError = null;
  const gravityRequest = {
    requirements: {
      ...(args.model ? { model: args.model } : {}),
    },
    fallback: { maxAttempts: candidates.length },
    ...(requestedProvider && requestedAlias
      ? {
          pin: {
            provider: String(requestedProvider).toLowerCase(),
            account: String(requestedAlias).toUpperCase(),
          },
        }
      : {}),
  };

  const execResult = await runtime.executeWithFallback(
    'neura_inference',
    gravityRequest,
    async (resource) => {
      const key = `${String(resource.provider).toLowerCase()}:${String(resource.account).toUpperCase()}`;
      const candidate = candidateByKey.get(key);
      if (!candidate) {
        throw new Error(`Gravity selected unknown inference account ${key}`);
      }
      try {
        const result = await callInferenceProvider(candidate, args, fetcher, env);
        recordAccountUsage(candidate.providerId, candidate.alias, { ok: true });
        await recordInferenceCapacity(db, result, triggerId, workerId, args.capacityModelId || null);
        return {
          ...result,
          failoverChain: [...failoverChain, `${candidate.providerId}:${candidate.alias}`],
          gravity: {
            contractVersion: runtime.contractVersion,
            profileId: 'neura.inference.v1',
            domain: GRAVITY_DOMAINS.AI_INFERENCE,
            selectedResourceId: resource.id,
          },
        };
      } catch (err) {
        const errStatus = Number(err?.status ?? err?.httpStatus ?? 0);
        const rateLimited = Boolean(err?.rateLimited || errStatus === 429);
        const accountBlocked = errStatus === 401 || errStatus === 402 || errStatus === 403;
        recordAccountUsage(candidate.providerId, candidate.alias, {
          ok: false,
          rateLimited,
          cooldown: rateLimited || accountBlocked,
          ...(accountBlocked && !rateLimited ? { cooldownMs: DEFAULT_ACCOUNT_BLOCK_COOLDOWN_MS } : {}),
        });
        await recordInferenceCapacity(db, {
          providerId: candidate.providerId,
          alias: candidate.alias,
          model: args.model || AI_PROVIDER_ENDPOINTS[candidate.providerId]?.defaultModel,
          ok: false,
          httpStatus: err?.status ?? null,
          rateLimited,
          remainingRequests: err?.remainingRequests ?? null,
          remainingTokens: err?.remainingTokens ?? null,
          resetAt: err?.resetAt ?? null,
        }, triggerId, workerId, args.capacityModelId || null);
        failoverChain.push(`${candidate.providerId}:${candidate.alias}:failed`);
        lastError = err;
        if (
          candidates.length > 1 &&
          !(requestedProvider && requestedAlias) &&
          err &&
          typeof err === 'object' &&
          (rateLimited ||
            accountBlocked ||
            errStatus === 404 ||
            errStatus === 408 ||
            errStatus >= 500 ||
            err.emptyCompletion === true ||
            errStatus === 0 ||
            (!requestedProvider && errStatus === 400))
        ) {
          err.retryable = true;
        }
        throw err;
      }
    },
    { nowMs }
  );

  if (execResult.ok && execResult.result) {
    return execResult.result;
  }
  const finalErr = lastError || new Error(execResult.error || 'All AI inference accounts failed');
  if (finalErr && typeof finalErr === 'object') {
    if (!Array.isArray(finalErr.failoverChain) || finalErr.failoverChain.length === 0) {
      finalErr.failoverChain = failoverChain;
    }
  }
  throw finalErr;
}

const WORK_SOCKET_TYPE_ENUM = { type: 'string', enum: WORK_SOCKET_TYPES };
const INTELLIGENCE_REQUIREMENT_SCHEMA = {
  type: 'object',
  properties: {
    minimum: { type: 'number', minimum: 0, maximum: 100 },
    tolerance: { type: 'number', minimum: 0, maximum: 50 },
    maxCostPerCall: { type: 'number', minimum: 0 },
    dimensions: { type: 'object' },
    weights: { type: 'object' },
    domainTags: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 80 }, maxItems: 50 },
    requiredCapabilities: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 80 }, maxItems: 50 }
  }
};
const intelligenceTools = [
  tool('atax_intelligence_models','List the canonical model intelligence registry. Scores are routing suitability signals, never authorization.','atax:read',schema({}),(_a,db)=>db.rpc('atax_intelligence_model_catalog_v2',{})),
  tool('atax_intelligence_model_profile_update','Set the five numeric model intelligence dimensions and categorical domain tags.','atax:write',schema({modelId:{type:'string',minLength:1,maxLength:200},dimensions:{type:'object'},domainTags:{type:'array',items:{type:'string',minLength:1,maxLength:80},maxItems:50},enabled:{type:'boolean'}},['modelId','dimensions']),(a,db)=>db.rpc('atax_intelligence_model_profile_update_v1',{model_id_in:a.modelId,dimensions_in:a.dimensions,domain_tags_in:a.domainTags??[],enabled_in:typeof a.enabled==='boolean'?a.enabled:null})),
  tool('atax_work_socket_upsert','Register or refresh a canonical WorkSocket intelligence/deadline contract. Vision decomposes to Goals; Goal decomposes to Tasks; Task is execution work.','atax:write',schema({
    socketType:WORK_SOCKET_TYPE_ENUM,socketId:{type:'string',minLength:1,maxLength:160},parentSocketType:WORK_SOCKET_TYPE_ENUM,parentSocketId:{type:'string',minLength:1,maxLength:160},
    intelligenceRequirement:INTELLIGENCE_REQUIREMENT_SCHEMA,deadlineAt:{type:'string',minLength:1,maxLength:80},status:{type:'string',minLength:1,maxLength:40},metadata:{type:'object'}
  },['socketType','socketId']),(a,db)=>db.rpc('atax_work_socket_upsert_v1',{
    socket_type_in:a.socketType,socket_id_in:a.socketId,parent_socket_type_in:a.parentSocketType??null,parent_socket_id_in:a.parentSocketId??null,
    intelligence_requirement_in:a.intelligenceRequirement??{},deadline_at_in:a.deadlineAt??null,status_in:a.status??'ready',metadata_in:a.metadata??{}
  })),
  tool('atax_work_socket_set_intelligence','Set the intelligence requirement for an existing WorkSocket without changing its authorization boundary.','atax:write',schema({
    socketType:WORK_SOCKET_TYPE_ENUM,socketId:{type:'string',minLength:1,maxLength:160},intelligenceRequirement:INTELLIGENCE_REQUIREMENT_SCHEMA
  },['socketType','socketId','intelligenceRequirement']),(a,db)=>db.rpc('atax_work_socket_set_intelligence_v1',{
    socket_type_in:a.socketType,socket_id_in:a.socketId,intelligence_requirement_in:a.intelligenceRequirement
  })),
  tool('atax_work_socket_discover','Discover WorkSockets ordered by deadline, priority, and intelligence requirement with filtering by system, priority, status, domain/context, blockers, claimability, and pagination. Discovery never claims or authorizes work.','atax:read',schema({
    socketType:WORK_SOCKET_TYPE_ENUM,
    minimumIntelligence:{type:'number',minimum:0,maximum:100},
    deadlineBefore:{type:'string',minLength:1,maxLength:80},
    systemKey:{type:'string',minLength:1,maxLength:80},
    system:{type:'string',minLength:1,maxLength:80},
    priority:{type:'string',enum:['critical','high','medium','normal','low','p0','p1','p2','p3']},
    status:{type:'string',enum:['ready','queued','decomposing','in_progress','blocked','completed','failed','draft','all']},
    readyOnly:{type:'boolean'},
    domain:{type:'string',minLength:1,maxLength:160},
    context:{type:'string',minLength:1,maxLength:160},
    includeClaims:{type:'boolean'},
    limit:{type:'integer',minimum:1,maximum:100},
    offset:{type:'integer',minimum:0,maximum:10000}
  }),async (a,db,principal,ctx)=>{
    const rawSockets = await db.rpc('atax_work_socket_discover_v1',{
      socket_type_in:a.socketType??null,
      minimum_intelligence_in:a.minimumIntelligence??0,
      deadline_before_in:a.deadlineBefore??null,
      limit_in:Math.min(Math.max((a.limit??20)+(a.offset??0),20),100)
    });
    let graphNodes = [];
    let graphMetrics = null;
    const orch = ctx?.env?.__orchestrator;
    if (orch && typeof orch.queryGraph === 'function') {
      try {
        const g = await orch.queryGraph({ includeSockets: true });
        graphNodes = Array.isArray(g?.nodes) ? g.nodes : [];
        graphMetrics = g?.metrics ?? null;
      } catch {
        graphNodes = [];
      }
    } else {
      try {
        const g = await db.rpc('atax_work_node_query_graph_v1', {
          root_id_in: null,
          level_in: null,
          include_sockets_in: true,
        });
        graphNodes = Array.isArray(g?.nodes) ? g.nodes : [];
        graphMetrics = g?.metrics ?? null;
      } catch {
        graphNodes = [];
      }
    }
    return discoverWorkSocketsProjection({
      rawSockets: Array.isArray(rawSockets) ? rawSockets : [],
      graphNodes,
      graphMetrics,
      filters: a,
      principal,
    });
  }),
  tool('atax_decomposition_validate','Validate the canonical decomposition contract: Vision -> Goal Flow, Goal -> Task Flow, with sequence/parallel/join/conditional edges.','atax:read',schema({
    parentType:WORK_SOCKET_TYPE_ENUM,flow:{type:'object'}
  },['parentType','flow']),(a)=>validateDecompositionFlow(a.parentType,a.flow)),
  tool('atax_decomposition_commit','Persist a validated Goal Flow or Task Flow. This stores strategy/decomposition state; it does not execute child work.','atax:write',schema({
    parentType:{type:'string',enum:['vision','goal']},parentId:{type:'string',minLength:1,maxLength:160},flow:{type:'object'}
  },['parentType','parentId','flow']),(a,db)=>{
    const flow=validateDecompositionFlow(a.parentType,a.flow);
    return db.rpc('atax_decomposition_flow_upsert_v1',{parent_socket_type_in:a.parentType,parent_socket_id_in:a.parentId,flow_kind_in:flow.kind,flow_in:flow});
  }),
  tool('atax_agent_quota_tick','Advance daily transient-agent quota pacing. Returns an instantiation opportunity; it does not create a resident agent.','atax:write',schema({
    providerId:{type:'string',minLength:1,maxLength:64},modelId:{type:'string',minLength:1,maxLength:128},quotaTotal:{type:'integer',minimum:0,maximum:100000},expectedCallsPerDay:{type:'integer',minimum:1,maximum:100000}
  },['providerId','modelId','quotaTotal']),(a,db)=>db.rpc('atax_agent_quota_tick_v1',{
    provider_id_in:a.providerId,model_id_in:a.modelId,quota_total_in:a.quotaTotal,expected_calls_per_day_in:a.expectedCallsPerDay??100
  })),
  tool('atax_agent_hydrate','Persist a transient internal-agent identity and bounded hydrated context. The agent remains ephemeral and must obtain a normal socket claim before execution.','atax:write',schema({
    agentId:{type:'string',minLength:36,maxLength:36},providerId:{type:'string',minLength:1,maxLength:64},modelId:{type:'string',minLength:1,maxLength:128},accountAlias:{type:'string',minLength:1,maxLength:48},
    intelligenceProfile:{type:'object'},hydratedContext:{type:'object'},expiresAt:{type:'string',minLength:1,maxLength:80}
  },['agentId','providerId','modelId','intelligenceProfile','hydratedContext']),(a,db)=>db.rpc('atax_agent_hydrate_v1',{
    agent_id_in:a.agentId,provider_id_in:a.providerId,model_id_in:a.modelId,account_alias_in:a.accountAlias??null,intelligence_profile_in:a.intelligenceProfile??{},hydrated_context_in:a.hydratedContext??{},expires_at_in:a.expiresAt??new Date(Date.now()+30*60*1000).toISOString()
  })),
  tool('atax_agent_attach_best','Attach a hydrated transient agent to the most compatible eligible WorkSocket using intelligence and deadline ordering.','atax:write',schema({agentId:{type:'string',minLength:36,maxLength:36}},['agentId']),(a,db)=>db.rpc('atax_agent_attach_best_v1',{agent_id_in:a.agentId}))
];

export const inferenceTools = [...intelligenceTools,

  tool(
    'atax_inference_providers',
    'List configured AI inference providers, group aliases, signup/API key URLs, and usage rotation stats without exposing credentials.',
    'atax:read',
    schema({}),
    (_a, _db, p, ctx) => ({ providers: listInferenceProviders(ctx.env, p) })
  ),
  tool(
    'atax_inference_execute',
    'Run AI inference using Aiko-aligned providers and usage-based weighted account rotation with automatic failover.',
    'atax:write',
    schema(
      {
        prompt: { type: 'string', minLength: 1, maxLength: 32000 },
        system: { type: 'string', minLength: 1, maxLength: 8192 },
        providerId: { type: 'string', minLength: 1, maxLength: 64 },
        alias: { type: 'string', minLength: 1, maxLength: 48 },
        model: { type: 'string', minLength: 1, maxLength: 128 },
        temperature: { type: 'number', minimum: 0, maximum: 2 },
        maxTokens: { type: 'integer', minimum: 1, maximum: 8192 },
        includePaid: { type: 'boolean' },
      },
      ['prompt']
    ),
    async (a, db, p, ctx) => executeWeightedInference(a, p, ctx.env, ctx.fetcher, db)
  ),
  tool(
    'atax_inference_models_test',
    'Discover live provider model catalogues and run deterministic prompt-based inference readiness probes across configured provider keys, persist freshness-stamped verified readiness, and tag keys with zero responding models as not_working. Supports targeting a provider/account/model, dry-run discovery, stale/failed refresh, and opt-in paid provider testing.',
    'atax:write',
    schema(
      {
        providerId: { type: 'string', minLength: 1, maxLength: 64 },
        alias: { type: 'string', minLength: 1, maxLength: 48 },
        modelId: { type: 'string', minLength: 1, maxLength: 128 },
        maxModelsPerProvider: { type: 'integer', minimum: 1, maximum: 50 },
        concurrency: { type: 'integer', minimum: 1, maximum: 8 },
        retestOnlyNotWorking: { type: 'boolean' },
        retestFailed: { type: 'boolean' },
        refreshOnlyStale: { type: 'boolean' },
        dryRun: { type: 'boolean' },
        includePaid: { type: 'boolean' },
        timeoutMs: { type: 'integer', minimum: 1000, maximum: 60000 },
        freshnessTtlMs: { type: 'integer', minimum: 1000, maximum: 604800000 },
      },
      []
    ),
    async (a, db, p, ctx) => {
      let mod;
      try {
        mod = await import('./model-readiness.mjs');
      } catch {
        throw new Error('Model readiness module (PR #1974) is not installed in this build.');
      }
      const runtimeEnv = db && !ctx.env?.__ledgerDb ? { ...ctx.env, __ledgerDb: db } : ctx.env;
      return mod.runModelReadinessTest({
        env: runtimeEnv,
        principal: p,
        fetcher: ctx.fetcher,
        providerId: a.providerId || null,
        alias: a.alias || null,
        modelId: a.modelId || null,
        maxModelsPerProvider: a.maxModelsPerProvider || null,
        concurrency: a.concurrency || 4,
        retestOnlyNotWorking: a.retestOnlyNotWorking === true,
        retestFailed: a.retestFailed === true,
        refreshOnlyStale: a.refreshOnlyStale === true,
        dryRun: a.dryRun === true,
        includePaid: a.includePaid === true,
        ...(a.timeoutMs !== undefined ? { timeoutMs: a.timeoutMs } : {}),
        ...(a.freshnessTtlMs !== undefined ? { freshnessTtlMs: a.freshnessTtlMs } : {}),
      });
    }
  ),
];
