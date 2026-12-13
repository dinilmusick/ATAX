/**
 * @fileoverview Server-side targeted WorkSocket agent handoff & periodic
 * subtree attendance runner (`feat/mcp-agent-socket-handoff`).
 *
 * Integrates with:
 * - `server/ataxInferenceTrickle.ts` (`executeAtaxWorkTrigger`, `spawnAndRoamAgents`)
 * - `worker-dashboard.ts` (`scheduled()`, `/internal/atax/work-trigger`, `/mcp` hooks)
 * - `tools/atax-mcp/agent-work-resolution.mjs` (`claimWorkSocketAtomically`, `commitWorkSocketOutcome`)
 * - `tools/atax-mcp/intelligence-routing.mjs` (`validateDecompositionFlow`)
 * - `shared/agent-socket-handoff-contract.mjs` (`parseStructuredDecompositionContract`, `clampInt`)
 */

import {
  clampInt,
  parseStructuredDecompositionContract,
} from '../shared/agent-socket-handoff-contract.mjs';
import { listAvailableModelsForSocket } from '../tools/atax-mcp/agent-handoff-service.mjs';
import {
  claimWorkSocketAtomically,
  commitWorkSocketOutcome,
} from '../tools/atax-mcp/agent-work-resolution.mjs';
import { openControlPlaneLedger } from '../tools/atax-mcp/data-api-ledger.mjs';
import { executeWeightedInference } from '../tools/atax-mcp/inference-tools.mjs';
import {
  buildDelegationGuidance,
  formatDelegationGuidancePrompt,
} from '../shared/agent-work-continuity-contract.mjs';
import { validateDecompositionFlow } from '../tools/atax-mcp/intelligence-routing.mjs';
import { loadMcpRuntimeConfig } from '../tools/atax-mcp/ledger-config.mjs';

export type HandoffSocketType = 'vision' | 'goal' | 'task' | 'system' | 'subsystem';

export type HandoffPriority = 'critical' | 'high' | 'normal' | 'low';

export interface HandoffModelSelection {
  selectionStrategy: 'auto_best_fit' | 'explicit_model';
  providerId: string | null;
  modelId: string | null;
  accountAlias: string | null;
}

export interface PeriodicAttendancePolicy {
  enabled: boolean;
  cascadeChildren: boolean;
  maxCycles: number;
  maxAgents: number;
  leaseSeconds: number;
  priority: HandoffPriority;
}

export interface TargetedHandoffTriggerPayload {
  handoffId: string;
  socketType: HandoffSocketType;
  socketId: string;
  rootSocketType: HandoffSocketType;
  rootSocketId: string;
  modelSelection: HandoffModelSelection;
  periodicAttendance: PeriodicAttendancePolicy;
  actorId: string;
  reason?: string;
  cycleDepth?: number;
  triggerId?: string | null;
}

export interface DecompositionChildSpec {
  id: string;
  socketType: 'goal' | 'task';
  title: string;
  description: string;
  priority: HandoffPriority;
  dependencies: string[];
  intelligenceRequirement: Record<string, unknown> | null;
  metadata: Record<string, unknown>;
}

export interface DecompositionParseResult {
  ok: boolean;
  structured: boolean;
  summary: string;
  childNodes: DecompositionChildSpec[];
  decompositionFlow: {
    kind: 'sequence' | 'parallel' | 'join' | 'conditional';
    children: Array<{ id: string; socketType: string }>;
    edges?: unknown[];
  } | null;
  fallbackReason: string | null;
  rawText: string;
}

export interface TargetedAgentDispatchResult {
  ok: boolean;
  handoffId: string;
  socketType: HandoffSocketType;
  socketId: string;
  rootSocketId: string;
  claimAcquired: boolean;
  claimTokenPresent: boolean;
  modelUsed: {
    providerId: string;
    modelId: string;
    accountAlias: string;
  } | null;
  decomposedChildCount: number;
  enqueuedFollowUpTriggers: number;
  verificationStatus: 'pending_independent_verification';
  error?: string;
}

