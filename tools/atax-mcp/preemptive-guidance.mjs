/**
 * Preemptive Documentation Middleware & Dual-Modality Server Instructions.
 * Wraps every MCP tool response with a dynamic `_guidance` object tailored to
 * node level, decomposition state, and live work-socket queue.
 */

export const DUAL_MODALITY_INSTRUCTIONS =
  'ATAX is a Dual-Modality strategic substrate and work-socket orchestrator. ' +
  '1) Declarative Planning: When the user discusses plans, architecture, or objectives, write only top-level `vision` and `goal` nodes via `atax_upsert_node` (with `autoDecompose: true`) and let Atax internal agents decompose and execute the tasks. Use `atax_query_graph` to inspect progress rollup. ' +
  '2) Imperative Execution: When the user asks to execute tasks or clear Atax work, loop through `atax_claim_socket` and `atax_commit_socket` to subdivide `decompose` sockets into child nodes or complete leaf `execute` sockets with results and evidence. ' +
  '3) Admin Sweep: Call `atax_admin_sweep` to trigger an immediate internal agent inference sweep outside the 4-hour cron schedule. ' +
  '4) High-D Semantic Context: Inside `atax_module_visions`, use `atax_domain_space_context_pack` or `atax_domain_space_roam` to pull undistorted high-D Visions, Goals, Tasks, Memories, Rules, and Capabilities for any topic or parent node. ' +
  '5) Routine PR Functional Verification: After opening or updating any PR, launch/resolve its live preview (`atax_compute_pr_preview_launch`), test the new features via `atax_compute_pr_verify` (browser steps & HTTP checks), tear down any ephemeral preview, and merge with `require_functional_verification: true`. ' +
  'Every tool response includes a dynamic `_guidance` object (`modality`, `systemNotice`, `recommendedNextCalls`) reflecting the live graph and work-socket queue.';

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
 * Injects `_guidance` into both the JSON payload and `structuredContent`.
 */
export function withPreemptiveGuidance(toolName, args, result, context = {}) {
  const _guidance = buildPreemptiveGuidance(toolName, args, result, context.queueState);
  const base = result && typeof result === 'object' && !Array.isArray(result)
    ? { ...result, _guidance }
    : { value: result, _guidance };
  return {
    payload: base,
    _guidance,
  };
}
