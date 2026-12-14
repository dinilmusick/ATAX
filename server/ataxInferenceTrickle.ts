import { openControlPlaneLedger } from '../tools/atax-mcp/data-api-ledger.mjs';
import * as providerAccounts from '../tools/atax-mcp/provider-accounts.mjs';
import { getProviderManifest } from '../tools/atax-mcp/provider-manifests.mjs';
import { normalizeUsageSnapshot } from '../tools/atax-mcp/gravity-router.mjs';
import {
  filterVerifiedReadyModels,
  loadNotWorkingInferenceAccounts,
} from '../tools/atax-mcp/model-readiness.mjs';

const { isOwnerPrincipal } = providerAccounts;
const buildUnifiedAccountsFn = (
  providerAccounts as unknown as {
    buildUnifiedAccounts: (
      env: Record<string, unknown>,
      principal: { authMethod: 'jwt'; id: string },
      usageRows: Array<Record<string, unknown>>,
    ) => Array<{
      provider: string;
      alias: string;
      enabled?: boolean;
      usageSnapshots?: Record<string, Record<string, unknown>>;
    }>;
  }
).buildUnifiedAccounts;
const resolveUnifiedCredentialFn = (
  providerAccounts as unknown as {
    resolveUnifiedCredential: (
      env: Record<string, unknown>,
      principal: { authMethod: 'jwt'; id: string },
      provider: string,
      alias: string,
    ) => Record<string, unknown>;
  }
).resolveUnifiedCredential;
import { loadMcpRuntimeConfig } from '../tools/atax-mcp/ledger-config.mjs';
import { recordWorkerUsage } from './ataxWorkerBalancer';
import {
  executeTargetedAgentHandoff,
  isTargetedHandoffTrigger,
  type HandoffSocketType,
  type TargetedHandoffTriggerPayload,
} from './agentHandoffRunner';
import { INFERENCE_PROVIDER_IDS, configuredInferenceAccounts, executeWeightedInference } from '../tools/atax-mcp/inference-tools.mjs';
import { listInferenceModels, fetchProviderUsageSnapshot } from '../tools/atax-mcp/provider-adapters.mjs';
import {
  BoundAgent,
  UnboundAgent,
  isLlmDeathError,
} from '../tools/atax-mcp/intelligence-routing.mjs';
import {
  claimWorkSocketAtomically,
  commitWorkSocketOutcome,
  resolveAgentWork,
  type ResolvedWorkCandidate,
} from '../tools/atax-mcp/agent-work-resolution.mjs';
import {
  executeStoredTaskWorkflow,
  hasStoredTaskWorkflow,
} from './taskWorkflowService.ts';
import {
  buildDelegationGuidance,
  createRunBudgetTracker,
  formatDelegationGuidancePrompt,
} from '../shared/agent-work-continuity-contract.mjs';
import {
  createAgentWorkContinuityService,
  createSupabaseContinuityAdapters,
} from '../tools/atax-mcp/agent-work-continuity-service.mjs';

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
export function buildPromptForResolvedCandidate(
  candidate: ResolvedWorkCandidate,
  overridePrompt?: string,
  journalSummary?: {
    latest_summary?: string | null;
    completed_work?: string[];
    remaining_work?: string[];
    blockers?: string[];
    recommended_next_action?: string | null;
  } | null,
): string {
  const socketType = candidate.socket_type === 'vision' || candidate.socket_type === 'goal' ? candidate.socket_type : 'task';
  const guidanceBlock = formatDelegationGuidancePrompt(
    buildDelegationGuidance({
      socketType,
      socketId: candidate.socket_id,
    }),
  );
  const journalContext = journalSummary && (journalSummary.latest_summary || (journalSummary.remaining_work && journalSummary.remaining_work.length))
    ? [
        '[WORKSOCKET CONTINUITY JOURNAL]',
        journalSummary.latest_summary ? `Latest progress: ${journalSummary.latest_summary}` : '',
        journalSummary.completed_work?.length ? `Completed (do not repeat): ${journalSummary.completed_work.join('; ')}` : '',
        journalSummary.remaining_work?.length ? `Remaining: ${journalSummary.remaining_work.join('; ')}` : '',
        journalSummary.blockers?.length ? `Blockers: ${journalSummary.blockers.join('; ')}` : '',
        journalSummary.recommended_next_action ? `Recommended next action: ${journalSummary.recommended_next_action}` : '',
      ].filter(Boolean).join('\n')
    : '';

  if (overridePrompt && overridePrompt.trim()) {
    return [guidanceBlock, journalContext, overridePrompt.trim()].filter(Boolean).join('\n\n');
  }
  const workType = candidate.work_classification.work_type;
  const caps = candidate.required_capabilities.join(', ') || 'standard';
  const criteria = candidate.acceptance_criteria.length
    ? ` Acceptance criteria: ${candidate.acceptance_criteria.join('; ')}.`
    : '';
  let corePrompt: string;
  if (workType === 'vision_decomposition') {
    corePrompt = `Decompose ATAX Vision WorkSocket vision:${candidate.socket_id} ("${candidate.title}") into a validated Goal Flow (goals only; never tasks). Domain tags: ${candidate.domain_tags.join(', ') || 'none'}.${criteria}`;
  } else if (workType === 'goal_decomposition') {
    corePrompt = `Decompose ATAX Goal WorkSocket goal:${candidate.socket_id} ("${candidate.title}") into a validated Task Flow (tasks only) with dependencies and acceptance criteria. Domain tags: ${candidate.domain_tags.join(', ') || 'none'}.${criteria}`;
  } else {
    corePrompt = `Execute canonical ATAX Task WorkSocket task:${candidate.socket_id} ("${candidate.title}"). Required capabilities: ${caps}. Domain tags: ${candidate.domain_tags.join(', ') || 'none'}.${criteria} Return the bounded result and concise evidence for independent verification.`;
  }
  return [guidanceBlock, journalContext, corePrompt].filter(Boolean).join('\n\n');
}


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