export interface PeriodicAttendanceOptions {
  rootSocketType?: HandoffSocketType;
  rootSocketId?: string;
  socketType?: HandoffSocketType;
  socketId?: string;
  maxAgents?: number;
  maxCyclesPerAgent?: number;
  triggerSource?: 'mcp_periodic_attend' | 'cron_scheduled' | 'post_commit_cascade';
}

export interface PeriodicAttendanceResult {
  ok: boolean;
  rootSocketId: string | null;
  agentsSpawned: number;
  cyclesExecuted: number;
  childSocketsEnqueued: number;
  remainingReadySockets: number;
  deferredReason?: string;
}

export type RunnerEnvLike = Record<string, unknown>;

export class AgentHandoffRunnerNotImplementedError extends Error {
  readonly code = 'RUNNER_FOUNDATION_NOT_IMPLEMENTED';
  readonly stage: string;
  readonly todoHint: string;

  constructor(stage: string, todoHint: string) {
    super(`Agent handoff runner stage "${stage}" is not yet implemented: ${todoHint}`);
    this.name = 'AgentHandoffRunnerNotImplementedError';
    this.stage = stage;
    this.todoHint = todoHint;
  }
}

const PRIORITY_SCORE: Record<HandoffPriority, number> = {
  critical: 100,
  high: 80,
  normal: 50,
  low: 20,
};

export function ownerPrincipal(env: Record<string, unknown>) {
  const jwtOwner = String(env.MCP_ATAX_OWNER_JWT_SUBJECT || '').trim();
  if (jwtOwner.length >= 3) {
    return {
      authMethod: 'jwt' as const,
      id: jwtOwner,
      sub: jwtOwner,
      scopes: ['atax:read', 'atax:write', 'atax:admin'],
      authType: 'internal',
    };
  }
  const sharedSubject = String(env.MCP_SHARED_SUBJECT || 'atax-mcp-operator').trim();
  if (env.MCP_SHARED_TOKEN_SHA256) {
    return {
      authMethod: 'shared' as const,
      id: sharedSubject,
      sub: sharedSubject,
      scopes: ['atax:read', 'atax:write', 'atax:admin'],
      authType: 'internal',
    };
  }
  const fallbackId = String(env.MCP_OWNER_SUB || env.ATAX_OWNER_SUB || 'atax-internal-handoff');
  return {
    authMethod: 'jwt' as const,
    id: fallbackId,
    sub: fallbackId,
    scopes: ['atax:read', 'atax:write', 'atax:admin'],
    authType: 'internal',
  };
}

function buildTargetedPrompt(
  payload: TargetedHandoffTriggerPayload,
  targetMeta: { title?: string; description?: string },
): { system: string; prompt: string } {
  const title = targetMeta.title || `${payload.socketType}:${payload.socketId}`;
  const description = targetMeta.description || '';
  const guidanceLevel = payload.socketType === 'vision' || payload.socketType === 'goal' ? payload.socketType : 'task';
  const universalGuidance = formatDelegationGuidancePrompt(
    buildDelegationGuidance({ socketType: guidanceLevel, socketId: payload.socketId }),
  );

  if (payload.socketType === 'vision' || payload.socketType === 'goal') {
    const childType = payload.socketType === 'vision' ? 'goal' : 'task';
    return {
      system:
        `${universalGuidance}\n` +
        `Decompose the ${payload.socketType} WorkSocket into concrete ${childType} child WorkSockets. ` +
        `Respond ONLY with valid JSON matching: {"summary":"...","childNodes":[{"id":"${childType}-1","socketType":"${childType}","title":"...","description":"...","priority":"high|normal|low","dependencies":[]}],"decompositionFlow":{"kind":"sequence|parallel|join|conditional","edges":[]}}. ` +
        `Every child socketType MUST be "${childType}". Never self-verify.`,
      prompt: [
        `Target WorkSocket: ${payload.socketType}:${payload.socketId}`,
        `Root WorkSocket: ${payload.rootSocketType}:${payload.rootSocketId}`,
        `Title: ${title}`,
        description ? `Description: ${description}` : '',
        payload.reason ? `Delegation rationale: ${payload.reason}` : '',
        `Produce a focused, bounded decomposition into actionable ${childType} sockets.`,
      ]
        .filter(Boolean)
        .join('\n'),
    };
  }

  return {
    system:
      `${universalGuidance}\n` +
      'Perform the bounded WorkSocket concisely and report verifiable evidence. Never mark work as self-verified.',
    prompt: [
      `Target WorkSocket: ${payload.socketType}:${payload.socketId}`,
      `Root WorkSocket: ${payload.rootSocketType}:${payload.rootSocketId}`,
      `Title: ${title}`,
      description ? `Description: ${description}` : '',
      payload.reason ? `Delegation rationale: ${payload.reason}` : '',
      'Execute the work and summarize concrete outputs and verification evidence.',
    ]
      .filter(Boolean)
      .join('\n'),
  };
}

