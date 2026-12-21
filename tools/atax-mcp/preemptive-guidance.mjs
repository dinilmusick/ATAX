/**
 * Preemptive Documentation Middleware, Cortex Brain Context-Push Engine & Dual-Modality Server Instructions.
 * Wraps every MCP tool response with:
 *   - `_guidance`: action-aware next-tool recommendations, pre-filled argument hints, and proactive memory prompts
 *   - `_cortex`: live Working Brain state, revision-cached action-matched rule sets/memories/visions/capabilities,
 *     Long-Term Brain resonance recommendations, and proactive `brainActions` for saving discoveries, failures,
 *     consolidations, and emerging topic Brains.
 */

import { buildDelegationGuidance } from '../../shared/work-socket-delegation-contract.mjs';

export const DUAL_MODALITY_INSTRUCTIONS =
  'ATAX is a persistent state substrate, focal-viewport multi-brain memory, governance plane, and agent handoff substrate. External MCP clients and transient agents created and scheduled by external orchestrators collaborate on Working Brains; ATAX itself does not spawn or schedule agents. Persistent Brains are frozen snapshots that can be mounted into a Working Brain with Vision flows reset for repeated/scheduled runs. Supabase is the canonical durable substrate; chat history is not canonical. ' +
  'FIRST CONTACT & WORKSPACE SELECTION: Working Brains are persistent, user-named workspaces (each with a mandatory human-readable name and topic description) shared across MCP clients. On connect or first contact, call `atax_working_brain_load` (with no arguments or `list_only: true`) or `atax_workflow` operation `session.brain.options` to inspect available Working Brains. Reuse the most relevant existing Working Brain when suitable; if the user\'s intent is ambiguous, ask the user which workspace to use. Load and bind the chosen workspace to the current MCP session with `atax_working_brain_load` (passing `working_brain_id`, `name`, or `create`) or `atax_workflow` operation `session.brain.select`. `atax_working_brain_load` never dumps the full brain—it opens and navigates the compact focal viewport (`focus`, 1-hop `neighbors`, `localGuardrails`, and back/forward trail) so ATAX operates as a second brain. Never use atax_brain_working_select as a session selector; it only validates/inspects a Working Brain. Use atax_client_system_prompt_get when the user wants a copy-pasteable system prompt for their client. ' +
  'FOCAL VIEWPORT EXPLORATION (SOLE BRAIN CONTEXT MECHANISM): Full-brain retrieval is disabled. Long-Term Brains are lazy-mounted by reference (zero node copying). Working Brains are independent peers with NO global active fallback. The selected Working Brain is durably bound to this MCP client session and the server propagates its validated ID to brain-scoped operations; any explicitly supplied ID must match the session binding. Selection does not hydrate the Brain. When an operation needs context, call atax_workflow operation session.context.get using the returned action reference. The compact focal viewport (`_cortex.contextMode: "focal_viewport"`, `_cortex.workingBrain.viewport`) shows only the current focal node, 1-hop neighbors, local guardrails, and back/forward trail. Navigate step-by-step using `atax_brain_viewport_get`, `atax_brain_viewport_jump`, `atax_brain_viewport_step`, `atax_brain_viewport_back`, and `atax_brain_viewport_forward`. ' +
  'HIERARCHICAL DELEGATION & CONTEXT-BUDGET CONTINUATION (EXTERNAL AGENTS ONLY): Operate within Conversation, Planning, or Work modalities without starting WorkSocket execution during pure conversation. Respect your assigned abstraction level: Vision agents decompose into Goals; Goal agents decompose into Tasks; Task agents execute bounded work and use canonical task atomisation when further subdivision is needed. Persist child WorkSockets, dependencies, and acceptance criteria so external orchestrators can assign transient agents. Monitor authoritative server-side budget (`atax_work_socket_delegation_budget_check`): below 80% continue; at or above 80% persist an append-only progress checkpoint (`atax_work_socket_delegation_checkpoint`) and release via `atax_work_socket_delegation_handoff` to prepare a bounded continuation envelope (`atax_work_socket_delegation_continuation`); at the hard limit stop admitting new context/output immediately. If a claim lease is lost, stop writing and record a former-lease handoff via `atax_work_socket_former_lease_handoff`. Always obtain independent verification. ' +
  'PROACTIVE MEMORY: Treat `_cortex.brainActions` as high-signal persistence prompts: store verified discoveries/decisions via `atax_domain_space_memory_store`, record errors/dead-ends immediately via `atax_domain_space_record_failure`, and consolidate Working Brain findings via `atax_brain_working_consolidate`. When an uncaptured topic cluster emerges, create and bind a topic-specific Working Brain through `atax_workflow` operation `session.brain.select` with `create`, or promote a valuable Working Brain via `atax_brain_working_promote`. ' +
  'VAULT & TOKEN MANAGEMENT (MANDATORY): All provider tokens (GitHub, Cloudflare, Supabase, Vercel, Neon, Render, Fly.io, Gmail, AI inference) are managed in the ATAX Vault—NEVER ask the user to paste, provide, or manually refresh tokens or local CLI auth (such as `gh auth refresh`). Discover configured account aliases via `atax_accounts_list` or `atax_provider_accounts_list`. Sync Vault credentials server-side into GitHub Actions, Dependabot, Cloudflare Workers, Vercel, or Supabase Edge via `atax_secret_write` with `source: { kind: "provider_account", provider, alias }`. Broker Vault credentials in-memory to an enrolled ATAX Remote machine (never persisted to disk or git) using `vaultBindings` on `atax_compute_remote_app_deploy` with a non-forbidden custom `tokenEnvVar` (e.g. `RELEASE_PUBLISH_PAT`; `GH_TOKEN`/`ATAX_*`/`SUPABASE_*` are rejected by guardrails), while private Git checkouts automatically use the daemon\'s Vault-brokered `/api/local-workers/git-auth`. ' +
  'MANDATORY TECHNE WORKFLOW-FIRST EXECUTION (DEFAULT): Techne owns ATAX\'s primary execution system and the canonical executable artifact is Workflow (formerly Capability Workflow). Direct capability invocation (atax_capability_endpoint_invoke, atax_code_execution_run) is disabled: capabilities are accessed exclusively through Techne-category capability_endpoint nodes inside a Workflow, never as an alternate execution route. ATAX 3.0 exposes ONE public MCP execution tool: atax_workflow. Follow the Workflow-first loop via atax_workflow: operations.list -> discover (all module node categories and capabilities) -> compose -> validate -> execute -> inspect / checkpoint. Always prefer ATAX first-class capabilities over generic external connectors (such as generic GitHub connectors) whenever ATAX provides the capability (e.g. capabilityCategory="stock", capabilityId="atax-platform", endpointId="atax_github_repository_inspect" or "atax_github_file_get" with explicit Vault input.account from atax_provider_accounts_list). Heterogeneous Workflow graphs expose verified module node categories: Techne (capability_endpoint, sub_workflow), Neura (brain_context plus Intelligence Spec/model ranking and LLM inference), Hydra (hydra_drive), Ferna (ferna_furnace), Terra (terra_burrow), and Agora (messaging/collaboration). Nested Workflows are supported with zero direct or indirect recursion (transitive cycles are rejected at compose/save/publish and revalidated at execution; bounded depth 4, max 64 nodes, 192 edges, fan-out 16). Goal-scoped Workflow Nodes (Goal -> Workflow Nodes -> Workflow Node Graph -> Graph Nodes) are independent graph instances sharing the canonical Workflow schema/runtime and retaining source Workflow/revision provenance without mutating reusable presets unless explicitly saved back. ' +
  'PROGRESSIVE DISCLOSURE: this initialization message is intentionally compact. Read atax://documentation/intro for static orientation and atax://guidance/preemptive when the next strategic move is unclear.';

