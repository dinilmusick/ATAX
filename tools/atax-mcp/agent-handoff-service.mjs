/**
 * @fileoverview Service-layer implementation for MCP Agent WorkSocket Handoff.
 *
 * Cross-references configured inference accounts, live `atax_inference_capacity`
 * snapshots, `atax_intelligence_model_catalog_v2`, and socket intelligence
 * requirements to discover runnable models, hand off WorkSockets to ATAX
 * background agents (`ctx.waitUntil` + durable triggers), inspect subtree
 * status, and trigger bounded periodic subtree attendance.
 */

import {
  HANDOFF_CONTRACT_VERSION,
  buildHandoffReceiptEnvelope,
  clampInt,
  normalizeAvailableModelsFilter,
  normalizeHandoffRequest,
} from '../../shared/agent-socket-handoff-contract.mjs';
import { openLedger } from './data-api-ledger.mjs';
import {
  AI_PROVIDER_ENDPOINTS,
  INFERENCE_PROVIDER_IDS,
  configuredInferenceAccounts,
} from './inference-tools.mjs';
import {
  filterVerifiedReadyModels,
  loadNotWorkingInferenceAccounts,
} from './model-readiness.mjs';
import {
  normalizeIntelligenceRequirement,
  rankIntelligenceCandidates,
  resolveEffectiveSocketRequirement,
} from './intelligence-routing.mjs';

export class HandoffFoundationNotImplementedError extends Error {
  /**
   * @param {string} operation
   * @param {string} todoHint
   */
  constructor(operation, todoHint) {
    super(`WorkSocket handoff foundation operation "${operation}" is not yet implemented: ${todoHint}`);
    this.name = 'HandoffFoundationNotImplementedError';
    this.code = 'HANDOFF_FOUNDATION_NOT_IMPLEMENTED';
    this.statusCode = 501;
    this.operation = operation;
    this.todoHint = todoHint;
  }
}