/**
 * Type guard identifying whether a claimable `atax_work_triggers` record carries
 * a targeted WorkSocket handoff payload.
 */
export function isTargetedHandoffTrigger(trigger: {
  trigger_type?: unknown;
  payload?: unknown;
}): boolean {
  if (!trigger || typeof trigger !== 'object') return false;
  if (trigger.trigger_type === 'work_socket_handoff') return true;
  if (trigger.payload && typeof trigger.payload === 'object') {
    const payloadRecord = trigger.payload as Record<string, unknown>;
    return typeof payloadRecord.handoffId === 'string' && payloadRecord.handoffId.trim().length > 0;
  }
  return false;
}

/**
 * Parse and validate structured decomposition JSON produced by an internal ATAX
 * agent when executing a `vision` or `goal` WorkSocket.
 */
export function parseStructuredDecompositionResponse(
  rawResponse: string,
  parentSocketType: HandoffSocketType,
): DecompositionParseResult {
  const rawText = typeof rawResponse === 'string' ? rawResponse : String(rawResponse ?? '');
  if (parentSocketType !== 'vision' && parentSocketType !== 'goal') {
    return {
      ok: false,
      structured: false,
      summary: rawText.trim(),
      childNodes: [],
      decompositionFlow: null,
      fallbackReason: `socketType "${parentSocketType}" does not decompose into child WorkSockets`,
      rawText,
    };
  }

  const parsed = parseStructuredDecompositionContract(rawText, parentSocketType);
  if (!parsed.ok || !parsed.structured || !parsed.decompositionFlow) {
    return {
      ok: false,
      structured: false,
      summary: String(parsed.summary || rawText.trim()),
      childNodes: [],
      decompositionFlow: null,
      fallbackReason: parsed.fallbackReason || 'response did not contain valid decomposition JSON',
      rawText,
    };
  }

  try {
    validateDecompositionFlow(parentSocketType, parsed.decompositionFlow);
  } catch (err) {
    return {
      ok: false,
      structured: false,
      summary: String(parsed.summary || rawText.trim()),
      childNodes: [],
      decompositionFlow: null,
      fallbackReason: err instanceof Error ? err.message : 'invalid decompositionFlow',
      rawText,
    };
  }

  return {
    ok: true,
    structured: true,
    summary: String(parsed.summary || ''),
    childNodes: parsed.childNodes as DecompositionChildSpec[],
    decompositionFlow: parsed.decompositionFlow as DecompositionParseResult['decompositionFlow'],
    fallbackReason: null,
    rawText,
  };
}

/**
 * Enqueue balanced follow-up `atax_work_triggers` rows for newly committed child
 * WorkSockets so periodic attendance picks them up immediately and across cron ticks.
 */