const META_OPS = new Set([
  'operations.list',
  'state.get',
  'atax_intro_documentation',
  'atax_client_system_prompt_get',
  'atax_context_get',
  'atax_context_action_register',
  'atax_session_brain_options',
  'atax_session_brain_select',
  'atax_working_brain_load',
  'atax_brain_working_list',
  'atax_brain_working_select',
  'session.brain.options',
  'session.brain.select',
  'session.context.get',
  'discover',
]);

const MEMORY_WRITE_OPS = new Set([
  'atax_domain_space_memory_store',
  'atax_domain_space_record_failure',
  'atax_brain_sticky_note_create',
  'atax_brain_sticky_note_update',
  'atax_brain_working_consolidate',
  'atax_brain_working_promote',
  'atax_brain_working_create',
  'atax_brain_create',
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
  // Normal script/command non-zero exit codes on local compute are expected user output, not infra 500s
  const hasExitCode = Number.isFinite(Number(result.exitCode ?? result.exit_code)) && (result.exitCode ?? result.exit_code) !== null;
  const isComputeScriptExit =
    (toolName === 'atax_compute_local_job_status' || toolName === 'atax_compute_local_job_submit') &&
    hasExitCode &&
    Number(result.exitCode ?? result.exit_code) !== 0 &&
    !(Number.isFinite(statusCode) && statusCode >= 400);
  if (isComputeScriptExit) return { failed: false };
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
        module: 'atax_module_brains',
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
  if (unpromotedTotal >= 3 && opName !== 'atax_brain_working_consolidate' && opName !== 'atax_brain_working_promote') {
    const primaryMount = (working?.mounts || []).find((m) => m.op !== 'subtract') || null;
    if (primaryMount) {
      actions.push({
        action: 'consolidate_working_brain',
        priority: 'medium',
        reason: `Working Brain has ${unpromotedTotal} unpromoted item(s). Consolidate verified discoveries into "${primaryMount.name}" or promote to a new Long-Term Brain.`,
        suggestedCall: {
          module: 'atax_module_brains',
          operation: 'atax_brain_working_consolidate',
          input: { target_brain_id: primaryMount.brainId, dry_run: true },
        },
      });
    } else {
      actions.push({
        action: 'promote_working_brain',
        priority: 'medium',
        reason: `Working Brain has ${unpromotedTotal} unpromoted item(s) and no mounted Long-Term Brain. Promote this workspace to a reusable Long-Term Brain preset.`,
        suggestedCall: {
          module: 'atax_module_brains',
          operation: 'atax_brain_working_promote',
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
        module: 'atax_module_brains',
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
        module: 'atax_module_brains',
        operation: 'atax_brain_working_create',
        input: {
          name: topicLabel.replace(/\b\w/g, (c) => c.toUpperCase()),
          description: `Workspace for ${topicLabel} discovered during ${opName}.`,
          tags: signalTags.slice(0, 6),
        },
      },
    });
  }

  // 5. Repeatable orchestration / CI / deploy / workflow chain -> record Capability Workflow with proper tags
  if (!failure.failed && /ci_run|pr_verify|probe_run|fmrl_orchestrate|local_job_submit|deploy|workflow_compose|workflow_execute/i.test(opName)) {
    const isTempWorkflow = (opName === 'atax_workflow_compose' || opName === 'atax_workflow_execute') && result?.workflowId && result?.kind !== 'saved';
    actions.push({
      action: 'save_capability_workflow',
      priority: isTempWorkflow ? 'medium' : 'low',
      reason: isTempWorkflow
        ? `Promote repeatable workflow "${result.workflowId}" with descriptive tags so future MCP sessions can discover it via atax_workflow_history_list.`
        : `If this "${opName}" sequence is repeatable, record it as a tagged Workflow via atax_capabilities (atax_workflow_compose / atax_workflow_save) so future sessions can find it by tags.`,
      suggestedCall: isTempWorkflow
        ? {
            endpoint: 'atax_capabilities',
            operation: 'atax_workflow_save',
            input: { workflow_id: result.workflowId, tags: signalTags.length ? signalTags.slice(0, 6) : ['automation', opName] },
          }
        : {
            endpoint: 'atax_capabilities',
            operation: 'atax_workflow_compose',
            input: { kind: 'saved', name: `${opName} workflow`, tags: signalTags.length ? signalTags.slice(0, 6) : ['automation', opName] },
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
  // Discovery/bootstrap calls must stay lean. The catalogue is returned only by
  // the explicit session-options operation; selection itself never hydrates context.
  const opStr = String(toolName || '');
  if (META_OPS.has(opStr)) return null;
  if (
    opStr === 'atax_compute_local_job_submit' ||
    opStr === 'atax_compute_local_job_status' ||
    opStr === 'atax_compute_local_job_cancel' ||
    opStr === 'atax_github_codespace_exec' ||
    opStr === 'atax_github_codespace_inspect' ||
    opStr === 'atax_github_codespace_list' ||
    opStr === 'atax_ci_inspect' ||
    opStr === 'atax_workflow_history_list' ||
    opStr === 'atax_workflow_checkpoint_get' ||
    opStr === 'atax_workflow_inspect' ||
    opStr === 'atax_workflow_validate'
  ) {
    return null;
  }

  const working = cortexState.workingBrain || null;
  // Never push a catalogue or speculative Brain matches before this MCP session
  // has explicitly selected a Working Brain.
  if (!working) return null;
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
  if (/brain_create/.test(operationLower)) {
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
      'Focal Viewport Exploration is the sole brain context mechanism: inspect your local 1-hop neighborhood via atax_brain_viewport_get, jump to an entry point via atax_brain_viewport_jump, and step/back/forward along edges and tags.',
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
      'Use Working Brain Algebra: mount Long-Term Brains (+add / -subtract with weights 0.1–2.0) and Semantic Zone Masks (atax_brain_working_mask_upsert) to sculpt 64D context.',
    );
  }
  if (working && (working.mounts || []).length === 0 && brains.length > 0) {
    workflowHints.push(
      `Working Brain has 0 mounted Long-Term Brains (${brains.length} available). Mount a relevant Brain via atax_brain_working_mount to activate distorted 64D context.`,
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
    selectedWorkingBrainId: working?.id || null,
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
        module: 'atax_module_brains',
        operation: 'atax_brain_working_mount',
        input: { brain_id: s.brain.id, op: 'add', weight: 1.0 },
      },
    })),
    episodicHistoryCount: historyCount,
    workflowHints,
  };
}

function composeDelegationGuidance(level, options = {}) {
  const normalizedLevel = ['vision', 'goal', 'task'].includes(String(level || '').toLowerCase())
    ? String(level).toLowerCase()
    : 'task';
  return buildDelegationGuidance({
    level: normalizedLevel,
    socketId: options.socketId || null,
    title: options.title || '',
    budget: options.budget ?? null,
    claimActive: options.claimActive !== false,
    unfinishedWorkCount: Number(options.unfinishedWorkCount ?? 0),
    modality: options.modality || null,
  });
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

  // Workspace discovery and binding are control-plane operations, not context
  // hydration. Keep their guidance short and never suggest viewport inspection.
  if (toolName === 'atax_session_brain_options' || toolName === 'atax_brain_working_list') {
    return {
      modality: 'workspace_selection',
      systemNotice: 'Choose the most relevant existing Working Brain and bind it to this MCP client session with atax_session_brain_select. Ask the user only if the intended workspace is ambiguous. Selection does not hydrate Brain context.',
      recommendedNextCalls: [],
    };
  }
  if (toolName === 'atax_session_brain_select') {
    return {
      modality: 'conversation',
      systemNotice: 'Working Brain selected for this MCP client session. Context remains lazy; retrieve only task-relevant context with atax_context_get when needed.',
      recommendedNextCalls: [],
    };
  }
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
          tool: 'atax_brain_viewport_jump',
          reason: 'Jump the focal viewport to relevant failure memories or local guardrails for this provider/domain before retrying.',
          argumentsHint: { query: `${failure.provider} ${toolName}` },
        },
      ],
    };
  }

  // 2. WorkSocket / Node Orchestration & Hierarchical Delegation Operations
  if (toolName === 'atax_upsert_node') {
    const node = result?.node ?? {};
    const level = String(node.level ?? args?.level ?? 'task').toLowerCase();
    const delegationGuidance = composeDelegationGuidance(level, {
      socketId: node.id || null,
      title: node.title || node.nodeKey || '',
      budget: result?.budget ?? null,
      modality: level === 'task' ? 'work' : 'planning',
    });
    if (level === 'vision' || level === 'goal') {
      const childLevel = level === 'vision' ? 'goal' : 'task';
      const childLabel = level === 'vision' ? 'Goals' : 'Tasks';
      return {
        modality: 'declarative_planning',
        systemNotice: `${level.toUpperCase()} "${node.title || node.nodeKey}" saved. Stay at the ${level} abstraction level: decompose into child ${childLabel} with explicit dependencies and acceptance criteria so externally created agents can claim and execute them. ATAX does not spawn or schedule agents.`,
        delegationGuidance,
        recommendedNextCalls: [
          {
            tool: 'atax_upsert_node',
            reason: `Persist child ${childLabel} under "${node.title || node.nodeKey}" with dependencies and acceptance criteria for external agent execution.`,
            argumentsHint: {
              level: childLevel,
              ...(node.id ? { parentId: node.id } : {}),
            },
          },
          { tool: 'atax_query_graph', reason: 'Inspect node tree, decomposition status, and rolled-up progress.' },
          ...(node.id
            ? [{
                tool: 'atax_work_socket_delegation_inspect',
                reason: 'Inspect authoritative budget, progress journal, and continuation state for this WorkSocket.',
                argumentsHint: { socketId: node.id },
              }]
            : []),
        ],
      };
    }
    return {
      modality: 'imperative_execution',
      systemNotice: `Task "${node.title || node.nodeKey}" upserted (status: ${node.status}). ${stats.readySocketsCount} ready work socket(s) in queue. Execute within bounded scope or use canonical task atomisation if subdivision is needed.`,
      delegationGuidance,
      recommendedNextCalls: [
        { tool: 'atax_claim_socket', reason: 'Claim the next ready work socket for bounded external execution.' },
        ...(node.id
          ? [{
              tool: 'atax_work_socket_delegation_budget_check',
              reason: 'Verify authoritative server-side context budget before admitting large payloads.',
              argumentsHint: { socketId: node.id },
            }]
          : [{ tool: 'atax_query_graph', reason: 'Verify parent rollup and remaining sockets.' }]),
      ],
    };
  }

  if (toolName === 'atax_claim_socket') {
    if (result?.claimed && result?.socket) {
      const sock = result.socket;
      const isDecompose = sock.socketKind === 'decompose';
      const constraintCount = Array.isArray(sock.constraints) ? sock.constraints.length : 0;
      const constraintNotice = constraintCount > 0 ? ` ${constraintCount} constraint rule(s) apply.` : '';
      const delegationGuidance = composeDelegationGuidance(sock.level || 'task', {
        socketId: sock.id || null,
        title: sock.title || '',
        budget: result?.budget ?? sock.budget ?? null,
        claimActive: true,
        unfinishedWorkCount: 1,
        modality: 'work',
      });
      const pressure = delegationGuidance.decision?.budget?.status || 'unknown';
      const nextCalls = [];
      if (pressure === 'approaching_limit' || pressure === 'exceeded') {
        nextCalls.push({
          tool: 'atax_work_socket_delegation_handoff',
          reason: 'Context budget is at/above threshold: persist a fenced progress checkpoint and release the claim cleanly for external continuation.',
          argumentsHint: { socketId: sock.id, claimToken: sock.claimToken },
        });
      } else {
        nextCalls.push({
          tool: 'atax_work_socket_delegation_budget_check',
          reason: 'Check authoritative server-side context budget before admitting large context or output.',
          argumentsHint: { socketId: sock.id },
        });
        nextCalls.push({
          tool: 'atax_commit_socket',
          reason: isDecompose
            ? 'Commit subdivided childNodes to advance decomposition.'
            : 'Commit execution result and evidence to trigger bottom-up parent rollup.',
          argumentsHint: { nodeId: sock.id, claimToken: sock.claimToken },
        });
      }
      return {
        modality: 'imperative_execution',
        systemNotice: (isDecompose
          ? `Claimed decompose socket "${sock.title}" (${sock.level}). Subdivide it into child nodes at the next level down and commit via atax_commit_socket; checkpoint and hand off via atax_work_socket_delegation_handoff if context budget reaches 80%.`
          : `Claimed leaf execute socket "${sock.title}". Complete bounded work externally, monitor authoritative context budget, and commit via atax_commit_socket (or checkpoint and hand off via atax_work_socket_delegation_handoff if unfinished work remains).`) + constraintNotice,
        delegationGuidance,
        recommendedNextCalls: nextCalls,
      };
    }
    return {
      modality: 'imperative_execution',
      systemNotice: 'No ready work sockets available to claim.',
      delegationGuidance: composeDelegationGuidance('task', { claimActive: false, modality: 'work' }),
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
      ? `Committed ${childrenCreated} child node(s) under "${node.title || node.id}". ${stats.readySocketsCount} socket(s) ready for external agent claim.`
      : `Committed leaf node "${node.title || node.id}" (${node.status}) and rolled up parent progress. ${stats.readySocketsCount} socket(s) ready. Independent verification is required before final closure.`;
    return {
      modality: 'imperative_execution',
      systemNotice: notice,
      delegationGuidance: composeDelegationGuidance(node.level || 'task', {
        socketId: node.id || null,
        title: node.title || '',
        claimActive: false,
        modality: 'work',
      }),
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
        delegationGuidance: composeDelegationGuidance('task', { claimActive: false, modality: 'work' }),
        recommendedNextCalls: [
          { tool: 'atax_claim_socket', reason: 'Claim the next ready work socket to make progress.' },
        ],
      };
    }
    if (qStats.decomposingCount > 0) {
      return {
        modality: 'declarative_planning',
        systemNotice: `${qStats.decomposingCount} node(s) are marked decomposing. ATAX does not spawn internal agents; inspect and claim decomposing sockets from an external agent.`,
        delegationGuidance: composeDelegationGuidance('goal', { claimActive: false, modality: 'planning' }),
        recommendedNextCalls: [
          { tool: 'atax_claim_socket', reason: 'Claim a decomposing socket externally to persist child nodes.' },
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

  if (toolName === 'atax_work_socket_discover' || toolName === 'atax_request') {
    const topCandidate = result?.work_resolution?.recommended_candidate
      || result?.recommended_candidate
      || (Array.isArray(result?.candidates) ? result.candidates[0] : null)
      || (Array.isArray(result?.sockets) ? result.sockets[0] : null)
      || null;
    const candidateLevel = topCandidate?.socket_type || topCandidate?.socketType || topCandidate?.level || args?.socket_type || 'task';
    const candidateId = topCandidate?.socket_id || topCandidate?.socketId || topCandidate?.id || null;
    const readyCount = Number(result?.metrics?.readySocketsCount ?? result?.readySocketsCount ?? stats.readySocketsCount ?? 0);
    const modality = args?.mode === 'hydrate' ? 'conversation' : (args?.mode === 'inspect' ? 'planning' : 'work');
    const delegationGuidance = composeDelegationGuidance(candidateLevel, {
      socketId: candidateId,
      title: topCandidate?.title || '',
      budget: result?.work_resolution?.budget ?? result?.budget ?? null,
      claimActive: false,
      modality,
    });
    const discoverNotice = toolName === 'atax_work_socket_discover'
      ? `Discovered ${readyCount} ready socket(s).${candidateId ? ` Top WorkSocket "${topCandidate?.title || candidateId}" (${candidateLevel}).` : ''} Acquire an atomic claim before executing, respect your abstraction level, and monitor context budget for checkpoint/handoff.`
      : (candidateId
        ? `Resolved WorkSocket "${topCandidate?.title || candidateId}" (${candidateLevel}). Acquire an atomic claim before executing, respect your abstraction level, and monitor context budget for checkpoint/handoff.`
        : `Request hydrated in ${args?.mode || 'work'} mode. Follow Conversation/Planning/Work boundaries and keep ATAX as the durable state substrate for externally created agents.`);
    return {
      modality: modality === 'work' ? 'imperative_execution' : 'declarative_planning',
      systemNotice: discoverNotice,
      delegationGuidance,
      recommendedNextCalls: candidateId
        ? [
            {
              tool: 'atax_work_socket_delegation_continuation',
              reason: 'Hydrate bounded continuation context (latest checkpoint, journal slice, budget, acceptance criteria) before continuing.',
              argumentsHint: { socketId: candidateId },
            },
            { tool: 'atax_claim_socket', reason: 'Acquire an atomic claim before mutating or executing the socket.' },
          ]
        : [
            { tool: 'atax_query_graph', reason: 'Inspect active Vision/Goal/Task hierarchy and ready WorkSockets.' },
          ],
    };
  }

  if (
    toolName === 'atax_work_socket_delegation_inspect' ||
    toolName === 'atax_work_socket_delegation_budget_check' ||
    toolName === 'atax_work_socket_delegation_checkpoint' ||
    toolName === 'atax_work_socket_delegation_handoff' ||
    toolName === 'atax_work_socket_delegation_continuation' ||
    toolName === 'atax_work_socket_former_lease_handoff'
  ) {
    const socketId = result?.socket?.id || result?.envelope?.socketId || args?.socketId || undefined;
    const level = result?.socket?.level || result?.envelope?.level || 'task';
    const budget = result?.budget || result?.envelope?.budget || null;
    const delegationGuidance = result?.guidance || composeDelegationGuidance(level, {
      socketId,
      budget,
      claimActive: toolName !== 'atax_work_socket_delegation_handoff' && toolName !== 'atax_work_socket_former_lease_handoff',
      modality: 'work',
    });
    const budgetStatus = delegationGuidance?.decision?.budget?.status || budget?.status || 'unknown';
    if (toolName === 'atax_work_socket_delegation_handoff') {
      return {
        modality: 'hierarchical_delegation',
        systemNotice: result?.readyForReassignment
          ? `Checkpoint persisted and claim released for socket "${socketId || 'unknown'}". Bounded continuation envelope is ready for an external orchestrator to assign the next transient agent (ATAX does not dispatch agents).`
          : `Handoff for socket "${socketId || 'unknown'}" is not ready for reassignment. Inspect checkpoint and release confirmation state before handing off.`,
        delegationGuidance,
        recommendedNextCalls: [
          {
            tool: 'atax_work_socket_delegation_continuation',
            reason: 'Hydrate the bounded continuation context for the next externally assigned agent.',
            ...(socketId ? { argumentsHint: { socketId } } : {}),
          },
        ],
      };
    }
    if (toolName === 'atax_work_socket_former_lease_handoff') {
      return {
        modality: 'hierarchical_delegation',
        systemNotice: `Former-lease handoff recorded for socket "${socketId || 'unknown'}". Stop all further writes using the stale fencing token.`,
        delegationGuidance,
        recommendedNextCalls: [
          {
            tool: 'atax_work_socket_delegation_inspect',
            reason: 'Inspect current authoritative socket state without mutating.',
            ...(socketId ? { argumentsHint: { socketId } } : {}),
          },
        ],
      };
    }
    const nextCalls = [];
    if (budgetStatus === 'approaching_limit' || budgetStatus === 'exceeded') {
      nextCalls.push({
        tool: 'atax_work_socket_delegation_handoff',
        reason: budgetStatus === 'exceeded'
          ? 'Hard budget limit reached: stop admitting new context/output, preserve checkpoint, and release the claim.'
          : 'Budget >= 80%: persist an append-only progress checkpoint and release the claim for external continuation.',
        ...(socketId ? { argumentsHint: { socketId } } : {}),
      });
    } else if (toolName === 'atax_work_socket_delegation_continuation') {
      nextCalls.push({
        tool: 'atax_claim_socket',
        reason: 'Acquire an atomic claim before resuming remaining work from the latest checkpoint.',
      });
      nextCalls.push({
        tool: 'atax_work_socket_delegation_budget_check',
        reason: 'Verify authoritative server-side context budget before admitting new context.',
        ...(socketId ? { argumentsHint: { socketId } } : {}),
      });
    } else {
      nextCalls.push({
        tool: 'atax_work_socket_delegation_checkpoint',
        reason: 'Record an append-only progress checkpoint while the claim fencing token is active.',
        ...(socketId ? { argumentsHint: { socketId } } : {}),
      });
    }
    return {
      modality: 'hierarchical_delegation',
      systemNotice: `Delegation operation "${toolName}" completed for ${level} socket "${socketId || 'unknown'}" (budget status: ${budgetStatus}).`,
      delegationGuidance,
      recommendedNextCalls: nextCalls,
    };
  }

  // 2b. Hierarchical External-Agent Delegation for Vision/Goal Creation
  if (
    toolName === 'atax_work_socket_upsert' ||
    toolName === 'atax_brain_vision_create' ||
    toolName === 'atax_brain_goal_create' ||
    (toolName === 'atax_brain_domain_node_create' && ['vision', 'goal'].includes(String(args?.domain_kind || args?.domainKind || result?.node?.domainKind || '').toLowerCase()))
  ) {
    const createdNode = result?.node || result?.socket || result?.vision || result?.goal || {};
    const inferredKind =
      toolName === 'atax_brain_vision_create'
        ? 'vision'
        : toolName === 'atax_brain_goal_create'
          ? 'goal'
          : String(args?.socket_type || args?.socketType || args?.domain_kind || args?.domainKind || createdNode.domainKind || createdNode.socketType || 'vision').toLowerCase();
    if (inferredKind === 'vision' || inferredKind === 'goal') {
      const childLevel = inferredKind === 'vision' ? 'goal' : 'task';
      const childLabel = inferredKind === 'vision' ? 'Goals' : 'Tasks';
      const title = createdNode.title || args?.title || createdNode.id || inferredKind;
      const socketId = createdNode.socket_id || createdNode.socketId || createdNode.id || args?.socket_id || args?.socketId || undefined;
      const delegationGuidance = composeDelegationGuidance(inferredKind, {
        socketId: socketId || null,
        title,
        modality: 'planning',
      });
      return {
        modality: 'hierarchical_delegation',
        systemNotice: `Created ${inferredKind} "${title}". Hierarchical Delegation: decompose this ${inferredKind} into child ${childLabel} with explicit dependencies and acceptance criteria so externally created agents can claim and execute them. ATAX does not spawn or schedule internal agents.`,
        delegationGuidance,
        recommendedNextCalls: [
          {
            tool: 'atax_upsert_node',
            reason: `Create child ${childLabel} under "${title}" with explicit dependencies and acceptance criteria for external agent execution.`,
            argumentsHint: {
              level: childLevel,
              ...(socketId ? { parentId: socketId } : {}),
            },
          },
          ...(socketId
            ? [{
                tool: 'atax_work_socket_delegation_inspect',
                reason: 'Inspect delegation boundary, authoritative budget, and continuation readiness for this WorkSocket.',
                argumentsHint: { socketId },
              }]
            : [{
                tool: 'atax_query_graph',
                reason: 'Inspect WorkNode hierarchy and ready WorkSockets.',
              }]),
        ],
      };
    }
  }

  if (toolName === 'atax_work_socket_agent_handoff') {
    const rId = result?.rootSocketId || result?.socketId || undefined;
    return {
      modality: 'hierarchical_delegation',
      systemNotice: `Legacy handoff operation completed. Note: ATAX is a durable state substrate and does not spawn or schedule agents—use atax_work_socket_delegation_handoff to persist fenced checkpoints and prepare bounded continuation envelopes for external orchestrators.`,
      delegationGuidance: composeDelegationGuidance(result?.socketType || 'goal', {
        socketId: rId || null,
        claimActive: false,
        modality: 'work',
      }),
      recommendedNextCalls: [
        {
          tool: 'atax_work_socket_delegation_continuation',
          reason: 'Hydrate the bounded continuation context for an externally created agent.',
          ...(rId ? { argumentsHint: { socketId: rId } } : {}),
        },
      ],
    };
  }

  if (toolName.startsWith('atax_brain_viewport_')) {
    const vp = result?.viewport || {};
    const firstNeighbor = Array.isArray(vp.neighbors) ? vp.neighbors[0] : null;
    return {
      modality: 'focal_viewport_exploration',
      systemNotice: `Focal viewport focused on "${vp?.focus?.title || vp?.focus?.id || 'none'}" (${Array.isArray(vp.neighbors) ? vp.neighbors.length : 0} local neighbor(s), ${Array.isArray(vp.localGuardrails) ? vp.localGuardrails.length : 0} local guardrail(s)). Explore step-by-step without loading the whole brain.`,
      recommendedNextCalls: [
        ...(firstNeighbor?.id
          ? [{
              tool: 'atax_brain_viewport_step',
              reason: `Step focus to local neighbor "${firstNeighbor.title || firstNeighbor.id}" (${firstNeighbor.relation || 'adjacent'}).`,
              argumentsHint: { target_id: firstNeighbor.id },
            }]
          : []),
        {
          tool: 'atax_brain_viewport_jump',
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
  if (toolName === 'atax_brain_working_mount' || toolName === 'atax_brain_working_mask_upsert') {
    return {
      modality: 'cortex_context_composition',
      systemNotice: `Working Brain updated (${(result?.workingBrain?.mounts || []).length} mounted Brain(s), ${(result?.workingBrain?.masks || []).filter((m) => m.enabled !== false).length} active mask(s)). Composed 64D context is now active for suggestions and inspection.`,
      recommendedNextCalls: [
        { tool: 'atax_domain_space_suggest_capabilities', reason: 'Query Capability & Workflow suggestions shaped by the composed Working Brain distortion.' },
        { tool: 'atax_brain_working_promote', reason: 'Save this composed Working Brain (weights + masks) as a permanent Long-Term Brain preset.' },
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
              tool: 'atax_brain_working_mount',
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
          tool: 'atax_brain_graph_inspect',
          reason: 'Verify saved notes, visions, tags, and canvas layout after mutation.',
          argumentsHint: { scope_key: args?.scope_key || working?.scopeKey || 'visions:root' },
        },
        ...(Number(actionCtx?.unpromotedWorkingCount?.total ?? 0) >= 3
          ? [{
              tool: 'atax_brain_working_consolidate',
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
      tool: 'atax_brain_working_mount',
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
      tool: 'atax_brain_viewport_get',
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
