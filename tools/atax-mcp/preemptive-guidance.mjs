/**
 * Preemptive Documentation Middleware, Cortex Brain Context-Push Engine & Dual-Modality Server Instructions.
 * Wraps every MCP tool response with:
 *   - `_guidance`: action-aware next-tool recommendations, pre-filled argument hints, and proactive memory prompts
 *   - `_cortex`: live Working Brain state, revision-cached action-matched rule sets/memories/visions/capabilities,
 *     Long-Term Brain resonance recommendations, and proactive `brainActions` for saving discoveries, failures,
 *     consolidations, and emerging topic Brains.
 */

export const DUAL_MODALITY_INSTRUCTIONS =
  'ATAX is persistent state, focal-viewport multi-brain memory, and governance with assisted internal background agents. Supabase is the canonical durable substrate; chat history is not canonical. ' +
  'FIRST CONTACT & WORKSPACE SELECTION: Working Brains are persistent, user-named workspaces (each with a mandatory human-readable name and topic description) shared across MCP clients. On connect or first contact, inspect available Working Brains (via _cortex.availableWorkingBrains or atax_visual_brain_working_list). If the user has not specified which Working Brain to use, ask the user which workspace to use—unless you can determine with high confidence from their prompt which Working Brain matches (in which case state it and select it via atax_visual_brain_working_select). Use atax_client_system_prompt_get when the user wants a copy-pasteable system prompt for their client. ' +
  'FOCAL VIEWPORT EXPLORATION (SOLE BRAIN CONTEXT MECHANISM): Full-brain retrieval is disabled. Long-Term Brains are lazy-mounted by reference (zero node copying). Every non-meta MCP tool response includes a compact focal viewport (`_cortex.contextMode: "focal_viewport"`, `_cortex.workingBrain.viewport`) showing only the current focal node, 1-hop neighbors, local guardrails, and back/forward trail. Navigate the brain step-by-step using `atax_visual_brain_viewport_get`, `atax_visual_brain_viewport_jump`, `atax_visual_brain_viewport_step`, `atax_visual_brain_viewport_back`, and `atax_visual_brain_viewport_forward`. ' +
  'HIERARCHICAL DELEGATION & CONTINUITY: Stay at the abstraction level of the assigned WorkSocket. Vision owners define outcomes and delegate Goals; Goal owners define strategy/acceptance and delegate Tasks; Task owners complete bounded leaf work and request sibling Task decomposition from the parent Goal if oversized. Prefer selective parallel delegation when work is separable, dependencies/acceptance are explicit, and coordination cost is justified. ATAX never spawns or schedules agents: use the returned delegation guidance and handoff packet with the external agent host. Before releasing or exhausting context, append a durable WorkSocket journal checkpoint containing completed work, remaining work, findings, blockers, usage and next action. The next agent must read the journal and acquire the canonical atomic claim before execution. At the per-agent/per-WorkSocket context budget warning threshold, prepare handoff; at exhaustion, stop new execution, checkpoint and release the claim. Preserve independent verification. ' +
  'PROACTIVE MEMORY: Treat `_cortex.brainActions` as high-signal persistence prompts: store verified discoveries/decisions via `atax_domain_space_memory_store`, record errors/dead-ends immediately via `atax_domain_space_record_failure`, consolidate Working Brain findings via `atax_visual_brain_working_consolidate`, and create or promote a new Brain (`atax_visual_brain_working_create` / `atax_visual_brain_working_promote`) when an uncaptured topic cluster emerges. ' +
  'PROGRESSIVE DISCLOSURE: this initialization message is intentionally compact. Read atax://documentation/intro for static orientation and atax://guidance/preemptive when the next strategic move is unclear.';

const META_OPS = new Set([
  'operations.list',
  'state.get',
  'atax_intro_documentation',
  'atax_client_system_prompt_get',
  'atax_context_get',
  'atax_context_action_register',
]);

const MEMORY_WRITE_OPS = new Set([
  'atax_domain_space_memory_store',
  'atax_domain_space_record_failure',
  'atax_visual_sticky_note_create',
  'atax_visual_sticky_note_update',
  'atax_visual_brain_working_consolidate',
  'atax_visual_brain_working_promote',
  'atax_visual_brain_working_create',
  'atax_visual_brain_create',
]);

function safeQueueStats(queueState = {}) {
  const m = queueState?.metrics ?? queueState ?? {};
  return {
    readySocketsCount: Number(m.readySocketsCount ?? m.ready_sockets_count ?? 0),
    decomposingCount: Number(m.decomposingCount ?? m.decomposing_count ?? 0),
    inProgressCount: Number(m.inProgressCount ?? m.in_progress_count ?? 0),
    completedCount: Number(m.completedCount ?? m.completed_count ?? 0),
    overallProgress: Number(m.overallProgress ?? m.overall_progress ?? 0),
  };
}

function tokenizeTaskSignals(toolName, args = {}) {
  const parts = [String(toolName || '')];
  const collect = (val, depth = 0) => {
    if (depth > 2 || val == null) return;
    if (typeof val === 'string') {
      parts.push(val.slice(0, 240));
    } else if (Array.isArray(val)) {
      for (const item of val.slice(0, 12)) collect(item, depth + 1);
    } else if (typeof val === 'object') {
      for (const [k, v] of Object.entries(val).slice(0, 16)) {
        if (/token|secret|password|key|content/i.test(k)) continue;
        parts.push(k);
        collect(v, depth + 1);
      }
    }
  };
  collect(args);
  return new Set(
    parts
      .join(' ')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 2),
  );
}

function inferProviderFromToolName(toolName = '') {
  const lower = String(toolName || '').toLowerCase();
  if (lower.includes('github')) return 'github';
  if (lower.includes('supabase')) return 'supabase';
  if (lower.includes('vercel')) return 'vercel';
  if (lower.includes('neon')) return 'neon';
  if (lower.includes('cloudflare')) return 'cloudflare';
  if (lower.includes('gmail')) return 'gmail';
  if (lower.includes('browser') || lower.includes('probe')) return 'browser_probe';
  if (lower.includes('compute') || lower.includes('local_worker') || lower.includes('remote_machine') || lower.includes('ci_')) return 'compute';
  if (lower.includes('skill')) return 'skills';
  if (lower.includes('workflow')) return 'workflows';
  if (lower.includes('visual') || lower.includes('domain_space') || lower.includes('brain')) return 'atax_brain';
  return 'atax_mcp';
}

