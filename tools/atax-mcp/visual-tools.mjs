import { resolveExplicitWorkingBrain, WorkingBrainScopeError, WORKING_BRAIN_SELECTION_REQUIRED, WORKING_BRAIN_SELECTION_PROTOCOL } from './working-brain-scope.mjs';
/**
 * tools/atax-mcp/visual-tools.mjs
 * MCP tools and resources for ATAX Visual Substrate & Control Plane:
 * - Graph Inspection (inspect rendered nodes, calculated deadline urgency, branching configs, connected edges)
 * - Branching Logic Nodes (Multi-In Selector, Single-In Router, Fan-Out Fork)
 * - Canvas Annotations (Sticky Notes, Grouping Boxes)
 * - Custom Directed Flow Connections (edge create, delete, list)
 * - Node Drag Layout Coordinates & Custom Body Colors
 * - Custom Domain Node Authoring
 * - Visual Substrate Resources (atax://visual/state, atax://visual/summary, atax://visual/systems, atax://visual/visions)
 */

import {
  addAttachedCapability,
  addBranchingNode,
  addCustomDomainNode,
  addCustomEdge,
  addEvalNode,
  addFieldBreakNode,
  addGroupingBox,
  addObjectVariable,
  addScriptNode,
  addStickyNote,
  addTaskStep,
  addWorkflowAspectNode,
  addWorkflowCapabilityNode,
  addWorkflowSubWorkflowNode,
  createWorkflow,
  deleteAttachedCapability,
  deleteBranchingNode,
  deleteCustomDomainNode,
  deleteCustomEdge,
  deleteEvalNode,
  deleteFieldBreakNode,
  deleteGroupingBox,
  deleteObjectVariable,
  deleteScriptNode,
  deleteStickyNote,
  deleteTaskStep,
  deleteWorkflow,
  deleteWorkflowAspectNode,
  deleteWorkflowCapabilityNode,
  deleteWorkflowSubWorkflowNode,
  getNodePortSchema,
  getVisualState,
  getWorkflowGraph,
  hydrateWorkflowFromRemote,
  breakProximityEdge,
  getAutoConnectProximity,
  listBrokenProximityEdges,
  listCustomEdges,
  restoreProximityEdge,
  setAutoConnectProximity,
  listObjectVariables,
  listWorkflows,
  resetNodePosition,
  resetVisualState,
  resolveApplicableConstraints,
  setNodeColor,
  setNodeDeadline,
  setNodePortSchema,
  setNodePosition,
  updateBranchingNode,
  updateCustomDomainNode,
  updateEvalNode,
  updateFieldBreakNode,
  updateGroupingBox,
  updateObjectVariable,
  updateScriptNode,
  updateStickyNote,
  listBrains,
  getBrain,
  createBrain,
  updateBrain,
  deleteBrain,
  getBrainDefinition,
  listWorkingBrains,
  createWorkingBrain,
  updateWorkingBrain,
  selectWorkingBrain,
  getWorkingBrain,
  mountBrainIntoWorking,
  unmountBrainFromWorking,
  ejectWorkingBrain,
  promoteWorkingBrainToLongTerm,
  listWorkingBrainHistory,
  restoreWorkingBrainFromHistory,
  upsertWorkingBrainMask,
  deleteWorkingBrainMask,
  resolveBrainScopeKey,
  getNodeAnimationSeeds,
  computeScopeFabricAndGhostWires,
  reconcileScopeSemanticSpace,
  getWorkingBrainViewport,
  stepWorkingBrainViewport,
  moveWorkingBrainViewportBack,
  moveWorkingBrainViewportForward,
  jumpWorkingBrainViewport,
  setWorkingBrainAutoMountMode,
  routeWorkingBrainMounts,
  consolidateWorkingBrainToLongTerm,
  updateTaskStep,
  updateWorkflow,
  getAtaxGitHubAccount,
  setAtaxGitHubAccount,
  getAtaxCapabilitiesBackupPlan,
  saveTaskAsCapabilityWorkflow,
  convertVisionToSystemInStore,
} from './visual-store.mjs';

const one = (description, properties, required = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

const PORT_TYPES = ['string', 'number', 'boolean', 'json', 'artifact', 'list', 'any'];

const S = {
  text: (description, maxLength = 256) => ({ type: 'string', description, minLength: 1, maxLength }),
  optText: (description, maxLength = 256) => ({ type: 'string', description, maxLength }),
  json: (description) => ({ description }),
  int: (description, min = -100000, max = 100000) => ({ type: 'integer', minimum: min, maximum: max, description }),
  bool: (description) => ({ type: 'boolean', description }),
  portType: (description) => ({ type: 'string', enum: PORT_TYPES, description }),
  fieldsArray: (description) => ({
    type: 'array',
    maxItems: 32,
    items: { type: 'object' },
    description,
  }),
};

const tool = (name, description, scope, inputSchema, invoke) => ({
  name,
  description,
  scope,
  inputSchema,
  invoke,
});

function resolveWbScope(args, operation) {
  return resolveExplicitWorkingBrain(args, {
    listWorkingBrains,
    getWorkingBrainById: getWorkingBrain,
    operation,
  });
}

function resolveTargetScopeKey(rawScopeKey, defaultToWorking = false) {
  if (!rawScopeKey || !String(rawScopeKey).trim()) {
    if (defaultToWorking) {
      throw new WorkingBrainScopeError(
        WORKING_BRAIN_SELECTION_REQUIRED,
        'Explicit workingBrainId or working_brain scopeKey is required. No global active Working Brain fallback exists.',
        { protocol: WORKING_BRAIN_SELECTION_PROTOCOL },
      );
    }
    return 'visions:root';
  }
  const clean = String(rawScopeKey).trim();
  if (clean === 'working' || clean === 'working_brain' || clean === 'working-brain') {
    throw new WorkingBrainScopeError(
      WORKING_BRAIN_SELECTION_REQUIRED,
      'Generic "working" alias is not allowed. Supply an explicit workingBrainId or visions:working:<id> scopeKey.',
      { protocol: WORKING_BRAIN_SELECTION_PROTOCOL },
    );
  }
  return clean;
}

function measureNodeDistance2D(positionsById, aId, bId) {
  const pa = positionsById?.[aId];
  const pb = positionsById?.[bId];
  if (!pa || !pb) return null;
  const ax = Number.isFinite(pa.cx) ? pa.cx : pa.x;
  const ay = Number.isFinite(pa.cy) ? pa.cy : pa.y;
  const bx = Number.isFinite(pb.cx) ? pb.cx : pb.x;
  const by = Number.isFinite(pb.cy) ? pb.cy : pb.y;
  return Math.round(Math.hypot(ax - bx, ay - by));
}

function calculateDeadlineHighlight(startAt, deadlineAt, status = 'active') {
  if (['completed', 'finalized', 'verified'].includes(status)) {
    return { level: 'none', strokeColor: '#10B981', label: 'Done' };
  }
  if (!deadlineAt) {
    return { level: 'none', strokeColor: '#DF6B3B', label: 'No deadline' };
  }
  const end = new Date(deadlineAt).getTime();
  const start = startAt ? new Date(startAt).getTime() : end - 86400000 * 7;
  const now = Date.now();
  const total = Math.max(1000, end - start);
  const remaining = end - now;
  if (remaining <= 0) {
    return { level: 'red', strokeColor: '#EF4444', label: 'Overdue' };
  }
  const ratio = remaining / total;
  if (ratio <= 0.05) {
    return { level: 'red', strokeColor: '#EF4444', label: `${Math.round(ratio * 100)}% remaining` };
  }
  if (ratio <= 0.25) {
    return { level: 'orange', strokeColor: '#F97316', label: `${Math.round(ratio * 100)}% remaining` };
  }
  if (ratio <= 0.5) {
    return { level: 'yellow', strokeColor: '#EAB308', label: `${Math.round(ratio * 100)}% remaining` };
  }
  return { level: 'green', strokeColor: '#10B981', label: `${Math.round(ratio * 100)}% remaining` };
}

async function persistWorkflowToSupabase(db, workflowId, deleted = false) {
  if (!db?.rpc || db.__isLocalVisualOverlay || !workflowId) return;
  try {
    if (deleted) {
      await db.rpc('atax_mcp_workflow_upsert_v1', {
        payload: {
          slug: workflowId,
          name: workflowId,
          description: '',
          status: 'archived',
          steps: [],
          edges: [],
          metadata: {
            kind: 'atax_capability_workflow',
            workflowId,
            deleted: true,
            deletedAt: new Date().toISOString(),
          },
        },
      });
      return;
    }
    const graph = getWorkflowGraph(workflowId);
    await db.rpc('atax_mcp_workflow_upsert_v1', {
      payload: {
        slug: graph.workflow.id,
        name: graph.workflow.name,
        description: graph.workflow.description || '',
        status: graph.workflow.status || 'draft',
        steps: graph.capabilityNodes,
        edges: graph.edges,
        metadata: {
          kind: 'atax_capability_workflow',
          version: 1,
          workflow: graph.workflow,
          capabilityNodes: graph.capabilityNodes,
          aspectNodes: graph.aspectNodes,
          subWorkflowNodes: graph.subWorkflowNodes,
          branchingNodes: graph.branchingNodes,
          stickyNotes: graph.stickyNotes,
          groupBoxes: graph.groupBoxes,
          edges: graph.edges,
        },
      },
    });
  } catch {
    // Visual store keeps workflow state available even if Supabase RPC is unavailable
  }
}

async function persistVisualStateToSupabase(db) {
  if (!db?.rpc || db.__isLocalVisualOverlay) return;
  try {
    await db.rpc('atax_mcp_workflow_upsert_v1', {
      payload: {
        slug: '__atax_visual_substrate_state__',
        name: 'ATAX Visual Substrate State',
        description: 'Persisted ATAX visual substrate configuration and annotations',
        status: 'archived',
        steps: [],
        edges: [],
        metadata: {
          kind: 'atax_visual_substrate_state',
          version: 1,
          state: getVisualState(),
        },
      },
    });
  } catch {
    // Visual store keeps state available even if Supabase RPC is unavailable
  }
}

async function hydrateWorkflowsFromSupabase(db) {
  if (!db?.rpc || db.__isLocalVisualOverlay) return;
  try {
    const rows = await db.rpc('atax_mcp_workflows_list_v1', {});
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      hydrateWorkflowFromRemote(row);
    }
  } catch {
    // Ignore hydration failure when workflow table/RPC is unavailable
  }
}

function buildWorkflowExecutionGuidance(workflow, graph = null) {
  const wf = workflow || graph?.workflow || {};
  const capNodes = Array.isArray(graph?.capabilityNodes) ? graph.capabilityNodes : [];
  const aspectNodes = Array.isArray(graph?.aspectNodes) ? graph.aspectNodes : [];
  const branchNodes = Array.isArray(graph?.branchingNodes) ? graph.branchingNodes : [];
  const subWorkflows = Array.isArray(graph?.subWorkflowNodes) ? graph.subWorkflowNodes : [];
  const edges = Array.isArray(graph?.edges) ? graph.edges : [];
  const status = String(wf.status || 'draft').toLowerCase();

  const readinessWarnings = [];
  if (status === 'draft') {
    readinessWarnings.push('Workflow status is draft; review and validate steps before production execution.');
  }
  if (capNodes.length === 0 && subWorkflows.length === 0) {
    readinessWarnings.push('Workflow has no executable capability or sub-workflow nodes.');
  }
  if ((capNodes.length + branchNodes.length + subWorkflows.length) > 1 && edges.length === 0) {
    readinessWarnings.push('Workflow has multiple nodes with 0 edges; execution order is not explicitly wired.');
  }

  const executionSteps = [
    ...capNodes.map((n, idx) => ({
      step: idx + 1,
      nodeId: n.id,
      kind: 'capability',
      label: n.label || n.capabilityName || n.capabilityId || n.id,
      capabilityId: n.capabilityId || null,
      inputs: n.inputs || {},
      outputs: n.outputs || {},
    })),
    ...branchNodes.map((n, idx) => ({
      step: capNodes.length + idx + 1,
      nodeId: n.id,
      kind: 'branch',
      label: n.label || n.variant || 'branch',
      variant: n.variant || null,
    })),
    ...subWorkflows.map((n, idx) => ({
      step: capNodes.length + branchNodes.length + idx + 1,
      nodeId: n.id,
      kind: 'subworkflow',
      label: n.label || n.targetWorkflowId || n.id,
      targetWorkflowId: n.targetWorkflowId || null,
    })),
  ];

  const executable = status === 'active' && (capNodes.length > 0 || subWorkflows.length > 0);
  const readinessStatus = status === 'archived'
    ? 'archived'
    : executable && readinessWarnings.length === 0
      ? 'ready'
      : 'draft_incomplete';

  return {
    workflowId: wf.id || null,
    name: wf.name || 'Unnamed Workflow',
    status,
    executable,
    readinessStatus,
    readinessWarnings,
    trigger: wf.trigger || 'external_agent_invocation_or_worksocket',
    preconditions: [
      'Caller holds authorized ATAX MCP scopes for each referenced capability.',
      ...(status !== 'active' ? ['Workflow should be promoted from draft to active after verification.'] : []),
    ],
    requiredContext: [
      'Explore relevant Vision/Goal/Task context and local guardrails via the focal viewport (atax_visual_brain_viewport_get / jump / step).',
      ...(aspectNodes.length > 0 ? [`Inspect ${aspectNodes.length} workflow aspect node(s) for domain parameters.`] : []),
    ],
    relevantBrains: wf.brainIds || ['visions:root'],
    executionSteps,
    capabilities: capNodes.map((n) => ({
      nodeId: n.id,
      capabilityId: n.capabilityId || null,
      label: n.label || n.capabilityName || n.capabilityId || n.id,
    })),
    inputsAndOutputs: {
      inputs: wf.inputs || [],
      outputs: wf.outputs || [],
      edgeCount: edges.length,
    },
    failureHandling: {
      strategy: 'fail_closed',
      onError: 'Stop on failed step, record diagnostic memory via atax_domain_space_memory_store, and preserve or release WorkSocket claim cleanly.',
    },
    acceptanceCriteria: Array.isArray(wf.acceptanceCriteria) && wf.acceptanceCriteria.length > 0
      ? wf.acceptanceCriteria
      : ['All workflow steps complete without error', 'Outputs satisfy applicable rule_set constraints'],
    verificationRequirements: [
      'Verify outputs against acceptanceCriteria and applicable rule_sets.',
      'Attach verification evidence before committing a WorkSocket.',
    ],
    persistenceRequirements: [
      'Persist learned findings or failure diagnostics via atax_domain_space_memory_store.',
      'Record WorkSocket completion evidence via atax_commit_socket.',
    ],
  };
}