export async function enqueueChildSocketsForPeriodicAttendance(
  env: RunnerEnvLike,
  parentPayload: TargetedHandoffTriggerPayload,
  committedChildSockets: Array<{ socketType: HandoffSocketType; socketId: string }>,
): Promise<number> {
  if (!parentPayload.periodicAttendance?.enabled || !parentPayload.periodicAttendance?.cascadeChildren) {
    return 0;
  }
  if (!Array.isArray(committedChildSockets) || committedChildSockets.length === 0) {
    return 0;
  }

  const maxDepth = clampInt(parentPayload.periodicAttendance.maxCycles, 1, 10, 5);
  const nextCycleDepth = (parentPayload.cycleDepth ?? 0) + 1;
  if (nextCycleDepth > maxDepth) {
    return 0;
  }

  const boundedChildren = committedChildSockets.slice(0, 10);
  const customEnqueuer =
    typeof env.__enqueueTrigger === 'function'
      ? (env.__enqueueTrigger as (entry: Record<string, unknown>) => Promise<unknown>)
      : null;

  let db: { rpc: (fn: string, params?: Record<string, unknown>) => Promise<unknown> } | null = null;
  if (!customEnqueuer) {
    if (env.__controlPlaneDb && typeof (env.__controlPlaneDb as { rpc?: unknown }).rpc === 'function') {
      db = env.__controlPlaneDb as { rpc: (fn: string, params?: Record<string, unknown>) => Promise<unknown> };
    } else {
      db = await openControlPlaneLedger(env as Record<string, string | undefined>).catch(() => null);
    }
  }

  let enqueued = 0;
  const priorityScore = PRIORITY_SCORE[parentPayload.periodicAttendance.priority] ?? 50;

  for (const child of boundedChildren) {
    const childPayload: TargetedHandoffTriggerPayload = {
      handoffId: parentPayload.handoffId,
      socketType: child.socketType,
      socketId: child.socketId,
      rootSocketType: parentPayload.rootSocketType,
      rootSocketId: parentPayload.rootSocketId,
      modelSelection: parentPayload.modelSelection,
      periodicAttendance: parentPayload.periodicAttendance,
      actorId: parentPayload.actorId,
      reason: parentPayload.reason || `cascade_from_${parentPayload.socketId}`,
      cycleDepth: nextCycleDepth,
    };

    try {
      if (customEnqueuer) {
        await customEnqueuer({
          triggerType: 'work_socket_handoff',
          handoffId: parentPayload.handoffId,
          rootSocketType: parentPayload.rootSocketType,
          rootSocketId: parentPayload.rootSocketId,
          socketType: child.socketType,
          socketId: child.socketId,
          cycleDepth: nextCycleDepth,
          priority: priorityScore,
          payload: childPayload,
        });
        enqueued += 1;
      } else if (db) {
        await db.rpc('atax_work_socket_handoff_enqueue_v1', {
          p_handoff: {
            handoff_id: `${parentPayload.handoffId}:${child.socketId}`,
            root_socket_type: parentPayload.rootSocketType,
            root_socket_id: parentPayload.rootSocketId,
            target_socket_type: child.socketType,
            target_socket_id: child.socketId,
            execution_mode: 'queue_periodic',
            selection_strategy: parentPayload.modelSelection.selectionStrategy,
            selected_provider_id: parentPayload.modelSelection.providerId,
            selected_model_id: parentPayload.modelSelection.modelId,
            selected_account_alias: parentPayload.modelSelection.accountAlias,
            requested_by_principal: parentPayload.actorId,
            reason: childPayload.reason,
            periodic_attendance: parentPayload.periodicAttendance,
            cycle_depth: nextCycleDepth,
          },
          p_trigger: {
            priority: priorityScore,
            cycle_depth: nextCycleDepth,
            payload: childPayload,
          },
        });
        enqueued += 1;
      }
    } catch {
      // Best-effort bounded cascade; remaining ready children can still be attended on cron ticks.
    }
  }

  return enqueued;
}

/**
 * Execute one targeted MCP-delegated WorkSocket handoff end-to-end inside a
 * background context (`ctx.waitUntil` or `/internal/atax/work-trigger`).
 */