export class HandoffValidationError extends Error {
  /**
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  constructor(message, details = {}) {
    super(message);
    this.name = 'HandoffValidationError';
    this.code = 'HANDOFF_VALIDATION_ERROR';
    this.statusCode = 400;
    this.details = details;
  }
}

const PRIORITY_SCORE_MAP = Object.freeze({
  critical: 100,
  high: 80,
  normal: 50,
  low: 20,
});

function resolveDb(context = {}) {
  if (context.db && typeof context.db.rpc === 'function') return context.db;
  const env = context.env && typeof context.env === 'object' ? context.env : {};
  if (env.__ledgerDb && typeof env.__ledgerDb.rpc === 'function') return env.__ledgerDb;
  if (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) {
    return openLedger(env, context.fetcher);
  }
  return null;
}

function normalizeTagList(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((item) => String(item).trim().toLowerCase()).filter(Boolean))];
}

function computeSafeRemainingQuota(capacityRow, account) {
  if (capacityRow && typeof capacityRow === 'object') {
    if (capacityRow.enabled === false) return 0;
    if (Number.isFinite(Number(capacityRow.observed_remaining_calls)) && capacityRow.observed_remaining_calls !== null) {
      return Math.max(0, Math.trunc(Number(capacityRow.observed_remaining_calls)));
    }
    const quotaTotal = Number(capacityRow.quota_total ?? 0);
    if (Number.isFinite(quotaTotal) && quotaTotal > 0) {
      const safetyFraction = Number.isFinite(Number(capacityRow.safety_fraction))
        ? Math.min(1, Math.max(0.05, Number(capacityRow.safety_fraction)))
        : 0.7;
      const reserved = Math.max(0, Number(capacityRow.reserved_calls ?? 0));
      const completed = Math.max(0, Number(capacityRow.completed_calls ?? 0));
      return Math.max(0, Math.floor(quotaTotal * safetyFraction) - reserved - completed);
    }
    return 100;
  }

  if (account && typeof account === 'object') {
    if (account.enabled === false) return 0;
    if (account.remainingFraction !== null && account.remainingFraction !== undefined) {
      const frac = Number(account.remainingFraction);
      if (Number.isFinite(frac)) {
        if (frac <= 0) return 0;
        const base = Number.isFinite(Number(account.quotaTotal)) && Number(account.quotaTotal) > 0
          ? Number(account.quotaTotal)
          : 100;
        return Math.max(1, Math.floor(base * frac));
      }
    }
    if (account.quotaTotal !== undefined && Number(account.quotaTotal) <= 0) return 0;
    return Number.isFinite(Number(account.quotaTotal)) && Number(account.quotaTotal) > 0
      ? Math.max(1, Math.floor(Number(account.quotaTotal) * (account.safetyFraction ?? 0.7)))
      : 100;
  }

  return 0;
}

async function loadModelCatalog(db, env) {
  if (Array.isArray(env?.__modelCatalog)) return env.__modelCatalog;
  if (!db || typeof db.rpc !== 'function') return [];
  try {
    const raw = await db.rpc('atax_intelligence_model_catalog_v2', {});
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

async function loadInferenceCapacity(db, env) {
  if (Array.isArray(env?.__inferenceCapacity)) return env.__inferenceCapacity;
  if (!db || typeof db.request !== 'function') return [];
  try {
    const raw = await db.request(
      'atax_inference_capacity?select=provider_id,account_alias,model_id,quota_total,reserved_calls,completed_calls,failed_calls,observed_remaining_calls,safety_fraction,enabled,reset_at,confidence&limit=500',
    );
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

async function loadGraphNodes(db, env, rootId = null) {
  const orch = env?.__orchestrator;
  if (orch && typeof orch.queryGraph === 'function') {
    try {
      const g = await orch.queryGraph({ rootId, includeSockets: true });
      return Array.isArray(g?.nodes) ? g.nodes : [];
    } catch {
      return [];
    }
  }
  if (!db || typeof db.rpc !== 'function') return [];
  try {
    const g = await db.rpc('atax_work_node_query_graph_v1', {
      root_id_in: rootId,
      level_in: null,
      include_sockets_in: true,
    });
    return Array.isArray(g?.nodes) ? g.nodes : [];
  } catch {
    return [];
  }
}

async function loadDiscoveredSockets(db, socketType = null) {
  if (!db || typeof db.rpc !== 'function') return [];
  try {
    const raw = await db.rpc('atax_work_socket_discover_v1', {
      socket_type_in: socketType,
      minimum_intelligence_in: 0,
      deadline_before_in: null,
      limit_in: 100,
    });
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

function deriveRootFromNodes(targetType, targetId, parentId, nodes = []) {
  const byId = new Map();
  for (const node of nodes) {
    if (node && typeof node === 'object' && node.id) {
      byId.set(String(node.id), node);
    }
  }
  let curId = parentId ? String(parentId) : null;
  let rootType = targetType;
  let rootId = targetId;
  const visited = new Set([String(targetId)]);
  let depth = 0;
  while (curId && !visited.has(curId) && depth < 12) {
    visited.add(curId);
    const parent = byId.get(curId);
    if (!parent) {
      rootId = curId;
      break;
    }
    rootId = String(parent.id);
    rootType = String(parent.level || parent.socketType || parent.socket_type || rootType).toLowerCase();
    curId = parent.parentId || parent.parent_id ? String(parent.parentId || parent.parent_id) : null;
    depth += 1;
  }
  return { rootSocketType: rootType, rootSocketId: rootId };
}

/**
 * List runnable `(providerId, modelId, accountAlias)` candidates filtered by
 * configured accounts, live quota, confidence/capabilities, and optional socket
 * intelligence requirements.
 *
 * @param {Record<string, unknown>} [args]
 * @param {{ env?: Record<string, unknown>, db?: any, principal?: any, fetcher?: Function, executionCtx?: { waitUntil?: Function } | null }} [context]
 */
export async function listAvailableModelsForSocket(args = {}, context = {}) {
  const filter = normalizeAvailableModelsFilter(args);
  const env = context.env && typeof context.env === 'object' ? context.env : {};
  const db = resolveDb(context);

  const [rawCatalog, capacityRows, readinessAccounts] = await Promise.all([
    loadModelCatalog(db, env),
    loadInferenceCapacity(db, env),
    loadNotWorkingInferenceAccounts(env, context.fetcher || fetch),
  ]);
  const notWorkingKeys = readinessAccounts.notWorkingKeys;

  const capacityMap = new Map();
  for (const row of capacityRows) {
    if (!row || typeof row !== 'object') continue;
    const key = `${String(row.provider_id || '').toLowerCase()}::${String(row.account_alias || '').toUpperCase()}::${String(row.model_id || '')}`;
    capacityMap.set(key, row);
  }

  const configuredByProvider = new Map();
  const configuredProviders = [];
  for (const providerId of INFERENCE_PROVIDER_IDS) {
    let accountsMap;
    try {
      accountsMap = configuredInferenceAccounts(env, providerId);
    } catch {
      accountsMap = new Map();
    }
    const activeAccounts = [...accountsMap.values()].filter(
      (acc) => acc.enabled !== false && !notWorkingKeys.has(`${providerId}:${String(acc.alias || '').toLowerCase()}`)
    );
    if (activeAccounts.length > 0) {
      configuredByProvider.set(providerId, activeAccounts);
      configuredProviders.push(providerId);
    }
  }

  const catalog = filterVerifiedReadyModels(rawCatalog, {
    notWorkingAccountKeys: notWorkingKeys,
    workingProviders: new Set(configuredProviders),
  });

  let socketRequirement = null;
  if (filter.socketType || filter.socketId) {
    const sockets = await loadDiscoveredSockets(db, null);
    const socketsByKey = new Map();
    for (const s of sockets) {
      const sType = String(s.socket_type || s.socketType || '').toLowerCase();
      const sId = String(s.socket_id || s.socketId || '');
      if (sType && sId) socketsByKey.set(`${sType}:${sId}`, s);
    }
    const matchedSocket = filter.socketId
      ? (filter.socketType
          ? socketsByKey.get(`${filter.socketType}:${filter.socketId}`)
          : sockets.find((s) => String(s.socket_id || s.socketId || '') === filter.socketId))
      : null;

    if (matchedSocket) {
      socketRequirement = resolveEffectiveSocketRequirement(matchedSocket, socketsByKey);
    } else if (filter.requiredDomains.length || filter.requiredCapabilities.length) {
      socketRequirement = normalizeIntelligenceRequirement({
        domainTags: filter.requiredDomains,
        requiredCapabilities: filter.requiredCapabilities,
      });
    }
  }

  const effectiveRequirement = socketRequirement
    ? normalizeIntelligenceRequirement({
        ...socketRequirement,
        domainTags: [...new Set([...(socketRequirement.domainTags || []), ...filter.requiredDomains])],
        requiredCapabilities: [
          ...new Set([...(socketRequirement.requiredCapabilities || []), ...filter.requiredCapabilities]),
        ],
      })
    : normalizeIntelligenceRequirement({
        domainTags: filter.requiredDomains,
        requiredCapabilities: filter.requiredCapabilities,
      });

  const rawCandidates = [];

  for (const model of catalog) {
    if (!model || typeof model !== 'object') continue;
    if (model.enabled === false) continue;

    const providerId = String(model.provider_id || model.providerId || '').trim().toLowerCase();
    const modelId = String(model.model_id || model.modelId || '').trim();
    const runtimeModelId = String(model.runtime_model_id || model.runtimeModelId || modelId).trim();
    if (!providerId || !modelId) continue;
    if (filter.providerId && providerId !== filter.providerId) continue;

    const confidence = Number(model.confidence ?? 0);
    if (Number.isFinite(confidence) && confidence < filter.minConfidence) continue;

    const domainTags = normalizeTagList(model.domain_tags ?? model.domainTags ?? []);
    const capabilities = normalizeTagList(model.capabilities ?? model.requiredCapabilities ?? []);

    if (filter.requiredDomains.some((d) => !domainTags.includes(d))) continue;
    if (filter.requiredCapabilities.some((c) => !capabilities.includes(c))) continue;

    const accounts = configuredByProvider.get(providerId) || [];
    if (accounts.length === 0) {
      if (!filter.includeUnconfigured) continue;
      rawCandidates.push({
        providerId,
        modelId,
        runtimeModelId,
        accountAlias: null,
        configured: false,
        quotaRemaining: 0,
        healthy: false,
        confidence,
        isFreeTier: Boolean(AI_PROVIDER_ENDPOINTS[providerId]?.isFreeTier),
        profile: {
          id: `${providerId}:${modelId}:unconfigured`,
          providerId,
          modelId,
          dimensions: model.dimensions && typeof model.dimensions === 'object' ? model.dimensions : {},
          domainTags,
          capabilities,
        },
        intelligenceScore: Number(model.intelligence_score ?? 0),
        resetAt: null,
      });
      continue;
    }

    for (const account of accounts) {
      if (Array.isArray(account.modelIds) && account.modelIds.length > 0 && !account.modelIds.includes(modelId)) {
        continue;
      }
      const capKey = `${providerId}::${account.alias}::${modelId}`;
      const capRow = capacityMap.get(capKey) || null;
      const quotaRemaining = computeSafeRemainingQuota(capRow, account);
      if (quotaRemaining <= 0 && !filter.includeZeroQuota) continue;

      rawCandidates.push({
        providerId,
        modelId,
        runtimeModelId,
        accountAlias: account.alias,
        configured: true,
        quotaRemaining,
        healthy: quotaRemaining > 0 && capRow?.enabled !== false,
        confidence: capRow?.confidence !== undefined ? Number(capRow.confidence) : confidence,
        isFreeTier: Boolean(AI_PROVIDER_ENDPOINTS[providerId]?.isFreeTier),
        profile: {
          id: `${providerId}:${modelId}:${account.alias}`,
          providerId,
          modelId,
          alias: account.alias,
          dimensions: model.dimensions && typeof model.dimensions === 'object' ? model.dimensions : {},
          domainTags,
          capabilities,
        },
        intelligenceScore: Number(model.intelligence_score ?? 0),
        resetAt: capRow?.reset_at ?? null,
      });
    }
  }

  const ranked = rankIntelligenceCandidates(effectiveRequirement, rawCandidates)
    .filter((entry) => (entry.suitability?.fit ?? 0) >= filter.minFitScore)
    .sort((a, b) => {
      if (b.routingScore !== a.routingScore) return b.routingScore - a.routingScore;
      if (b.intelligenceScore !== a.intelligenceScore) return b.intelligenceScore - a.intelligenceScore;
      return String(a.modelId).localeCompare(String(b.modelId));
    });

  const compactCandidates = ranked.slice(0, filter.limit).map((item) => ({
    providerId: item.providerId,
    modelId: item.modelId,
    runtimeModelId: item.runtimeModelId,
    accountAlias: item.accountAlias,
    configured: item.configured,
    runnable: Boolean(item.configured && item.available && item.quotaRemaining > 0),
    quotaRemaining: item.quotaRemaining,
    confidence: item.confidence,
    intelligenceScore: item.intelligenceScore,
    fitScore: Number((item.suitability?.fit ?? 0).toFixed(4)),
    eligible: Boolean(item.suitability?.eligible),
    routingScore: Number((item.routingScore ?? 0).toFixed(4)),
    isFreeTier: item.isFreeTier,
    domainTags: item.profile.domainTags,
    capabilities: item.profile.capabilities,
    resetAt: item.resetAt,
  }));

  return {
    contractVersion: HANDOFF_CONTRACT_VERSION,
    filter,
    candidates: compactCandidates,
    summary: {
      totalCatalogModels: catalog.length,
      runnableCandidates: ranked.filter((c) => c.configured && c.available && c.quotaRemaining > 0).length,
      returnedCount: compactCandidates.length,
      configuredProviders,
      socketRequirementApplied: Boolean(socketRequirement),
    },
  };
}

/**
 * Resolve an existing WorkSocket or create/upsert an inline WorkSocket before
 * assigning an ATAX background agent.
 *
 * @param {ReturnType<typeof normalizeHandoffRequest>['value']} normalizedHandoff
 * @param {{ env?: Record<string, unknown>, db?: any, principal?: any, fetcher?: Function }} [context]
 */
export async function resolveOrCreateTargetSocket(normalizedHandoff, context = {}) {
  const env = context.env && typeof context.env === 'object' ? context.env : {};
  const db = resolveDb(context);
  const actorId = normalizedHandoff.actorId || 'mcp-client-delegate';

  if (normalizedHandoff.targetSource === 'existing_socket') {
    const { socketType, socketId } = normalizedHandoff.targetSocket;
    const [nodes, sockets] = await Promise.all([
      loadGraphNodes(db, env, null),
      loadDiscoveredSockets(db, socketType),
    ]);

    const matchedNode = nodes.find(
      (n) => String(n.id || n.nodeKey || '') === socketId || String(n.node_key || '') === socketId,
    );
    const matchedSocket = sockets.find(
      (s) =>
        String(s.socket_id || s.socketId || '') === socketId &&
        String(s.socket_type || s.socketType || socketType).toLowerCase() === socketType,
    );

    if (!matchedNode && !matchedSocket) {
      throw new HandoffValidationError(
        `Target WorkSocket ${socketType}:${socketId} was not found`,
        { socketType, socketId },
      );
    }

    const status = String(matchedNode?.status || matchedSocket?.status || 'ready').toLowerCase();
    if (status === 'completed') {
      throw new HandoffValidationError(
        `Target WorkSocket ${socketType}:${socketId} is already completed`,
        { socketType, socketId, status },
      );
    }

    const parentId =
      matchedNode?.parentId ||
      matchedNode?.parent_id ||
      matchedSocket?.parent_socket_id ||
      matchedSocket?.parentSocketId ||
      null;
    const { rootSocketType, rootSocketId } = deriveRootFromNodes(socketType, socketId, parentId, nodes);

    return {
      socketType,
      socketId,
      rootSocketType,
      rootSocketId,
      title: String(matchedNode?.title || matchedSocket?.title || `${socketType}:${socketId}`),
      status,
      created: false,
    };
  }

  const inline = normalizedHandoff.targetSocket;
  const generatedId =
    inline.socketId || `${inline.socketType}-${crypto.randomUUID().slice(0, 8)}`;

  if (!db || typeof db.rpc !== 'function') {
    throw new HandoffValidationError(
      'Ledger connection is required to upsert inlineSocket',
      { socketType: inline.socketType },
    );
  }

  let resolvedNodeId = generatedId;
  const nodeRes = await db.rpc('atax_work_node_upsert_v1', {
    id_in: inline.socketId ?? null,
    node_key_in: generatedId,
    level_in: inline.socketType,
    parent_id_in: inline.parentId ?? null,
    system_key_in: String(inline.metadata?.systemKey || 'atax'),
    title_in: inline.title,
    description_in: inline.description || '',
    status_in: 'ready',
    auto_decompose_in: false,
    metadata_in: inline.metadata || {},
    actor_id_in: actorId,
  });
  if (nodeRes?.node?.id) {
    resolvedNodeId = String(nodeRes.node.id);
  }

  await db.rpc('atax_work_socket_upsert_v1', {
    socket_type_in: inline.socketType,
    socket_id_in: resolvedNodeId,
    parent_socket_type_in: null,
    parent_socket_id_in: inline.parentId ?? null,
    intelligence_requirement_in: inline.intelligenceRequirement || {},
    deadline_at_in: null,
    status_in: 'ready',
    metadata_in: {
      ...(inline.metadata || {}),
      title: inline.title,
      description: inline.description || '',
    },
  });

  const nodes = inline.parentId ? await loadGraphNodes(db, env, null) : [];
  const { rootSocketType, rootSocketId } = deriveRootFromNodes(
    inline.socketType,
    resolvedNodeId,
    inline.parentId,
    nodes,
  );

  return {
    socketType: inline.socketType,
    socketId: resolvedNodeId,
    rootSocketType,
    rootSocketId,
    title: inline.title,
    status: 'ready',
    created: true,
  };
}

/**
 * Resolve and validate the runnable model tuple for a handed-off WorkSocket,
 * either honoring explicit `(providerId, modelId, accountAlias)` or picking the
 * top ranked candidate from `listAvailableModelsForSocket`.
 *
 * @param {{ socketType: string, socketId: string }} targetSocket
 * @param {{ selectionStrategy: string, providerId: string | null, modelId: string | null, accountAlias: string | null }} modelSelection
 * @param {{ env?: Record<string, unknown>, db?: any, principal?: any, fetcher?: Function }} [context]
 */
export async function selectModelForSocketHandoff(targetSocket, modelSelection, context = {}) {
  const db = resolveDb(context);
  const discovery = await listAvailableModelsForSocket(
    {
      socketType: targetSocket.socketType,
      socketId: targetSocket.socketId,
      providerId: modelSelection.selectionStrategy === 'explicit_model' ? modelSelection.providerId : undefined,
      includeUnconfigured: false,
      includeZeroQuota: false,
      limit: 100,
    },
    context,
  );

  let chosen = null;
  if (modelSelection.selectionStrategy === 'explicit_model') {
    chosen =
      discovery.candidates.find(
        (c) =>
          c.providerId === modelSelection.providerId &&
          c.modelId === modelSelection.modelId &&
          (!modelSelection.accountAlias ||
            String(c.accountAlias || '').toUpperCase() === modelSelection.accountAlias.toUpperCase()),
      ) || null;
    if (!chosen || !chosen.runnable) {
      throw new HandoffValidationError(
        `Requested explicit model ${modelSelection.providerId}/${modelSelection.modelId} is not runnable with available quota`,
        { modelSelection, runnableCount: discovery.candidates.length },
      );
    }
  } else {
    chosen = discovery.candidates.find((c) => c.runnable) || null;
    if (!chosen) {
      throw new HandoffValidationError(
        `No runnable model with remaining quota is available for ${targetSocket.socketType}:${targetSocket.socketId}`,
        { targetSocket },
      );
    }
  }

  let attachedAgent = null;
  if (db && typeof db.rpc === 'function') {
    const agentId = crypto.randomUUID();
    try {
      await db.rpc('atax_agent_hydrate_v1', {
        agent_id_in: agentId,
        provider_id_in: chosen.providerId,
        model_id_in: chosen.modelId,
        account_alias_in: chosen.accountAlias,
        intelligence_profile_in: {
          domainTags: chosen.domainTags,
          capabilities: chosen.capabilities,
        },
        hydrated_context_in: {
          targetSocketType: targetSocket.socketType,
          targetSocketId: targetSocket.socketId,
          bindingOnly: true,
        },
        expires_at_in: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
      });
      await db.rpc('atax_agent_attach_socket_v1', {
        agent_id_in: agentId,
        socket_type_in: targetSocket.socketType,
        socket_id_in: targetSocket.socketId,
      });
      attachedAgent = {
        agentId,
        providerId: chosen.providerId,
        modelId: chosen.modelId,
        accountAlias: chosen.accountAlias,
        status: 'attached',
        authorizesExecution: false,
      };
    } catch {
      // Metadata attachment is non-authorizing; atomic claim fencing happens in the runner.
    }
  }

  return {
    selectedModel: {
      providerId: chosen.providerId,
      modelId: chosen.modelId,
      runtimeModelId: chosen.runtimeModelId,
      accountAlias: chosen.accountAlias,
      fitScore: chosen.fitScore,
      quotaRemaining: chosen.quotaRemaining,
      selectionStrategy: modelSelection.selectionStrategy,
    },
    attachedAgent,
  };
}

/**
 * Hand off a WorkSocket to an ATAX internal agent for immediate non-blocking
 * background execution (`ctx.waitUntil`) and periodic child attendance.
 *
 * @param {Record<string, unknown>} [args]
 * @param {{ env?: Record<string, unknown>, db?: any, principal?: any, fetcher?: Function, executionCtx?: { waitUntil?: Function } | null }} [context]
 */
export async function handoffWorkSocketToAgent(args = {}, context = {}) {
  const validated = normalizeHandoffRequest(args);
  if (!validated.ok) {
    throw new HandoffValidationError(validated.error, { rawKeys: Object.keys(args || {}) });
  }

  const request = validated.value;
  const env = context.env && typeof context.env === 'object' ? context.env : {};
  const db = resolveDb(context);
  const principalId = String(context.principal?.id || request.actorId || 'mcp-client-delegate');

  const target = await resolveOrCreateTargetSocket(request, context);
  const { selectedModel, attachedAgent } = await selectModelForSocketHandoff(
    target,
    request.modelSelection,
    context,
  );

  const handoffId = crypto.randomUUID();
  const triggerPayload = {
    handoffId,
    socketType: target.socketType,
    socketId: target.socketId,
    rootSocketType: target.rootSocketType,
    rootSocketId: target.rootSocketId,
    modelSelection: {
      selectionStrategy: request.modelSelection.selectionStrategy,
      providerId: selectedModel.providerId,
      modelId: selectedModel.modelId,
      accountAlias: selectedModel.accountAlias,
    },
    periodicAttendance: request.periodicAttendance,
    actorId: request.actorId,
    reason: request.reason,
    cycleDepth: 0,
  };

  let triggerId = null;
  if (typeof env.__handoffEnqueueTrigger === 'function') {
    const enqueued = await env.__handoffEnqueueTrigger({
      handoffId,
      target,
      selectedModel,
      request,
      principalId,
      triggerPayload,
    });
    triggerId = enqueued?.triggerId || enqueued?.trigger_id || null;
  } else if (db && typeof db.rpc === 'function') {
    const enqueued = await db.rpc('atax_work_socket_handoff_enqueue_v1', {
      p_handoff: {
        handoff_id: handoffId,
        root_socket_type: target.rootSocketType,
        root_socket_id: target.rootSocketId,
        target_socket_type: target.socketType,
        target_socket_id: target.socketId,
        execution_mode: request.executionMode,
        selection_strategy: request.modelSelection.selectionStrategy,
        selected_provider_id: selectedModel.providerId,
        selected_model_id: selectedModel.modelId,
        selected_account_alias: selectedModel.accountAlias,
        requested_by_principal: principalId,
        reason: request.reason || null,
        periodic_attendance: request.periodicAttendance,
        cycle_depth: 0,
      },
      p_trigger: {
        priority: PRIORITY_SCORE_MAP[request.periodicAttendance.priority] ?? 80,
        cycle_depth: 0,
        payload: triggerPayload,
        metadata: {
          handoffId,
          actorId: request.actorId,
          executionMode: request.executionMode,
        },
      },
    });
    triggerId = enqueued?.trigger_id || enqueued?.trigger?.trigger_id || null;
  }

  let dispatchState =
    request.executionMode === 'attach_only' ? 'attached_only' : 'queued_periodic';

  if (
    request.executionMode === 'immediate_background' &&
    typeof context.executionCtx?.waitUntil === 'function' &&
    typeof env.__handoffExecuteImmediate === 'function'
  ) {
    const backgroundTask = Promise.resolve()
      .then(() => env.__handoffExecuteImmediate({ ...triggerPayload, triggerId }))
      .catch((err) => {
        console.warn('[handoff:waitUntil]', err instanceof Error ? err.message : String(err));
      });
    context.executionCtx.waitUntil(backgroundTask);
    dispatchState = 'scheduled_background';
  }

  return buildHandoffReceiptEnvelope({
    handoffId,
    triggerId,
    socketType: target.socketType,
    socketId: target.socketId,
    rootSocketId: target.rootSocketId,
    executionMode: request.executionMode,
    dispatchState,
    claimStatus: 'pending_agent_claim',
    selectedModel,
    attachedAgent,
    periodicAttendance: request.periodicAttendance,
  });
}

/**
 * Inspect status of an active or completed WorkSocket handoff, including attached
 * agents, queued periodic triggers, and child WorkSockets in the subtree.
 *
 * @param {Record<string, unknown>} [args]
 * @param {{ env?: Record<string, unknown>, db?: any, principal?: any, fetcher?: Function }} [context]
 */
export async function getWorkSocketAgentStatus(args = {}, context = {}) {
  const handoffId = typeof args.handoffId === 'string' && args.handoffId.trim()
    ? args.handoffId.trim()
    : null;
  const socketId = typeof args.socketId === 'string' && args.socketId.trim()
    ? args.socketId.trim()
    : null;
  const rootSocketId = typeof args.rootSocketId === 'string' && args.rootSocketId.trim()
    ? args.rootSocketId.trim()
    : null;

  if (!handoffId && !socketId && !rootSocketId) {
    throw new HandoffValidationError(
      'at least one of handoffId, socketId, or rootSocketId is required',
    );
  }

  const env = context.env && typeof context.env === 'object' ? context.env : {};
  const db = resolveDb(context);
  const includeChildren = args.includeChildren !== false;
  const includeTriggers = args.includeTriggers !== false;
  const includeAttachedAgents = args.includeAttachedAgents !== false;

  let statusData = null;
  if (typeof env.__handoffGetStatus === 'function') {
    statusData = await env.__handoffGetStatus({ handoffId, rootSocketId, socketId });
  } else if (db && typeof db.rpc === 'function') {
    statusData = await db.rpc('atax_work_socket_handoff_status_v1', {
      p_handoff_id: handoffId,
      p_root_socket_id: rootSocketId,
      p_socket_id: socketId,
    });
  }

  const primaryHandoff = statusData?.handoff || null;
  const resolvedRootId =
    rootSocketId || primaryHandoff?.root_socket_id || socketId || null;
  const resolvedSocketId =
    socketId || primaryHandoff?.target_socket_id || resolvedRootId || null;

  let childCountsByState = {};
  let childSockets = [];
  let verificationSummary = {
    status: 'pending_independent_verification',
    verifiedCount: 0,
    pendingVerificationCount: 0,
  };

  if (includeChildren && resolvedRootId) {
    const nodes = await loadGraphNodes(db, env, resolvedRootId);
    const descendants = nodes.filter((n) => String(n.id || '') !== resolvedRootId);
    const counts = {};
    let verifiedCount = 0;
    let pendingCount = 0;
    for (const child of descendants) {
      const st = String(child.status || 'ready').toLowerCase();
      counts[st] = (counts[st] || 0) + 1;
      const vStatus = String(
        child.result?.verification_status || child.metadata?.verification_status || '',
      ).toLowerCase();
      if (vStatus === 'verified') verifiedCount += 1;
      else if (st === 'completed' || vStatus === 'pending_independent_verification') pendingCount += 1;
    }
    childCountsByState = counts;
    childSockets = descendants.slice(0, 50).map((c) => ({
      socketId: c.id,
      socketType: c.level || c.socketType || 'task',
      title: c.title || '',
      status: c.status || 'ready',
      parentId: c.parentId || null,
      verificationStatus:
        c.result?.verification_status ||
        (c.status === 'completed' ? 'pending_independent_verification' : null),
    }));
    verificationSummary = {
      status:
        verifiedCount > 0 && pendingCount === 0
          ? 'verified'
          : 'pending_independent_verification',
      verifiedCount,
      pendingVerificationCount: pendingCount,
    };
  }

  return {
    contractVersion: HANDOFF_CONTRACT_VERSION,
    handoffId: handoffId || primaryHandoff?.handoff_id || null,
    rootSocketId: resolvedRootId,
    socketId: resolvedSocketId,
    handoff: primaryHandoff,
    triggers: includeTriggers ? (statusData?.triggers || []) : [],
    triggerCounts: statusData?.trigger_counts || {},
    attachedAgents: includeAttachedAgents ? (statusData?.attached_agents || []) : [],
    childCountsByState,
    childCount: childSockets.length,
    children: childSockets,
    verificationStatus: verificationSummary.status,
    verificationSummary,
    self_verification_allowed: false,
  };
}

/**
 * Trigger or schedule bounded ATAX periodic attendance across a root WorkSocket
 * subtree or specific target socket.
 *
 * @param {Record<string, unknown>} [args]
 * @param {{ env?: Record<string, unknown>, db?: any, principal?: any, fetcher?: Function, executionCtx?: { waitUntil?: Function } | null }} [context]
 */
export async function attendPeriodicWorkSockets(args = {}, context = {}) {
  const mode = typeof args.mode === 'string' && args.mode.trim()
    ? args.mode.trim()
    : 'immediate_waituntil';
  if (!['immediate_waituntil', 'enqueue_triggers', 'dry_run'].includes(mode)) {
    throw new HandoffValidationError(
      `invalid periodic attend mode "${mode}"; expected immediate_waituntil, enqueue_triggers, or dry_run`,
    );
  }

  const maxAgents = clampInt(args.maxAgents, 1, 5, 2);
  const maxCyclesPerAgent = clampInt(args.maxCyclesPerAgent, 1, 10, 5);
  const rootSocketType = typeof args.rootSocketType === 'string' && args.rootSocketType.trim()
    ? args.rootSocketType.trim().toLowerCase()
    : null;
  const rootSocketId = typeof args.rootSocketId === 'string' && args.rootSocketId.trim()
    ? args.rootSocketId.trim()
    : null;
  const socketType = typeof args.socketType === 'string' && args.socketType.trim()
    ? args.socketType.trim().toLowerCase()
    : null;
  const socketId = typeof args.socketId === 'string' && args.socketId.trim()
    ? args.socketId.trim()
    : null;
  const reason = typeof args.reason === 'string' ? args.reason.trim() : '';

  const env = context.env && typeof context.env === 'object' ? context.env : {};
  const db = resolveDb(context);
  const principalId = String(context.principal?.id || 'mcp-client-delegate');

  const scopeRootId = rootSocketId || socketId || null;
  const nodes = await loadGraphNodes(db, env, scopeRootId);
  const readySockets = nodes.filter((n) => {
    const st = String(n.status || 'ready').toLowerCase();
    if (st !== 'ready' && st !== 'queued') return false;
    if (socketId && String(n.id || '') !== socketId) return false;
    return true;
  });

  if (mode === 'dry_run') {
    return {
      contractVersion: HANDOFF_CONTRACT_VERSION,
      mode: 'dry_run',
      rootSocketType,
      rootSocketId: scopeRootId,
      maxAgents,
      maxCyclesPerAgent,
      readySocketCount: readySockets.length,
      readySockets: readySockets.slice(0, 25).map((n) => ({
        socketId: n.id,
        socketType: n.level || n.socketType || 'task',
        title: n.title || '',
        status: n.status || 'ready',
      })),
      dispatched: false,
      enqueuedTriggers: 0,
    };
  }

  if (
    mode === 'immediate_waituntil' &&
    typeof context.executionCtx?.waitUntil === 'function' &&
    typeof env.__handoffPeriodicAttend === 'function'
  ) {
    const attendPromise = Promise.resolve()
      .then(() =>
        env.__handoffPeriodicAttend({
          rootSocketType: rootSocketType || undefined,
          rootSocketId: rootSocketId || undefined,
          socketType: socketType || undefined,
          socketId: socketId || undefined,
          maxAgents,
          maxCyclesPerAgent,
          triggerSource: 'mcp_periodic_attend',
        }),
      )
      .catch((err) => {
        console.warn('[handoff:periodic:waitUntil]', err instanceof Error ? err.message : String(err));
      });
    context.executionCtx.waitUntil(attendPromise);

    return {
      contractVersion: HANDOFF_CONTRACT_VERSION,
      mode: 'immediate_waituntil',
      dispatchState: 'scheduled_waituntil',
      nonBlocking: true,
      rootSocketType,
      rootSocketId: scopeRootId,
      maxAgents,
      maxCyclesPerAgent,
      readySocketCount: readySockets.length,
      dispatched: true,
    };
  }

  const maxToEnqueue = Math.min(readySockets.length, Math.min(maxAgents * maxCyclesPerAgent, 10));
  const enqueuedIds = [];
  for (let i = 0; i < maxToEnqueue; i += 1) {
    const sock = readySockets[i];
    const targetType = String(sock.level || sock.socketType || socketType || 'task').toLowerCase();
    const targetId = String(sock.id || sock.socketId || '');
    if (!targetId) continue;
    const handoffId = crypto.randomUUID();
    const triggerPayload = {
      handoffId,
      socketType: targetType,
      socketId: targetId,
      rootSocketType: rootSocketType || targetType,
      rootSocketId: scopeRootId || targetId,
      modelSelection: {
        selectionStrategy: 'auto_best_fit',
        providerId: null,
        modelId: null,
        accountAlias: null,
      },
      periodicAttendance: {
        enabled: true,
        cascadeChildren: true,
        maxCycles: maxCyclesPerAgent,
        maxAgents,
        leaseSeconds: 300,
        priority: 'normal',
      },
      actorId: principalId,
      reason: reason || 'periodic_subtree_attendance',
      cycleDepth: 0,
    };

    if (typeof env.__handoffEnqueueTrigger === 'function') {
      const res = await env.__handoffEnqueueTrigger({
        handoffId,
        target: { socketType: targetType, socketId: targetId, rootSocketType: triggerPayload.rootSocketType, rootSocketId: triggerPayload.rootSocketId },
        principalId,
        triggerPayload,
      });
      if (res?.triggerId || res?.trigger_id) enqueuedIds.push(res.triggerId || res.trigger_id);
      else enqueuedIds.push(handoffId);
    } else if (db && typeof db.rpc === 'function') {
      const res = await db.rpc('atax_work_socket_handoff_enqueue_v1', {
        p_handoff: {
          handoff_id: handoffId,
          root_socket_type: triggerPayload.rootSocketType,
          root_socket_id: triggerPayload.rootSocketId,
          target_socket_type: targetType,
          target_socket_id: targetId,
          execution_mode: 'queue_periodic',
          selection_strategy: 'auto_best_fit',
          requested_by_principal: principalId,
          reason: triggerPayload.reason,
          periodic_attendance: triggerPayload.periodicAttendance,
          cycle_depth: 0,
        },
        p_trigger: {
          priority: 50,
          cycle_depth: 0,
          payload: triggerPayload,
        },
      });
      enqueuedIds.push(res?.trigger_id || handoffId);
    }
  }

  return {
    contractVersion: HANDOFF_CONTRACT_VERSION,
    mode: mode === 'immediate_waituntil' ? 'enqueue_triggers' : mode,
    dispatchState: 'queued_periodic',
    nonBlocking: true,
    rootSocketType,
    rootSocketId: scopeRootId,
    maxAgents,
    maxCyclesPerAgent,
    readySocketCount: readySockets.length,
    enqueuedTriggers: enqueuedIds.length,
    triggerIds: enqueuedIds,
    dispatched: enqueuedIds.length > 0,
  };
}
