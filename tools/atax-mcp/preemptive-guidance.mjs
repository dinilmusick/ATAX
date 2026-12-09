/**
 * Preemptive Documentation Middleware, Cortex Brain Context-Push Engine & Dual-Modality Server Instructions.
 * Wraps every MCP tool response with:
 *   - `_guidance`: dynamic workflow instructions tailored to the exact inner operation and live queue
 *   - `_cortex`: live Working Brain state (mounts, weights, masks, warped tags), task-matched
 *     Long-Term Brain recommendations, and domain workflow hints so MCP clients always connect
 *     with the right Brain and capabilities for their task.
 */

export const DUAL_MODALITY_INSTRUCTIONS =
  'ATAX is a Dual-Modality strategic substrate, Cortex Brain orchestrator, and work-socket engine. ' +
  '1) Declarative Planning: When the user discusses plans, architecture, or objectives, write only top-level `vision` and `goal` nodes via `atax_upsert_node` (with `autoDecompose: true`) and let Atax internal agents decompose and execute the tasks. Use `atax_query_graph` to inspect progress rollup. ' +
  '2) Imperative Execution: When the user asks to execute tasks or clear Atax work, loop through `atax_claim_socket` and `atax_commit_socket` to subdivide `decompose` sockets into child nodes or complete leaf `execute` sockets with results and evidence. ' +
  '3) Admin Sweep: Call `atax_admin_sweep` to trigger an immediate internal agent inference sweep outside the 4-hour cron schedule. ' +
  '4) Cortex & Working Brain Semantic Space Protocol: Every tool response injects the live `_cortex.workingBrain` context (active visions/goals with their proximity-bound capabilities and memories, active sticky-note memories & rule sets, voluntary wires, mounted Long-Term Brains, zone masks, and distorted 64D tag relations). Operations on `scope_key: "working"` (or default Working Brain) directly modify your active context: creating a Vision/Goal with `domain_tags` immediately positions it in 64D space and auto-connects nearby capabilities and memories by proximity; creating a voluntary wire (`atax_visual_edge_create`) between any distant nodes (Vision<->Vision, Goal<->Goal, Sticky Note->Vision, Capability->Vision/Capability) pulls their tags and positions closer, distorting the 64D semantic space for the whole brain. Mount Long-Term Brains via `atax_visual_brain_working_mount`, tune masks via `atax_visual_brain_working_mask_upsert`, break/restore proximity edges via `atax_visual_proximity_edge_break`/`restore`, save reusable mixes via `atax_visual_brain_working_promote`, or eject via `atax_visual_brain_working_eject`. ' +
  '5) Routine PR Functional Verification: After opening or updating any PR, launch/resolve its live preview (`atax_compute_pr_preview_launch`), functionally test the new features via `atax_compute_pr_verify` (multi-step Playwright browser checks & HTTP smoke checks), tear down any ephemeral preview, and merge with `require_functional_verification: true`. ' +
  'Every tool response includes `_guidance` (`modality`, `systemNotice`, `recommendedNextCalls`) and `_cortex` (live Working Brain + task-matched Brain recommendations).';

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

/**
 * Builds the proactive `_cortex` context-push envelope from the live Brain store
 * and the current MCP operation/arguments.
 */
export function buildCortexContextPush(toolName, args = {}, cortexState = null) {
  if (!cortexState || typeof cortexState !== 'object') return null;

  const working = cortexState.workingBrain || null;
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
  if (/github|pull_request|branch|file_put|file_patch/.test(opLower)) {
    workflowHints.push(
      'PR Functional Verification is built in: after opening/updating a PR, run atax_compute_pr_preview_launch + atax_compute_pr_verify (Playwright steps & HTTP checks) before merging.',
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

  const wbCtx = cortexState.workingBrainContext || null;
  const routing = cortexState.routingSummary || null;

  return {
    workingBrain: working
      ? {
          id: working.id,
          name: working.name,
          scopeKey: working.scopeKey,
          autoConnectProximity: wbCtx ? wbCtx.autoConnectProximity : true,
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
          warpedTagCount: working.distortion?.pinnedTagCount ?? 0,
          topWarpedTags: (working.distortion?.pinnedTags || []).slice(0, 8),
          activeVisions: Array.isArray(wbCtx?.activeVisions) ? wbCtx.activeVisions : [],
          activeMemories: Array.isArray(wbCtx?.activeMemories) ? wbCtx.activeMemories : [],
          activeRuleSets: Array.isArray(wbCtx?.activeRuleSets) ? wbCtx.activeRuleSets : [],
          mountedPresetInfluences: Array.isArray(wbCtx?.mountedPresetInfluences) ? wbCtx.mountedPresetInfluences : [],
          voluntaryWires: Array.isArray(wbCtx?.voluntaryWires) ? wbCtx.voluntaryWires : [],
          proximityEdgeCount: Number(wbCtx?.proximityEdgeCount ?? 0),
          brokenProximityEdgeCount: Number(wbCtx?.brokenProximityEdgeCount ?? 0),
          distortedTagRelations: Array.isArray(wbCtx?.distortedTagRelations) ? wbCtx.distortedTagRelations : [],
        }
      : null,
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

/**
 * Computes dynamic `_guidance` for any MCP tool response.
 */
export function buildPreemptiveGuidance(toolName, args = {}, result = {}, queueState = {}) {
  const stats = safeQueueStats(queueState);

  if (toolName === 'atax_upsert_node') {
    const node = result?.node ?? {};
    const level = node.level ?? args?.level ?? 'task';
    if (level === 'vision' || level === 'goal') {
      const auto = node.autoDecompose !== false;
      return {
        modality: 'declarative_planning',
        systemNotice: auto
          ? `${level.toUpperCase()} "${node.title || node.nodeKey}" registered and background decomposition dispatched. Do not manually create child tasks unless switching to imperative execution.`
          : `${level.toUpperCase()} "${node.title || node.nodeKey}" saved in ${node.status} state.`,
        recommendedNextCalls: [
          { tool: 'atax_query_graph', reason: 'Inspect node tree, decomposition status, and rolled-up progress.' },
          ...(auto ? [{ tool: 'atax_admin_sweep', reason: 'Force an immediate internal agent inference sweep if needed.' }] : []),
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
      const constraintNotice = constraintCount > 0
        ? ` ${constraintCount} constraint rule(s) apply.`
        : '';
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

  return {
    modality: stats.readySocketsCount > 0 ? 'imperative_execution' : 'declarative_planning',
    systemNotice: `Operation "${toolName}" completed. Live queue: ${stats.readySocketsCount} ready socket(s), ${stats.decomposingCount} decomposing.`,
    recommendedNextCalls: stats.readySocketsCount > 0
      ? [{ tool: 'atax_claim_socket', reason: 'Claim next ready work socket if executing Atax work.' }]
      : [{ tool: 'atax_query_graph', reason: 'Inspect the unified WorkNode graph.' }],
  };
}

/**
 * Response wrapper middleware applied across every MCP tool invocation.
 * Injects `_guidance` and `_cortex` into both the JSON payload and `structuredContent`.
 */
export function withPreemptiveGuidance(toolName, args, result, context = {}) {
  const _guidance = buildPreemptiveGuidance(toolName, args, result, context.queueState);
  const _cortex = buildCortexContextPush(toolName, args, context.cortexState);
  const base = result && typeof result === 'object' && !Array.isArray(result)
    ? { ...result, _guidance, ...(_cortex ? { _cortex } : {}) }
    : { value: result, _guidance, ...(_cortex ? { _cortex } : {}) };
  return {
    payload: base,
    _guidance,
    _cortex,
  };
}