export async function executeTargetedAgentHandoff(
  env: RunnerEnvLike,
  payload: TargetedHandoffTriggerPayload,
): Promise<TargetedAgentDispatchResult> {
  const actorId = `handoff-agent:${payload.handoffId.slice(0, 8)}:${crypto.randomUUID().slice(0, 8)}`;
  const resolvedEnv =
    env.__skipRuntimeConfig === true
      ? (env as Record<string, unknown>)
      : ((await loadMcpRuntimeConfig(env as Record<string, string | undefined>).catch(() => env)) as Record<
          string,
          unknown
        >);

  const db =
    (env.__controlPlaneDb as { rpc: (fn: string, params?: Record<string, unknown>) => Promise<unknown> } | undefined) ||
    (await openControlPlaneLedger(env as Record<string, string | undefined>).catch(() => null));

  // 1. Resolve target socket directly (bypassing any top-20 global queue truncation)
  let targetMeta: { title?: string; description?: string } = {};
  if (typeof env.__resolveTargetSocket === 'function') {
    const resolved = (await (env.__resolveTargetSocket as (s: { socketType: string; socketId: string }) => Promise<Record<string, unknown> | null>)({
      socketType: payload.socketType,
      socketId: payload.socketId,
    })) as Record<string, unknown> | null;
    if (resolved) {
      targetMeta = {
        title: typeof resolved.title === 'string' ? resolved.title : undefined,
        description: typeof resolved.description === 'string' ? resolved.description : undefined,
      };
    }
  } else if (db && typeof db.rpc === 'function') {
    try {
      const graph = (await db.rpc('atax_work_node_query_graph_v1', {
        root_id_in: payload.socketId,
        level_in: null,
        include_sockets_in: true,
      })) as { nodes?: Array<Record<string, unknown>> } | null;
      const node = Array.isArray(graph?.nodes)
        ? graph.nodes.find((n) => String(n.id || '') === payload.socketId)
        : null;
      if (node) {
        targetMeta = {
          title: typeof node.title === 'string' ? node.title : undefined,
          description: typeof node.description === 'string' ? node.description : undefined,
        };
      }
    } catch {
      // Proceed to atomic claim fencing which is authoritative.
    }
  }

  // 2. Mandatory atomic claim fencing before any inference or state mutation
  const leaseSeconds = clampInt(payload.periodicAttendance?.leaseSeconds, 30, 900, 300);
  const claim =
    typeof env.__claimSocket === 'function'
      ? await (env.__claimSocket as (args: Record<string, unknown>) => Promise<{
          claimed: boolean;
          claimToken: string | null;
          socket?: Record<string, unknown> | null;
          reason?: string;
        }>)({
          level: payload.socketType,
          socketId: payload.socketId,
          leaseSeconds,
          actorId,
        })
      : await claimWorkSocketAtomically({
          db,
          env: resolvedEnv,
          level: payload.socketType,
          socketId: payload.socketId,
          leaseSeconds,
          actorId,
        });

  if (!claim?.claimed || !claim.claimToken) {
    return {
      ok: false,
      handoffId: payload.handoffId,
      socketType: payload.socketType,
      socketId: payload.socketId,
      rootSocketId: payload.rootSocketId,
      claimAcquired: false,
      claimTokenPresent: false,
      modelUsed: null,
      decomposedChildCount: 0,
      enqueuedFollowUpTriggers: 0,
      verificationStatus: 'pending_independent_verification',
      error: claim?.reason || 'claim_token_not_acquired',
    };
  }

  // 3. Select runnable model (explicit or auto best-fit)
  let selectedModel: { providerId: string; modelId: string; runtimeModelId?: string; accountAlias: string } | null =
    null;
  if (typeof env.__selectModel === 'function') {
    selectedModel = (await (env.__selectModel as (args: Record<string, unknown>) => Promise<{
      providerId: string;
      modelId: string;
      runtimeModelId?: string;
      accountAlias: string;
    } | null>)({
      socketType: payload.socketType,
      socketId: payload.socketId,
      modelSelection: payload.modelSelection,
    })) as { providerId: string; modelId: string; runtimeModelId?: string; accountAlias: string } | null;
  } else if (
    payload.modelSelection.selectionStrategy === 'explicit_model' &&
    payload.modelSelection.providerId &&
    payload.modelSelection.modelId
  ) {
    selectedModel = {
      providerId: payload.modelSelection.providerId,
      modelId: payload.modelSelection.modelId,
      runtimeModelId: payload.modelSelection.modelId,
      accountAlias: payload.modelSelection.accountAlias || 'DEFAULT',
    };
  } else {
    const discovery = await listAvailableModelsForSocket(
      {
        socketType: payload.socketType,
        socketId: payload.socketId,
        limit: 10,
      },
      { env: resolvedEnv, db },
    );
    const top = Array.isArray(discovery?.candidates)
      ? discovery.candidates.find((c: { runnable?: boolean }) => c.runnable)
      : null;
    if (top) {
      selectedModel = {
        providerId: top.providerId,
        modelId: top.modelId,
        runtimeModelId: top.runtimeModelId || top.modelId,
        accountAlias: top.accountAlias || 'DEFAULT',
      };
    }
  }

  if (!selectedModel) {
    return {
      ok: false,
      handoffId: payload.handoffId,
      socketType: payload.socketType,
      socketId: payload.socketId,
      rootSocketId: payload.rootSocketId,
      claimAcquired: true,
      claimTokenPresent: true,
      modelUsed: null,
      decomposedChildCount: 0,
      enqueuedFollowUpTriggers: 0,
      verificationStatus: 'pending_independent_verification',
      error: 'no_runnable_model_available',
    };
  }

  // 4. Execute inference with decomposition-aware prompt for vision/goal
  const { system, prompt } = buildTargetedPrompt(payload, targetMeta);
  const principal = ownerPrincipal(resolvedEnv);
  const fetcher = (env.__fetcher as typeof fetch | undefined) || fetch;

  let inferenceResult: { providerId: string; alias: string; model: string; text: string };
  try {
    if (typeof env.__executeInference === 'function') {
      inferenceResult = await (env.__executeInference as (args: Record<string, unknown>) => Promise<{
        providerId: string;
        alias: string;
        model: string;
        text: string;
      }>)({
        prompt,
        system,
        providerId: selectedModel.providerId,
        alias: selectedModel.accountAlias,
        model: selectedModel.runtimeModelId || selectedModel.modelId,
        capacityModelId: selectedModel.modelId,
        socketType: payload.socketType,
        socketId: payload.socketId,
      });
    } else {
      inferenceResult = await executeWeightedInference(
        {
          prompt,
          system,
          providerId: selectedModel.providerId,
          alias: selectedModel.accountAlias,
          model: selectedModel.runtimeModelId || selectedModel.modelId,
          capacityModelId: selectedModel.modelId,
          maxTokens: 4096,
        },
        principal,
        resolvedEnv,
        fetcher,
        db,
        payload.triggerId || null,
        null,
      );
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const commitArgs = {
      db,
      env: resolvedEnv,
      nodeId: String(claim.socket?.id || payload.socketId),
      claimToken: claim.claimToken,
      actorId,
      socketType: payload.socketType,
      status: 'failed',
      result: {
        error: message,
        handoffId: payload.handoffId,
        verification_status: 'pending_independent_verification',
        self_verification_allowed: false,
      },
      evidence: [{ kind: 'targeted_handoff_failure', handoffId: payload.handoffId, error: message }],
      childNodes: [],
      decompositionFlow: null,
    };
    if (typeof env.__commitOutcome === 'function') {
      await (env.__commitOutcome as (args: Record<string, unknown>) => Promise<unknown>)(commitArgs).catch(() => undefined);
    } else {
      await commitWorkSocketOutcome(commitArgs).catch(() => undefined);
    }
    if (payload.triggerId && db && typeof db.rpc === 'function' && env.__skipTriggerFinish !== true) {
      await db.rpc('atax_work_trigger_finish_v1', {
        trigger_id_in: payload.triggerId,
        worker_id_in: actorId,
        success_in: false,
        error_in: { message },
        metadata_in: { handoffId: payload.handoffId, stage: 'inference_failed' },
      }).catch(() => undefined);
    }
    return {
      ok: false,
      handoffId: payload.handoffId,
      socketType: payload.socketType,
      socketId: payload.socketId,
      rootSocketId: payload.rootSocketId,
      claimAcquired: true,
      claimTokenPresent: true,
      modelUsed: {
        providerId: selectedModel.providerId,
        modelId: selectedModel.modelId,
        accountAlias: selectedModel.accountAlias,
      },
      decomposedChildCount: 0,
      enqueuedFollowUpTriggers: 0,
      verificationStatus: 'pending_independent_verification',
      error: message,
    };
  }

  // 5. Parse structured decomposition for vision / goal sockets (safe fallback on plain prose)
  const isDecomposable = payload.socketType === 'vision' || payload.socketType === 'goal';
  const parsedDecomp = isDecomposable
    ? parseStructuredDecompositionResponse(inferenceResult.text || '', payload.socketType)
    : null;
  const childNodes = parsedDecomp && parsedDecomp.ok ? parsedDecomp.childNodes : [];
  const decompositionFlow = parsedDecomp && parsedDecomp.ok ? parsedDecomp.decompositionFlow : null;
  const summaryText =
    (parsedDecomp?.summary || inferenceResult.text || '').slice(0, 4000);

  // 6. Commit atomically using exact claimToken with non-self-verification invariants
  const commitInput = {
    db,
    env: resolvedEnv,
    nodeId: String(claim.socket?.id || payload.socketId),
    claimToken: claim.claimToken,
    actorId,
    socketType: payload.socketType,
    status: 'completed',
    result: {
      summary: summaryText,
      handoffId: payload.handoffId,
      rootSocketId: payload.rootSocketId,
      providerId: inferenceResult.providerId || selectedModel.providerId,
      accountAlias: inferenceResult.alias || selectedModel.accountAlias,
      modelId: inferenceResult.model || selectedModel.modelId,
      structuredDecomposition: Boolean(parsedDecomp?.ok),
      decompositionFallbackReason: parsedDecomp && !parsedDecomp.ok ? parsedDecomp.fallbackReason : null,
      verification_status: 'pending_independent_verification',
      self_verification_allowed: false,
    },
    evidence: [
      {
        kind: 'targeted_handoff_execution',
        handoffId: payload.handoffId,
        agentId: actorId,
        modelId: inferenceResult.model || selectedModel.modelId,
        summary: summaryText.slice(0, 500),
      },
    ],
    childNodes: childNodes.map((child) => ({
      id: child.id,
      nodeKey: child.id,
      level: child.socketType,
      socketType: child.socketType,
      title: child.title,
      description: child.description,
      priority: child.priority,
      dependencies: child.dependencies,
      intelligenceRequirement: child.intelligenceRequirement,
      metadata: {
        ...child.metadata,
        handoffId: payload.handoffId,
        rootSocketId: payload.rootSocketId,
      },
    })),
    decompositionFlow,
  };

  const committed =
    typeof env.__commitOutcome === 'function'
      ? ((await (env.__commitOutcome as (args: Record<string, unknown>) => Promise<Record<string, unknown>>)(commitInput)) as Record<string, unknown>)
      : ((await commitWorkSocketOutcome(commitInput)) as Record<string, unknown>);

  // 7. Enqueue follow-up triggers for newly committed child WorkSockets
  const committedChildrenRaw: Array<Record<string, unknown>> = Array.isArray(committed?.childNodes)
    ? (committed.childNodes as Array<Record<string, unknown>>)
    : (childNodes as unknown as Array<Record<string, unknown>>);
  const committedChildSockets = committedChildrenRaw
    .map((c) => ({
      socketType: String(c.level || c.socketType || (payload.socketType === 'vision' ? 'goal' : 'task')).toLowerCase() as HandoffSocketType,
      socketId: String(c.id || c.socketId || c.nodeKey || ''),
    }))
    .filter((c) => Boolean(c.socketId));

  const enqueuedFollowUpTriggers =
    committedChildSockets.length > 0 && payload.periodicAttendance?.cascadeChildren
      ? await enqueueChildSocketsForPeriodicAttendance(env, payload, committedChildSockets)
      : 0;

  if (payload.triggerId && db && typeof db.rpc === 'function' && env.__skipTriggerFinish !== true) {
    await db.rpc('atax_work_trigger_finish_v1', {
      trigger_id_in: payload.triggerId,
      worker_id_in: actorId,
      success_in: true,
      error_in: null,
      metadata_in: {
        handoffId: payload.handoffId,
        decomposedChildCount: committedChildSockets.length,
        enqueuedFollowUpTriggers,
      },
    }).catch(() => undefined);
  }
  return {
    ok: true,
    handoffId: payload.handoffId,
    socketType: payload.socketType,
    socketId: payload.socketId,
    rootSocketId: payload.rootSocketId,
    claimAcquired: true,
    claimTokenPresent: true,
    modelUsed: {
      providerId: inferenceResult.providerId || selectedModel.providerId,
      modelId: inferenceResult.model || selectedModel.modelId,
      accountAlias: inferenceResult.alias || selectedModel.accountAlias,
    },
    decomposedChildCount: committedChildSockets.length,
    enqueuedFollowUpTriggers,
    verificationStatus: 'pending_independent_verification',
  };
}

/**
 * Run a bounded periodic attendance pass scoped to a `rootSocketId` subtree
 * (or specific `socketId`), upgrading untargeted roam behavior into targeted
 * subtree execution within Cloudflare Workers Free CPU/subrequest budgets.
 */
export async function runPeriodicAttendanceCycle(
  env: RunnerEnvLike,
  options: PeriodicAttendanceOptions = {},
): Promise<PeriodicAttendanceResult> {
  const maxAgents = clampInt(options.maxAgents, 1, 5, 2);
  const maxCyclesPerAgent = clampInt(options.maxCyclesPerAgent, 1, 10, 5);
  const totalBudget = Math.min(maxAgents * maxCyclesPerAgent, 10);
  const scopeRootId = options.rootSocketId || options.socketId || null;

  let readySockets: Array<{ socketType: HandoffSocketType; socketId: string }> = [];

  if (typeof env.__listReadySubtreeSockets === 'function') {
    const listed = await (env.__listReadySubtreeSockets as (opts: PeriodicAttendanceOptions) => Promise<
      Array<{ socketType: HandoffSocketType; socketId: string }>
    >)(options);
    readySockets = Array.isArray(listed) ? listed : [];
  } else {
    const db =
      (env.__controlPlaneDb as { rpc: (fn: string, params?: Record<string, unknown>) => Promise<unknown> } | undefined) ||
      (await openControlPlaneLedger(env as Record<string, string | undefined>).catch(() => null));
    if (db && typeof db.rpc === 'function') {
      const graph = (await db
        .rpc('atax_work_node_query_graph_v1', {
          root_id_in: scopeRootId,
          level_in: null,
          include_sockets_in: true,
        })
        .catch(() => null)) as { nodes?: Array<Record<string, unknown>> } | null;
      const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
      readySockets = nodes
        .filter((n) => {
          const st = String(n.status || 'ready').toLowerCase();
          if (st !== 'ready' && st !== 'queued') return false;
          if (options.socketId && String(n.id || '') !== options.socketId) return false;
          return true;
        })
        .map((n) => ({
          socketType: String(n.level || n.socketType || 'task').toLowerCase() as HandoffSocketType,
          socketId: String(n.id || ''),
        }))
        .filter((s) => Boolean(s.socketId));
    }
  }

  if (readySockets.length === 0) {
    return {
      ok: true,
      rootSocketId: scopeRootId,
      agentsSpawned: 0,
      cyclesExecuted: 0,
      childSocketsEnqueued: 0,
      remainingReadySockets: 0,
    };
  }

  const toExecute = readySockets.slice(0, totalBudget);
  let cyclesExecuted = 0;
  let childSocketsEnqueued = 0;

  for (const target of toExecute) {
    const result = await executeTargetedAgentHandoff(env, {
      handoffId: crypto.randomUUID(),
      socketType: target.socketType,
      socketId: target.socketId,
      rootSocketType: options.rootSocketType || target.socketType,
      rootSocketId: scopeRootId || target.socketId,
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
      actorId: options.triggerSource || 'periodic_attendance',
      reason: `Periodic attendance (${options.triggerSource || 'cron_scheduled'})`,
      cycleDepth: 0,
    });
    if (result.claimAcquired) {
      cyclesExecuted += 1;
      childSocketsEnqueued += result.enqueuedFollowUpTriggers;
    }
  }

  const remainingReadySockets = Math.max(0, readySockets.length - toExecute.length);
  const agentsSpawned = Math.min(maxAgents, Math.max(cyclesExecuted > 0 ? 1 : 0, Math.min(toExecute.length, maxAgents)));

  return {
    ok: true,
    rootSocketId: scopeRootId,
    agentsSpawned,
    cyclesExecuted,
    childSocketsEnqueued,
    remainingReadySockets,
    deferredReason: remainingReadySockets > 0 ? 'cycle_budget_reached' : undefined,
  };
}