export const visualTools = [
  // 1. Inspect live visual graph layout, hierarchy, and annotations
  tool(
    'atax_visual_graph_inspect',
    'Inspect visual canvas elements, layout coordinates, deadline highlights, branching nodes, variables, field breaks, eval gates, attached capabilities, workflows, and custom connections for a given scope (e.g. root, visions:root, systems, vision:<uuid>, goal:<uuid>, workflow:<id>)',
    'atax:read',
    one('inspect scope', {
      scope_key: S.optText('Canvas scope: "root", "visions:root", "visions:brain:<id>", "systems", "vision:<id>", "goal:<id>", or "workflow:<id>"', 120),
      brain_id: S.optText('Optional Brain ID (resolves scope_key automatically when scope_key is omitted)', 120),
    }, []),
    async (args, db) => {
      const scopeKey = args.scope_key ? resolveTargetScopeKey(args.scope_key, false) : resolveBrainScopeKey(args.brain_id);
      if (scopeKey.startsWith('workflow:')) {
        await hydrateWorkflowsFromSupabase(db);
      }
      const state = getVisualState();
      const scopeBranching = state.branchingNodes.filter((n) => n.scopeKey === scopeKey);
      const scopeSticky = state.stickyNotes.filter((n) => n.scopeKey === scopeKey);
      const scopeGroups = state.groupBoxes.filter((b) => b.scopeKey === scopeKey);
      const scopeCustomNodes = state.customDomainNodes.filter((n) => n.scopeKey === scopeKey);
      const scopeVariables = (state.objectVariables || []).filter((v) => v.scopeKey === scopeKey);
      const scopeFieldBreaks = (state.fieldBreakNodes || []).filter((f) => f.scopeKey === scopeKey);
      const scopeEvalNodes = (state.evalNodes || []).filter((e) => e.scopeKey === scopeKey);
      const scopeAttachedCaps = (state.attachedCapabilities || []).filter((a) => a.scopeKey === scopeKey);
      const scopeScriptNodes = (state.scriptNodes || []).filter((s) => s.scopeKey === scopeKey);
      const scopeTaskSteps = (state.taskSteps || []).filter((t) => t.scopeKey === scopeKey);
      const scopeEdges = state.customEdges.filter((e) => e.scopeKey === scopeKey);
      const scopePositions = state.savedPositions[scopeKey] || {};
      const resolvedConstraints = resolveApplicableConstraints({
        targetScopeKey: scopeKey,
        parentScopeKeys:
          scopeKey !== 'root' && scopeKey !== 'visions:root'
            ? ['visions:root', 'root']
            : [],
      });

      let workflowMeta = null;
      let workflowCapabilityNodes = [];
      let workflowAspectNodes = [];
      let workflowSubWorkflowNodes = [];
      if (scopeKey.startsWith('workflow:')) {
        const wfId = scopeKey.slice('workflow:'.length);
        workflowMeta = (state.workflows || []).find((w) => w.id === wfId) || null;
        workflowCapabilityNodes = (state.workflowCapabilityNodes || []).filter((n) => n.workflowId === wfId);
        workflowAspectNodes = (state.workflowAspectNodes || []).filter((n) => n.workflowId === wfId);
        workflowSubWorkflowNodes = (state.workflowSubWorkflowNodes || []).filter((n) => n.workflowId === wfId);
      }

      let domainNodes = [];
      let parentTask = null;

      try {
        if (
          scopeKey === 'root' ||
          scopeKey === 'visions' ||
          scopeKey === 'visions:root' ||
          scopeKey.startsWith('vision:') ||
          scopeKey.startsWith('visions:vision:') ||
          scopeKey.startsWith('goal:') ||
          scopeKey.startsWith('visions:goal:') ||
          scopeKey.startsWith('task:') ||
          scopeKey.startsWith('visions:task:')
        ) {
          if (db?.rpc) {
            const overview = await db.rpc('agent_context_overview', {});
            const visions = overview?.visions || overview?.universe?.visions || [];
            const goals = overview?.goals || [];
            const tasks = overview?.tasks || [];

            if (scopeKey === 'root' || scopeKey === 'visions' || scopeKey === 'visions:root') {
              domainNodes = visions.map((v) => {
                const override = state.deadlineOverrides[v.id];
                const highlight = calculateDeadlineHighlight(
                  override?.startAt || v.created_at,
                  override?.deadlineAt || v.deadline_at,
                  v.status
                );
                return {
                  id: v.id,
                  kind: 'vision',
                  title: v.title,
                  key: v.readable_key || v.key,
                  status: v.status,
                  deadlineHighlight: highlight,
                  customBodyColor: state.nodeColors.byNodeId[v.id] || state.nodeColors.byType.vision,
                  position: scopePositions[v.id] || { x: 260, y: 220 },
                };
              });
            } else if (scopeKey.startsWith('vision:') || scopeKey.startsWith('visions:vision:')) {
              const visionId = scopeKey.startsWith('visions:vision:')
                ? scopeKey.slice('visions:vision:'.length)
                : scopeKey.slice('vision:'.length);
              domainNodes = goals
                .filter((g) => g.vision_id === visionId || g.visionId === visionId)
                .map((g) => {
                  const override = state.deadlineOverrides[g.id];
                  const highlight = calculateDeadlineHighlight(
                    override?.startAt || g.created_at,
                    override?.deadlineAt || g.deadline_at,
                    g.status
                  );
                  return {
                    id: g.id,
                    kind: 'goal',
                    title: g.title,
                    key: g.readable_key || g.key,
                    status: g.status,
                    deadlineHighlight: highlight,
                    customBodyColor: state.nodeColors.byNodeId[g.id] || state.nodeColors.byType.goal,
                    position: scopePositions[g.id] || { x: 260, y: 220 },
                  };
                });
            } else if (scopeKey.startsWith('goal:') || scopeKey.startsWith('visions:goal:')) {
              const goalId = scopeKey.startsWith('visions:goal:')
                ? scopeKey.slice('visions:goal:'.length)
                : scopeKey.slice('goal:'.length);
              domainNodes = tasks
                .filter((t) => t.goal_id === goalId || t.goalId === goalId)
                .map((t) => {
                  const override = state.deadlineOverrides[t.id];
                  const highlight = calculateDeadlineHighlight(
                    override?.startAt || t.created_at,
                    override?.deadlineAt || t.due_at,
                    t.status
                  );
                  return {
                    id: t.id,
                    kind: 'task',
                    title: t.title,
                    key: t.readable_key || t.key,
                    status: t.status,
                    deadlineHighlight: highlight,
                    customBodyColor: state.nodeColors.byNodeId[t.id] || state.nodeColors.byType.task,
                    position: scopePositions[t.id] || { x: 260, y: 220 },
                  };
                });
            } else if (scopeKey.startsWith('task:') || scopeKey.startsWith('visions:task:')) {
              const taskId = scopeKey.startsWith('visions:task:')
                ? scopeKey.slice('visions:task:'.length)
                : scopeKey.slice('task:'.length);
              const matched = tasks.find((t) => t.id === taskId);
              if (matched) {
                parentTask = {
                  id: matched.id,
                  title: matched.title,
                  key: matched.readable_key || matched.key,
                  status: matched.status,
                };
              }
              // Inside a task workspace, nodes remain detached (no inner taskNode)
              domainNodes = [];
            }
          }
        } else if (
          scopeKey === 'systems' ||
          scopeKey === 'systems:root' ||
          scopeKey.startsWith('system:') ||
          scopeKey.startsWith('systems:system:')
        ) {
          if (db?.rpc) {
            const overview = await db.rpc('agent_context_overview', {});
            const systems = overview?.systems || [];
            if (scopeKey === 'systems' || scopeKey === 'systems:root') {
              domainNodes = systems
                .filter((s) => !s.parent_system_id && !s.parentSystemId)
                .map((s) => ({
                  id: s.id || s.system_key,
                  kind: 'system',
                  title: s.name || s.title || s.system_key,
                  key: s.system_key,
                  status: s.status || 'active',
                  customBodyColor: state.nodeColors.byNodeId[s.id || s.system_key] || state.nodeColors.byType.system,
                  position: scopePositions[s.id || s.system_key] || { x: 260, y: 220 },
                }));
            } else {
              const systemId = scopeKey.startsWith('systems:system:')
                ? scopeKey.slice('systems:system:'.length)
                : scopeKey.slice('system:'.length);
              const parentSys = systems.find((s) => s.id === systemId || s.system_key === systemId);
              const resolvedParentId = parentSys?.id || systemId;
              domainNodes = systems
                .filter((s) => (s.parent_system_id || s.parentSystemId) === resolvedParentId)
                .map((s) => ({
                  id: s.id || s.system_key,
                  kind: 'subsystem',
                  title: s.name || s.title || s.system_key,
                  key: s.system_key,
                  status: s.status || 'active',
                  customBodyColor: state.nodeColors.byNodeId[s.id || s.system_key] || state.nodeColors.byType.subsystem,
                  position: scopePositions[s.id || s.system_key] || { x: 260, y: 220 },
                }));
            }
          }
        }
      } catch {
        // Fallback: continue with visual state elements if substrate rpc is unavailable
      }

      return {
        scopeKey,
        ...(parentTask ? { parentTask } : {}),
        ...(workflowMeta ? { workflow: workflowMeta } : {}),
        domainNodes: [...domainNodes, ...scopeCustomNodes],
        branchingNodes: scopeBranching,
        objectVariables: scopeVariables,
        fieldBreakNodes: scopeFieldBreaks,
        evalNodes: scopeEvalNodes,
        attachedCapabilities: scopeAttachedCaps,
        scriptNodes: scopeScriptNodes,
        taskSteps: scopeTaskSteps,
        workflowCapabilityNodes,
        workflowAspectNodes,
        workflowSubWorkflowNodes,
        stickyNotes: scopeSticky,
        inheritedRuleSets: resolvedConstraints.ruleSets,
        constraints: resolvedConstraints.constraints,
        groupBoxes: scopeGroups,
        customEdges: scopeEdges,
        proximityEdges: scopeEdges.filter((e) => e.id.startsWith('auto-prox:') || e.id.startsWith('auto-prox-cap:')),
        brokenProximityEdges: listBrokenProximityEdges(scopeKey),
        autoConnectProximity: getAutoConnectProximity(),
        savedPositions: scopePositions,
        nodeColorPreferences: state.nodeColors,
        nodeSeeds: getNodeAnimationSeeds(),
        brains: listBrains(),
        activeBrain: getBrain(args.brain_id || (scopeKey.startsWith('visions:brain:') ? scopeKey.slice('visions:brain:'.length) : 'brain-default')),
        ...(() => {
          const extNodes = domainNodes.map((n) => ({
            id: n.id,
            kind: n.kind || 'vision',
            title: n.title,
            x: n.position?.x ?? 0,
            y: n.position?.y ?? 0,
            domainTags: Array.isArray(n.domainTags) ? n.domainTags : [],
          }));
          const fabricSummary = computeScopeFabricAndGhostWires(scopeKey, extNodes);
          const reconciled = reconcileScopeSemanticSpace(scopeKey, { persist: false, externalNodes: extNodes });
          return {
            ambientCapabilities: reconciled.ambientCapabilities || [],
            proximityBindingsByNodeId: reconciled.bindingsByNodeId || {},
            parentContextTags: reconciled.parentContextTags || [],
            ...(reconciled.inheritedFromParentGoal
              ? { inheritedFromParentGoal: reconciled.inheritedFromParentGoal }
              : {}),
            fabricDistortion: {
              enabled: fabricSummary.fabricEnabled,
              dims: 64,
              distortedTagCount: fabricSummary.fabric?.distortedTagCount ?? 0,
              pairPullCount: fabricSummary.fabric?.pairPullCount ?? 0,
              warpedTagPairs: fabricSummary.fabric?.warpedTagPairs ?? [],
            },
            ghostWireCandidates: fabricSummary.ghostWires,
          };
        })(),
        counts: {
          domainNodes: domainNodes.length + scopeCustomNodes.length,
          branchingNodes: scopeBranching.length,
          objectVariables: scopeVariables.length,
          fieldBreakNodes: scopeFieldBreaks.length,
          evalNodes: scopeEvalNodes.length,
          attachedCapabilities: scopeAttachedCaps.length,
          scriptNodes: scopeScriptNodes.length,
          taskSteps: scopeTaskSteps.length,
          workflowCapabilityNodes: workflowCapabilityNodes.length,
          workflowAspectNodes: workflowAspectNodes.length,
          workflowSubWorkflowNodes: workflowSubWorkflowNodes.length,
          stickyNotes: scopeSticky.length,
          groupBoxes: scopeGroups.length,
          customEdges: scopeEdges.length,
        },
      };
    }
  ),

  // 2. Branching node creation
  tool(
    'atax_visual_branching_node_create',
    'Create a visual branching logic node: multi_in_single_out selector (funnel), single_in_multi_out router (prism), or fan_out fork (parallel broadcast manifold)',
    'atax:write',
    one('create branching node', {
      kind: {
        type: 'string',
        enum: ['multi_in_single_out', 'single_in_multi_out', 'fan_out'],
        description: 'Branching node archetype',
      },
      scope_key: S.text('Target canvas scope (e.g. "root", "systems", "vision:<id>", "goal:<id>")', 120),
      x: S.int('Canvas X coordinate', -100000, 100000),
      y: S.int('Canvas Y coordinate', -100000, 100000),
      title: S.optText('Custom title label', 100),
      rule: S.optText('Logic rule (e.g. "First Ready", "Condition Match", "Parallel Broadcast")', 100),
      description: S.optText('Brief description of the branching function', 256),
      port_count: {
        type: 'integer',
        minimum: 2,
        maximum: 4,
        description: 'Number of dynamic ports (2 to 4)',
      },
      port_labels: {
        type: 'array',
        items: S.text('Port handle label', 40),
        maxItems: 4,
        description: 'Optional custom labels for each dynamic port handle',
      },
    }, ['kind', 'scope_key', 'x', 'y']),
    async (args) => {
      const created = addBranchingNode({
        kind: args.kind,
        scopeKey: args.scope_key,
        x: args.x,
        y: args.y,
        title: args.title,
        rule: args.rule,
        description: args.description,
        portCount: args.port_count,
        portLabels: args.port_labels,
      });
      return { success: true, node: created };
    }
  ),

  // 3. Branching node update
  tool(
    'atax_visual_branching_node_update',
    'Update an existing branching logic node title, rule, port count, port labels, or coordinates',
    'atax:write',
    one('update branching node', {
      id: S.text('Branching node ID', 120),
      title: S.optText('Updated title', 100),
      rule: S.optText('Updated logic rule', 100),
      description: S.optText('Updated description', 256),
      port_count: {
        type: 'integer',
        minimum: 2,
        maximum: 4,
        description: 'Updated port count (2 to 4)',
      },
      port_labels: {
        type: 'array',
        items: S.text('Port handle label', 40),
        maxItems: 4,
        description: 'Updated port labels',
      },
      x: { type: 'integer', minimum: -100000, maximum: 100000, description: 'Updated X coordinate' },
      y: { type: 'integer', minimum: -100000, maximum: 100000, description: 'Updated Y coordinate' },
    }, ['id']),
    async (args) => {
      const updated = updateBranchingNode(args.id, {
        title: args.title,
        rule: args.rule,
        description: args.description,
        portCount: args.port_count,
        portLabels: args.port_labels,
        x: args.x,
        y: args.y,
      });
      return { success: true, node: updated };
    }
  ),

  // 4. Branching node delete
  tool(
    'atax_visual_branching_node_delete',
    'Delete a visual branching logic node and any incident custom edges',
    'atax:write',
    one('delete branching node', {
      id: S.text('Branching node ID to remove', 120),
    }, ['id']),
    async (args) => {
      return deleteBranchingNode(args.id);
    }
  ),

  // 5. Sticky note create
  tool(
    'atax_visual_sticky_note_create',
    'Create a visual sticky note / memory / rule_set in the Working Brain (default) or specified scope with semantic domain_tags; automatically positions in 64D space and binds to nearby Visions/Goals by proximity',
    'atax:write',
    one('create sticky note', {
      scope_key: S.optText('Canvas scope (defaults to active Working Brain when omitted or "working"; also accepts "visions:root", "visions:brain:<id>", "vision:<id>", "goal:<id>")', 120),
      note_type: { type: 'string', enum: ['context', 'rule_set', 'memory', 'guardrail'], description: 'Sticky note type (context, memory, rule_set, or guardrail)' },
      name: S.optText('Optional sticky note title', 120),
      text: { type: 'string', description: 'Note markdown content (or numbered rules for rule_set)', maxLength: 4000 },
      rules: { type: 'array', maxItems: 100, items: S.text('Constraint rule statement', 500), description: 'Numbered constraint statements when note_type is rule_set' },
      domain_tags: { type: 'array', maxItems: 24, items: S.text('Semantic domain tag', 80), description: 'Semantic tags positioning this note in 64D space and auto-connecting it to nearby Visions/Goals' },
      x: S.int('Optional fallback X coordinate (overridden by 64D semantic layout when domain_tags are present)', -100000, 100000),
      y: S.int('Optional fallback Y coordinate (overridden by 64D semantic layout when domain_tags are present)', -100000, 100000),
      color: S.optText('Color hex (e.g. #FEF08A Canary, #BBF7D0 Mint, #BAE6FD Sky, #FED7AA Peach, #FECDD3 Rose)', 32),
      width: { type: 'integer', minimum: 120, maximum: 1200, description: 'Note width in pixels' },
      height: { type: 'integer', minimum: 80, maximum: 1200, description: 'Note height in pixels' },
    }, ['text']),
    async (args) => {
      const scopeKey = resolveTargetScopeKey(args.scope_key, true);
      const created = addStickyNote({
        scopeKey,
        noteType: args.note_type,
        name: args.name,
        text: args.text,
        rules: args.rules,
        domainTags: args.domain_tags,
        x: args.x,
        y: args.y,
        color: args.color,
        width: args.width,
        height: args.height,
      });
      const reconciled = reconcileScopeSemanticSpace(scopeKey, { persist: true });
      return {
        success: true,
        scopeKey,
        stickyNote: created,
        semanticContext: reconciled.bindingsByNodeId?.[created.id] || null,
        proximityEdgesAdded: reconciled.proximityEdgesAdded,
        proximityEdgesRemoved: reconciled.proximityEdgesRemoved,
      };
    }
  ),

  // 6. Sticky note update
  tool(
    'atax_visual_sticky_note_update',
    'Update type, rules, text, color, position, or dimensions of an existing visual sticky note',
    'atax:write',
    one('update sticky note', {
      id: S.text('Sticky note ID', 120),
      note_type: { type: 'string', enum: ['context', 'rule_set', 'memory', 'guardrail'], description: 'Updated sticky note type' },
      name: S.optText('Updated sticky note title', 120),
      text: { type: 'string', description: 'Updated text content', maxLength: 4000 },
      rules: { type: 'array', maxItems: 100, items: S.text('Constraint rule statement', 500), description: 'Updated numbered constraint statements for rule_set' },
      domain_tags: { type: 'array', maxItems: 24, items: S.text('Semantic domain tag', 80), description: 'Updated semantic domain tags' },
      color: S.optText('Updated color hex', 32),
      x: { type: 'integer', minimum: -100000, maximum: 100000, description: 'Updated X coordinate' },
      y: { type: 'integer', minimum: -100000, maximum: 100000, description: 'Updated Y coordinate' },
      width: { type: 'integer', minimum: 120, maximum: 1200, description: 'Updated width' },
      height: { type: 'integer', minimum: 80, maximum: 1200, description: 'Updated height' },
    }, ['id']),
    async (args) => {
      const updated = updateStickyNote(args.id, {
        ...(args.note_type !== undefined ? { noteType: args.note_type } : {}),
        ...(args.name !== undefined ? { name: args.name } : {}),
        ...(args.text !== undefined ? { text: args.text } : {}),
        ...(args.rules !== undefined ? { rules: args.rules } : {}),
        ...(args.domain_tags !== undefined ? { domainTags: args.domain_tags } : {}),
        ...(args.color !== undefined ? { color: args.color } : {}),
        ...(args.x !== undefined ? { x: args.x } : {}),
        ...(args.y !== undefined ? { y: args.y } : {}),
        ...(args.width !== undefined ? { width: args.width } : {}),
        ...(args.height !== undefined ? { height: args.height } : {}),
      });
      const reconciled = reconcileScopeSemanticSpace(updated.scopeKey, { persist: true });
      return {
        success: true,
        stickyNote: updated,
        semanticContext: reconciled.bindingsByNodeId?.[updated.id] || null,
        proximityEdgesAdded: reconciled.proximityEdgesAdded,
        proximityEdgesRemoved: reconciled.proximityEdgesRemoved,
      };
    }
  ),

  // 7. Sticky note delete
  tool(
    'atax_visual_sticky_note_delete',
    'Delete a visual sticky note from the canvas',
    'atax:write',
    one('delete sticky note', {
      id: S.text('Sticky note ID to delete', 120),
    }, ['id']),
    async (args) => {
      return deleteStickyNote(args.id);
    }
  ),

  // 8. Grouping box create
  tool(
    'atax_visual_group_box_create',
    'Create a visual grouping box to enclose and organize nodes on the canvas',
    'atax:write',
    one('create grouping box', {
      scope_key: S.text('Canvas scope (e.g. "root", "systems", "vision:<id>", "goal:<id>")', 120),
      title: S.text('Grouping box title header', 100),
      color: S.optText('Color hex (e.g. #E04819 Terracotta, #10B981 Emerald, #F59E0B Amber, #38BDF8 Cobalt, #A78BFA Violet)', 32),
      x: S.int('Canvas top-left X coordinate', -100000, 100000),
      y: S.int('Canvas top-left Y coordinate', -100000, 100000),
      width: { type: 'integer', minimum: 200, maximum: 4000, description: 'Box width in pixels' },
      height: { type: 'integer', minimum: 150, maximum: 4000, description: 'Box height in pixels' },
    }, ['scope_key', 'title', 'x', 'y']),
    async (args) => {
      const created = addGroupingBox({
        scopeKey: args.scope_key,
        title: args.title,
        color: args.color,
        x: args.x,
        y: args.y,
        width: args.width,
        height: args.height,
      });
      return { success: true, groupBox: created };
    }
  ),

  // 9. Grouping box update
  tool(
    'atax_visual_group_box_update',
    'Update title, color, position, or dimensions of an existing visual grouping box',
    'atax:write',
    one('update grouping box', {
      id: S.text('Grouping box ID', 120),
      title: S.optText('Updated title', 100),
      color: S.optText('Updated color hex', 32),
      x: { type: 'integer', minimum: -100000, maximum: 100000, description: 'Updated X coordinate' },
      y: { type: 'integer', minimum: -100000, maximum: 100000, description: 'Updated Y coordinate' },
      width: { type: 'integer', minimum: 200, maximum: 4000, description: 'Updated width' },
      height: { type: 'integer', minimum: 150, maximum: 4000, description: 'Updated height' },
    }, ['id']),
    async (args) => {
      const updated = updateGroupingBox(args.id, args);
      return { success: true, groupBox: updated };
    }
  ),

  // 10. Grouping box delete
  tool(
    'atax_visual_group_box_delete',
    'Delete a visual grouping box from the canvas',
    'atax:write',
    one('delete grouping box', {
      id: S.text('Grouping box ID to delete', 120),
    }, ['id']),
    async (args) => {
      return deleteGroupingBox(args.id);
    }
  ),

  // 11. Custom flow edge create (voluntary wire — also distorts 64D semantic space & pulls connected nodes/tags closer!)
  tool(
    'atax_visual_edge_create',
    'Connect a voluntary wire between any two nodes (Vision<->Vision, Goal<->Goal, distant Sticky Note->Vision, distant Capability->Vision, Capability<->Capability, or flow control). In semantic scopes (including Working Brain), wiring pulls both nodes and their tags closer in 64D space, distorting the semantic fabric and updating proximity connections.',
    'atax:write',
    one('create flow edge', {
      scope_key: S.optText('Canvas scope (defaults to active Working Brain when omitted or "working"; also accepts "visions:root", "visions:brain:<id>", "systems", "vision:<id>", "goal:<id>", "workflow:<id>")', 120),
      source: S.text('Source node ID (e.g. vision ID, sticky note ID, or ambient capability ID "semantic-cap:<slug>")', 120),
      target: S.text('Target node ID', 120),
      source_handle: S.optText('Source handle ID (e.g. "out", "out-cap:capabilities", "out-0", "s-right")', 120),
      target_handle: S.optText('Target handle ID (e.g. "in", "in-ctx", "in-cap:capabilities", "in-data:any", "t-left")', 120),
      source_type: S.portType('Optional source port data type'),
      target_type: S.portType('Optional target port data type'),
      typed: S.bool('Mark edge as typed data flow edge'),
      label: S.optText('Edge label (defaults to "flow")', 60),
    }, ['source', 'target']),
    async (args, db) => {
      const scopeKey = resolveTargetScopeKey(args.scope_key, true);
      const beforeFabric = computeScopeFabricAndGhostWires(scopeKey, [], { useSemanticLayout: true });
      const distanceBefore = measureNodeDistance2D(beforeFabric.positionsById, args.source, args.target);
      const created = addCustomEdge({
        scopeKey,
        source: args.source,
        target: args.target,
        sourceHandle: args.source_handle,
        targetHandle: args.target_handle,
        sourceType: args.source_type,
        targetType: args.target_type,
        typed: args.typed,
        label: args.label,
      });
      if (scopeKey.startsWith('workflow:')) {
        await persistWorkflowToSupabase(db, scopeKey.slice('workflow:'.length));
      }
      const reconciled = reconcileScopeSemanticSpace(scopeKey, { persist: true });
      const distanceAfter = measureNodeDistance2D(reconciled.positionsById, args.source, args.target);
      return {
        success: true,
        scopeKey,
        edge: created,
        semanticDistortion: {
          enabled: reconciled.fabricEnabled,
          dims: 64,
          distortedTagCount: reconciled.fabric?.distortedTagCount ?? 0,
          pairPullCount: reconciled.fabric?.pairPullCount ?? 0,
          distanceBefore,
          distanceAfter,
          nodesPulledCloser:
            distanceBefore !== null && distanceAfter !== null ? distanceAfter < distanceBefore : null,
          warpedTagPairs: (reconciled.fabric?.warpPairs || []).slice(0, 12),
          proximityEdgesAdded: reconciled.proximityEdgesAdded,
          proximityEdgesRemoved: reconciled.proximityEdgesRemoved,
        },
      };
    }
  ),

  // 12. Custom flow edge delete
  tool(
    'atax_visual_edge_delete',
    'Delete a custom visual flow edge connection by edge ID',
    'atax:write',
    one('delete flow edge', {
      id: S.text('Custom edge ID to remove', 120),
    }, ['id']),
    async (args, db) => {
      const existingEdge = listCustomEdges().find((e) => e.id === args.id);
      const result = deleteCustomEdge(args.id);
      if (existingEdge?.scopeKey?.startsWith('workflow:')) {
        await persistWorkflowToSupabase(db, existingEdge.scopeKey.slice('workflow:'.length));
      }
      if (existingEdge?.scopeKey) {
        const reconciled = reconcileScopeSemanticSpace(existingEdge.scopeKey, { persist: true });
        return {
          ...result,
          proximityEdgesAdded: reconciled.proximityEdgesAdded,
          proximityEdgesRemoved: reconciled.proximityEdgesRemoved,
        };
      }
      return result;
    }
  ),

  // 13. Custom flow edge list
  tool(
    'atax_visual_edge_list',
    'List all custom visual flow edges, optionally filtered by canvas scope',
    'atax:read',
    one('list flow edges', {
      scope_key: S.optText('Optional scope filter (e.g. "root", "systems", "vision:<id>")', 120),
    }),
    async (args) => {
      const edges = listCustomEdges(args.scope_key);
      return { edges, count: edges.length };
    }
  ),

  // 13b. Proximity edge break (explicit user/MCP suppression for sticky notes & capabilities)
  tool(
    'atax_visual_proximity_edge_break',
    'Explicitly break (suppress) a proximity-driven auto-connection between a Sticky Note or Capability and a Vision/Goal so proximity auto-connect will not immediately re-attach it until restored',
    'atax:write',
    one('break proximity edge', {
      edge_id: S.optText('Exact proximity edge ID (e.g. "auto-prox:<noteId>-><targetId>" or "auto-prox-cap:semantic-cap:<slug>-><targetId>")', 200),
      scope_key: S.optText('Canvas scope (e.g. "visions:root", "visions:brain:<id>", "visions:vision:<id>")', 120),
      source: S.optText('Source Sticky Note ID or ambient Capability node ID (e.g. "semantic-cap:<slug>")', 120),
      target: S.optText('Target Vision or Goal node ID', 120),
      kind: { type: 'string', enum: ['sticky_note', 'capability'], description: 'Optional source kind ("sticky_note" or "capability")' },
      reason: S.optText('Optional reason for breaking this proximity connection', 300),
    }),
    async (args) => {
      const scopeKey = resolveTargetScopeKey(args.scope_key, true);
      return breakProximityEdge({
        id: args.edge_id,
        scopeKey,
        source: args.source,
        target: args.target,
        kind: args.kind,
        reason: args.reason,
        brokenBy: 'mcp',
      });
    }
  ),

  // 13c. Proximity edge restore (un-suppress so proximity auto-connect manages it again)
  tool(
    'atax_visual_proximity_edge_restore',
    'Restore (un-suppress) a previously broken proximity connection so proximity auto-connect manages making and breaking it again',
    'atax:write',
    one('restore proximity edge', {
      edge_id: S.optText('Exact broken proximity edge ID to restore', 200),
      scope_key: S.optText('Optional canvas scope filter', 120),
      source: S.optText('Source Sticky Note ID or ambient Capability node ID', 120),
      target: S.optText('Target Vision or Goal node ID', 120),
    }),
    async (args) => {
      const scopeKey = args.scope_key ? resolveTargetScopeKey(args.scope_key, false) : undefined;
      const res = restoreProximityEdge({
        id: args.edge_id,
        scopeKey,
        source: args.source,
        target: args.target,
      });
      const reconcileScope = scopeKey || resolveBrainScopeKey('working');
      const reconciled = reconcileScopeSemanticSpace(reconcileScope, { persist: true });
      return {
        ...res,
        proximityEdgesAdded: reconciled.proximityEdgesAdded,
        proximityEdgesRemoved: reconciled.proximityEdgesRemoved,
      };
    }
  ),

  // 13d. List active & broken proximity connections and auto-connect status
  tool(
    'atax_visual_proximity_edges_list',
    'List active proximity-driven connections (Sticky Notes & Capabilities to Visions/Goals), explicitly broken/suppressed proximity edges, and auto-connect status',
    'atax:read',
    one('list proximity edges', {
      scope_key: S.optText('Optional canvas scope filter', 120),
    }),
    async (args) => {
      const scopeKey = args.scope_key ? resolveTargetScopeKey(args.scope_key, false) : undefined;
      if (scopeKey) {
        reconcileScopeSemanticSpace(scopeKey, { persist: true });
      }
      const edges = listCustomEdges(scopeKey).filter(
        (e) => e.id.startsWith('auto-prox:') || e.id.startsWith('auto-prox-cap:')
      );
      const broken = listBrokenProximityEdges(scopeKey);
      return {
        autoConnectProximity: getAutoConnectProximity(),
        proximityEdges: edges,
        proximityEdgeCount: edges.length,
        brokenProximityEdges: broken,
        brokenCount: broken.length,
      };
    }
  ),

  // 14. Node position set
  tool(
    'atax_visual_node_position_set',
    'Persist custom canvas coordinates for any node (visions, goals, tasks, systems, subsystems, or custom nodes), controlling exact spatial layout',
    'atax:write',
    one('set node position', {
      scope_key: S.text('Canvas scope (e.g. "root", "systems", "vision:<id>", "goal:<id>")', 120),
      node_id: S.text('Node ID to position', 120),
      x: S.int('Canvas X coordinate', -100000, 100000),
      y: S.int('Canvas Y coordinate', -100000, 100000),
    }, ['scope_key', 'node_id', 'x', 'y']),
    async (args) => {
      const result = setNodePosition(args.scope_key, args.node_id, { x: args.x, y: args.y });
      const fabricSummary = computeScopeFabricAndGhostWires(args.scope_key, [], { focusNodeId: args.node_id });
      return {
        ...result,
        fabricDistortion: {
          enabled: fabricSummary.fabricEnabled,
          dims: 64,
          distortedTagCount: fabricSummary.fabric?.distortedTagCount ?? 0,
          pairPullCount: fabricSummary.fabric?.pairPullCount ?? 0,
          nodeState: fabricSummary.fabric?.nodeStatesById?.[args.node_id] || null,
        },
        ghostWireCandidates: fabricSummary.ghostWires,
      };
    }
  ),

  // 15. Node position reset
  tool(
    'atax_visual_node_position_reset',
    'Reset a node position back to automatic layout coordinates',
    'atax:write',
    one('reset node position', {
      scope_key: S.text('Canvas scope', 120),
      node_id: S.text('Node ID to reset', 120),
    }, ['scope_key', 'node_id']),
    async (args) => {
      return resetNodePosition(args.scope_key, args.node_id);
    }
  ),

  // 16. Node body color set
  tool(
    'atax_visual_node_color_set',
    'Set custom body color for an individual node or globally for a node archetype',
    'atax:write',
    one('set node color', {
      color: S.text('Hex color code (e.g. "#0B2A30")', 32),
      node_id: S.optText('Specific node ID override (if omitted, sets type preference)', 120),
      node_type: {
        type: 'string',
        enum: [
          'vision',
          'goal',
          'task',
          'agent_task',
          'human_task',
          'system',
          'subsystem',
          'capability',
          'capability_aspect',
          'sub_workflow',
          'object_variable',
          'field_break',
          'eval_node',
          'attached_capability',
          'script_node',
          'task_checklist',
          'multi_in_single_out',
          'single_in_multi_out',
          'fan_out',
        ],
        description: 'Target archetype if setting type preference',
      },
    }, ['color']),
    async (args) => {
      const updated = setNodeColor(args.color, args.node_id, args.node_type);
      return { success: true, nodeColors: updated };
    }
  ),

  // 17. Node deadline override set
  tool(
    'atax_visual_deadline_set',
    'Set a deadline override on a node to update real-time urgency highlight (green: >50% remaining, yellow: 25-50%, orange: 5-25%, red: <=5% or overdue)',
    'atax:write',
    one('set node deadline', {
      node_id: S.text('Target node ID', 120),
      deadline_at: S.text('ISO timestamp for deadline completion', 60),
      start_at: S.optText('Optional ISO timestamp for start time (defaults to now)', 60),
    }, ['node_id', 'deadline_at']),
    async (args) => {
      const record = setNodeDeadline(args.node_id, args.deadline_at, args.start_at);
      const highlight = calculateDeadlineHighlight(record.startAt, record.deadlineAt);
      return { success: true, ...record, highlightLevel: highlight.level, highlightLabel: highlight.label };
    }
  ),

  // 18. Custom domain node create
  tool(
    'atax_visual_domain_node_create',
    'Create a Vision, Goal, Task, System, or Subsystem in the Working Brain (default) or specified scope with semantic domain_tags; automatically positions in 64D space and binds matching Capabilities and Sticky-Note Memories by proximity',
    'atax:write',
    one('create domain node', {
      scope_key: S.optText('Canvas scope (defaults to active Working Brain when omitted or "working"; also accepts "visions:root", "visions:brain:<id>", "systems", etc.)', 120),
      domain_kind: {
        type: 'string',
        enum: ['vision', 'goal', 'task', 'system', 'subsystem'],
        description: 'Domain node kind',
      },
      title: S.text('Node title', 120),
      description: S.optText('Node description', 512),
      domain_tags: {
        type: 'array',
        maxItems: 24,
        items: S.text('Semantic domain tag', 80),
        description: 'Semantic tags positioning this Vision/Goal in 64D space and auto-connecting matching capabilities and memories',
      },
      status: S.optText('Status value (e.g. active, queued, completed)', 40),
      execution_actor_type: { type: 'string', enum: ['agent', 'human'], description: 'Actor type when domain_kind is task' },
      input_type: S.portType('Input port data type (defaults to string)'),
      output_type: S.portType('Output port data type (defaults to string)'),
      input_fields: S.fieldsArray('Optional explicit input handle fields [{id, name, valueType}]'),
      output_fields: S.fieldsArray('Optional explicit output handle fields [{id, name, valueType}]'),
      x: S.int('Optional fallback X coordinate (overridden by 64D semantic layout when domain_tags are present)', -100000, 100000),
      y: S.int('Optional fallback Y coordinate (overridden by 64D semantic layout when domain_tags are present)', -100000, 100000),
      parent_id: S.optText('Optional parent ID (e.g. Vision UUID for a Goal)', 120),
      readable_key: S.optText('Optional readable key', 60),
    }, ['domain_kind', 'title']),
    async (args) => {
      let scopeKey;
      if (!args.scope_key && args.domain_kind === 'goal' && args.parent_id) {
        scopeKey = `visions:vision:${String(args.parent_id).trim()}`;
      } else if (!args.scope_key && args.domain_kind === 'task' && args.parent_id) {
        scopeKey = `visions:goal:${String(args.parent_id).trim()}`;
      } else {
        scopeKey = resolveTargetScopeKey(args.scope_key, true);
      }
      const created = addCustomDomainNode({
        scopeKey,
        domainKind: args.domain_kind,
        title: args.title,
        description: args.description,
        domainTags: args.domain_tags,
        status: args.status,
        executionActorType: args.execution_actor_type,
        inputType: args.input_type,
        outputType: args.output_type,
        inputFields: args.input_fields,
        outputFields: args.output_fields,
        x: args.x,
        y: args.y,
        parentId: args.parent_id,
        readableKey: args.readable_key,
      });
      const reconciled = reconcileScopeSemanticSpace(scopeKey, { persist: true });
      const binding = reconciled.bindingsByNodeId?.[created.id] || null;
      return {
        success: true,
        scopeKey,
        fabricEnabled: reconciled.fabricEnabled,
        parentContextTags: reconciled.parentContextTags || [],
        node: created,
        semanticContext: binding,
        boundCapabilities: binding?.boundCapabilities || [],
        boundMemories: binding?.boundMemories || [],
        boundRuleSets: binding?.boundRuleSets || [],
        ...(reconciled.inheritedFromParentGoal
          ? {
              inheritedCapabilities: reconciled.inheritedFromParentGoal.inheritedCapabilities,
              inheritedMemories: reconciled.inheritedFromParentGoal.inheritedMemories,
              inheritedRuleSets: reconciled.inheritedFromParentGoal.inheritedRuleSets,
            }
          : {}),
        proximityEdgesAdded: reconciled.proximityEdgesAdded,
        proximityEdgesRemoved: reconciled.proximityEdgesRemoved,
      };
    }
  ),

  // 19. Custom domain node update
  tool(
    'atax_visual_domain_node_update',
    'Update an existing custom domain node title, description, status, coordinates, or port definitions',
    'atax:write',
    one('update domain node', {
      id: S.text('Custom domain node ID', 120),
      title: S.optText('Updated title', 120),
      description: S.optText('Updated description', 512),
      domain_tags: { type: 'array', maxItems: 24, items: S.text('Semantic domain tag', 80), description: 'Updated semantic domain tags (repositions node in 64D space and updates proximity bindings)' },
      status: S.optText('Updated status', 40),
      readable_key: S.optText('Updated readable key', 60),
      execution_actor_type: { type: 'string', enum: ['agent', 'human'], description: 'Task actor type' },
      input_type: S.portType('Updated input type'),
      output_type: S.portType('Updated output type'),
      input_fields: S.fieldsArray('Updated input fields'),
      output_fields: S.fieldsArray('Updated output fields'),
      x: { type: 'integer', minimum: -100000, maximum: 100000, description: 'Updated X coordinate' },
      y: { type: 'integer', minimum: -100000, maximum: 100000, description: 'Updated Y coordinate' },
    }, ['id']),
    async (args) => {
      const updated = updateCustomDomainNode(args.id, {
        title: args.title,
        description: args.description,
        ...(args.domain_tags !== undefined ? { domainTags: args.domain_tags } : {}),
        status: args.status,
        readableKey: args.readable_key,
        executionActorType: args.execution_actor_type,
        inputType: args.input_type,
        outputType: args.output_type,
        inputFields: args.input_fields,
        outputFields: args.output_fields,
        x: args.x,
        y: args.y,
      });
      const reconciled = reconcileScopeSemanticSpace(updated.scopeKey, { persist: true });
      const binding = reconciled.bindingsByNodeId?.[updated.id] || null;
      return {
        success: true,
        node: updated,
        semanticContext: binding,
        boundCapabilities: binding?.boundCapabilities || [],
        boundMemories: binding?.boundMemories || [],
        boundRuleSets: binding?.boundRuleSets || [],
        proximityEdgesAdded: reconciled.proximityEdgesAdded,
        proximityEdgesRemoved: reconciled.proximityEdgesRemoved,
      };
    }
  ),

  // 20. Custom domain node delete
  tool(
    'atax_visual_domain_node_delete',
    'Delete a custom domain node and any connected custom flow edges',
    'atax:write',
    one('delete domain node', {
      id: S.text('Custom domain node ID to delete', 120),
    }, ['id']),
    async (args, db) => {
      const result = deleteCustomDomainNode(args.id);
      await persistVisualStateToSupabase(db);
      return result;
    }
  ),

  // 21. Node port schema get
  tool(
    'atax_visual_node_ports_get',
    'Retrieve input/output data types and field pieces configured for a node ID',
    'atax:read',
    one('get node ports', {
      node_id: S.text('Target node ID', 120),
    }, ['node_id']),
    async (args) => {
      return getNodePortSchema(args.node_id);
    }
  ),

  // 22. Node port schema set
  tool(
    'atax_visual_node_ports_set',
    'Set input/output data types and field pieces for any node ID (defaults to string fields when omitted)',
    'atax:write',
    one('set node ports', {
      node_id: S.text('Target node ID', 120),
      input_type: S.portType('Input handle data type'),
      output_type: S.portType('Output handle data type'),
      input_fields: S.fieldsArray('Input handle fields [{id, name, valueType}]'),
      output_fields: S.fieldsArray('Output handle fields [{id, name, valueType}]'),
    }, ['node_id']),
    async (args) => {
      return setNodePortSchema(args.node_id, {
        inputType: args.input_type,
        outputType: args.output_type,
        inputFields: args.input_fields,
        outputFields: args.output_fields,
      });
    }
  ),

  // 23. Scoped object variables list/create/update/delete
  tool(
    'atax_visual_variable_list',
    'List scoped object variables, optionally filtered by canvas scopeKey',
    'atax:read',
    one('list variables', {
      scope_key: S.optText('Optional canvas scope key filter', 120),
    }),
    async (args) => {
      const variables = listObjectVariables(args.scope_key);
      return { variables, count: variables.length };
    }
  ),
  tool(
    'atax_visual_variable_create',
    'Create a scoped variable node (definition, get, set, or both) on a visual graph',
    'atax:write',
    one('create variable', {
      scope_key: S.text('Canvas scope key', 120),
      owner_scope: { type: 'string', enum: ['vision', 'goal', 'task'], description: 'Owning strategic scope' },
      owner_id: S.text('Owning Vision/Goal/Task ID or "root"', 120),
      name: S.text('Variable name', 120),
      value_type: S.portType('Variable value type'),
      value: { type: 'string', maxLength: 4000, description: 'Variable initial or JSON value' },
      description: S.optText('Variable description', 512),
      operation: { type: 'string', enum: ['definition', 'get', 'set', 'both'], description: 'Variable mode' },
      port_binding: { type: 'string', enum: ['input', 'output'], description: 'Optional port binding' },
      schema_fields: S.fieldsArray('Optional structured schema fields'),
      x: S.int('Canvas X coordinate', -100000, 100000),
      y: S.int('Canvas Y coordinate', -100000, 100000),
    }, ['scope_key', 'owner_scope', 'owner_id', 'name', 'x', 'y']),
    async (args) => {
      const variable = addObjectVariable({
        scopeKey: args.scope_key,
        ownerScope: args.owner_scope,
        ownerId: args.owner_id,
        name: args.name,
        valueType: args.value_type,
        value: args.value,
        description: args.description,
        operation: args.operation,
        portBinding: args.port_binding,
        schemaFields: args.schema_fields,
        x: args.x,
        y: args.y,
      });
      return { success: true, variable };
    }
  ),
  tool(
    'atax_visual_variable_update',
    'Update an existing scoped object variable node',
    'atax:write',
    one('update variable', {
      id: S.text('Variable node ID', 120),
      name: S.optText('Updated name', 120),
      value_type: S.portType('Updated value type'),
      value: { type: 'string', maxLength: 4000, description: 'Updated value' },
      description: S.optText('Updated description', 512),
      operation: { type: 'string', enum: ['definition', 'get', 'set', 'both'] },
      schema_fields: S.fieldsArray('Updated schema fields'),
      x: S.int('Updated X coordinate', -100000, 100000),
      y: S.int('Updated Y coordinate', -100000, 100000),
    }, ['id']),
    async (args) => {
      const variable = updateObjectVariable(args.id, {
        name: args.name,
        valueType: args.value_type,
        value: args.value,
        description: args.description,
        operation: args.operation,
        schemaFields: args.schema_fields,
        x: args.x,
        y: args.y,
      });
      return { success: true, variable };
    }
  ),
  tool(
    'atax_visual_variable_delete',
    'Delete a scoped object variable node and cascade incident custom edges',
    'atax:write',
    one('delete variable', {
      id: S.text('Variable node ID', 120),
    }, ['id']),
    async (args) => deleteObjectVariable(args.id)
  ),

  // 24. Field Break nodes
  tool(
    'atax_visual_field_break_create',
    'Create a Field Break (Get/Split or Set/Assemble) node for dissecting or assembling structured handle fields',
    'atax:write',
    one('create field break', {
      scope_key: S.text('Canvas scope key', 120),
      direction: { type: 'string', enum: ['break_output', 'break_input'], description: 'Split output vs assemble input' },
      title: S.optText('Node title', 120),
      parent_type: S.portType('Structured parent port type'),
      source_variable_id: S.optText('Optional source variable ID', 120),
      fields: S.fieldsArray('Fields array [{id, name, valueType}]'),
      x: S.int('Canvas X coordinate', -100000, 100000),
      y: S.int('Canvas Y coordinate', -100000, 100000),
    }, ['scope_key', 'direction', 'x', 'y']),
    async (args) => {
      const node = addFieldBreakNode({
        scopeKey: args.scope_key,
        direction: args.direction,
        title: args.title,
        parentType: args.parent_type,
        sourceVariableId: args.source_variable_id,
        fields: args.fields,
        x: args.x,
        y: args.y,
      });
      return { success: true, fieldBreakNode: node };
    }
  ),
  tool(
    'atax_visual_field_break_update',
    'Update an existing Field Break node title, parent type, fields, or coordinates',
    'atax:write',
    one('update field break', {
      id: S.text('Field Break node ID', 120),
      title: S.optText('Updated title', 120),
      parent_type: S.portType('Updated parent type'),
      fields: S.fieldsArray('Updated fields array [{id, name, valueType}]'),
      x: S.int('Updated X coordinate', -100000, 100000),
      y: S.int('Updated Y coordinate', -100000, 100000),
    }, ['id']),
    async (args) => {
      const node = updateFieldBreakNode(args.id, {
        title: args.title,
        parentType: args.parent_type,
        fields: args.fields,
        x: args.x,
        y: args.y,
      });
      return { success: true, fieldBreakNode: node };
    }
  ),
  tool(
    'atax_visual_field_break_delete',
    'Delete a Field Break node and cascade incident custom edges',
    'atax:write',
    one('delete field break', {
      id: S.text('Field Break node ID', 120),
    }, ['id']),
    async (args) => deleteFieldBreakNode(args.id)
  ),

  // 25. Eval Gate nodes
  tool(
    'atax_visual_eval_node_create',
    'Create a visual Eval Gate node on the canvas',
    'atax:write',
    one('create eval node', {
      scope_key: S.text('Canvas scope key', 120),
      title: S.optText('Eval Gate title', 120),
      source_type: S.portType('Expected source data type'),
      expected_value: { type: 'string', maxLength: 2000, description: 'Expected assertion value or pattern' },
      evaluator_script: { type: 'string', maxLength: 2000, description: 'Evaluator rule or script (e.g. equals, contains, json_schema)' },
      x: S.int('Canvas X coordinate', -100000, 100000),
      y: S.int('Canvas Y coordinate', -100000, 100000),
    }, ['scope_key', 'x', 'y']),
    async (args) => {
      const node = addEvalNode({
        scopeKey: args.scope_key,
        title: args.title,
        sourceType: args.source_type,
        expectedValue: args.expected_value,
        evaluatorScript: args.evaluator_script,
        x: args.x,
        y: args.y,
      });
      return { success: true, evalNode: node };
    }
  ),
  tool(
    'atax_visual_eval_node_update',
    'Update an Eval Gate node configuration or record pass/fail evaluation status',
    'atax:write',
    one('update eval node', {
      id: S.text('Eval Gate node ID', 120),
      title: S.optText('Updated title', 120),
      source_type: S.portType('Updated source data type'),
      expected_value: { type: 'string', maxLength: 2000, description: 'Updated expected value' },
      evaluator_script: { type: 'string', maxLength: 2000, description: 'Updated evaluator rule/script' },
      last_status: { type: 'string', enum: ['pending', 'pass', 'fail'], description: 'Evaluation result status' },
      x: S.int('Updated X coordinate', -100000, 100000),
      y: S.int('Updated Y coordinate', -100000, 100000),
    }, ['id']),
    async (args) => {
      const node = updateEvalNode(args.id, {
        title: args.title,
        sourceType: args.source_type,
        expectedValue: args.expected_value,
        evaluatorScript: args.evaluator_script,
        lastStatus: args.last_status,
        x: args.x,
        y: args.y,
      });
      return { success: true, evalNode: node };
    }
  ),
  tool(
    'atax_visual_eval_node_delete',
    'Delete an Eval Gate node and cascade incident custom edges',
    'atax:write',
    one('delete eval node', {
      id: S.text('Eval Gate node ID', 120),
    }, ['id']),
    async (args) => deleteEvalNode(args.id)
  ),

  // 26. Attached Capability/Workflow nodes (wired from capability handle on Vision/Goal/Task)
  tool(
    'atax_visual_attached_capability_create',
    'Attach a capability or capability workflow node to a Vision/Goal/Task canvas scope',
    'atax:write',
    one('create attached capability', {
      scope_key: S.text('Canvas scope key', 120),
      kind: { type: 'string', enum: ['capability', 'workflow'], description: 'Attachment kind' },
      target_id: S.text('Capability ID/slug or Workflow ID', 120),
      target_slug: S.optText('Capability slug', 120),
      title: S.text('Node title', 160),
      description: S.optText('Node description', 512),
      x: S.int('Canvas X coordinate', -100000, 100000),
      y: S.int('Canvas Y coordinate', -100000, 100000),
    }, ['scope_key', 'kind', 'target_id', 'title', 'x', 'y']),
    async (args) => {
      const attachedCapability = addAttachedCapability({
        scopeKey: args.scope_key,
        kind: args.kind,
        targetId: args.target_id,
        targetSlug: args.target_slug,
        title: args.title,
        description: args.description,
        x: args.x,
        y: args.y,
      });
      return { success: true, attachedCapability };
    }
  ),
  tool(
    'atax_visual_attached_capability_delete',
    'Remove an attached capability or workflow node and cascade incident custom edges',
    'atax:write',
    one('delete attached capability', {
      id: S.text('Attached capability node ID', 120),
    }, ['id']),
    async (args) => deleteAttachedCapability(args.id)
  ),

  // 27. Capability Workflows CRUD & Graph Nodes
  tool(
    'atax_workflow_list',
    'List all visual capability workflows with readiness status and structured execution guidance',
    'atax:read',
    one('list workflows', {}),
    async (_args, db) => {
      await hydrateWorkflowsFromSupabase(db);
      const workflows = listWorkflows().map((wf) => {
        let graph = null;
        try { graph = getWorkflowGraph(wf.id); } catch {}
        return {
          ...wf,
          executionGuidance: buildWorkflowExecutionGuidance(wf, graph),
        };
      });
      return { workflows, count: workflows.length };
    }
  ),
  tool(
    'atax_workflow_get',
    'Inspect a capability workflow, its nodes/edges, and full structured execution guidance (trigger, preconditions, steps, capabilities, I/O, failure handling, acceptance, verification, persistence)',
    'atax:read',
    one('get workflow graph', {
      id: S.text('Workflow ID', 120),
    }, ['id']),
    async (args, db) => {
      await hydrateWorkflowsFromSupabase(db);
      const graph = getWorkflowGraph(args.id);
      return {
        ...graph,
        executionGuidance: buildWorkflowExecutionGuidance(graph?.workflow, graph),
      };
    }
  ),
  tool(
    'atax_workflow_create',
    'Create a new capability workflow definition',
    'atax:write',
    one('create workflow', {
      name: S.text('Workflow name', 160),
      description: S.optText('Workflow description', 1000),
      status: { type: 'string', enum: ['draft', 'active', 'archived'], description: 'Workflow status' },
    }, ['name']),
    async (args, db) => {
      const workflow = createWorkflow({
        name: args.name,
        description: args.description,
        status: args.status,
      });
      await persistWorkflowToSupabase(db, workflow.id);
      return { success: true, workflow };
    }
  ),
  tool(
    'atax_workflow_update',
    'Update an existing capability workflow name, description, or status',
    'atax:write',
    one('update workflow', {
      id: S.text('Workflow ID', 120),
      name: S.optText('Updated name', 160),
      description: S.optText('Updated description', 1000),
      status: { type: 'string', enum: ['draft', 'active', 'archived'] },
    }, ['id']),
    async (args, db) => {
      await hydrateWorkflowsFromSupabase(db);
      const workflow = updateWorkflow(args.id, {
        name: args.name,
        description: args.description,
        status: args.status,
      });
      await persistWorkflowToSupabase(db, workflow.id);
      return { success: true, workflow };
    }
  ),
  tool(
    'atax_workflow_delete',
    'Delete a capability workflow and cascade all internal nodes, cross-workflow call references, annotations, and edges',
    'atax:write',
    one('delete workflow', {
      id: S.text('Workflow ID', 120),
    }, ['id']),
    async (args, db) => {
      const result = deleteWorkflow(args.id);
      await persistWorkflowToSupabase(db, args.id, true);
      return result;
    }
  ),
  tool(
    'atax_workflow_capability_node_add',
    'Add a capability node inside a capability workflow graph',
    'atax:write',
    one('add workflow capability node', {
      workflow_id: S.text('Target workflow ID', 120),
      capability_id: S.text('Capability ID or slug', 120),
      capability_slug: S.optText('Capability slug', 120),
      label: S.optText('Display label', 160),
      x: S.int('Canvas X coordinate', -100000, 100000),
      y: S.int('Canvas Y coordinate', -100000, 100000),
    }, ['workflow_id', 'capability_id', 'x', 'y']),
    async (args, db) => {
      await hydrateWorkflowsFromSupabase(db);
      const node = addWorkflowCapabilityNode({
        workflowId: args.workflow_id,
        capabilityId: args.capability_id,
        capabilitySlug: args.capability_slug,
        label: args.label,
        x: args.x,
        y: args.y,
      });
      await persistWorkflowToSupabase(db, args.workflow_id);
      return { success: true, node };
    }
  ),
  tool(
    'atax_workflow_capability_node_delete',
    'Delete a capability node from a workflow graph (cascading child aspect nodes and incident edges)',
    'atax:write',
    one('delete workflow capability node', {
      id: S.text('Workflow capability node ID', 120),
    }, ['id']),
    async (args, db) => {
      const result = deleteWorkflowCapabilityNode(args.id);
      if (result.workflowId) await persistWorkflowToSupabase(db, result.workflowId);
      return result;
    }
  ),
  tool(
    'atax_workflow_aspect_node_add',
    'Add a capability aspect split node (mcp, api, scripts, repo, skills) inside a workflow graph',
    'atax:write',
    one('add workflow aspect node', {
      workflow_id: S.text('Target workflow ID', 120),
      parent_capability_node_id: S.text('Parent workflow capability node ID', 120),
      capability_slug: S.optText('Capability slug', 120),
      aspect_kind: { type: 'string', enum: ['mcp', 'api', 'scripts', 'repo', 'skills'], description: 'Aspect type' },
      direction: { type: 'string', enum: ['input', 'output'], description: 'Handle direction' },
      title: S.optText('Aspect node title', 160),
      subtitle: S.optText('Aspect node subtitle', 160),
      selected_items: S.fieldsArray('Selected aspect items [{id, label, detail}]'),
      inputs: { type: 'array', maxItems: 32, items: S.text('Input port name', 80), description: 'Input handle labels' },
      outputs: { type: 'array', maxItems: 32, items: S.text('Output port name', 80), description: 'Output handle labels' },
      x: S.int('Canvas X coordinate', -100000, 100000),
      y: S.int('Canvas Y coordinate', -100000, 100000),
    }, ['workflow_id', 'parent_capability_node_id', 'aspect_kind', 'direction', 'x', 'y']),
    async (args, db) => {
      await hydrateWorkflowsFromSupabase(db);
      const node = addWorkflowAspectNode({
        workflowId: args.workflow_id,
        parentCapabilityNodeId: args.parent_capability_node_id,
        capabilitySlug: args.capability_slug,
        aspectKind: args.aspect_kind,
        direction: args.direction,
        title: args.title,
        subtitle: args.subtitle,
        selectedItems: args.selected_items,
        inputs: args.inputs,
        outputs: args.outputs,
        x: args.x,
        y: args.y,
      });
      await persistWorkflowToSupabase(db, args.workflow_id);
      return { success: true, node };
    }
  ),
  tool(
    'atax_workflow_aspect_node_delete',
    'Delete a capability aspect node from a workflow graph and cascade incident edges',
    'atax:write',
    one('delete workflow aspect node', {
      id: S.text('Workflow aspect node ID', 120),
    }, ['id']),
    async (args, db) => {
      const result = deleteWorkflowAspectNode(args.id);
      if (result.workflowId) await persistWorkflowToSupabase(db, result.workflowId);
      return result;
    }
  ),
  tool(
    'atax_workflow_subworkflow_node_add',
    'Call another capability workflow as a sub-workflow node inside a workflow graph (rejects cycles)',
    'atax:write',
    one('add sub-workflow node', {
      workflow_id: S.text('Parent workflow ID', 120),
      target_workflow_id: S.text('Target sub-workflow ID to invoke', 120),
      label: S.optText('Display label', 160),
      x: S.int('Canvas X coordinate', -100000, 100000),
      y: S.int('Canvas Y coordinate', -100000, 100000),
    }, ['workflow_id', 'target_workflow_id', 'x', 'y']),
    async (args, db) => {
      await hydrateWorkflowsFromSupabase(db);
      const node = addWorkflowSubWorkflowNode({
        workflowId: args.workflow_id,
        targetWorkflowId: args.target_workflow_id,
        label: args.label,
        x: args.x,
        y: args.y,
      });
      await persistWorkflowToSupabase(db, args.workflow_id);
      return { success: true, node };
    }
  ),
  tool(
    'atax_workflow_subworkflow_node_delete',
    'Delete a sub-workflow node from a workflow graph and cascade incident edges',
    'atax:write',
    one('delete sub-workflow node', {
      id: S.text('Workflow sub-workflow node ID', 120),
    }, ['id']),
    async (args, db) => {
      const result = deleteWorkflowSubWorkflowNode(args.id);
      if (result.workflowId) await persistWorkflowToSupabase(db, result.workflowId);
      return result;
    }
  ),

  // 27b. ScriptNodes (inbuilt <=200-line JS sandbox nodes inside task graphs)
  tool(
    'atax_visual_script_node_create',
    'Create a visual ScriptNode for ATAX inbuilt sandboxed JavaScript execution (max 200 lines, no imports)',
    'atax:write',
    one('create script node', {
      scope_key: S.text('Canvas scope key (e.g. visions:task:<taskId>)', 120),
      title: S.optText('Script node title', 120),
      code: { type: 'string', maxLength: 24000, description: 'Standalone JavaScript code (max 200 lines, no import/export/require)' },
      x: S.int('Canvas X coordinate', -100000, 100000),
      y: S.int('Canvas Y coordinate', -100000, 100000),
      width: S.int('Node width px', 240, 720),
      height: S.int('Node height px', 180, 640),
    }, ['scope_key', 'x', 'y']),
    async (args) => {
      const scriptNode = addScriptNode({
        scopeKey: args.scope_key,
        title: args.title,
        code: args.code,
        x: args.x,
        y: args.y,
        width: args.width,
        height: args.height,
      });
      return { success: true, scriptNode };
    }
  ),
  tool(
    'atax_visual_script_node_update',
    'Update a ScriptNode title, code (enforcing <= 200 lines and no imports), or canvas coordinates',
    'atax:write',
    one('update script node', {
      id: S.text('ScriptNode ID', 120),
      title: S.optText('Updated title', 120),
      code: { type: 'string', maxLength: 24000, description: 'Updated standalone JavaScript code (max 200 lines, no imports)' },
      x: S.int('Updated X coordinate', -100000, 100000),
      y: S.int('Updated Y coordinate', -100000, 100000),
    }, ['id']),
    async (args) => {
      const scriptNode = updateScriptNode(args.id, {
        title: args.title,
        code: args.code,
        x: args.x,
        y: args.y,
      });
      return { success: true, scriptNode };
    }
  ),
  tool(
    'atax_visual_script_node_delete',
    'Delete a ScriptNode and remove references from task checklist steps and custom edges',
    'atax:write',
    one('delete script node', {
      id: S.text('ScriptNode ID', 120),
    }, ['id']),
    async (args) => deleteScriptNode(args.id)
  ),

  // 27c. Task Execution Checklist Steps (line-by-line atomic task steps + history)
  tool(
    'atax_visual_task_step_create',
    'Create an atomic execution checklist step inside a task graph (attach capabilities, ScriptNodes, and external links)',
    'atax:write',
    one('create task checklist step', {
      task_id: S.text('Target Task ID', 120),
      scope_key: S.optText('Canvas scope key (defaults to visions:task:<task_id>)', 120),
      title: S.text('Line-by-line step description', 500),
      capability_slugs: { type: 'array', maxItems: 24, items: S.text('Capability slug', 120), description: 'Capabilities used in this step' },
      script_node_ids: { type: 'array', maxItems: 24, items: S.text('ScriptNode ID', 120), description: 'Linked ScriptNode IDs for this step' },
      links: S.fieldsArray('External reference links [{label, url}]'),
      completed: S.bool('Initial completion state'),
      completed_by: S.optText('Actor label when marking complete', 120),
      order: S.int('Sort order index', 0, 10000),
    }, ['task_id', 'title']),
    async (args) => {
      const taskStep = addTaskStep({
        taskId: args.task_id,
        scopeKey: args.scope_key,
        title: args.title,
        capabilitySlugs: args.capability_slugs,
        scriptNodeIds: args.script_node_ids,
        links: args.links,
        completed: args.completed,
        completedBy: args.completed_by,
        order: args.order,
      });
      return { success: true, taskStep };
    }
  ),
  tool(
    'atax_visual_task_step_update',
    'Update or check off a task checklist step, attach capabilities/ScriptNodes/links, or record completion actor',
    'atax:write',
    one('update task checklist step', {
      id: S.text('Task checklist step ID', 120),
      title: S.optText('Updated step description', 500),
      completed: S.bool('Check off or reopen step'),
      completed_by: S.optText('Actor label (agent or human)', 120),
      capability_slugs: { type: 'array', maxItems: 24, items: S.text('Capability slug', 120), description: 'Updated capability slugs' },
      script_node_ids: { type: 'array', maxItems: 24, items: S.text('ScriptNode ID', 120), description: 'Updated linked ScriptNode IDs' },
      links: S.fieldsArray('Updated external links [{label, url}]'),
      order: S.int('Updated sort order index', 0, 10000),
    }, ['id']),
    async (args) => {
      const taskStep = updateTaskStep(args.id, {
        title: args.title,
        completed: args.completed,
        completedBy: args.completed_by,
        capabilitySlugs: args.capability_slugs,
        scriptNodeIds: args.script_node_ids,
        links: args.links,
        order: args.order,
      });
      return { success: true, taskStep };
    }
  ),
  tool(
    'atax_visual_task_step_delete',
    'Delete an atomic step from a task execution checklist',
    'atax:write',
    one('delete task checklist step', {
      id: S.text('Task checklist step ID', 120),
    }, ['id']),
    async (args) => deleteTaskStep(args.id)
  ),

  // 27d. Execute Task Code-Mode Node Workflow (for MCP client agents; returns final output & eval verdict without raw intermediate tool dumps)
  tool(
    'atax_visual_task_workflow_execute',
    'Execute a task visual Code-Mode node workflow inside ATAX Cloudflare-compatible AST sandbox, persisting wire traces and evaluator verdicts while returning only the final task output, step pass/fail summary, and exact failing node on error',
    'atax:write',
    one('execute task node workflow', {
      task_id: S.text('Target Task ID whose node workflow should be executed', 120),
      step_id: S.optText('Optional single checklist step ID to execute in isolation', 120),
      task_title: S.optText('Optional task title for compiled JS header', 200),
      eval_script: S.optText('Optional core task evaluator predicate override (e.g. nonempty, gte:100, js: return ...)', 1000),
    }, ['task_id']),
    async (args, db, principal, ctx) => {
      if (typeof ctx?.env?.__executeTaskWorkflow === 'function') {
        const summary = await ctx.env.__executeTaskWorkflow({
          taskId: args.task_id,
          onlyStepId: args.step_id || null,
          taskTitle: args.task_title,
          evalScript: args.eval_script,
          actorLabel: principal?.id ? `mcp:${principal.id}` : 'mcp-agent',
        });
        await persistVisualStateToSupabase(db);
        return summary;
      }
      throw new Error('Task workflow execution engine is not bound in this runtime.');
    }
  ),

  // 28. Full visual state retrieve
  tool(
    'atax_visual_state_get',
    'Retrieve the entire visual substrate state including all sticky notes, grouping boxes, branching nodes, domain nodes, variables, field breaks, eval gates, attached capabilities, workflows, custom edges, positions, port schemas, node colors, and deadline overrides',
    'atax:read',
    one('get visual state', {}),
    async () => {
      return getVisualState();
    }
  ),

  // 29. Reset visual state
  tool(
    'atax_visual_state_reset',
    'Reset visual state elements (annotations, branching nodes, domain nodes, variables, field breaks, eval nodes, attached capabilities, workflows, custom edges, positions, or colors), optionally scoped',
    'atax:write',
    one('reset visual state', {
      target: {
        type: 'string',
        enum: [
          'all',
          'annotations',
          'branching_nodes',
          'domain_nodes',
          'variables',
          'field_breaks',
          'eval_nodes',
          'attached_capabilities',
          'script_nodes',
          'task_steps',
          'workflows',
          'custom_edges',
          'positions',
          'colors',
        ],
        description: 'What portion of visual state to reset',
      },
      scope_key: S.optText('Optional canvas scope key filter', 120),
    }),
    async (args, db) => {
      const target = args.target || 'all';
      const scopeKey = args.scope_key;
      const workflowsBefore =
        target === 'all' || target === 'workflows' ? listWorkflows().map((w) => w.id) : [];
      const clearedWorkflowIds =
        target === 'workflows' && scopeKey && scopeKey.startsWith('workflow:')
          ? [scopeKey.slice('workflow:'.length)]
          : workflowsBefore;
      const result = resetVisualState(target, scopeKey);
      for (const wfId of clearedWorkflowIds) {
        await persistWorkflowToSupabase(db, wfId, true);
      }
      await persistVisualStateToSupabase(db);
      return result;
    }
  ),

  // Multi-Brain Graph CRUD (inside atax_module_visions; zero new top-level MCP endpoints)
  tool(
    'atax_visual_brain_list',
    'List all Brains (vision node graphs) with their scopeKey, node counts, and top semantic tags',
    'atax:read',
    one('list brains', {}, []),
    async () => {
      const brains = listBrains();
      return { count: brains.length, brains };
    }
  ),
  tool(
    'atax_visual_brain_create',
    'Create a new Brain (isolated Vision node graph and 64D semantic space)',
    'atax:write',
    one('create brain', {
      name: S.text('Brain display name', 120),
      description: S.optText('Optional Brain description', 512),
      color: S.optText('Optional hex accent color', 32),
      tags: { type: 'array', maxItems: 16, items: { type: 'string', maxLength: 80 }, description: 'Optional Brain tags' },
      is_guardrail: S.bool('Mark as always-trigger Guardrail Brain with a lower 64D resonance threshold'),
      trigger_threshold: { type: 'number', minimum: 0.15, maximum: 0.95, description: 'Optional custom 64D auto-mount resonance threshold (0.15..0.95)' },
    }, ['name']),
    async (args) => {
      const brain = createBrain({ name: args.name, description: args.description, color: args.color, tags: args.tags, isGuardrail: args.is_guardrail, triggerThreshold: args.trigger_threshold });
      return { created: true, brain, brains: listBrains() };
    }
  ),
  tool(
    'atax_visual_brain_update',
    'Update an existing Brain name, description, color, or tags',
    'atax:write',
    one('update brain', {
      id: S.text('Brain ID (e.g. brain-default or brain-xxxx)', 120),
      name: S.optText('Updated Brain name', 120),
      description: S.optText('Updated Brain description', 512),
      color: S.optText('Updated hex accent color', 32),
      tags: { type: 'array', maxItems: 16, items: { type: 'string', maxLength: 80 }, description: 'Updated Brain tags' },
    }, ['id']),
    async (args) => {
      const brain = updateBrain(args.id, { name: args.name, description: args.description, color: args.color, tags: args.tags });
      if (!brain) throw new Error(`Brain not found: ${args.id}`);
      return { updated: true, brain };
    }
  ),
  tool(
    'atax_visual_brain_delete',
    'Delete a custom Brain and cascade all scoped nodes, sticky notes, and custom edges (cannot delete default Primary Brain)',
    'atax:write',
    one('delete brain', { id: S.text('Custom Brain ID to delete', 120) }, ['id']),
    async (args) => {
      const deleted = deleteBrain(args.id);
      if (!deleted) throw new Error(`Brain not found: ${args.id}`);
      return { deleted: true, id: args.id, brains: listBrains() };
    }
  ),
  tool(
    'atax_visual_brain_definition_get',
    'Get the singular modular BrainDefinition (layout, mounts, and sparse 64D distortion delta) for any long-term, working, or episodic Brain',
    'atax:read',
    one('get brain definition', { id: S.text('Brain ID, scopeKey, or "working"', 120) }, ['id']),
    async (args) => {
      const definition = getBrainDefinition(args.id);
      if (!definition) throw new Error(`Brain not found: ${args.id}`);
      return { definition };
    }
  ),
  tool(
    'atax_visual_brain_working_list',
    'List all persistent Working Brains (independent peers) with their identity, description, metadata, mounted Long-Term Brains, and node counts. This catalogue does not select a Brain; bind the chosen entry to this MCP client session with atax_module_visions operation atax_session_brain_select (or the standalone session tool on a legacy surface).',
    'atax:read',
    one('list working brains', {}, []),
    async () => {
      const workingBrains = listWorkingBrains();
      return {
        count: workingBrains.length,
        workingBrains,
        history: listWorkingBrainHistory(),
        selectionProtocol: WORKING_BRAIN_SELECTION_PROTOCOL,
      };
    }
  ),
  tool(
    'atax_visual_brain_working_create',
    'Create a new persistent Working Brain catalogue entry with a mandatory name and topic description. It is not selected. Prefer atax_session_brain_select with its create input to create and bind atomically; otherwise follow this operation with atax_session_brain_select using the returned workingBrain.id.',
    'atax:write',
    one('create working brain workspace', {
      name: S.text('Mandatory human-readable workspace name', 120),
      description: S.text('Description of the topic/subject worked on in this Working Brain', 512),
      color: S.optText('Optional hex accent color', 32),
      tags: { type: 'array', maxItems: 16, items: { type: 'string', maxLength: 80 }, description: 'Optional workspace tags' },
      auto_mount_mode: { type: 'string', enum: ['off', 'suggest', 'auto'], description: 'Auto-mount mode (default auto)' },
    }, ['name', 'description']),
    async (args) => createWorkingBrain({
      name: args.name,
      description: args.description,
      color: args.color,
      tags: args.tags,
      autoMountMode: args.auto_mount_mode,
      select: false,
    })
  ),
  tool(
    'atax_visual_brain_working_update',
    'Update an existing Working Brain name, description, color, tags, or auto_mount_mode using its explicit Working Brain ID.',
    'atax:write',
    one('update working brain workspace', {
      workingBrainId: S.optText('Explicit Working Brain ID (mandatory unless working_brain_id or working_brain is provided)', 160),
      working_brain_id: S.optText('Explicit Working Brain ID (mandatory unless workingBrainId or working_brain is provided)', 160),
      working_brain: S.optText('Explicit Working Brain ID, scopeKey, or exact name (mandatory; no global active fallback)', 160),
      name: S.optText('Updated human-readable workspace name', 120),
      description: S.optText('Updated topic/subject description', 512),
      color: S.optText('Updated hex accent color', 32),
      tags: { type: 'array', maxItems: 16, items: { type: 'string', maxLength: 80 }, description: 'Updated workspace tags' },
      auto_mount_mode: { type: 'string', enum: ['off', 'suggest', 'auto'], description: 'Updated auto-mount mode' },
    }, []),
    async (args) => {
      const scope = resolveWbScope(args, 'atax_visual_brain_working_update');
      return updateWorkingBrain(scope.workingBrainId, {
        name: args.name,
        description: args.description,
        color: args.color,
        tags: args.tags,
        autoMountMode: args.auto_mount_mode,
      });
    }
  ),
  tool(
    'atax_visual_brain_working_select',
    'Legacy validation/inspection helper only. It does not change the durable MCP session binding. Use atax_module_visions operation atax_session_brain_select (or the standalone session tool on a legacy surface) to bind a Working Brain to this client session; the server propagates the validated ID to brain-scoped calls.',
    'atax:write',
    one('select client working brain', {
      workingBrainId: S.optText('Explicit Working Brain ID (mandatory unless working_brain_id or working_brain is provided)', 160),
      working_brain_id: S.optText('Explicit Working Brain ID (mandatory unless workingBrainId or working_brain is provided)', 160),
      working_brain: S.optText('Explicit Working Brain ID, scopeKey, or exact name (mandatory; no global active fallback)', 160),
    }, []),
    async (args) => {
      const scope = resolveWbScope(args, 'atax_visual_brain_working_select');
      return selectWorkingBrain(scope.workingBrainId);
    }
  ),
  tool(
    'atax_visual_brain_working_get',
    'Get a specific persistent Working Brain by explicit ID, including its lazy-mounted long-term Brain pointers, current focal exploration viewport, available Working Brains catalogue, and 30-day episodic history.',
    'atax:read',
    one('get working brain', {
      workingBrainId: S.optText('Explicit Working Brain ID (mandatory unless working_brain_id or working_brain is provided)', 160),
      working_brain_id: S.optText('Explicit Working Brain ID (mandatory unless workingBrainId or working_brain is provided)', 160),
      working_brain: S.optText('Explicit Working Brain ID, scopeKey, or exact name (mandatory; no global active fallback)', 160),
    }, []),
    async (args) => {
      const scope = resolveWbScope(args, 'atax_visual_brain_working_get');
      const wb = scope.workingBrain;
      return {
        workingBrain: wb,
        workingBrains: listWorkingBrains(),
        viewport: getWorkingBrainViewport({ workingBrainId: wb.id, persist: false }),
        history: listWorkingBrainHistory(),
      };
    }
  ),
  tool(
    'atax_visual_brain_viewport_get',
    'Inspect the local focal viewport inside an explicitly identified Working Brain (focused node, immediate 1-hop neighbors, local guardrails, and back/forward exploration trail).',
    'atax:read',
    one('get focal brain viewport', {
      workingBrainId: S.optText('Explicit Working Brain ID (mandatory unless working_brain_id or working_brain is provided)', 160),
      working_brain_id: S.optText('Explicit Working Brain ID (mandatory unless workingBrainId or working_brain is provided)', 160),
      working_brain: S.optText('Explicit Working Brain ID, scopeKey, or exact name (mandatory; no global active fallback)', 160),
      max_neighbors: { type: 'integer', minimum: 1, maximum: 10, description: 'Maximum number of 1-hop neighbors to return (default 6)' },
    }, []),
    async (args) => {
      const scope = resolveWbScope(args, 'atax_visual_brain_viewport_get');
      return {
        workingBrainId: scope.workingBrainId,
        viewport: getWorkingBrainViewport({
          workingBrainId: scope.workingBrainId,
          maxNeighbors: args.max_neighbors,
          persist: false,
        }),
      };
    }
  ),
  tool(
    'atax_visual_brain_viewport_step',
    'Move the focal viewport cursor to a neighbor or specific node ID inside an explicitly identified Working Brain or its lazy-mounted Long-Term Brains.',
    'atax:write',
    one('step focal viewport to node', {
      target_id: S.text('Node, Vision, Goal, Memory, Rule Set, or Capability ID to focus on', 160),
      workingBrainId: S.optText('Explicit Working Brain ID (mandatory unless working_brain_id or working_brain is provided)', 160),
      working_brain_id: S.optText('Explicit Working Brain ID (mandatory unless workingBrainId or working_brain is provided)', 160),
      working_brain: S.optText('Explicit Working Brain ID, scopeKey, or exact name (mandatory; no global active fallback)', 160),
      max_neighbors: { type: 'integer', minimum: 1, maximum: 10, description: 'Maximum number of 1-hop neighbors to return (default 6)' },
    }, ['target_id']),
    async (args) => {
      const scope = resolveWbScope(args, 'atax_visual_brain_viewport_step');
      return stepWorkingBrainViewport(args.target_id, {
        workingBrainId: scope.workingBrainId,
        maxNeighbors: args.max_neighbors,
      });
    }
  ),
  tool(
    'atax_visual_brain_viewport_back',
    'Move backward along an explicitly identified Working Brain focal exploration trail.',
    'atax:write',
    one('step focal viewport back', {
      steps: { type: 'integer', minimum: 1, maximum: 10, description: 'Number of trail steps to move back (default 1)' },
      workingBrainId: S.optText('Explicit Working Brain ID (mandatory unless working_brain_id or working_brain is provided)', 160),
      working_brain_id: S.optText('Explicit Working Brain ID (mandatory unless workingBrainId or working_brain is provided)', 160),
      working_brain: S.optText('Explicit Working Brain ID, scopeKey, or exact name (mandatory; no global active fallback)', 160),
      max_neighbors: { type: 'integer', minimum: 1, maximum: 10, description: 'Maximum number of 1-hop neighbors to return (default 6)' },
    }, []),
    async (args) => {
      const scope = resolveWbScope(args, 'atax_visual_brain_viewport_back');
      return moveWorkingBrainViewportBack({
        steps: args.steps,
        workingBrainId: scope.workingBrainId,
        maxNeighbors: args.max_neighbors,
      });
    }
  ),
  tool(
    'atax_visual_brain_viewport_forward',
    'Move forward along an explicitly identified Working Brain focal exploration trail.',
    'atax:write',
    one('step focal viewport forward', {
      steps: { type: 'integer', minimum: 1, maximum: 10, description: 'Number of trail steps to move forward (default 1)' },
      workingBrainId: S.optText('Explicit Working Brain ID (mandatory unless working_brain_id or working_brain is provided)', 160),
      working_brain_id: S.optText('Explicit Working Brain ID (mandatory unless workingBrainId or working_brain is provided)', 160),
      working_brain: S.optText('Explicit Working Brain ID, scopeKey, or exact name (mandatory; no global active fallback)', 160),
      max_neighbors: { type: 'integer', minimum: 1, maximum: 10, description: 'Maximum number of 1-hop neighbors to return (default 6)' },
    }, []),
    async (args) => {
      const scope = resolveWbScope(args, 'atax_visual_brain_viewport_forward');
      return moveWorkingBrainViewportForward({
        steps: args.steps,
        workingBrainId: scope.workingBrainId,
        maxNeighbors: args.max_neighbors,
      });
    }
  ),
  tool(
    'atax_visual_brain_viewport_jump',
    'Jump the focal viewport cursor inside an explicitly identified Working Brain to a matching keyword query, tag, brain_id, or node_id.',
    'atax:write',
    one('jump focal viewport', {
      query: S.optText('Keyword or phrase to locate an entry point in the brain', 200),
      tag: S.optText('Specific domain tag to jump to', 80),
      brain_id: S.optText('Optional Long-Term Brain ID to focus within', 120),
      node_id: S.optText('Optional exact node ID to jump directly to', 160),
      workingBrainId: S.optText('Explicit Working Brain ID (mandatory unless working_brain_id or working_brain is provided)', 160),
      working_brain_id: S.optText('Explicit Working Brain ID (mandatory unless workingBrainId or working_brain is provided)', 160),
      working_brain: S.optText('Explicit Working Brain ID, scopeKey, or exact name (mandatory; no global active fallback)', 160),
      max_neighbors: { type: 'integer', minimum: 1, maximum: 10, description: 'Maximum number of 1-hop neighbors to return (default 6)' },
    }, []),
    async (args) => {
      const scope = resolveWbScope(args, 'atax_visual_brain_viewport_jump');
      return jumpWorkingBrainViewport(
        {
          query: args.query,
          tag: args.tag,
          brainId: args.brain_id,
          nodeId: args.node_id,
        },
        {
          workingBrainId: scope.workingBrainId,
          maxNeighbors: args.max_neighbors,
        },
      );
    }
  ),
  tool(
    'atax_visual_brain_working_mount',
    'Mount a long-term Brain into an explicitly identified Working Brain to add (+weight) or subtract (-weight) its 64D semantic distortion.',
    'atax:write',
    one('mount brain into working brain', {
      brain_id: S.text('Long-term Brain ID to mount', 120),
      workingBrainId: S.optText('Explicit Working Brain ID (mandatory unless working_brain_id or working_brain is provided)', 160),
      working_brain_id: S.optText('Explicit Working Brain ID (mandatory unless workingBrainId or working_brain is provided)', 160),
      working_brain: S.optText('Explicit Working Brain ID, scopeKey, or exact name (mandatory; no global active fallback)', 160),
      op: { type: 'string', enum: ['add', 'subtract'], description: 'Combine distortion ("add") or remove/oppose it ("subtract")' },
      weight: { type: 'number', minimum: 0.1, maximum: 2.0, description: 'Distortion blend weight (default 1.0)' },
    }, ['brain_id']),
    async (args) => {
      const scope = resolveWbScope(args, 'atax_visual_brain_working_mount');
      return {
        mounted: true,
        workingBrainId: scope.workingBrainId,
        workingBrain: mountBrainIntoWorking({
          brainId: args.brain_id,
          workingBrainId: scope.workingBrainId,
          op: args.op || 'add',
          weight: args.weight ?? 1.0,
        }),
      };
    }
  ),
  tool(
    'atax_visual_brain_working_unmount',
    'Unmount a previously mounted long-term Brain from an explicitly identified Working Brain.',
    'atax:write',
    one('unmount brain from working brain', {
      brain_id: S.text('Mounted Brain ID to remove', 120),
      workingBrainId: S.optText('Explicit Working Brain ID (mandatory unless working_brain_id or working_brain is provided)', 160),
      working_brain_id: S.optText('Explicit Working Brain ID (mandatory unless workingBrainId or working_brain is provided)', 160),
      working_brain: S.optText('Explicit Working Brain ID, scopeKey, or exact name (mandatory; no global active fallback)', 160),
    }, ['brain_id']),
    async (args) => {
      const scope = resolveWbScope(args, 'atax_visual_brain_working_unmount');
      return {
        unmounted: true,
        workingBrainId: scope.workingBrainId,
        workingBrain: unmountBrainFromWorking(args.brain_id, scope.workingBrainId),
      };
    }
  ),
  tool(
    'atax_visual_brain_working_eject',
    'Eject/archive an explicitly identified Working Brain into 30-day episodic history and reset or remove the workspace.',
    'atax:write',
    one('eject working brain', {
      workingBrainId: S.optText('Explicit Working Brain ID (mandatory unless working_brain_id or working_brain is provided)', 160),
      working_brain_id: S.optText('Explicit Working Brain ID (mandatory unless workingBrainId or working_brain is provided)', 160),
      working_brain: S.optText('Explicit Working Brain ID, scopeKey, or exact name (mandatory; no global active fallback)', 160),
      archive_name: S.optText('Optional episodic archive title', 120),
      next_name: S.optText('Optional name for the fresh Working Brain', 120),
      next_description: S.optText('Optional description for the fresh Working Brain', 512),
      delete_workspace: S.bool('If true and multiple Working Brains exist, remove this workspace instead of resetting it'),
    }, []),
    async (args) => {
      const scope = resolveWbScope(args, 'atax_visual_brain_working_eject');
      return ejectWorkingBrain({
        workingBrainId: scope.workingBrainId,
        archiveName: args.archive_name,
        nextName: args.next_name,
        nextDescription: args.next_description,
        deleteWorkspace: Boolean(args.delete_workspace),
      });
    }
  ),
  tool(
    'atax_visual_brain_working_promote',
    'Save an explicitly identified Working Brain as a new reusable Long-Term Brain preset, preserving its 64D semantic space, visions/goals, memories, voluntary wires, broken-proximity feedback, and mount lineage.',
    'atax:write',
    one('save working brain as long-term preset', {
      name: S.text('Name for the new reusable Long-Term Brain preset', 120),
      workingBrainId: S.optText('Explicit Working Brain ID (mandatory unless working_brain_id or working_brain is provided)', 160),
      working_brain_id: S.optText('Explicit Working Brain ID (mandatory unless workingBrainId or working_brain is provided)', 160),
      working_brain: S.optText('Explicit Working Brain ID, scopeKey, or exact name (mandatory; no global active fallback)', 160),
      description: S.optText('Optional description of the work domain or context preset', 512),
      color: S.optText('Optional hex accent color', 32),
      tags: { type: 'array', maxItems: 16, items: { type: 'string', maxLength: 80 }, description: 'Optional tags' },
      is_guardrail: S.bool('Save as a Guardrail Long-Term Brain preset with lower 64D auto-mount threshold'),
      trigger_threshold: { type: 'number', minimum: 0.15, maximum: 0.95, description: 'Optional custom 64D auto-mount resonance threshold (0.15..0.95)' },
    }, ['name']),
    async (args) => {
      const scope = resolveWbScope(args, 'atax_visual_brain_working_promote');
      return promoteWorkingBrainToLongTerm({
        name: args.name,
        workingBrainId: scope.workingBrainId,
        description: args.description,
        color: args.color,
        tags: args.tags,
        isGuardrail: args.is_guardrail,
        triggerThreshold: args.trigger_threshold,
      });
    }
  ),
  tool(
    'atax_visual_brain_working_route',
    'Evaluate 64D semantic resonance across Long-Term Brains to auto-mount matching Persistent Brains into an explicitly identified Working Brain, decay/unmount stale auto-mounts, detect rule-set conflicts, or update auto_mount_mode.',
    'atax:write',
    one('route working brain mounts', {
      workingBrainId: S.optText('Explicit Working Brain ID (mandatory unless working_brain_id or working_brain is provided)', 160),
      working_brain_id: S.optText('Explicit Working Brain ID (mandatory unless workingBrainId or working_brain is provided)', 160),
      working_brain: S.optText('Explicit Working Brain ID, scopeKey, or exact name (mandatory; no global active fallback)', 160),
      auto_mount_mode: { type: 'string', enum: ['off', 'suggest', 'auto'], description: 'Optional mode update: auto (mount & decay automatically), suggest (score only), or off' },
      tags: { type: 'array', maxItems: 32, items: S.text('Signal tag', 80), description: 'Optional explicit semantic signal tags to route against' },
      text: S.optText('Optional task/prompt text to extract semantic signal tags from', 1000),
      focus_vision_id: S.optText('Optional Vision ID to focus on (switches mounted Brain mix to match this Vision)', 120),
      dry_run: S.bool('Preview resonance scores and mount decisions without mutating Working Brain'),
      override_signal_only: S.bool('Evaluate only the passed tags/text/focus_vision_id without merging existing Working Brain nodes'),
    }, []),
    async (args) => {
      const scope = resolveWbScope(args, 'atax_visual_brain_working_route');
      if (args.auto_mount_mode) {
        setWorkingBrainAutoMountMode(args.auto_mount_mode, scope.workingBrainId);
      }
      return routeWorkingBrainMounts(
        {
          tags: args.tags,
          text: args.text,
          focusVisionId: args.focus_vision_id,
          overrideSignalOnly: Boolean(args.override_signal_only),
        },
        { dryRun: Boolean(args.dry_run), persist: true, workingBrainId: scope.workingBrainId },
      );
    }
  ),
  tool(
    'atax_visual_brain_working_consolidate',
    'Explicitly merge new memories, rule sets, voluntary wires, broken-proximity feedback, and tags from an explicitly identified Working Brain into a specific existing Long-Term Brain preset.',
    'atax:write',
    one('update specific long-term brain preset from working brain', {
      target_brain_id: S.text('Explicit ID of the existing Long-Term Brain preset to update', 120),
      workingBrainId: S.optText('Explicit Working Brain ID (mandatory unless working_brain_id or working_brain is provided)', 160),
      working_brain_id: S.optText('Explicit Working Brain ID (mandatory unless workingBrainId or working_brain is provided)', 160),
      working_brain: S.optText('Explicit Working Brain ID, scopeKey, or exact name (mandatory; no global active fallback)', 160),
      dry_run: S.bool('If true, return the diff preview without mutating the target Brain preset'),
    }, ['target_brain_id']),
    async (args) => {
      const scope = resolveWbScope(args, 'atax_visual_brain_working_consolidate');
      return consolidateWorkingBrainToLongTerm(args.target_brain_id, { dryRun: Boolean(args.dry_run), workingBrainId: scope.workingBrainId });
    }
  ),
  tool(
    'atax_visual_brain_history_list',
    'List ejected Working Brains stored in the rolling 30-day episodic memory history.',
    'atax:read',
    one('list episodic brain history', {}, []),
    async () => {
      const history = listWorkingBrainHistory();
      return { count: history.length, retentionDays: 30, history };
    }
  ),
  tool(
    'atax_visual_brain_history_restore',
    'Restore an archived episodic Working Brain from the 30-day history into an explicitly identified Working Brain (or as a new independent Working Brain when omitted).',
    'atax:write',
    one('restore episodic brain', {
      id: S.text('Episodic archive Brain ID', 120),
      workingBrainId: S.optText('Explicit Working Brain ID (mandatory unless working_brain_id or working_brain is provided)', 160),
      working_brain_id: S.optText('Explicit Working Brain ID (mandatory unless workingBrainId or working_brain is provided)', 160),
      working_brain: S.optText('Explicit Working Brain ID, scopeKey, or exact name (mandatory; no global active fallback)', 160),
    }, ['id']),
    async (args) => {
      const hasTarget = Boolean(args.workingBrainId || args.working_brain_id || args.working_brain);
      const targetWbId = hasTarget ? resolveWbScope(args, 'atax_visual_brain_history_restore').workingBrainId : null;
      const res = restoreWorkingBrainFromHistory(args.id, targetWbId);
      if (!res) throw new Error(`Episodic brain not found: ${args.id}`);
      return res;
    }
  ),
  tool(
    'atax_visual_brain_working_mask_upsert',
    'Create or update a Semantic Zone Mask in an explicitly identified Working Brain to amplify (>1.0), attenuate (<1.0), or mute (0.0) distortion intensity around anchor tags.',
    'atax:write',
    one('upsert working brain semantic zone mask', {
      id: S.optText('Optional existing mask ID to update', 120),
      workingBrainId: S.optText('Explicit Working Brain ID (mandatory unless working_brain_id or working_brain is provided)', 160),
      working_brain_id: S.optText('Explicit Working Brain ID (mandatory unless workingBrainId or working_brain is provided)', 160),
      working_brain: S.optText('Explicit Working Brain ID, scopeKey, or exact name (mandatory; no global active fallback)', 160),
      name: S.optText('Human-readable mask label', 120),
      anchor_tags: { type: 'array', minItems: 1, maxItems: 16, items: { type: 'string', maxLength: 80 }, description: 'Tags defining the 64D semantic zone center' },
      intensity: { type: 'number', minimum: 0.0, maximum: 2.5, description: 'Intensity multiplier in zone (0.0=mute, 1.0=neutral, 2.5=max boost)' },
      radius: { type: 'number', minimum: 0.1, maximum: 1.0, description: 'Semantic falloff radius in 64D space (default 0.45)' },
      invert: { type: 'boolean', description: 'When true, apply mask outside the zone instead of inside' },
      target_brain_id: S.optText('Optional mounted Brain ID to target (omit for global mask)', 120),
      enabled: { type: 'boolean', description: 'Whether the mask is active (default true)' },
    }, ['anchor_tags']),
    async (args) => {
      const scope = resolveWbScope(args, 'atax_visual_brain_working_mask_upsert');
      return upsertWorkingBrainMask({
        id: args.id,
        workingBrainId: scope.workingBrainId,
        name: args.name,
        anchorTags: args.anchor_tags,
        intensity: args.intensity ?? 1.5,
        radius: args.radius ?? 0.45,
        invert: Boolean(args.invert),
        targetBrainId: args.target_brain_id || null,
        enabled: args.enabled !== false,
      });
    }
  ),
  tool(
    'atax_visual_brain_working_mask_delete',
    'Delete a Semantic Zone Mask from an explicitly identified Working Brain by mask ID.',
    'atax:write',
    one('delete working brain mask', {
      mask_id: S.text('Mask ID to delete', 120),
      workingBrainId: S.optText('Explicit Working Brain ID (mandatory unless working_brain_id or working_brain is provided)', 160),
      working_brain_id: S.optText('Explicit Working Brain ID (mandatory unless workingBrainId or working_brain is provided)', 160),
      working_brain: S.optText('Explicit Working Brain ID, scopeKey, or exact name (mandatory; no global active fallback)', 160),
    }, ['mask_id']),
    async (args) => {
      const scope = resolveWbScope(args, 'atax_visual_brain_working_mask_delete');
      const res = deleteWorkingBrainMask(args.mask_id, scope.workingBrainId);
      if (!res) throw new Error(`Mask not found: ${args.mask_id}`);
      return res;
    }
  ),
  tool(
    'atax_visual_task_save_as_workflow',
    'Save a Task (its steps, inline scripts, attached capabilities, branching logic, notes, edges, I/O ports, and domainTags) as a reusable Capability Workflow',
    'atax:write',
    one('save task as reusable capability workflow', {
      task_id: S.text('Task node ID to save as a reusable Capability Workflow', 120),
      name: S.optText('Optional custom name for the new Capability Workflow (defaults to Task title)', 160),
      description: S.optText('Optional description for the new Capability Workflow', 1000),
      status: { type: 'string', enum: ['draft', 'active', 'archived'], description: 'Workflow status (default active)' },
      domain_tags: {
        type: 'array',
        maxItems: 24,
        items: { type: 'string', maxLength: 80 },
        description: 'Optional domain tags for the saved Capability Workflow',
      },
    }, ['task_id']),
    async (args, db) => {
      const res = saveTaskAsCapabilityWorkflow(args.task_id, {
        name: args.name,
        description: args.description,
        status: args.status || 'active',
        domainTags: args.domain_tags,
      });
      await persistVisualStateToSupabase(db);
      return res;
    }
  ),
  tool(
    'atax_visual_atax_github_account_get',
    'Get the designated ATAX Storage GitHub Account and its 2-repo capability backup configuration (atax-skills-capabilities for skills-only capabilities, atax-capabilities for full capabilities & workflows)',
    'atax:read',
    one('get ATAX storage GitHub account', {}, []),
    async () => getAtaxGitHubAccount()
  ),
  tool(
    'atax_visual_atax_github_account_set',
    'Designate a user-added GitHub account as the ATAX Storage GitHub Account (or clear it with clear=true). Never auto-selects existing accounts without explicit selection.',
    'atax:write',
    one('set ATAX storage GitHub account', {
      alias: S.optText('Configured GitHub account alias to designate as ATAX Storage GitHub Account', 120),
      owner: S.optText('GitHub owner/username or org for the designated account', 120),
      skills_only_repo: S.optText('Optional repo name for skills-only capabilities (default atax-skills-capabilities)', 120),
      capabilities_repo: S.optText('Optional repo name for full capabilities & workflows (default atax-capabilities)', 120),
      clear: S.bool('When true, unsets the designated ATAX Storage GitHub Account'),
    }, []),
    async (args, db) => {
      const res = setAtaxGitHubAccount(
        args.clear
          ? { clear: true }
          : {
              alias: args.alias,
              owner: args.owner,
              skillsOnlyRepo: args.skills_only_repo,
              capabilitiesRepo: args.capabilities_repo,
            }
      );
      await persistVisualStateToSupabase(db);
      return res;
    }
  ),
  tool(
    'atax_visual_capabilities_backup_plan',
    'Build the deterministic 2-repo backup plan (atax-skills-capabilities vs atax-capabilities) for all ATAX capabilities and capability workflows under the designated ATAX Storage GitHub Account',
    'atax:read',
    one('build ATAX capabilities backup plan', {}, []),
    async () => getAtaxCapabilitiesBackupPlan()
  ),
  tool(
    'atax_visual_vision_convert_to_system',
    'Convert a Vision (and its nested Goals & Tasks) into a System with Subsystems & Internal Subsystems. Supports Multi-Brain scopes, ambient proximity-bound capabilities, external app linked_repo, or auto_create_in_atax_account=true to store in the designated ATAX GitHub Account and sync back into the global Capability Ledger.',
    'atax:write',
    one('convert vision hierarchy to system', {
      vision_id: S.text('Vision node ID to convert into a System', 120),
      linked_repo: {
        type: 'object',
        description: 'Optional external app repo { repository, branch, topology, path }. Omit when auto_create_in_atax_account=true.',
        properties: {
          repository: S.optText('GitHub repository in owner/repo format', 240),
          branch: S.optText('Branch name (default main)', 120),
          topology: { type: 'string', enum: ['monorepo', 'polyrepo'], description: 'Repository topology' },
          path: S.optText('Optional subdirectory path', 240),
        },
      },
      auto_create_in_atax_account: S.bool('When true and no external linked_repo is given, store as a capability repo in the designated ATAX GitHub Account and sync System/Subsystems back into the Capability Ledger'),
      subsystem_repo_overrides: {
        type: 'object',
        description: 'Optional map of goalId/taskId -> owner/repo overrides for polyrepo mode',
      },
      source_scope_key: S.optText('Optional source Brain scope key (defaults to the Vision scopeKey)', 120),
      target_scope_key: S.optText('Optional target Brain scope key (defaults to source_scope_key)', 120),
      sync_to_capability_ledger: S.bool('Whether to sync ATAX-managed System/Subsystems into the Capability Ledger (default true)'),
    }, ['vision_id']),
    async (args, db) => {
      const result = convertVisionToSystemInStore(args.vision_id, {
        linkedRepo: args.linked_repo || null,
        autoCreateInAtaxAccount: Boolean(args.auto_create_in_atax_account),
        subsystemRepoOverrides: args.subsystem_repo_overrides || {},
        sourceScopeKey: args.source_scope_key,
        targetScopeKey: args.target_scope_key,
        syncToCapabilityLedger: args.sync_to_capability_ledger !== false,
      });

      // Best-effort sync of newly generated capabilities into Supabase Capability Ledger when live DB is connected
      const supabaseSyncedSlugs = [];
      if (
        db &&
        typeof db.rpc === 'function' &&
        result.managedAsAtaxCapability &&
        Array.isArray(result.generatedCapabilityEntries) &&
        result.generatedCapabilityEntries.length > 0 &&
        args.sync_to_capability_ledger !== false
      ) {
        for (const entry of result.generatedCapabilityEntries) {
          try {
            await db.rpc('atax_mcp_capability_upsert_v1', {
              p_slug: entry.slug,
              p_name: entry.name,
              p_description: entry.description,
              p_status: entry.status || 'active',
              p_repos: entry.repos || [],
              p_metadata: { ...(entry.metadata || {}), tags: entry.tags || [] },
            });
            supabaseSyncedSlugs.push(entry.slug);
          } catch {
            // Non-fatal: local Capability Ledger overlay already holds the synced capability
          }
        }
      }

      await persistVisualStateToSupabase(db);
      return {
        ...result,
        supabaseSyncedSlugs,
      };
    }
  ),
];

export const visualResourceDefs = [
  {
    uri: 'atax://visual/state',
    name: 'Visual substrate configuration state',
    mimeType: 'application/json',
    description: 'Session-bound Working Brain identity and metadata only; full graph/context hydration remains lazy and must use atax_context_get action references',
  },
  {
    uri: 'atax://visual/summary',
    name: 'Visual substrate summary overview',
    mimeType: 'application/json',
    description: 'Counts and summaries of active visual flows, branching decisions, workflows, notes, and groups',
  },
  {
    uri: 'atax://workflows/list',
    name: 'Capability workflows registry',
    mimeType: 'application/json',
    description: 'List of all visual capability workflow definitions',
  },
];
