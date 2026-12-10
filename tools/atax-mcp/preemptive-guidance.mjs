/**
 * Preemptive Documentation Middleware, Cortex Brain Context-Push Engine & Dual-Modality Server Instructions.
 * Wraps every MCP tool response with:
 *   - `_guidance`: dynamic workflow instructions tailored to the exact inner operation and live queue
 *   - `_cortex`: live Working Brain state (mounts, weights, masks, warped tags), task-matched
 *     Long-Term Brain recommendations, and domain workflow hints so MCP clients always connect
 *     with the right Brain and capabilities for their task.
 */

export const DUAL_MODALITY_INSTRUCTIONS =
  'ATAX is persistent state and governance for externally created, transient agents; it does not spawn or schedule agents. Supabase is the canonical durable substrate; chat history is not canonical. ' +
  'FIRST CONTACT & WORKSPACE SELECTION: Working Brains are persistent, user-named workspaces (each with a mandatory human-readable name and topic description) shared across MCP clients. On connect or first contact, inspect available Working Brains (via _cortex.availableWorkingBrains or atax_visual_brain_working_list). If the user has not specified which Working Brain to use, ask the user which workspace to use—unless you can determine with high confidence from their prompt which Working Brain matches (in which case state it and select it via atax_visual_brain_working_select). Then hydrate the selected Working Brain: read atax_intro_documentation, call atax_domain_space_wake for applicable global/workspace guardrails and open work, and call atax_domain_space_context_pack for focused task context. Discover and load only relevant skills. Use atax_client_system_prompt_get when the user wants a copy-pasteable system prompt for their client. ' +
  'MULTI-BRAIN MODEL: Long-Term Brains are durable reusable context snapshots; Working Brains are persistent user-named topic workspaces. Select the right Working Brain, mount applicable Long-Term Brains into it, perform work there, and consolidate verified durable discoveries back into the appropriate Long-Term Brain. ' +
  'WORK MODEL: resolve existing System → Vision → Goal → Task structure; reuse before creating. ATAX does not spawn/schedule agents. The incoming agent executes externally, persists evidence, obtains independent verification, and reassesses. Follow current registered work modalities and skill instructions; never assume deprecated WorkNode/socket operations are current. ' +
  'BRAIN DESIGN: when creating or materially expanding a Brain, build both semantic structure and a human-readable canvas: meaningful Vision/Goal/Task hierarchy, focused titled sticky notes, labeled group boxes, explicit useful relationships, semantic tags, provenance/confidence, readable non-overlapping layout. Inspect the saved Brain definition and graph after changes; successful insertion alone is not verification. ' +
  'PROGRESSIVE DISCLOSURE: this initialization message is intentionally compact. Read atax://documentation/intro for the static orientation; read atax://guidance/preemptive when the next strategic move is unclear; use operation-specific module documentation/schema before unfamiliar or mutating operations. Do not expect a deprecated atax_preemptive_guidance_get tool. ' +
  'Every response may include compact _guidance and task-relevant _cortex context. Treat these as navigational hints; verify authoritative state through the corresponding ATAX read operations.';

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
  if (/domain_space_wake|context_pack|brain_working_get/.test(operationLower)) {
    workflowHints.push(
      'Hydration sequence: inspect Working Brain and mounted Long-Term Brains, wake the relevant semantic region for guardrails/open work/capabilities, then retrieve a focused context pack. Treat Long-Term Brains as durable snapshots and Working Brain as the active workspace.',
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

  const wbCtx = cortexState.workingBrainContext || null;
  const routing = cortexState.routingSummary || null;

  return {
    activeWorkingBrainId: working?.id || null,
    workingBrain: working
      ? {
          id: working.id,
          name: working.name,
          description: working.description || '',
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