/**
 * Refresh native-unit provider quotas across all configured accounts for a single claimed
 * quota.refresh work trigger and persist fresh snapshots to Supabase.
 */
export async function refreshProviderQuotasForWorker(
  resolvedEnv: Record<string, unknown>,
  db: { rpc: (fn: string, args: Record<string, unknown>) => Promise<unknown> },
  principal: { authMethod: 'jwt'; id: string },
  options: {
    staleOnly?: boolean;
    maxAgeSeconds?: number;
    refreshInferenceCapacity?: boolean;
    fetcher?: typeof fetch;
  } = {},
) {
  if (!isOwnerPrincipal(resolvedEnv, principal)) {
    throw new Error('Quota refresh synchronization is not authorized.');
  }
  const fetcher = options.fetcher ?? fetch;
  const maxAgeSeconds =
    typeof options.maxAgeSeconds === 'number' && options.maxAgeSeconds > 0
      ? options.maxAgeSeconds
      : 21600;
  const staleOnly = options.staleOnly === true;

  let usageRows: Array<Record<string, unknown>> = [];
  try {
    const raw = await db.rpc('atax_mcp_capability_usage_list_v1', {
      owner_subject_in: principal.id,
    });
    if (Array.isArray(raw)) usageRows = raw as Array<Record<string, unknown>>;
  } catch {
    usageRows = [];
  }

  const accounts = buildUnifiedAccountsFn(resolvedEnv, principal, usageRows);

  let refreshedCount = 0;
  let skippedFreshCount = 0;
  let failedCount = 0;
  const nowMs = Date.now();

  await Promise.allSettled(
    accounts.map(async (acc) => {
      if (acc.enabled === false) return;
      const manifest = getProviderManifest(acc.provider);
      const cap = manifest?.capabilities?.[0] || 'usage';
      const existing = acc.usageSnapshots?.[cap] || Object.values(acc.usageSnapshots || {})[0];
      if (staleOnly && existing) {
        const normalized = normalizeUsageSnapshot(
          { ...existing, capability: cap, max_age_seconds: maxAgeSeconds },
          (manifest as unknown as Record<string, unknown> | null) ?? null,
          nowMs,
        );
        if (normalized.confidence === 'fresh') {
          skippedFreshCount += 1;
          return;
        }
      }
      try {
        const entry = resolveUnifiedCredentialFn(resolvedEnv, principal, acc.provider, acc.alias);
        const live = await fetchProviderUsageSnapshot({ ...(entry as Record<string, unknown>), capability: cap } as Parameters<typeof fetchProviderUsageSnapshot>[0], fetcher);
        await db.rpc('atax_mcp_upsert_capability_usage_v1', {
          owner_subject_in: principal.id,
          provider_in: acc.provider,
          alias_in: acc.alias,
          capability_in: live.capability || cap,
          snapshot_in: live,
        });
        refreshedCount += 1;
      } catch {
        failedCount += 1;
      }
    }),
  );

  let inferenceSynced = false;
  if (options.refreshInferenceCapacity !== false) {
    try {
      await syncLiveInferenceState(resolvedEnv);
      inferenceSynced = true;
    } catch {
      inferenceSynced = false;
    }
  }

  return {
    totalAccounts: accounts.length,
    refreshedCount,
    skippedFreshCount,
    failedCount,
    inferenceSynced,
    refreshedAt: new Date().toISOString(),
  };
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
  const triggerStartedAt = Date.now();

  if (isTargetedHandoffTrigger({ trigger_type: triggerType, payload })) {
    if (!triggerId) {
      return { ok: false, triggerId, error: 'Missing trigger_id for work_socket_handoff' };
    }
    try {
      await db.rpc('atax_work_trigger_start_v1', {
        trigger_id_in: triggerId,
        worker_id_in: workerId,
      });

      const socketType = String(payload.socketType || trigger.work_socket_type || 'task').toLowerCase() as HandoffSocketType;
      const socketId = String(payload.socketId || trigger.work_socket_id || '');
      const rootSocketType = String(payload.rootSocketType || trigger.root_socket_type || socketType).toLowerCase() as HandoffSocketType;
      const rootSocketId = String(payload.rootSocketId || trigger.root_socket_id || socketId);
      const rawModel = (payload.modelSelection && typeof payload.modelSelection === 'object'
        ? payload.modelSelection
        : {}) as Record<string, unknown>;
      const rawPeriodic = (payload.periodicAttendance && typeof payload.periodicAttendance === 'object'
        ? payload.periodicAttendance
        : {}) as Record<string, unknown>;

      const handoffPayload: TargetedHandoffTriggerPayload = {
        handoffId: String(payload.handoffId || trigger.handoff_id || triggerId),
        socketType,
        socketId,
        rootSocketType,
        rootSocketId,
        modelSelection: {
          selectionStrategy: rawModel.selectionStrategy === 'explicit_model' ? 'explicit_model' : 'auto_best_fit',
          providerId: typeof rawModel.providerId === 'string' ? rawModel.providerId : null,
          modelId: typeof rawModel.modelId === 'string' ? rawModel.modelId : null,
          accountAlias: typeof rawModel.accountAlias === 'string' ? rawModel.accountAlias : null,
        },
        periodicAttendance: {
          enabled: rawPeriodic.enabled === undefined ? true : Boolean(rawPeriodic.enabled),
          cascadeChildren: rawPeriodic.cascadeChildren === undefined ? true : Boolean(rawPeriodic.cascadeChildren),
          maxCycles: Number(rawPeriodic.maxCycles ?? 5),
          maxAgents: Number(rawPeriodic.maxAgents ?? 2),
          leaseSeconds: Number(rawPeriodic.leaseSeconds ?? 300),
          priority: (rawPeriodic.priority === 'critical' || rawPeriodic.priority === 'high' || rawPeriodic.priority === 'low' ? rawPeriodic.priority : 'normal'),
        },
        actorId: String(payload.actorId || payload.requestedByPrincipal || 'work-trigger-handoff'),
        reason: typeof payload.reason === 'string' ? payload.reason : undefined,
        cycleDepth: Number(payload.cycleDepth ?? trigger.cycle_depth ?? 0),
        triggerId,
      };

      const dispatchResult = await executeTargetedAgentHandoff(
        { ...env, __controlPlaneDb: db, __fetcher: fetcher },
        handoffPayload,
      );
      const durationMs = Math.max(0, Date.now() - triggerStartedAt);
      await db.rpc('atax_work_trigger_finish_v1', {
        trigger_id_in: triggerId,
        worker_id_in: workerId,
        success_in: dispatchResult.ok,
        error_in: dispatchResult.ok ? null : { message: dispatchResult.error || 'Targeted handoff failed' },
        metadata_in: {
          triggerType,
          handoffId: dispatchResult.handoffId,
          decomposedChildCount: dispatchResult.decomposedChildCount,
          enqueuedFollowUpTriggers: dispatchResult.enqueuedFollowUpTriggers,
          durationMs,
        },
      }).catch(() => undefined);
      await recordWorkerUsage(db, workerId, {
        triggerId,
        usageUnits: 1,
        durationMs,
        metadata: { triggerType, success: dispatchResult.ok },
      }).catch(() => undefined);
      return {
        ok: dispatchResult.ok,
        triggerId,
        providerId: dispatchResult.modelUsed?.providerId,
        accountAlias: dispatchResult.modelUsed?.accountAlias,
        modelId: dispatchResult.modelUsed?.modelId,
        completion: JSON.stringify(dispatchResult),
        error: dispatchResult.error,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Targeted handoff trigger failed';
      const durationMs = Math.max(0, Date.now() - triggerStartedAt);
      await db.rpc('atax_work_trigger_finish_v1', {
        trigger_id_in: triggerId,
        worker_id_in: workerId,
        success_in: false,
        error_in: { message },
        metadata_in: { triggerType, durationMs },
      }).catch(() => undefined);
      return { ok: false, triggerId, error: message };
    }
  }

  if (triggerType === 'quota.refresh') {
    if (!triggerId) {
      return { ok: false, triggerId, error: 'Missing trigger_id for quota.refresh' };
    }
    const principal = ownerPrincipal(resolvedEnv);
    try {
      await db.rpc('atax_work_trigger_start_v1', {
        trigger_id_in: triggerId,
        worker_id_in: workerId,
      });

      const refreshResult = await refreshProviderQuotasForWorker(resolvedEnv, db, principal, {
        staleOnly: payload.staleOnly === true,
        maxAgeSeconds: typeof payload.maxAgeSeconds === 'number' ? payload.maxAgeSeconds : 21600,
        refreshInferenceCapacity: payload.refreshInferenceCapacity !== false,
        fetcher,
      });

      const durationMs = Math.max(0, Date.now() - triggerStartedAt);
      await db.rpc('atax_work_trigger_finish_v1', {
        trigger_id_in: triggerId,
        worker_id_in: workerId,
        success_in: true,
        metadata_in: {
          triggerType,
          durationMs,
          ...refreshResult,
        },
      });
      await recordWorkerUsage(db, workerId, {
        triggerId,
        usageUnits: 1,
        durationMs,
        metadata: { triggerType, success: true },
      }).catch(() => undefined);
      return {
        ok: true,
        triggerId,
        completion: JSON.stringify(refreshResult),
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Quota refresh trigger failed';
      const durationMs = Math.max(0, Date.now() - triggerStartedAt);
      await db.rpc('atax_work_trigger_finish_v1', {
        trigger_id_in: triggerId,
        worker_id_in: workerId,
        success_in: false,
        error_in: { message },
        metadata_in: { triggerType, durationMs },
      }).catch(() => undefined);
      await recordWorkerUsage(db, workerId, {
        triggerId,
        usageUnits: 1,
        durationMs,
        metadata: { triggerType, success: false },
      }).catch(() => undefined);
      return { ok: false, triggerId, error: message };
    }
  }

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

  let agent: UnboundAgent | null = null;
  const startedAt = Date.now();
  try {
    await db.rpc('atax_work_trigger_start_v1', {
      trigger_id_in: triggerId,
      worker_id_in: workerId,
    });

    const catalog = await db.rpc('atax_intelligence_model_catalog_v2', {});
    const model = Array.isArray(catalog)
      ? catalog.find((item: Record<string, unknown>) => item.model_id === modelId && item.provider_id === providerId)
      : null;
    if (!model) {
      throw new Error('Model is not present in the canonical intelligence registry');
    }

    const dims = (model.dimensions && typeof model.dimensions === 'object' ? model.dimensions : {}) as Record<string, number>;
    const dimVals = ['reasoning', 'planning', 'tool_use', 'context', 'execution'].map((k) => Number(dims[k] ?? 0));
    const computedScore = dimVals.reduce((a, b) => a + b, 0) / 5;
    const intelligenceScore = Number(model.intelligence_score ?? payload.intelligenceScore ?? computedScore);

    if (isMaintenance) {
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
      await db.rpc('atax_model_routing_evidence_finalize_v1', {
        trigger_id_in: triggerId,
        success_in: true,
        latency_ms_in: latencyMs,
        metadata_in: { triggerType, providerId: result.providerId, accountAlias: result.alias, modelId: result.model },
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
          triggerType,
          durationMs: latencyMs,
          resultSummary: result.text.slice(0, 4000),
        },
      });
      await recordWorkerUsage(db, workerId, {
        triggerId,
        usageUnits: 1,
        durationMs: latencyMs,
        metadata: { triggerType, success: true },
      }).catch(() => undefined);
      return { ok: true, triggerId, providerId: result.providerId, accountAlias: result.alias, modelId: result.model, completion: result.text };
    }

    const agentId = crypto.randomUUID();
    agent = new UnboundAgent({
      agentId,
      providerId,
      modelId,
      runtimeModelId,
      accountAlias,
      intelligenceScore,
      intelligenceProfile: {
        dimensions: dims,
        domainTags: Array.isArray(model.domain_tags) ? model.domain_tags : [],
        capabilities: Array.isArray(model.capabilities) ? model.capabilities : [],
      },
      db,
      maxCycles: Number(payload.maxCycles ?? 5),
    });
    await agent.hydrate({ triggerId, socketType, socketId, payload });

    const visitedSockets = new Set<string>();
    let firstResult: { providerId: string; alias: string; model: string; text: string } | null = null;
    let lastClosingMessage = '';

    for (let cycle = 0; cycle < agent.maxCycles; cycle += 1) {
      const resolution = await resolveAgentWork({
        intent: cycle === 0 ? prompt : `Discover next eligible ATAX WorkSocket for ${modelId}`,
        request_id: typeof payload.requestId === 'string' ? payload.requestId : null,
        working_brain_id: typeof payload.workingBrainId === 'string' ? payload.workingBrainId : null,
        agent: {
          agentId,
          providerId,
          modelId,
          runtimeModelId,
          accountAlias,
          intelligenceScore,
          intelligenceProfile: agent.intelligenceProfile,
        },
        adapter: 'internal',
        include_hydration: false,
        include_blocked: false,
        visited_socket_keys: visitedSockets,
        principal,
        db,
        env: resolvedEnv,
      });

      let candidate: ResolvedWorkCandidate | null = null;
      if (cycle === 0 && socketType && socketId) {
        candidate = resolution.candidates.find(
          (c) => c.socket_type === socketType.toLowerCase() && c.socket_id === socketId && c.claim_state.claimable,
        ) ?? null;
      } else {
        candidate = resolution.recommended_candidate;
      }

      if (!candidate) break;
      visitedSockets.add(`${candidate.socket_type}:${candidate.socket_id}`);

      // Stage 5: Mandatory live atomic claim with fencing lease before execution.
      // Intelligence matching and agent attachment never authorize execution.
      const claim = await claimWorkSocketAtomically({
        db,
        env: resolvedEnv,
        level: candidate.socket_type,
        socketId: candidate.socket_id,
        leaseSeconds: 90,
        actorId: agentId,
      });
      if (!claim.claimed || !claim.claimToken) {
        continue;
      }

      const match = {
        socket: candidate as unknown as Record<string, unknown>,
        socketType: candidate.socket_type,
        socketId: candidate.socket_id,
        effectiveRequirement: candidate.effective_requirement,
        fit: candidate.intelligence_fit,
        urgency: candidate.urgency,
        workClassification: candidate.work_classification,
      };
      const tools = candidate.required_capabilities;
      const bound: BoundAgent = await agent.bind(match, tools, {
        triggerId,
        cycle,
        hydratedContext: payload,
        claimToken: claim.claimToken,
        claimExpiresAt: claim.claimExpiresAt,
        claimedBy: claim.claimedBy ?? agentId,
      });

      const continuityService = createAgentWorkContinuityService(createSupabaseContinuityAdapters());
      const continuityLevel = candidate.socket_type === 'vision' || candidate.socket_type === 'goal' ? candidate.socket_type : 'task';
      const agentRunId = `${triggerId}:${candidate.socket_id}:c${cycle}`;
      const configuredMaxTokens = Number(payload.maxContextTokens ?? payload.max_context_tokens ?? 32768);
      const budgetTracker = createRunBudgetTracker({
        maxTokens: Number.isSafeInteger(configuredMaxTokens) && configuredMaxTokens > 0 ? configuredMaxTokens : 32768,
        warningRatio: 0.2,
      });
      const priorJournal = await continuityService
        .getJournal({ socket_type: continuityLevel, socket_id: candidate.socket_id, limit: 10 }, { principal, db })
        .catch(() => null);
      const workPrompt = buildPromptForResolvedCandidate(
        candidate,
        cycle === 0 ? prompt : undefined,
        priorJournal?.bounded_summary ?? null,
      );
      const reservationId = `${agentRunId}:exec`;
      budgetTracker.reserve(Math.min(4096, budgetTracker.snapshot().remaining_tokens), reservationId);

      try {
        const res = await bound.performWork(async () => {
          if (bound.socketType === 'task' && hasStoredTaskWorkflow(bound.socketId)) {
            const wfRun = await executeStoredTaskWorkflow(env as Record<string, string | undefined>, {
              taskId: bound.socketId,
              actorLabel: `agent:${agentId.slice(0, 8)}`,
            });
            if (wfRun.status === 'passed') {
              return {
                providerId,
                alias: accountAlias,
                model: runtimeModelId,
                text: JSON.stringify({
                  mode: 'code_mode_task_workflow',
                  runId: wfRun.runId,
                  status: wfRun.status,
                  finalOutput: wfRun.finalOutput,
                  taskEval: wfRun.taskEvalResult,
                  wireTraceCount: wfRun.wireTraceCount,
                }),
              };
            }
            const debugPrompt = `Task ${bound.socketId} Code-Mode node workflow failed at step ${wfRun.failedStepId || 'eval'} (node: ${wfRun.failedNodeId || wfRun.taskEvalResult?.evalNodeId || 'unknown'}): ${wfRun.error || 'Evaluator rejected output'}. Propose the targeted fix to the failing node or step without re-reading raw upstream tool outputs.`;
            return executeWeightedInference({
              prompt: debugPrompt,
              system,
              providerId,
              alias: accountAlias,
              model: runtimeModelId,
              capacityModelId: modelId,
              maxTokens: 4096,
              includePaid: payload.allowPaid === true,
            }, principal, resolvedEnv, fetcher, db, triggerId, workerId);
          }
          return executeWeightedInference({
            prompt: workPrompt,
            system,
            providerId,
            alias: accountAlias,
            model: runtimeModelId,
            capacityModelId: modelId,
            maxTokens: 4096,
            includePaid: payload.allowPaid === true,
          }, principal, resolvedEnv, fetcher, db, triggerId, workerId);
        });

        if (!firstResult) firstResult = res;
        lastClosingMessage = res.text.slice(0, 2000);
        const rawUsage = (res as unknown as { usage?: { input_tokens?: number; output_tokens?: number; total_tokens?: number } })?.usage ?? null;
        const estimatedTokens = Math.max(1, Math.ceil((workPrompt.length + res.text.length) / 4));
        const reconciled = budgetTracker.reconcile(reservationId, {
          actualUsage: rawUsage,
          estimatedTokens: rawUsage ? null : estimatedTokens,
          usageEventId: `${agentRunId}:complete`,
        });
        await continuityService.checkpointBeforeRelease({
          socketType: continuityLevel,
          socketId: candidate.socket_id,
          agentId,
          agentRunId,
          reason: reconciled.must_stop ? 'budget_exhausted' : reconciled.should_checkpoint ? 'budget_warning' : 'agent_released',
          status: reconciled.must_stop ? 'ready_for_handoff' : 'completed',
          summary: lastClosingMessage.slice(0, 1000) || 'WorkSocket execution completed.',
          completed: [`Executed ${continuityLevel}:${candidate.socket_id} (cycle ${cycle})`],
          remaining: reconciled.must_stop ? ['Continue remaining work under fresh agent run'] : [],
          nextAction: reconciled.must_stop ? 'Rehydrate journal, acquire canonical claim, and continue remaining work.' : 'Await independent verification.',
          usage: {
            total_tokens: reconciled.delta_tokens,
            accounting_mode: reconciled.budget.accounting_mode,
          },
          budget: {
            max_tokens: reconciled.budget.max_tokens,
            consumed_tokens: reconciled.budget.consumed_tokens,
            reserved_tokens: reconciled.budget.reserved_tokens,
            warning_ratio: reconciled.budget.warning_ratio,
            accounting_mode: reconciled.budget.accounting_mode,
            usage_event_id: `${agentRunId}:complete`,
          },
          idempotencyKey: `${agentRunId}:complete`,
        }, { principal, db }).catch(() => undefined);
        await commitWorkSocketOutcome({
          db,
          env: resolvedEnv,
          nodeId: String(claim.socket?.id || candidate.socket_id),
          claimToken: claim.claimToken,
          actorId: agentId,
          socketType: candidate.socket_type,
          status: 'completed',
          result: {
            summary: lastClosingMessage,
            providerId: res.providerId,
            accountAlias: res.alias,
            modelId: res.model,
            workType: candidate.work_classification.work_type,
            triggerId,
          },
          evidence: [{
            kind: 'internal_inference_execution',
            triggerId,
            agentId,
            modelId: res.model,
            summary: lastClosingMessage.slice(0, 500),
          }],
        }).catch(() => undefined);
        agent = await bound.unbind(lastClosingMessage, true, {
          triggerId,
          cycle,
          modelId: res.model,
          accountAlias: res.alias,
          claimToken: claim.claimToken,
        });
      } catch (workErr) {
        const errMsg = workErr instanceof Error ? workErr.message : 'BoundAgent work failed';
        lastClosingMessage = `Failed: ${errMsg}`;
        budgetTracker.releaseReservation(reservationId);
        const failBudget = budgetTracker.snapshot();
        await continuityService.checkpointBeforeRelease({
          socketType: continuityLevel,
          socketId: candidate.socket_id,
          agentId,
          agentRunId,
          reason: 'agent_released',
          status: 'failed',
          summary: `Execution failed before completion: ${errMsg.slice(0, 500)}`,
          remaining: [`Retry or remediate ${continuityLevel}:${candidate.socket_id}`],
          blockers: [errMsg.slice(0, 500)],
          nextAction: 'Inspect failure blocker in journal, acquire canonical claim, and retry safely.',
          budget: {
            max_tokens: failBudget.max_tokens,
            consumed_tokens: failBudget.consumed_tokens,
            reserved_tokens: 0,
            warning_ratio: failBudget.warning_ratio,
            accounting_mode: failBudget.accounting_mode,
          },
          idempotencyKey: `${agentRunId}:failed`,
        }, { principal, db }).catch(() => undefined);
        await commitWorkSocketOutcome({
          db,
          env: resolvedEnv,
          nodeId: String(claim.socket?.id || candidate.socket_id),
          claimToken: claim.claimToken,
          actorId: agentId,
          socketType: candidate.socket_type,
          status: 'failed',
          result: { error: errMsg, triggerId },
          evidence: [{ kind: 'internal_inference_failure', triggerId, agentId, error: errMsg }],
        }).catch(() => undefined);
        agent = await bound.unbind(lastClosingMessage, false, { triggerId, cycle, error: errMsg, claimToken: claim.claimToken });
        if (isLlmDeathError(workErr)) {
          await agent.terminate(false, { triggerId, reason: 'llm_died', error: errMsg });
          throw workErr;
        }
      }
    }

    await agent.terminate(Boolean(firstResult), {
      triggerId,
      lastClosingMessage,
      reason: firstResult ? 'graph_exhausted_or_max_cycles' : 'no_compatible_work_socket',
    });

    const latencyMs = Date.now() - startedAt;
    await db.rpc('atax_model_routing_evidence_finalize_v1', {
      trigger_id_in: triggerId,
      success_in: Boolean(firstResult),
      latency_ms_in: latencyMs,
      metadata_in: {
        agentId,
        triggerType,
        providerId: firstResult?.providerId ?? providerId,
        accountAlias: firstResult?.alias ?? accountAlias,
        modelId: firstResult?.model ?? runtimeModelId,
        cyclesCompleted: agent.cyclesCompleted,
      },
    });
    await db.rpc('atax_work_trigger_finish_v1', {
      trigger_id_in: triggerId,
      worker_id_in: workerId,
      success_in: true,
      metadata_in: {
        providerId: firstResult?.providerId ?? providerId,
        accountAlias: firstResult?.alias ?? accountAlias,
        modelId: firstResult?.model ?? runtimeModelId,
        catalogModelId: modelId,
        agentId,
        cyclesCompleted: agent.cyclesCompleted,
        durationMs: latencyMs,
        triggerType,
        resultSummary: (firstResult?.text ?? lastClosingMessage).slice(0, 4000),
      },
    });
    await recordWorkerUsage(db, workerId, {
      triggerId,
      usageUnits: Math.max(1, agent.cyclesCompleted),
      durationMs: latencyMs,
      metadata: { triggerType, success: true, cyclesCompleted: agent.cyclesCompleted },
    }).catch(() => undefined);
    return {
      ok: true,
      triggerId,
      providerId: firstResult?.providerId ?? providerId,
      accountAlias: firstResult?.alias ?? accountAlias,
      modelId: firstResult?.model ?? runtimeModelId,
      completion: firstResult?.text ?? lastClosingMessage,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Inference execution failed';
    const failureDurationMs = Math.max(0, Date.now() - startedAt);
    if (agent && agent.state !== 'terminated') {
      await agent.terminate(false, { triggerId, error: message }).catch(() => undefined);
    }
    await db.rpc('atax_model_routing_evidence_finalize_v1', {
      trigger_id_in: triggerId,
      success_in: false,
      latency_ms_in: failureDurationMs,
      metadata_in: { agentId: agent?.agentId ?? null, triggerType, error: message },
    }).catch(() => undefined);
    await db.rpc('atax_work_trigger_finish_v1', {
      trigger_id_in: triggerId,
      worker_id_in: workerId,
      success_in: false,
      error_in: { message },
      metadata_in: { agentId: agent?.agentId ?? null, triggerType, durationMs: failureDurationMs },
    }).catch(() => undefined);
    await recordWorkerUsage(db, workerId, {
      triggerId,
      usageUnits: Math.max(1, agent?.cyclesCompleted ?? 0),
      durationMs: failureDurationMs,
      metadata: { triggerType, success: false },
    }).catch(() => undefined);
    return { ok: false, triggerId, providerId, accountAlias, modelId, error: message };
  }
}

/**
 * Periodically spawn UnboundAgents for available live models & configured accounts,
 * let them roam the Visions graph, bind to closest WorkSockets, execute, unbind, and repeat
 * until no compatible sockets remain or the wrapped LLM dies.
 */
export async function spawnAndRoamAgents(
  env: Record<string, unknown>,
  options: { maxAgents?: number; maxCyclesPerAgent?: number; fetcher?: typeof fetch } = {},
) {
  const maxAgents = Math.min(Math.max(Number(options.maxAgents ?? 3), 1), 10);
  const maxCycles = Math.min(Math.max(Number(options.maxCyclesPerAgent ?? 5), 1), 10);
  const fetcher = options.fetcher ?? fetch;
  const resolvedEnv = await loadMcpRuntimeConfig(env as Record<string, string | undefined>);
  const db = await openControlPlaneLedger(env as Record<string, string | undefined>);
  const principal = ownerPrincipal(resolvedEnv);
  if (!isOwnerPrincipal(resolvedEnv, principal)) {
    return { spawned: 0, cyclesCompleted: 0, reason: 'unauthorized' };
  }

  const [catalogRaw, socketsRaw] = await Promise.all([
    db.rpc('atax_intelligence_model_catalog_v2', {}),
    db.rpc('atax_work_socket_discover_v1', {
      socket_type_in: null,
      minimum_intelligence_in: 0,
      deadline_before_in: null,
      limit_in: 100,
    }),
  ]);
  const rawCatalog: Array<Record<string, unknown>> = Array.isArray(catalogRaw) ? catalogRaw : [];
  const allSockets: Array<Record<string, unknown>> = Array.isArray(socketsRaw) ? socketsRaw : [];
  const { notWorkingKeys } = await loadNotWorkingInferenceAccounts(resolvedEnv);
  const catalog = filterVerifiedReadyModels(rawCatalog, {
    notWorkingAccountKeys: notWorkingKeys,
  }) as Array<Record<string, unknown>>;
  if (!catalog.length || !allSockets.length) {
    return { spawned: 0, cyclesCompleted: 0, reason: !catalog.length ? 'no_verified_ready_models' : 'no_ready_sockets' };
  }

  const visitedSockets = new Set<string>();
  let spawned = 0;
  let totalCycles = 0;

  for (const providerId of INFERENCE_PROVIDER_IDS) {
    if (spawned >= maxAgents) break;
    const accounts = configuredInferenceAccounts(resolvedEnv, providerId);
    const enabledAccount = [...accounts.values()].find(
      (a) => a.enabled !== false && !notWorkingKeys.has(`${providerId}:${String(a.alias || '').toLowerCase()}`)
    );
    if (!enabledAccount) continue;

    const providerModels = catalog.filter((m) => String(m.provider_id || '').toLowerCase() === providerId);
    for (const model of providerModels) {
      if (spawned >= maxAgents) break;
      const dims = (model.dimensions && typeof model.dimensions === 'object' ? model.dimensions : {}) as Record<string, number>;
      const dimVals = ['reasoning', 'planning', 'tool_use', 'context', 'execution'].map((k) => Number(dims[k] ?? 0));
      const score = Number(model.intelligence_score ?? dimVals.reduce((a, b) => a + b, 0) / 5);

      let agent = new UnboundAgent({
        agentId: crypto.randomUUID(),
        providerId,
        modelId: String(model.model_id),
        runtimeModelId: String(model.runtime_model_id || model.model_id),
        accountAlias: enabledAccount.alias,
        intelligenceScore: score,
        intelligenceProfile: {
          dimensions: dims,
          domainTags: Array.isArray(model.domain_tags) ? model.domain_tags : [],
          capabilities: Array.isArray(model.capabilities) ? model.capabilities : [],
        },
        db,
        maxCycles,
      });

      const initialResolution = await resolveAgentWork({
        intent: `Discover eligible ATAX WorkSocket for ${String(model.model_id)}`,
        agent: {
          agentId: agent.agentId,
          providerId,
          modelId: agent.modelId,
          runtimeModelId: agent.runtimeModelId,
          accountAlias: enabledAccount.alias,
          intelligenceScore: score,
          intelligenceProfile: agent.intelligenceProfile,
        },
        adapter: 'internal',
        include_hydration: false,
        include_blocked: false,
        raw_sockets: allSockets,
        visited_socket_keys: visitedSockets,
        principal,
        db,
        env: resolvedEnv,
      });
      let candidate: ResolvedWorkCandidate | null = initialResolution.recommended_candidate;
      if (!candidate) continue;

      await agent.hydrate({ spawnMode: 'periodic-roam' });
      spawned += 1;

      while (candidate && agent.cyclesCompleted < maxCycles) {
        visitedSockets.add(`${candidate.socket_type}:${candidate.socket_id}`);
        const claim = await claimWorkSocketAtomically({
          db,
          env: resolvedEnv,
          level: candidate.socket_type,
          socketId: candidate.socket_id,
          leaseSeconds: 90,
          actorId: agent.agentId,
        });
        if (!claim.claimed || !claim.claimToken) {
          const nextRes = await resolveAgentWork({
            intent: `Discover next eligible ATAX WorkSocket for ${agent.modelId}`,
            agent: {
              agentId: agent.agentId,
              providerId,
              modelId: agent.modelId,
              runtimeModelId: agent.runtimeModelId,
              accountAlias: enabledAccount.alias,
              intelligenceScore: score,
              intelligenceProfile: agent.intelligenceProfile,
            },
            adapter: 'internal',
            include_hydration: false,
            include_blocked: false,
            raw_sockets: allSockets,
            visited_socket_keys: visitedSockets,
            principal,
            db,
            env: resolvedEnv,
          });
          candidate = nextRes.recommended_candidate;
          continue;
        }

        const tools = candidate.required_capabilities;
        const bound = await agent.bind({
          socket: candidate as unknown as Record<string, unknown>,
          socketType: candidate.socket_type,
          socketId: candidate.socket_id,
          effectiveRequirement: candidate.effective_requirement,
          fit: candidate.intelligence_fit,
          urgency: candidate.urgency,
          workClassification: candidate.work_classification,
        }, tools, {
          spawnMode: 'periodic-roam',
          claimToken: claim.claimToken,
          claimExpiresAt: claim.claimExpiresAt,
          claimedBy: claim.claimedBy ?? agent.agentId,
        });
        const workPrompt = buildPromptForResolvedCandidate(candidate);

        try {
          const res = await bound.performWork(async () => {
            if (bound.socketType === 'task' && hasStoredTaskWorkflow(bound.socketId)) {
              const wfRun = await executeStoredTaskWorkflow(env as Record<string, string | undefined>, {
                taskId: bound.socketId,
                actorLabel: `agent:${agent.agentId.slice(0, 8)}`,
              });
              if (wfRun.status === 'passed') {
                return {
                  providerId,
                  alias: enabledAccount.alias,
                  model: agent.runtimeModelId,
                  text: JSON.stringify({
                    mode: 'code_mode_task_workflow',
                    runId: wfRun.runId,
                    status: wfRun.status,
                    finalOutput: wfRun.finalOutput,
                    taskEval: wfRun.taskEvalResult,
                    wireTraceCount: wfRun.wireTraceCount,
                  }),
                };
              }
              const debugPrompt = `Task ${bound.socketId} Code-Mode node workflow failed at step ${wfRun.failedStepId || 'eval'} (node: ${wfRun.failedNodeId || wfRun.taskEvalResult?.evalNodeId || 'unknown'}): ${wfRun.error || 'Evaluator rejected output'}. Propose the targeted fix to the failing node or step.`;
              return executeWeightedInference({
                prompt: debugPrompt,
                providerId,
                alias: enabledAccount.alias,
                model: agent.runtimeModelId,
                capacityModelId: agent.modelId,
                maxTokens: 4096,
              }, principal, resolvedEnv, fetcher, db);
            }
            return executeWeightedInference({
              prompt: workPrompt,
              providerId,
              alias: enabledAccount.alias,
              model: agent.runtimeModelId,
              capacityModelId: agent.modelId,
              maxTokens: 4096,
            }, principal, resolvedEnv, fetcher, db);
          });
          await commitWorkSocketOutcome({
            db,
            env: resolvedEnv,
            nodeId: String(claim.socket?.id || candidate.socket_id),
            claimToken: claim.claimToken,
            actorId: agent.agentId,
            socketType: candidate.socket_type,
            status: 'completed',
            result: { summary: res.text.slice(0, 2000), modelId: res.model, accountAlias: res.alias },
            evidence: [{ kind: 'periodic_roam_execution', agentId: agent.agentId, modelId: res.model }],
          }).catch(() => undefined);
          agent = await bound.unbind(res.text.slice(0, 2000), true, { modelId: res.model, accountAlias: res.alias, claimToken: claim.claimToken });
          totalCycles += 1;
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Work execution failed';
          await commitWorkSocketOutcome({
            db,
            env: resolvedEnv,
            nodeId: String(claim.socket?.id || candidate.socket_id),
            claimToken: claim.claimToken,
            actorId: agent.agentId,
            socketType: candidate.socket_type,
            status: 'failed',
            result: { error: msg },
            evidence: [{ kind: 'periodic_roam_failure', agentId: agent.agentId, error: msg }],
          }).catch(() => undefined);
          agent = await bound.unbind(`Failed: ${msg}`, false, { error: msg, claimToken: claim.claimToken });
          totalCycles += 1;
          if (isLlmDeathError(err)) {
            await agent.terminate(false, { reason: 'llm_died', error: msg });
            break;
          }
        }
        const nextRes = await resolveAgentWork({
          intent: `Discover next eligible ATAX WorkSocket for ${agent.modelId}`,
          agent: {
            agentId: agent.agentId,
            providerId,
            modelId: agent.modelId,
            runtimeModelId: agent.runtimeModelId,
            accountAlias: enabledAccount.alias,
            intelligenceScore: score,
            intelligenceProfile: agent.intelligenceProfile,
          },
          adapter: 'internal',
          include_hydration: false,
          include_blocked: false,
          raw_sockets: allSockets,
          visited_socket_keys: visitedSockets,
          principal,
          db,
          env: resolvedEnv,
        });
        candidate = nextRes.recommended_candidate;
      }

      if (agent.state !== 'terminated') {
        await agent.terminate(true, { reason: 'roam_complete' });
      }
    }
  }

  return { spawned, cyclesCompleted: totalCycles };
}