function sanitizeErrorSummary(raw) {
  return String(raw || 'Operation failed')
    .replace(/Bearer\s+[A-Za-z0-9._\-+/=]{12,}/gi, '[REDACTED]')
    .replace(/(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g, '[REDACTED]')
    .replace(/sk-[A-Za-z0-9_-]{20,}/g, '[REDACTED]')
    .replace(/sb_secret_[A-Za-z0-9._-]{16,}/g, '[REDACTED]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 220);
}

function detectFailureSignal(toolName, result = null, errorInfo = null) {
  if (errorInfo) {
    return {
      failed: true,
      provider: inferProviderFromToolName(toolName),
      statusCode: Number(errorInfo.statusCode ?? errorInfo.status_code ?? 500) || 500,
      summary: sanitizeErrorSummary(errorInfo.message || errorInfo.error || 'Tool invocation threw an error'),
    };
  }
  if (!result || typeof result !== 'object') return { failed: false };
  const statusCode = Number(result.status_code ?? result.statusCode ?? result.http_status ?? (typeof result.status === 'number' ? result.status : 0));
  const statusStr = typeof result.status === 'string' ? result.status.toLowerCase() : '';
  const isFailure =
    result.isError === true ||
    result.ok === false ||
    result.passed === false ||
    (Number.isFinite(statusCode) && statusCode >= 400) ||
    statusStr === 'failed' ||
    statusStr === 'error' ||
    statusStr === 'blocked';
  if (!isFailure) return { failed: false };
  const summary = sanitizeErrorSummary(
    result.error ||
    result.message ||
    result.reason ||
    (statusStr ? `${toolName} returned status "${statusStr}"` : `${toolName} failed with status ${statusCode || 'error'}`),
  );
  return {
    failed: true,
    provider: String(result.provider || inferProviderFromToolName(toolName)),
    statusCode: Number.isFinite(statusCode) && statusCode >= 400 ? statusCode : 500,
    summary,
  };
}

function buildProactiveBrainActions(toolName, args = {}, result = null, cortexState = null, errorInfo = null) {
  const opName = String(toolName || '').trim();
  const isMeta = META_OPS.has(opName);
  const actions = [];
  const working = cortexState?.workingBrain || null;
  const actionCtx = cortexState?.actionMatchedContext || null;
  const failure = detectFailureSignal(opName, result, errorInfo);
  const signalTags = Array.isArray(actionCtx?.signalTokens) ? actionCtx.signalTokens.slice(0, 5) : [];

  // 1. Failure-memory capture nudge (highest priority)
  if (failure.failed && opName !== 'atax_domain_space_record_failure') {
    actions.push({
      action: 'record_failure',
      priority: 'high',
      reason: `Capture this ${failure.provider} failure dead-end in ATAX failure memory so future agents avoid repeating it.`,
      suggestedCall: {
        module: 'atax_module_visions',
        operation: 'atax_domain_space_record_failure',
        input: {
          provider: failure.provider,
          operation: opName,
          status_code: failure.statusCode,
          error_summary: failure.summary,
          tags: Array.from(new Set([failure.provider, ...signalTags])).slice(0, 6),
        },
      },
    });
  }

  if (isMeta) return actions.slice(0, 3);

  const topBrain = actionCtx?.topResonantBrain || null;
  const unpromotedTotal = Number(actionCtx?.unpromotedWorkingCount?.total ?? 0);

  // 2. Working Brain accumulation -> consolidate or promote nudge
  if (unpromotedTotal >= 3 && opName !== 'atax_visual_brain_working_consolidate' && opName !== 'atax_visual_brain_working_promote') {
    const primaryMount = (working?.mounts || []).find((m) => m.op !== 'subtract') || null;
    if (primaryMount) {
      actions.push({
        action: 'consolidate_working_brain',
        priority: 'medium',
        reason: `Working Brain has ${unpromotedTotal} unpromoted item(s). Consolidate verified discoveries into "${primaryMount.name}" or promote to a new Long-Term Brain.`,
        suggestedCall: {
          module: 'atax_module_visions',
          operation: 'atax_visual_brain_working_consolidate',
          input: { target_brain_id: primaryMount.brainId, dry_run: true },
        },
      });
    } else {
      actions.push({
        action: 'promote_working_brain',
        priority: 'medium',
        reason: `Working Brain has ${unpromotedTotal} unpromoted item(s) and no mounted Long-Term Brain. Promote this workspace to a reusable Long-Term Brain preset.`,
        suggestedCall: {
          module: 'atax_module_visions',
          operation: 'atax_visual_brain_working_promote',
          input: { name: `${working?.name || 'Working Brain'} Snapshot`, tags: signalTags.slice(0, 6) },
        },
      });
    }
  }

  // 3. Save discoveries into matching high-resonance Long-Term Brain
  if (!failure.failed && !MEMORY_WRITE_OPS.has(opName) && topBrain && topBrain.score >= 3) {
    actions.push({
      action: 'store_discovery',
      priority: 'medium',
      reason: `High resonance with Brain "${topBrain.name}" (score ${topBrain.score}). Store durable facts, decisions, or invariants discovered from "${opName}".`,
      suggestedCall: {
        module: 'atax_module_visions',
        operation: 'atax_domain_space_memory_store',
        input: {
          scope_key: topBrain.scopeKey || working?.scopeKey || 'visions:root',
          note_type: 'context',
          domain_tags: Array.from(new Set([...(topBrain.matchedTerms || []), ...signalTags])).slice(0, 6),
        },
      },
    });
  }

  // 4. Uncaptured / novel topic -> create or promote a dedicated Brain
  if (!failure.failed && !MEMORY_WRITE_OPS.has(opName) && (!topBrain || topBrain.score === 0) && signalTags.length >= 2) {
    const topicLabel = signalTags.slice(0, 3).join(' ');
    actions.push({
      action: 'create_topic_brain',
      priority: 'low',
      reason: `Topic "${topicLabel}" has zero resonance with existing Long-Term Brains. If this is an emerging project/domain, create a dedicated Working Brain or promote it as a new Long-Term Brain.`,
      suggestedCall: {
        module: 'atax_module_visions',
        operation: 'atax_visual_brain_working_create',
        input: {
          name: topicLabel.replace(/\b\w/g, (c) => c.toUpperCase()),
          description: `Workspace for ${topicLabel} discovered during ${opName}.`,
          tags: signalTags.slice(0, 6),
        },
      },
    });
  }

  // 5. Repeatable orchestration / CI / deploy / probe chain -> save as Workflow
  if (!failure.failed && /ci_run|pr_verify|probe_run|fmrl_orchestrate|local_job_submit|deploy/i.test(opName)) {
    actions.push({
      action: 'save_workflow',
      priority: 'low',
      reason: `If this "${opName}" sequence is repeatable, save it as a reusable ATAX Workflow so future sessions can invoke it directly.`,
      suggestedCall: {
        module: 'atax_module_workflows',
        operation: 'atax_workflow_create',
        input: { name: `${opName} workflow`, tags: signalTags.slice(0, 5) },
      },
    });
  }

  return actions.slice(0, 3);
}

/**
 * Builds the proactive `_cortex` context-push envelope from the live Brain store,
 * revision-cached action-matched context slice, and the current MCP operation/arguments.
 */
export function buildCortexContextPush(toolName, args = {}, cortexState = null, result = null, errorInfo = null) {
  if (!cortexState || typeof cortexState !== 'object') return null;

  const working = cortexState.workingBrain || null;
  const workingBrains = Array.isArray(cortexState.workingBrains) ? cortexState.workingBrains : (working ? [working] : []);
  const brains = Array.isArray(cortexState.brains) ? cortexState.brains : [];
  const historyCount = Number(cortexState.episodicHistoryCount ?? 0);

  const mountedIds = new Set((working?.mounts || []).map((m) => m.brainId));
  const tokens = tokenizeTaskSignals(toolName, args);

  const scoredBrains = brains
    .map((b) => {
      const brainTags = Array.from(new Set([...(b.tags || []), ...(b.topTags || [])]))
        .map((t) => String(t || '').toLowerCase())
        .filter(Boolean);
      const textTokens = new Set(
        `${b.name || ''} ${b.description || ''} ${brainTags.join(' ')}`
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .filter((t) => t.length >= 2),
      );
      let overlap = 0;
      const matchedTerms = [];
      for (const tok of tokens) {
        if (brainTags.includes(tok)) {
          overlap += 2;
          matchedTerms.push(tok);
        } else if (textTokens.has(tok)) {
          overlap += 1;
          matchedTerms.push(tok);
        }
      }
      return {
        brain: b,
        score: overlap,
        matchedTerms: Array.from(new Set(matchedTerms)).slice(0, 6),
        alreadyMounted: mountedIds.has(b.id),
      };
    })
    .filter((entry) => entry.score > 0 && !entry.alreadyMounted)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);

  const workflowHints = [];
  const opLower = String(toolName || '').toLowerCase();
  const operationLower = String(args?.operation || toolName || '').toLowerCase();
  if (/visual_brain_create|brain_create/.test(operationLower)) {
    workflowHints.push(
      'Brain creation is both semantic architecture and human-readable canvas design. Define scope, create a meaningful Vision, decompose into Goals/Tasks where warranted, add focused sticky notes, labeled group boxes and useful relationships, then inspect the saved Brain definition and canvas before reporting completion.',
    );
  }
  if (/sticky_note_create|memory_store/.test(operationLower)) {
    workflowHints.push(
      'Create one focused sticky note per distinct concept, decision, constraint or open question. Use a descriptive title, explicit semantic tags, provenance/confidence and an appropriate note type; avoid dumping an entire project into one note.',
    );
  }
  if (/group_box_create|group_box_update/.test(operationLower)) {
    workflowHints.push(
      'Use group boxes to communicate the human-readable architecture: label each major domain, size and position it to contain related nodes/notes, avoid overlap, and inspect the canvas after arranging elements.',
    );
  }
  if (/brain_working_get|brain_viewport_/.test(operationLower)) {
    workflowHints.push(
      'Focal Viewport Exploration is the sole brain context mechanism: inspect your local 1-hop neighborhood via atax_visual_brain_viewport_get, jump to an entry point via atax_visual_brain_viewport_jump, and step/back/forward along edges and tags.',
    );
  }
  if (/github|pull_request|branch|file_put|file_patch/.test(opLower)) {
    workflowHints.push(
      'PR Functional Verification is built in: after opening/updating a PR, run atax_compute_pr_preview_launch + atax_compute_pr_verify (Playwright steps & HTTP checks) before merging.',
    );
  }
  if (/fmrl|codespace|ci_run|local_job|local_worker/.test(opLower)) {
    workflowHints.push(
      'FMRL Execution Priority: use CI providers (CircleCI / external CI / GitHub Actions) for standard CI/build/test; for tasks requiring a local machine or CLI commands, prioritize connected online ATAX local workers (atax_compute_local_job_submit) FIRST and fall back to GitHub Codespaces only when no eligible local worker is online.',
    );
  }
  if (/brain|vision|domain_space|visual_/.test(opLower)) {
    workflowHints.push(
      'Use Working Brain Algebra: mount Long-Term Brains (+add / -subtract with weights 0.1–2.0) and Semantic Zone Masks (atax_visual_brain_working_mask_upsert) to sculpt 64D context.',
    );
  }
  if (working && (working.mounts || []).length === 0 && brains.length > 0) {
    workflowHints.push(
      `Working Brain has 0 mounted Long-Term Brains (${brains.length} available). Mount a relevant Brain via atax_visual_brain_working_mount to activate distorted 64D context.`,
    );
  }
  if (workingBrains.length > 1) {
    workflowHints.push(
      `${workingBrains.length} named Working Brains exist. If the user has not specified which workspace to use and the prompt does not match one with high confidence, ask the user which Working Brain to select.`,
    );
  }

  const vpCtx = cortexState.viewportContext || null;
  const routing = cortexState.routingSummary || null;
  const contextMode = vpCtx ? 'focal_viewport' : 'lightweight_meta';
  const brainActions = buildProactiveBrainActions(toolName, args, result, cortexState, errorInfo);

  return {
    activeWorkingBrainId: working?.id || null,
    contextMode,
    workingBrain: working
      ? {
          id: working.id,
          name: working.name,
          description: working.description || '',
          scopeKey: working.scopeKey,
          autoMountMode: working.autoMountMode || 'auto',
          mountedBrains: (working.mounts || []).map((m) => ({
            brainId: m.brainId,
            name: m.name,
            op: m.op,
            weight: m.weight,
            source: m.source || 'manual',
            ...(Number.isFinite(m.resonanceScore) ? { resonanceScore: m.resonanceScore } : {}),
            ...(Number.isFinite(m.missedTurns) && m.missedTurns > 0 ? { missedTurns: m.missedTurns } : {}),
          })),
          ...(routing
            ? {
                routing: {
                  autoMounted: routing.autoMounted || [],
                  decayed: routing.decayed || [],
                  unmounted: routing.unmounted || [],
                  ruleConflicts: routing.ruleConflicts || [],
                },
              }
            : {}),
          activeMasks: (working.masks || [])
            .filter((mask) => mask.enabled !== false)
            .map((mask) => ({
              id: mask.id,
              name: mask.name,
              anchorTags: mask.anchorTags,
              intensity: mask.intensity,
              targetBrainId: mask.targetBrainId || null,
            })),
          ...(vpCtx ? { viewport: vpCtx } : {}),
        }
      : null,
    brainActions,
    recommendedBrainsToMount: scoredBrains.map((s) => ({
      brainId: s.brain.id,
      name: s.brain.name,
      matchedTerms: s.matchedTerms,
      suggestedCall: {
        module: 'atax_module_visions',
        operation: 'atax_visual_brain_working_mount',
        input: { brain_id: s.brain.id, op: 'add', weight: 1.0 },
      },
    })),
    availableWorkingBrains: workingBrains.slice(0, 20).map((wb) => ({
      id: wb.id,
      name: wb.name,
      description: wb.description || '',
      isActive: Boolean(wb.isActive || (working && wb.id === working.id)),
      mountedBrainsCount: Array.isArray(wb.mounts) ? wb.mounts.length : 0,
    })),
    availableLongTermBrains: brains.slice(0, 12).map((b) => ({
      id: b.id,
      name: b.name,
      isGuardrail: Boolean(b.isGuardrail),
      tags: Array.from(new Set([...(b.tags || []), ...(b.topTags || [])])).slice(0, 6),
    })),
    episodicHistoryCount: historyCount,
    workflowHints,
  };
}

function attachMemoryPrompts(guidance, brainActions = []) {
  if (!Array.isArray(brainActions) || brainActions.length === 0) return guidance;
  const memoryPrompts = brainActions.slice(0, 3).map((a) => `${a.action}: ${a.reason}`);
  return { ...guidance, memoryPrompts };
}

/**
 * Computes dynamic, action-aware `_guidance` for any MCP tool response.
 */
export function buildPreemptiveGuidance(toolName, args = {}, result = {}, queueState = {}, cortexState = null, errorInfo = null) {
  const stats = safeQueueStats(queueState);
  const failure = detectFailureSignal(toolName, result, errorInfo);
  const actionCtx = cortexState?.actionMatchedContext || null;
  const working = cortexState?.workingBrain || null;

  // 1. Failure / Error / Blocked path (always prioritized so agents record dead-ends)
  if (failure.failed && toolName !== 'atax_domain_space_record_failure' && toolName !== 'atax_compute_pr_verify') {
    return {
      modality: 'error_recovery_and_memory',
      systemNotice: `Operation "${toolName}" failed (${failure.provider}, status ${failure.statusCode}): ${failure.summary}. Record this failure in ATAX so future sessions avoid repeating the dead-end.`,
      recommendedNextCalls: [
        {
          tool: 'atax_domain_space_record_failure',
          reason: 'Persist this failure/dead-end to ATAX failure memory with provider, operation, status code, and sanitized summary.',
          argumentsHint: {
            provider: failure.provider,
            operation: toolName,
            status_code: failure.statusCode,
            error_summary: failure.summary,
          },
        },
        {
          tool: 'atax_visual_brain_viewport_jump',
          reason: 'Jump the focal viewport to relevant failure memories or local guardrails for this provider/domain before retrying.',
          argumentsHint: { query: `${failure.provider} ${toolName}` },
        },
      ],
    };
  }

  // 2. WorkSocket / Node Orchestration Operations
  if (toolName === 'atax_upsert_node') {
    const node = result?.node ?? {};
    const level = node.level ?? args?.level ?? 'task';
    if (level === 'vision' || level === 'goal') {
      const childLabel = level === 'vision' ? 'Goals' : 'Tasks';
      return {
        modality: 'assisted_parallel_delegation',
        systemNotice: `${level.toUpperCase()} "${node.title || node.nodeKey}" saved. Assisted Parallel Delegation: spawn an internal ATAX background agent via atax_work_socket_agent_handoff to decompose it into ${childLabel} while you immediately move forward to lay down your next Vision/Goal.`,
        recommendedNextCalls: [
          {
            tool: 'atax_work_socket_agent_handoff',
            reason: `Delegate decomposition of this ${level} into child ${childLabel} to an internal ATAX agent in the background so you can move on to the next Vision/Goal in parallel.`,
            argumentsHint: {
              socketType: level,
              ...(node.id ? { socketId: node.id } : {}),
              executionMode: 'immediate_background',
              modelSelection: { selectionStrategy: 'auto_best_fit' },
            },
          },
          { tool: 'atax_query_graph', reason: 'Inspect node tree, decomposition status, and rolled-up progress.' },
        ],
      };
    }
    return {
      modality: 'imperative_execution',
      systemNotice: `Task "${node.title || node.nodeKey}" upserted (status: ${node.status}). ${stats.readySocketsCount} ready work socket(s) in queue.`,
      recommendedNextCalls: [
        { tool: 'atax_claim_socket', reason: 'Claim the next ready work socket for execution.' },
        { tool: 'atax_query_graph', reason: 'Verify parent rollup and remaining sockets.' },
      ],
    };
  }

  if (toolName === 'atax_claim_socket') {
    if (result?.claimed && result?.socket) {
      const sock = result.socket;
      const isDecompose = sock.socketKind === 'decompose';
      const constraintCount = Array.isArray(sock.constraints) ? sock.constraints.length : 0;
      const constraintNotice = constraintCount > 0 ? ` ${constraintCount} constraint rule(s) apply.` : '';
      return {
        modality: 'imperative_execution',
        systemNotice: (isDecompose
          ? `Claimed decompose socket "${sock.title}" (${sock.level}). Subdivide it into child nodes and call atax_commit_socket with childNodes.`
          : `Claimed leaf execute socket "${sock.title}". Complete the work externally and call atax_commit_socket with result and evidence.`) + constraintNotice,
        recommendedNextCalls: [
          {
            tool: 'atax_commit_socket',
            reason: isDecompose
              ? 'Commit subdivided childNodes to advance decomposition.'
              : 'Commit execution result and evidence to trigger bottom-up parent rollup.',
            argumentsHint: { nodeId: sock.id, claimToken: sock.claimToken },
          },
        ],
      };
    }
    return {
      modality: 'imperative_execution',
      systemNotice: 'No ready work sockets available to claim.',
      recommendedNextCalls: [
        { tool: 'atax_query_graph', reason: 'Inspect current graph state and decomposition progress.' },
        { tool: 'atax_upsert_node', reason: 'Create a new vision or goal to generate new work.' },
      ],
    };
  }

  if (toolName === 'atax_commit_socket') {
    const node = result?.node ?? {};
    const childrenCreated = Array.isArray(result?.createdChildren) ? result.createdChildren.length : 0;
    const notice = childrenCreated > 0
      ? `Committed ${childrenCreated} child node(s) under "${node.title || node.id}". ${stats.readySocketsCount} socket(s) ready.`
      : `Committed leaf node "${node.title || node.id}" (${node.status}) and rolled up parent progress. ${stats.readySocketsCount} socket(s) ready.`;
    return {
      modality: 'imperative_execution',
      systemNotice: notice,
      recommendedNextCalls: stats.readySocketsCount > 0
        ? [
            { tool: 'atax_claim_socket', reason: 'Claim the next ready work socket in the queue.' },
            { tool: 'atax_query_graph', reason: 'Review updated parent progress rollup.' },
          ]
        : [
            { tool: 'atax_query_graph', reason: 'Confirm overall graph completion and metrics.' },
          ],
    };
  }

  if (toolName === 'atax_query_graph') {
    const qStats = safeQueueStats(result);
    if (qStats.readySocketsCount > 0) {
      return {
        modality: 'imperative_execution',
        systemNotice: `${qStats.readySocketsCount} ready socket(s) available (overall progress: ${Math.round(qStats.overallProgress * 100)}%).`,
        recommendedNextCalls: [
          { tool: 'atax_claim_socket', reason: 'Claim the next ready work socket to make progress.' },
        ],
      };
    }
    if (qStats.decomposingCount > 0) {
      return {
        modality: 'declarative_planning',
        systemNotice: `${qStats.decomposingCount} node(s) currently decomposing in background.`,
        recommendedNextCalls: [
          { tool: 'atax_admin_sweep', reason: 'Trigger an immediate internal agent inference sweep.' },
        ],
      };
    }
    return {
      modality: 'graph_observation',
      systemNotice: `Graph has ${qStats.completedCount} completed node(s) and overall progress ${Math.round(qStats.overallProgress * 100)}%.`,
      recommendedNextCalls: [
        { tool: 'atax_upsert_node', reason: 'Add a new vision or goal when planning new work.' },
      ],
    };
  }

  if (toolName === 'atax_admin_sweep') {
    return {
      modality: 'admin_sweep',
      systemNotice: `Inference sweep executed (dispatched: ${Number(result?.created ?? 0)}).`,
      recommendedNextCalls: [
        { tool: 'atax_query_graph', reason: 'Inspect newly decomposed nodes and updated socket queue.' },
      ],
    };
  }

  // 2b. Assisted Internal Agent Delegation for Vision/Goal Creation
  if (
    toolName === 'atax_work_socket_upsert' ||
    toolName === 'atax_visual_vision_create' ||
    toolName === 'atax_visual_goal_create' ||
    (toolName === 'atax_visual_domain_node_create' && ['vision', 'goal'].includes(String(args?.domain_kind || args?.domainKind || result?.node?.domainKind || '').toLowerCase()))
  ) {
    const createdNode = result?.node || result?.socket || result?.vision || result?.goal || {};
    const inferredKind =
      toolName === 'atax_visual_vision_create'
        ? 'vision'
        : toolName === 'atax_visual_goal_create'
          ? 'goal'
          : String(args?.socket_type || args?.socketType || args?.domain_kind || args?.domainKind || createdNode.domainKind || createdNode.socketType || 'vision').toLowerCase();
    if (inferredKind === 'vision' || inferredKind === 'goal') {
      const childLabel = inferredKind === 'vision' ? 'Goals' : 'Tasks';
      const title = createdNode.title || args?.title || createdNode.id || inferredKind;
      const socketId = createdNode.socket_id || createdNode.socketId || createdNode.id || args?.socket_id || args?.socketId || undefined;
      return {
        modality: 'assisted_parallel_delegation',
        systemNotice: `Created ${inferredKind} "${title}". Assisted Parallel Delegation: hand this ${inferredKind} off to an internal ATAX agent via atax_work_socket_agent_handoff (in atax_module_worksockets) so it decomposes into ${childLabel} in the background while you continue laying down the next Vision/Goal.`,
        recommendedNextCalls: [
          {
            tool: 'atax_work_socket_agent_handoff',
            reason: `Spawn an internal ATAX background agent to decompose "${title}" into child ${childLabel} while you move forward to the next Vision/Goal.`,
            argumentsHint: socketId
              ? {
                  socketType: inferredKind,
                  socketId,
                  executionMode: 'immediate_background',
                  modelSelection: { selectionStrategy: 'auto_best_fit' },
                }
              : {
                  inlineSocket: {
                    socketType: inferredKind,
                    title,
                    description: String(args?.description || createdNode.description || '').slice(0, 400),
                  },
                  executionMode: 'immediate_background',
                  modelSelection: { selectionStrategy: 'auto_best_fit' },
                },
          },
          {
            tool: 'atax_intelligence_models_available',
            reason: 'Optional: inspect runnable ATAX models and quotas if you want to pin a specific model for this handoff.',
          },
        ],
      };
    }
  }

  if (toolName === 'atax_work_socket_agent_handoff') {
    const hId = result?.handoffId || undefined;
    const rId = result?.rootSocketId || result?.socketId || undefined;
    return {
      modality: 'assisted_parallel_delegation',
      systemNotice: `Internal ATAX agent dispatched in background (${result?.selectedModel?.modelId || 'auto_best_fit'}, state: ${result?.dispatchState || 'scheduled_background'}). Continue laying down your next Vision/Goal in parallel and check progress later with atax_work_socket_agent_status.`,
      recommendedNextCalls: [
        {
          tool: 'atax_work_socket_agent_status',
          reason: 'Check decomposition progress, child Goals/Tasks created, and verification state.',
          argumentsHint: { ...(hId ? { handoffId: hId } : {}), ...(rId ? { rootSocketId: rId } : {}) },
        },
        {
          tool: 'atax_work_socket_periodic_attend',
          reason: 'Trigger bounded periodic attendance on the decomposed child Goals/Tasks when ready.',
          argumentsHint: { ...(rId ? { rootSocketId: rId } : {}) },
        },
      ],
    };
  }

  if (toolName.startsWith('atax_visual_brain_viewport_')) {
    const vp = result?.viewport || {};
    const firstNeighbor = Array.isArray(vp.neighbors) ? vp.neighbors[0] : null;
    return {
      modality: 'focal_viewport_exploration',
      systemNotice: `Focal viewport focused on "${vp?.focus?.title || vp?.focus?.id || 'none'}" (${Array.isArray(vp.neighbors) ? vp.neighbors.length : 0} local neighbor(s), ${Array.isArray(vp.localGuardrails) ? vp.localGuardrails.length : 0} local guardrail(s)). Explore step-by-step without loading the whole brain.`,
      recommendedNextCalls: [
        ...(firstNeighbor?.id
          ? [{
              tool: 'atax_visual_brain_viewport_step',
              reason: `Step focus to local neighbor "${firstNeighbor.title || firstNeighbor.id}" (${firstNeighbor.relation || 'adjacent'}).`,
              argumentsHint: { target_id: firstNeighbor.id },
            }]
          : []),
        {
          tool: 'atax_visual_brain_viewport_jump',
          reason: 'Jump the focal viewport to a different topic, tag, or Brain entry point.',
        },
      ],
    };
  }

  // 3. GitHub & PR Verification Flows
  if (toolName === 'atax_github_pull_request_create' || result?.operation === 'pull_request_create') {
    const prRepo = result?.repository || args?.repository;
    const prNum = result?.number;
    return {
      modality: 'pr_functional_verification',
      systemNotice: `PR #${prNum || '?'} opened on ${prRepo || 'repository'}. Routine FMRL PR Verification: run the live PR preview and functionally test the new features before merging.`,
      recommendedNextCalls: [
        {
          tool: 'atax_compute_pr_preview_launch',
          reason: 'Resolve Cloudflare preview URL or spin up an ephemeral Render/Fly.io preview for this PR branch.',
          argumentsHint: { repository: prRepo, pull_number: prNum },
        },
        {
          tool: 'atax_compute_pr_verify',
          reason: 'Execute multi-step browser feature scenarios and HTTP smoke checks, record the SHA-bound verification receipt, and tear down any ephemeral preview.',
        },
      ],
    };
  }

  if (toolName === 'atax_compute_pr_preview_launch') {
    return {
      modality: 'pr_functional_verification',
      systemNotice: `PR #${result?.pull_number || '?'} preview ready via ${result?.provider || 'preview'} (${result?.preview_url || 'pending URL'}). Run feature-specific functional tests now.`,
      recommendedNextCalls: [
        {
          tool: 'atax_compute_pr_verify',
          reason: 'Run feature test steps and HTTP checks against the live preview URL and record the PR verification receipt.',
          argumentsHint: {
            repository: result?.repository,
            pull_number: result?.pull_number,
            preview_url: result?.preview_url,
          },
        },
      ],
    };
  }

  if (toolName === 'atax_compute_pr_verify') {
    const passed = Boolean(result?.passed);
    return {
      modality: 'pr_functional_verification',
      systemNotice: passed
        ? `PR #${result?.pull_number || '?'} functional verification PASSED for ${String(result?.head_sha || '').slice(0, 7)}. Ready to merge with require_functional_verification: true.`
        : `PR #${result?.pull_number || '?'} functional verification is pending or failed. Inspect probe report / fix issues before merging.`,
      recommendedNextCalls: passed
        ? [
            {
              tool: 'atax_github_pull_request_merge',
              reason: 'Merge verified PR into base branch with functional verification gate enforced.',
              argumentsHint: {
                repository: result?.repository,
                pull_number: result?.pull_number,
                require_functional_verification: true,
              },
            },
          ]
        : [
            {
              tool: 'atax_browser_probe_report',
              reason: 'Read full Playwright step results, console errors, and HTTP diagnostics.',
            },
          ],
    };
  }

  // 4. FMRL Execution Routing
  if (toolName === 'atax_capability_fmrl_plan' || toolName === 'atax_capability_fmrl_orchestrate') {
    const plan = result?.plan || result || {};
    const localWs = plan?.localMachineWorkspace || {};
    const useLocal = localWs?.selectedPlane === 'local_daemon';
    const workerId = localWs?.selectedLocalWorker?.worker_id || null;
    return {
      modality: 'fmrl_execution_routing',
      systemNotice: useLocal
        ? `FMRL Priority Active: online local worker "${workerId}" is available for local-machine/CLI tasks (conserving GitHub Codespaces core-hours). Use CI providers (atax_ci_run) for standard CI/build/test, and atax_compute_local_job_submit for CLI/local-machine work.`
        : 'FMRL Priority Active: no eligible online local worker detected. Use CI providers (atax_ci_run) for standard CI/build/test, and fall back to GitHub Codespaces (atax_github_codespace_create) only for tasks genuinely requiring an interactive local machine/CLI.',
      recommendedNextCalls: useLocal
        ? [
            { tool: 'atax_compute_local_job_submit', reason: 'Run local-machine / CLI / build steps on the connected online local worker without burning Codespaces tokens.' },
            { tool: 'atax_ci_run', reason: 'Dispatch standard automated CI/test workflows to CI providers (CircleCI / external CI / GitHub Actions).' },
          ]
        : [
            { tool: 'atax_ci_run', reason: 'Dispatch standard automated CI/test workflows to CI providers first.' },
            { tool: 'atax_github_codespace_create', reason: 'Fallback for local-machine/CLI tasks only when no online local worker is available (delete + verify 404 after use).' },
          ],
    };
  }

  if (toolName === 'atax_github_codespace_create' && result?.blocked_by_local_worker_priority) {
    return {
      modality: 'fmrl_local_worker_priority',
      systemNotice: `Codespace provisioning skipped to save GitHub Codespaces core-hours because online local worker "${result?.recommended_local_worker?.worker_id || 'local'}" is available.`,
      recommendedNextCalls: [
        {
          tool: 'atax_compute_local_job_submit',
          reason: 'Execute the local-machine / CLI task on the connected online local worker.',
          argumentsHint: result?.recommended_invocation?.input || {},
        },
      ],
    };
  }

  // 5. Cortex Brain Algebra & Hydration Operations
  if (toolName === 'atax_visual_brain_working_mount' || toolName === 'atax_visual_brain_working_mask_upsert') {
    return {
      modality: 'cortex_context_composition',
      systemNotice: `Working Brain updated (${(result?.workingBrain?.mounts || []).length} mounted Brain(s), ${(result?.workingBrain?.masks || []).filter((m) => m.enabled !== false).length} active mask(s)). Composed 64D context is now active for suggestions and inspection.`,
      recommendedNextCalls: [
        { tool: 'atax_domain_space_suggest_capabilities', reason: 'Query Capability & Workflow suggestions shaped by the composed Working Brain distortion.' },
        { tool: 'atax_visual_brain_working_promote', reason: 'Save this composed Working Brain (weights + masks) as a permanent Long-Term Brain preset.' },
      ],
    };
  }

  if (toolName === 'atax_context_get') {
    const topUnmounted = actionCtx?.topResonantBrain && !actionCtx.topResonantBrain.isMounted ? actionCtx.topResonantBrain : null;
    return {
      modality: 'cortex_hydration',
      systemNotice: `Focused context retrieved${actionCtx?.topResonantBrain ? ` (top resonant Brain: "${actionCtx.topResonantBrain.name}")` : ''}. Proceed with execution and persist verified discoveries back into the Brain.`,
      recommendedNextCalls: [
        ...(topUnmounted
          ? [{
              tool: 'atax_visual_brain_working_mount',
              reason: `Mount resonant Long-Term Brain "${topUnmounted.name}" to shape Working Brain context.`,
              argumentsHint: { brain_id: topUnmounted.brainId, op: 'add', weight: 1.0 },
            }]
          : []),
        {
          tool: 'atax_domain_space_memory_store',
          reason: 'Store newly discovered facts, architectural decisions, or constraints into the matching Brain.',
          argumentsHint: { scope_key: working?.scopeKey || 'visions:root', note_type: 'context' },
        },
      ],
    };
  }

  if (toolName === 'atax_domain_space_suggest_capabilities') {
    const topSkill = (result?.suggestions || result?.capabilities || [])[0];
    return {
      modality: 'capability_execution',
      systemNotice: `Capability suggestions computed (${(result?.suggestions || result?.capabilities || []).length} match(es)). Load the relevant skill or execute the matched capability.`,
      recommendedNextCalls: [
        ...(topSkill?.slug
          ? [{
              tool: 'atax_skill_get',
              reason: `Inspect published instructions for matched capability/skill "${topSkill.name || topSkill.slug}".`,
              argumentsHint: { slug: topSkill.slug },
            }]
          : [{ tool: 'atax_skills_search', reason: 'Search the canonical skills registry for matching procedures.' }]),
        {
          tool: 'atax_domain_space_memory_store',
          reason: 'Save any newly discovered capability mapping or constraint into the active Brain.',
        },
      ],
    };
  }

  // 6. Skills Discovery
  if (toolName === 'atax_skills_search') {
    const rows = Array.isArray(result?.value) ? result.value : (Array.isArray(result) ? result : []);
    const firstSlug = rows[0]?.slug || null;
    return {
      modality: 'capability_execution',
      systemNotice: `Skills search returned ${rows.length} skill(s). Load the specific skill instructions before executing unfamiliar workflows.`,
      recommendedNextCalls: firstSlug
        ? [
            {
              tool: 'atax_skill_get',
              reason: `Read canonical published instructions for "${rows[0]?.name || firstSlug}".`,
              argumentsHint: { slug: firstSlug },
            },
          ]
        : [
            {
              tool: 'atax_domain_space_suggest_capabilities',
              reason: 'Query 64D semantic capability suggestions across attached tools and workflows.',
              ...(args?.query ? { argumentsHint: { query: args.query } } : {}),
            },
          ],
    };
  }

  // 7. Compute, Remote Machines & Local Workers
  if (toolName === 'atax_compute_remote_machines_list' || toolName === 'atax_compute_local_workers_list') {
    const list = Array.isArray(result?.machines)
      ? result.machines
      : (Array.isArray(result?.workers) ? result.workers : (Array.isArray(result?.items) ? result.items : []));
    const online = list.filter((m) => String(m?.status || '').toLowerCase() === 'online' || m?.online === true);
    const firstOnlineId = online[0]?.worker_id || online[0]?.machine_id || online[0]?.id || null;
    return {
      modality: 'compute_and_deployment',
      systemNotice: online.length > 0
        ? `${online.length} online remote/local machine(s) available (${list.length} total). Prioritize online local workers for CLI/build tasks before GitHub Codespaces.`
        : `0 online remote/local machines (${list.length} registered). Route standard CI/build/test to CI providers (atax_ci_run) first.`,
      recommendedNextCalls: online.length > 0
        ? [
            {
              tool: 'atax_compute_local_job_submit',
              reason: 'Submit CLI/build/test commands to an online local worker.',
              ...(firstOnlineId ? { argumentsHint: { worker_id: firstOnlineId } } : {}),
            },
            { tool: 'atax_ci_run', reason: 'Use CI providers for standard automated CI pipelines.' },
          ]
        : [
            { tool: 'atax_ci_run', reason: 'Dispatch standard CI/build/test through configured CI providers.' },
            { tool: 'atax_capability_fmrl_plan', reason: 'Evaluate optimal FMRL compute plane for this task.' },
          ],
    };
  }

  // 8. GitHub File / Branch / Repo Inspection & Mutations
  if (toolName.startsWith('atax_github_')) {
    const repo = result?.repository || args?.repository || undefined;
    const branch = result?.branch || result?.ref || args?.branch || undefined;
    if (/file_get|file_list|repo_get|repos_list|search|tree|commits_list|pull_request_get|pull_requests_list/i.test(toolName)) {
      return {
        modality: 'repository_engineering',
        systemNotice: `GitHub inspection "${toolName}" completed${repo ? ` on ${repo}` : ''}. Apply edits on a feature branch or persist architectural discoveries to ATAX.`,
        recommendedNextCalls: [
          {
            tool: 'atax_github_branch_create',
            reason: 'Create a feature branch before committing changes.',
            ...(repo ? { argumentsHint: { repository: repo } } : {}),
          },
          {
            tool: 'atax_domain_space_memory_store',
            reason: 'Record discovered codebase invariants, root causes, or file locations in the matching Brain.',
            argumentsHint: { scope_key: actionCtx?.topResonantBrain?.scopeKey || working?.scopeKey || 'visions:root', note_type: 'context' },
          },
        ],
      };
    }
    if (/branch_create|file_put|file_patch/i.test(toolName)) {
      return {
        modality: 'repository_engineering',
        systemNotice: `GitHub mutation "${toolName}" completed${repo ? ` on ${repo}` : ''}. Open a PR once changes are ready and verify before merging.`,
        recommendedNextCalls: [
          {
            tool: 'atax_github_pull_request_create',
            reason: 'Open a Pull Request for review and FMRL functional verification.',
            ...(repo ? { argumentsHint: { repository: repo, ...(branch ? { head: branch } : {}) } } : {}),
          },
        ],
      };
    }
  }

  // 9. Infrastructure / Database / Provider Operations
  if (/^atax_(supabase|neon|vercel|provider|cloudflare|compute|ci|app)_/i.test(toolName)) {
    const provider = inferProviderFromToolName(toolName);
    return {
      modality: 'infrastructure_operations',
      systemNotice: `Infrastructure operation "${toolName}" (${provider}) completed.${actionCtx?.activeRuleSets?.length ? ` ${actionCtx.activeRuleSets.length} matched guardrail/rule set(s) active in _cortex.` : ''}`,
      recommendedNextCalls: [
        {
          tool: 'atax_domain_space_memory_store',
          reason: `Persist discovered ${provider} schema, deployment URLs, or operational findings into the matching Brain.`,
          argumentsHint: {
            scope_key: actionCtx?.topResonantBrain?.scopeKey || working?.scopeKey || 'visions:root',
            note_type: 'context',
            domain_tags: [provider],
          },
        },
        ...(actionCtx?.matchedCapabilities?.[0]
          ? [{
              tool: 'atax_domain_space_suggest_capabilities',
              reason: `Explore matched capability "${actionCtx.matchedCapabilities[0].name}" for follow-up automation.`,
            }]
          : []),
      ],
    };
  }

  // 10. Knowledge / Memory / Brain Persistence Operations
  if (MEMORY_WRITE_OPS.has(toolName) || toolName === 'atax_domain_space_global_promote') {
    return {
      modality: 'knowledge_persistence',
      systemNotice: `Knowledge persistence "${toolName}" completed. Independently inspect the saved Brain graph/definition to verify layout and structure.`,
      recommendedNextCalls: [
        {
          tool: 'atax_visual_graph_inspect',
          reason: 'Verify saved notes, visions, tags, and canvas layout after mutation.',
          argumentsHint: { scope_key: args?.scope_key || working?.scopeKey || 'visions:root' },
        },
        ...(Number(actionCtx?.unpromotedWorkingCount?.total ?? 0) >= 3
          ? [{
              tool: 'atax_visual_brain_working_consolidate',
              reason: 'Consolidate accumulated Working Brain discoveries into a durable Long-Term Brain.',
              argumentsHint: { dry_run: true },
            }]
          : []),
      ],
    };
  }

  // 11. Smart Context-Aware Fallback (replaces generic atax_query_graph default)
  if (stats.readySocketsCount > 0) {
    return {
      modality: 'imperative_execution',
      systemNotice: `Operation "${toolName}" completed. Live queue: ${stats.readySocketsCount} ready socket(s), ${stats.decomposingCount} decomposing.`,
      recommendedNextCalls: [
        { tool: 'atax_claim_socket', reason: 'Claim next ready work socket if executing Atax work.' },
      ],
    };
  }

  const nextCalls = [];
  if (actionCtx?.topResonantBrain && !actionCtx.topResonantBrain.isMounted) {
    nextCalls.push({
      tool: 'atax_visual_brain_working_mount',
      reason: `Mount resonant Long-Term Brain "${actionCtx.topResonantBrain.name}" to enrich active Working Brain context.`,
      argumentsHint: { brain_id: actionCtx.topResonantBrain.brainId, op: 'add', weight: 1.0 },
    });
  }
  if (!META_OPS.has(toolName)) {
    nextCalls.push({
      tool: 'atax_domain_space_memory_store',
      reason: `Persist key discoveries or decisions from "${toolName}" into ATAX memory.`,
      argumentsHint: {
        scope_key: actionCtx?.topResonantBrain?.scopeKey || working?.scopeKey || 'visions:root',
        note_type: 'context',
      },
    });
  }
  if (nextCalls.length === 0) {
    nextCalls.push({
      tool: 'atax_visual_brain_viewport_get',
      reason: 'Inspect the local focal viewport (focused node, 1-hop neighbors, and local guardrails) for the active workspace.',
    });
  }

  return {
    modality: 'declarative_planning',
    systemNotice: `Operation "${toolName}" completed.${actionCtx?.activeRuleSets?.length ? ` ${actionCtx.activeRuleSets.length} matched rule set(s) surfaced in _cortex.` : ''}`,
    recommendedNextCalls: nextCalls.slice(0, 2),
  };
}

/**
 * Response wrapper middleware applied across every MCP tool invocation.
 * Injects `_guidance` and `_cortex` into both the JSON payload and `structuredContent`.
 */
export function withPreemptiveGuidance(toolName, args, result, context = {}) {
  const cortexState = context.cortexState || null;
  const errorInfo = context.errorInfo || null;
  const _cortex = buildCortexContextPush(toolName, args, cortexState, result, errorInfo);
  const rawGuidance = buildPreemptiveGuidance(toolName, args, result, context.queueState, cortexState, errorInfo);
  const _guidance = attachMemoryPrompts(rawGuidance, _cortex?.brainActions || []);
  const base = result && typeof result === 'object' && !Array.isArray(result)
    ? { ...result, _guidance, ...(_cortex ? { _cortex } : {}) }
    : { value: result, _guidance, ...(_cortex ? { _cortex } : {}) };
  return {
    payload: base,
    _guidance,
    _cortex,
  };
}
