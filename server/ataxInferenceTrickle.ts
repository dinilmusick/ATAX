import { openControlPlaneLedger } from '../tools/atax-mcp/data-api-ledger.mjs';
import { isOwnerPrincipal } from '../tools/atax-mcp/provider-accounts.mjs';
import { loadMcpRuntimeConfig } from '../tools/atax-mcp/ledger-config.mjs';
import { AI_PROVIDER_ENDPOINTS, INFERENCE_PROVIDER_IDS, configuredInferenceAccounts, executeWeightedInference, probeProviderModels } from '../tools/atax-mcp/inference-tools.mjs';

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
  const principal = ownerPrincipal(env);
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

export async function refreshInferenceModelCatalog(env: Record<string, unknown>) {
  const db = await openControlPlaneLedger(env as Record<string, string | undefined>);
  const entries: Array<Record<string, unknown>> = [];
  for (const providerId of INFERENCE_PROVIDER_IDS) {
    const models = await probeProviderModels(env, providerId);
    for (const model of models) entries.push(model);
  }
  return db.rpc('atax_intelligence_model_catalog_refresh_v1', { entries_in: entries });
}

export async function syncInferenceCapacity(env: Record<string, unknown>) {
  const resolvedEnv = await loadMcpRuntimeConfig(env as Record<string, string | undefined>);
  const db = await openControlPlaneLedger(env as Record<string, string | undefined>);
  const catalog = await db.rpc('atax_intelligence_model_catalog_v1', {});
  return db.rpc('atax_inference_capacity_sync_v1', { entries_in: capacityEntries(resolvedEnv, Array.isArray(catalog) ? catalog : []) });
}

export async function executeAtaxWorkTrigger(
  env: Record<string, unknown>,
  trigger: Record<string, unknown>,
  workerId: string,
  fetcher: typeof fetch = fetch,
): Promise<AtaxTriggerExecutionResult> {
  const resolvedEnv = await loadMcpRuntimeConfig(env as Record<string, string | undefined>);
  const db = await openControlPlaneLedger(env as Record<string, string | undefined>);
  const payload = trigger.payload && typeof trigger.payload === 'object'
    ? trigger.payload as Record<string, unknown> : {};
  const triggerId = String(trigger.trigger_id || '');
  const triggerType = String(trigger.trigger_type || 'inference.execute');
  const providerId = String(payload.providerId || '');
  const accountAlias = String(payload.accountAlias || '');
  const modelId = String(payload.modelId || '');
  const socketType = String(payload.socketType || '');
  const socketId = String(payload.socketId || '');

  const isMaintenance = triggerType === 'inference.catalog_refresh' || triggerType === 'atax.self_improve';
  if (!triggerId || !providerId || !accountAlias || !modelId || (!isMaintenance && (!socketType || !socketId))) {
    if (triggerId) {
      await db.rpc('atax_work_trigger_finish_v1', {
        trigger_id_in: triggerId,
        worker_id_in: workerId,
        success_in: false,
        error_in: { message: 'Invalid inference trigger payload' },
      }).catch(() => undefined);
    }
    return { ok: false, triggerId, error: 'Invalid inference trigger payload' };
  }

  const prompt = typeof payload.prompt === 'string' && payload.prompt.trim()
    ? payload.prompt
    : triggerType === 'inference.catalog_refresh'
      ? `Review current model capabilities, rate-limit expectations, and free-tier availability for provider "${providerId}" (model "${modelId}"). Summarize concise calibration notes as JSON.`
      : triggerType === 'atax.self_improve'
        ? `Analyze ATAX WorkSocket and inference fleet telemetry to propose one bounded, high-leverage improvement for repository dinilmusick/ATAX.`
        : `Execute the canonical ATAX WorkSocket ${socketType}:${socketId}. Retrieve its persisted context and perform the bounded work represented by the socket. Return the result and concise evidence for verification.`;
  const system = typeof payload.system === 'string' ? payload.system : undefined;
  const principal = ownerPrincipal(resolvedEnv);

  let agentId: string | null = null;
  const startedAt = Date.now();
  try {
    await db.rpc('atax_work_trigger_start_v1', {
      trigger_id_in: triggerId,
      worker_id_in: workerId,
    });

    const catalog = await db.rpc('atax_intelligence_model_catalog_v1', {});
    const model = Array.isArray(catalog) ? catalog.find((item: Record<string, unknown>) => item.model_id === modelId) : null;
    if (!model) {
      throw new Error('Model is not present in the canonical intelligence registry');
    }

    if (!isMaintenance) {
      agentId = crypto.randomUUID();
      const intelligenceScore = Number(model.intelligence_score ?? payload.intelligenceScore ?? 0);
      await db.rpc('atax_agent_hydrate_v1', {
        agent_id_in: agentId,
        provider_id_in: providerId,
        model_id_in: modelId,
        account_alias_in: accountAlias,
        intelligence_profile_in: {
          intelligence_score: intelligenceScore,
          dimensions: model.dimensions ?? {},
          capabilities: model.capabilities ?? [],
          domainTags: model.domain_tags ?? model.domainTags ?? [],
          confidence: model.confidence ?? 0,
        },
        hydrated_context_in: { triggerId, socketType, socketId, payload },
        expires_at_in: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
      });
      await db.rpc('atax_agent_attach_socket_v1', {
        agent_id_in: agentId,
        socket_type_in: socketType,
        socket_id_in: socketId,
      });
    }

    const result = await executeWeightedInference({
      prompt,
      system,
      providerId,
      alias: accountAlias,
      model: String(model.provider_model_id || modelId),
      maxTokens: 4096,
      includePaid: payload.allowPaid === true,
    }, principal, resolvedEnv, fetcher, db, triggerId, workerId);

    const latencyMs = Date.now() - startedAt;
    if (agentId) {
      await db.rpc('atax_agent_complete_v1', {
        agent_id_in: agentId,
        success_in: true,
        metadata_in: { triggerId, completionBytes: result.text.length },
      });
    }
    await db.rpc('atax_model_routing_evidence_finalize_v1', {
      trigger_id_in: triggerId,
      success_in: true,
      latency_ms_in: latencyMs,
      metadata_in: { agentId, triggerType, providerId: result.providerId, accountAlias: result.alias, modelId: result.model },
    });
    await db.rpc('atax_work_trigger_finish_v1', {
      trigger_id_in: triggerId,
      worker_id_in: workerId,
      success_in: true,
      metadata_in: {
        providerId: result.providerId,
        accountAlias: result.alias,
        modelId: result.model,
        agentId,
        triggerType,
        resultSummary: result.text.slice(0, 4000),
      },
    });
    return { ok: true, triggerId, providerId: result.providerId, accountAlias: result.alias, modelId: result.model, completion: result.text };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Inference execution failed';
    if (agentId) {
      await db.rpc('atax_agent_complete_v1', {
        agent_id_in: agentId,
        success_in: false,
        metadata_in: { triggerId, error: message },
      }).catch(() => undefined);
    }
    await db.rpc('atax_model_routing_evidence_finalize_v1', {
      trigger_id_in: triggerId,
      success_in: false,
      latency_ms_in: Date.now() - startedAt,
      metadata_in: { agentId, triggerType, error: message },
    }).catch(() => undefined);
    await db.rpc('atax_work_trigger_finish_v1', {
      trigger_id_in: triggerId,
      worker_id_in: workerId,
      success_in: false,
      error_in: { message },
      metadata_in: { agentId, triggerType },
    }).catch(() => undefined);
    return { ok: false, triggerId, providerId, accountAlias, modelId, error: message };
  }
}