import { openControlPlaneLedger } from '../tools/atax-mcp/data-api-ledger.mjs';
import { isOwnerPrincipal } from '../tools/atax-mcp/provider-accounts.mjs';
import { loadMcpRuntimeConfig } from '../tools/atax-mcp/ledger-config.mjs';
import { INFERENCE_PROVIDER_IDS, configuredInferenceAccounts, executeWeightedInference } from '../tools/atax-mcp/inference-tools.mjs';
import { listInferenceModels, fetchProviderUsageSnapshot } from '../tools/atax-mcp/provider-adapters.mjs';

export interface AtaxTriggerExecutionResult {
  ok: boolean;
  triggerId: string;
  providerId?: string;
  accountAlias?: string;
  modelId?: string;
  completion?: string;
  error?: string;
}

const DEFAULT_SAFETY_FRACTION = 0.70;

const ownerPrincipal = (env: Record<string, unknown>) => ({
  authMethod: 'jwt' as const,
  id: String(env.MCP_ATAX_OWNER_JWT_SUBJECT || ''),
});

/**
 * Synchronize only facts obtained from authenticated provider APIs.
 * Unknown quota is deliberately left unknown; no public/default quota is admitted
 * into the automatic trickle controller.
 */
export async function syncLiveInferenceState(env: Record<string, unknown>) {
  const resolvedEnv = await loadMcpRuntimeConfig(env as Record<string, string | undefined>);
  const db = await openControlPlaneLedger(env as Record<string, string | undefined>);
  const principal = ownerPrincipal(resolvedEnv);
  if (!isOwnerPrincipal(resolvedEnv, principal)) throw new Error('Live inference synchronization is not authorized.');

  const modelEntries: Array<Record<string, unknown>> = [];
  const capacityEntries: Array<Record<string, unknown>> = [];
  const probedProviders = new Set<string>();
  const failures: Array<Record<string, unknown>> = [];

  for (const providerId of INFERENCE_PROVIDER_IDS) {
    const accounts = configuredInferenceAccounts(resolvedEnv, providerId);
    for (const account of accounts.values()) {
      if (account.enabled === false) continue;

      const modelResult = await listInferenceModels({
        provider: providerId,
        alias: account.alias,
        token: account.token,
        metadata: {},
      });

      if (!modelResult.ok) {
        failures.push({
          provider: providerId,
          alias: account.alias,
          kind: 'model_catalog',
          statusCode: modelResult.statusCode,
          summary: modelResult.summary,
        });
        continue;
      }

      probedProviders.add(providerId);

      const usage = await fetchProviderUsageSnapshot({
        provider: providerId,
        alias: account.alias,
        token: account.token,
        accountId: null,
        metadata: {},
        capability: 'inference',
      }).catch((error) => ({
        confidence: 'unavailable',
        note: error instanceof Error ? error.message : 'Live usage probe failed.',
        quota_remaining: null,
        quota_total: null,
        reset_at: null,
        source: null,
      }));

      const remainingRequests =
        typeof usage.quota_remaining === 'number' && Number.isFinite(usage.quota_remaining)
          ? Math.max(0, Math.floor(usage.quota_remaining))
          : null;
      const quotaTotal =
        typeof usage.quota_total === 'number' && Number.isFinite(usage.quota_total)
          ? Math.max(0, Math.floor(usage.quota_total))
          : null;

      for (const model of modelResult.models) {
        const runtimeModelId = String(model.modelId);
        const catalogModelId = providerId + '/' + runtimeModelId;

        modelEntries.push({
          provider_id: providerId,
          model_id: runtimeModelId,
          display_name: String(model.displayName || runtimeModelId),
          metadata: {
            account_alias: account.alias,
            fetched_at: new Date().toISOString(),
          },
        });

        if (remainingRequests !== null) {
          capacityEntries.push({
            providerId,
            alias: account.alias,
            modelId: catalogModelId,
            runtimeModelId,
            quotaTotal,
            remainingRequests,
            resetAt: usage.reset_at || null,
            safetyFraction:
              typeof account.safetyFraction === 'number'
                ? account.safetyFraction
                : DEFAULT_SAFETY_FRACTION,
            estimatedCostPerCall:
              typeof account.estimatedCostPerCall === 'number'
                ? account.estimatedCostPerCall
                : 0,
            enabled: account.enabled !== false,
            source: String(usage.source || 'authenticated-provider-live-rate-limit'),
            sourceUrl: account.sourceUrl || null,
            confidence: usage.confidence === 'fresh' ? 1 : 0.8,
          });
        }
      }

      if (remainingRequests === null) {
        failures.push({
          provider: providerId,
          alias: account.alias,
          kind: 'quota',
          summary: 'Provider model catalog is live, but no live remaining-request quota was exposed; automatic inference admission remains disabled for this account until runtime rate-limit telemetry is observed.',
        });
      }
    }
  }

  const catalogSync = (await db.rpc('atax_intelligence_model_catalog_live_sync_v2', {
    entries_in: modelEntries,
    probed_providers_in: [...probedProviders],
  })) as Record<string, unknown> | null;
  if (catalogSync?.error) throw new Error(String(catalogSync.error));

  const capacitySync = (await db.rpc('atax_inference_capacity_live_sync_v1', {
    entries_in: capacityEntries,
  })) as Record<string, unknown> | null;
  if (capacitySync?.error) throw new Error(String(capacitySync.error));

  return {
    synchronized: true,
    providersProbed: [...probedProviders],
    modelsSeen: modelEntries.length,
    capacityRowsUpdated: capacityEntries.length,
    failures,
    fetchedAt: new Date().toISOString(),
  };
}

export async function syncInferenceCapacity(env: Record<string, unknown>) {
  return syncLiveInferenceState(env);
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
  const runtimeModelId = String(payload.runtimeModelId || modelId);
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

    const catalog = await db.rpc('atax_intelligence_model_catalog_v2', {});
    const model = Array.isArray(catalog) ? catalog.find((item: Record<string, unknown>) => item.model_id === modelId && item.provider_id === providerId) : null;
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
      model: runtimeModelId,
      capacityModelId: modelId,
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
        catalogModelId: modelId,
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