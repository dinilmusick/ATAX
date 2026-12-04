import { openControlPlaneLedger } from '../tools/atax-mcp/data-api-ledger.mjs';
import { configuredInferenceAccounts, isOwnerPrincipal } from '../tools/atax-mcp/provider-accounts.mjs';
import { loadMcpRuntimeConfig } from '../tools/atax-mcp/ledger-config.mjs';
import { AI_PROVIDER_ENDPOINTS, INFERENCE_PROVIDER_IDS, executeWeightedInference } from '../tools/atax-mcp/inference-tools.mjs';

export interface AtaxTriggerExecutionResult {
  ok: boolean;
  triggerId: string;
  providerId?: string;
  accountAlias?: string;
  modelId?: string;
  completion?: string;
  error?: string;
}

const DEFAULT_DAILY_BUDGETS: Record<string, number> = {
  google: 175,
  groq: 700,
  cerebras: 100,
  together: 100,
  nvidia: 100,
  openrouter: 50,
  huggingface: 100,
  anthropic: 0,
  openai: 0,
};
const DEFAULT_SAFETY_FRACTION = 0.70;

const ownerPrincipal = (env: Record<string, unknown>) => ({
  authMethod: 'jwt' as const,
  id: String(env.MCP_ATAX_OWNER_JWT_SUBJECT || ''),
});

function capacityEntries(env: Record<string, unknown>, catalog: Array<Record<string, unknown>>) {
  const principal = ownerPrincipal(resolvedEnv);
  if (!isOwnerPrincipal(env, principal)) return [];
  const entries: Array<Record<string, unknown>> = [];

  for (const providerId of INFERENCE_PROVIDER_IDS) {
    const accounts = configuredInferenceAccounts(env, providerId);
    for (const account of accounts.values()) {
      const configured = account as typeof account & {
        quotaTotal?: number; expectedCallsPerDay?: number; safetyFraction?: number;
        estimatedCostPerCall?: number; enabled?: boolean; allowPaid?: boolean;
        source?: string; sourceUrl?: string; confidence?: number; modelIds?: string[];
      };
      const catalogModels = catalog.filter(model => String(model.provider_id || '') === providerId).map(model => String(model.model_id || '')).filter(Boolean);
      const modelIds = Array.isArray(configured.modelIds) && configured.modelIds.length
        ? configured.modelIds
        : (catalogModels.length ? catalogModels : [AI_PROVIDER_ENDPOINTS[providerId].defaultModel]);
      for (const modelId of modelIds) {
        const paid = !AI_PROVIDER_ENDPOINTS[providerId].isFreeTier;
        entries.push({
          providerId, alias: account.alias, modelId,
          quotaTotal: Number.isFinite(configured.quotaTotal) ? configured.quotaTotal : (DEFAULT_DAILY_BUDGETS[providerId] ?? 0),
          expectedCallsPerDay: Number.isFinite(configured.expectedCallsPerDay) ? configured.expectedCallsPerDay : (DEFAULT_DAILY_BUDGETS[providerId] ?? 0),
          safetyFraction: Number.isFinite(configured.safetyFraction) ? configured.safetyFraction : DEFAULT_SAFETY_FRACTION,
          estimatedCostPerCall: Number.isFinite(configured.estimatedCostPerCall) ? configured.estimatedCostPerCall : 0,
          enabled: configured.enabled ?? (!paid || configured.allowPaid === true),
          source: configured.source || 'public-conservative-default',
          sourceUrl: configured.sourceUrl || null,
          confidence: Number.isFinite(configured.confidence) ? configured.confidence : 0.35,
        });
      }
    }
  }
  return entries;
}

export async function syncInferenceCapacity(env: Record<string, unknown>) {
  const resolvedEnv = await loadMcpRuntimeConfig(env);
  const db = await openControlPlaneLedger(env);
  const catalog = await db.rpc('atax_intelligence_model_catalog_v1', {});
  return db.rpc('atax_inference_capacity_sync_v1', { entries_in: capacityEntries(resolvedEnv, Array.isArray(catalog) ? catalog : []) });
}

export async function executeAtaxWorkTrigger(
  env: Record<string, unknown>,
  trigger: Record<string, unknown>,
  workerId: string,
  fetcher: typeof fetch = fetch,
): Promise<AtaxTriggerExecutionResult> {
  const resolvedEnv = await loadMcpRuntimeConfig(env);
  const db = await openControlPlaneLedger(env);
  const payload = trigger.payload && typeof trigger.payload === 'object'
    ? trigger.payload as Record<string, unknown> : {};
  const triggerId = String(trigger.trigger_id || '');
  const providerId = String(payload.providerId || '');
  const accountAlias = String(payload.accountAlias || '');
  const modelId = String(payload.modelId || '');
  const socketType = String(payload.socketType || '');
  const socketId = String(payload.socketId || '');

  if (!triggerId || !providerId || !accountAlias || !modelId || !socketType || !socketId) {
    return { ok: false, triggerId, error: 'Invalid inference trigger payload' };
  }

  const prompt = typeof payload.prompt === 'string' && payload.prompt.trim()
    ? payload.prompt
    : `Execute the canonical ATAX WorkSocket ${socketType}:${socketId}. Retrieve its persisted context and perform the bounded work represented by the socket. Return the result and concise evidence for verification.`;
  const system = typeof payload.system === 'string' ? payload.system : undefined;
  const principal = ownerPrincipal(env);

  try {
    const result = await executeWeightedInference({
      prompt, system, providerId, alias: accountAlias, model: modelId,
      maxTokens: 4096, includePaid: true,
    }, principal, resolvedEnv, fetcher, db, triggerId, workerId);

    await db.rpc('atax_work_trigger_finish_v1', {
      trigger_id_in: triggerId, worker_id_in: workerId, success_in: true,
      metadata_in: { providerId: result.providerId, accountAlias: result.alias, modelId: result.model },
    });
    return { ok: true, triggerId, providerId: result.providerId, accountAlias: result.alias, modelId: result.model, completion: result.text };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Inference execution failed';
    await db.rpc('atax_work_trigger_finish_v1', {
      trigger_id_in: triggerId, worker_id_in: workerId, success_in: false,
      error_in: { message },
    }).catch(() => undefined);
    return { ok: false, triggerId, providerId, accountAlias, modelId, error: message };
  }
}