import { createIndraService } from './indra-service.mjs';
/**
 * Canonical ATAX 3.0 Public MCP Tool Entrypoints:
 *   1. `atax_workflow` — primary Techne Workflow execution interface
 *   2. `atax_workflow_debug` — inspect run checkpoints and per-node / per-edge data flow
 *   3. `atax_workflow_nodes` — list available workflow nodes and their typed handles
 *   4. `atax_workflow_handle_suggest` — suggest compatible nodes for a target workflow node handle
 *   5. `atax_workflow_run_history` — list recently executed workflow runs (5m default, 30d max)
 *   6. `atax_working_brain_load` — load/bind a Working Brain for the MCP client with focal-viewport context retrieval (never dumps the full brain)
 *
 * No other public executable MCP tools are exposed on `/mcp`.
 *
 * Required canonical lifecycle operations on `atax_workflow`:
 *   operations.list, discover, compose, validate, execute, inspect, edit,
 *   rerun, resume, cancel, checkpoint, history, save
 *
 * Plus Techne Goal-instance, maintenance, and MCP session Working Brain lifecycle:
 *   instantiate_for_goal, save_back_to_preset, reconcile_stale, cleanup_expired,
 *   session.brain.options, session.brain.select, session.context.get
 */

import {
  DEFAULT_WORKFLOW_RUN_HISTORY_MINUTES,
  MAX_WORKFLOW_RUN_HISTORY_DAYS,
  PUBLIC_MCP_WORKFLOW_DEBUG_TOOL_NAME,
  PUBLIC_MCP_WORKFLOW_HANDLE_SUGGEST_TOOL_NAME,
  PUBLIC_MCP_WORKFLOW_NODES_TOOL_NAME,
  PUBLIC_MCP_WORKFLOW_RUN_HISTORY_TOOL_NAME,
  PUBLIC_MCP_WORKFLOW_TOOL_NAME,
  PUBLIC_MCP_WORKING_BRAIN_LOAD_TOOL_NAME,
  PUBLIC_MCP_PLAN_TOOL_NAME,
} from '../../shared/techne-workflow-contract.mjs';
import {
  getWorkingBrainSummary,
  getWorkingBrainViewport,
  jumpWorkingBrainViewport,
  listWorkingBrains,
  moveWorkingBrainViewportBack,
  moveWorkingBrainViewportForward,
  stepWorkingBrainViewport,
} from './brain-store.mjs';
import { executePlanEndpoint } from './plan-orchestration-service.mjs';

function textField(description, maxLength = 4000) {
  return { type: 'string', maxLength, description };
}

function schema(properties = {}, required = [], additionalProperties = false) {
  return {
    type: 'object',
    properties,
    ...(required.length ? { required } : {}),
    additionalProperties,
  };
}

function deterministicHash(str) {
  let h1 = 0xdeadbeef ^ str.length;
  let h2 = 0x41c6ce57 ^ str.length;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const hex = (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(12, '0');
  return `wf-cat-${hex}`;
}

function unwrapInternalResult(res) {
  if (!res || typeof res !== 'object') return res;
  if (res.isError) {
    const msg = res.content?.[0]?.text || res.structuredContent?.error?.message || 'Operation failed';
    const err = new Error(msg);
    err.code = res.structuredContent?.error?.code || 'OPERATION_FAILED';
    throw err;
  }
  if (res.structuredContent && Object.prototype.hasOwnProperty.call(res.structuredContent, 'result')) {
    return res.structuredContent.result;
  }
  return res;
}

/**
 * Create the single public MCP tool `atax_workflow`.
 */
export function createSingleWorkflowTool({
  service,
  invokeTool,
  canUseScope = () => true,
} = {}) {
  if (!service) {
    throw new Error('createSingleWorkflowTool requires a capabilityWorkflowService instance.');
  }

  const operations = [
    {
      name: 'operations.list',
      category: 'discovery',
      scope: 'atax:read',
      description: 'Return the dynamically authorized operation catalogue and input schemas for atax_workflow.',
      inputSchema: schema({
        category: textField('Optional operation category filter (discovery, workflow, execution, maintenance, session).', 64),
      }),
      handler: async (a, _db, p) => {
        const filterCat = typeof a?.category === 'string' && a.category.trim() ? a.category.trim().toLowerCase() : null;
        const authorized = operations
          .filter((op) => canUseScope(p, op.scope))
          .filter((op) => !filterCat || op.category === filterCat)
          .map((op) => ({
            name: op.name,
            category: op.category,
            scope: op.scope,
            description: op.description,
            inputSchema: op.inputSchema,
          }));
        const schemaRevision = deterministicHash(
          authorized.map((o) => `${o.name}:${o.scope}:${o.category}`).join('|')
        );
        return {
          tool: PUBLIC_MCP_WORKFLOW_TOOL_NAME,
          architecture: 'atax-3.0-single-mcp-workflow',
          schemaRevision,
          count: authorized.length,
          operations: authorized,
        };
      },
    },
    {
      name: 'discover',
      category: 'discovery',
      scope: 'atax:read',
      description: 'Discover matching persistent reusable Workflows (reusePolicy + reusableWorkflows), registered ATAX module node categories (Neura, Ferna, Hydra, Terra, Agora, Techne, Work Continuity), and first-class capabilities with typed ports and schemas. Always inspect reusableWorkflows before composing a new workflow.',
      inputSchema: schema({
        query: textField('Optional keyword or intent filter.', 240),
        category: textField('Optional capability category filter (all, stock, custom).', 64),
        capability_id: textField('Optional exact capability ID or slug.', 120),
        capabilityId: textField('Alias for capability_id.', 120),
        moduleCategory: textField('Optional module category filter (neura, ferna, hydra, terra, agora, techne).', 64),
        module_category: textField('Alias for moduleCategory.', 64),
        includeModuleNodes: { type: 'boolean', description: 'Include registered module node categories and operations (default true).' },
        include_module_nodes: { type: 'boolean', description: 'Alias for includeModuleNodes.' },
      }, [], true),
      handler: async (a, db, p, ctx = {}) => service.discoverCapabilities({
        db,
        principal: p,
        env: ctx.env || null,
        fetcher: ctx.fetcher || globalThis.fetch,
        category: a?.category || 'all',
        query: a?.query || '',
        capabilityId: a?.capability_id || a?.capabilityId || null,
        moduleCategory: a?.moduleCategory || a?.module_category || null,
        includeModuleNodes: a?.includeModuleNodes !== false && a?.include_module_nodes !== false,
      }),
    },
    {
      name: 'compose',
      category: 'workflow',
      scope: 'atax:write',
      description: 'Compose and persist a temporary or reusable Techne Workflow graph (validates schema, node adapters, typed ports, and transitive cycle prevention).',
      inputSchema: schema({
        name: textField('Workflow name.', 200),
        description: textField('Workflow description.', 2000),
        kind: { type: 'string', enum: ['temporary', 'saved'] },
        tags: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 64 } },
        definition: { type: 'object', description: 'Canonical Techne Workflow graph definition (nodes, edges, outputNodeId, budgets).' },
        workflow: { type: 'object', description: 'Alias for definition.' },
        nodes: { type: 'array', description: 'Shorthand nodes array when definition is omitted.' },
        edges: { type: 'array', description: 'Shorthand edges array when definition is omitted.' },
        outputNodeId: textField('Shorthand outputNodeId.', 120),
        prevent_duplicate: { type: 'boolean', description: 'When true, reuse an existing equivalent saved reusable workflow instead of creating a duplicate.' },
        preventDuplicate: { type: 'boolean', description: 'Alias for prevent_duplicate.' },
        reuse_existing: { type: 'boolean', description: 'Alias for prevent_duplicate.' },
        reuseExisting: { type: 'boolean', description: 'Alias for prevent_duplicate.' },
      }, [], true),
      handler: async (a, db, p, ctx) => {
        const def = a?.definition || a?.workflow || (Array.isArray(a?.nodes)
          ? {
              nodes: a.nodes,
              edges: Array.isArray(a.edges) ? a.edges : [],
              ...(a.outputNodeId ? { outputNodeId: a.outputNodeId } : {}),
            }
          : null);
        const hasIndraIntention = Boolean((typeof a?.intention === 'string' && a.intention.trim()) || a?.assist || a?.indra_assist || a?.indraAssist);
        if ((!def || typeof def !== 'object') && !hasIndraIntention) {
          throw new Error('definition (or workflow / nodes) object is required.');
        }
        return service.composeWorkflow({
          db,
          principal: p,
          env: ctx?.env || {},
          definition: def,
          intention: typeof a?.intention === 'string' ? a.intention : null,
          assist: Boolean(a?.assist ?? a?.indra_assist ?? a?.indraAssist),
          workingBrain: a?.working_brain ?? a?.workingBrain ?? null,
          constraints: a?.constraints && typeof a.constraints === 'object' ? a.constraints : {},
          saveDraft: Boolean(a?.save_draft ?? a?.saveDraft),
          kind: a?.kind || 'temporary',
          name: a?.name || null,
          description: a?.description ?? null,
          tags: Array.isArray(a?.tags) ? a.tags : null,
          preventDuplicate: Boolean(a?.prevent_duplicate ?? a?.preventDuplicate),
          reuseExisting: Boolean(a?.reuse_existing ?? a?.reuseExisting),
        });
      },
    },
    {
      name: 'validate',
      category: 'workflow',
      scope: 'atax:read',
      description: 'Validate a Techne Workflow definition or persisted workflow ID (checks node adapters, typed port mapping, transitive cycle prevention, authorization, and budgets).',
      inputSchema: schema({
        workflow_id: textField('Persisted workflow ID to validate.', 120),
        workflowId: textField('Alias for workflow_id.', 120),
        definition: { type: 'object', description: 'Inline Workflow graph definition to validate.' },
      }, [], true),
      handler: async (a, db, p) => service.validateWorkflow({
        db,
        principal: p,
        workflowId: a?.workflow_id || a?.workflowId || null,
        definition: a?.definition || null,
      }),
    },
    {
      name: 'execute',
      category: 'execution',
      scope: 'atax:write',
      description: 'Admit a persisted or inline Techne Workflow through durable event-driven decomposition and external dispatch. Returns immediately after durable admission; workload nodes never execute in the Cloudflare MCP Worker.',
      inputSchema: schema({
        workflow_id: textField('Persisted workflow ID to execute.', 120),
        workflowId: textField('Alias for workflow_id.', 120),
        definition: { type: 'object', description: 'Inline Workflow definition for one-shot execution.' },
        inputs: { type: 'object', description: 'Runtime workflow inputs.' },
        confirmed: { type: 'boolean', description: 'Explicit confirmation for external-side-effect nodes (e.g. Agora sends).' },
        idempotency_key: textField('Idempotency key for deduplicated replay.', 160),
        idempotencyKey: textField('Alias for idempotency_key.', 160),
        timeout_ms: { type: 'integer', minimum: 250, maximum: 600000 },
        timeoutMs: { type: 'integer', minimum: 250, maximum: 600000 },
        execution_mode: { type: 'string', enum: ['event_driven'], description: 'The only supported execution mode: durable event-driven decomposition and external dispatch.' },
        executionMode: { type: 'string', enum: ['event_driven'], description: 'Alias for execution_mode; event_driven is mandatory.' },
      }, [], true),
      handler: async (a, db, p, ctx = {}) => {
        const requestedMode = a?.execution_mode ?? a?.executionMode;
        if (requestedMode !== undefined && requestedMode !== null && requestedMode !== 'event_driven') {
          const err = new Error('EVENT_DRIVEN_ONLY: Techne Workflows can only execute through durable event-driven decomposition and external dispatch.');
          err.code = 'EVENT_DRIVEN_ONLY';
          throw err;
        }
        if (a?.await_completion === true || a?.awaitCompletion === true) {
          const err = new Error('EVENT_DRIVEN_ONLY: Workflow execution is always non-blocking at the MCP boundary. Inspect run history or receipts for completion.');
          err.code = 'EVENT_DRIVEN_ONLY';
          throw err;
        }
        return service.executeWorkflow({
          db,
          principal: p,
          env: ctx.env || {},
          fetcher: ctx.fetcher || globalThis.fetch,
          workflowId: a?.workflow_id || a?.workflowId || null,
          definition: a?.definition || null,
          inputs: a?.inputs || {},
          confirmed: Boolean(a?.confirmed),
          timeoutMs: a?.timeout_ms ?? a?.timeoutMs,
          idempotencyKey: a?.idempotency_key || a?.idempotencyKey || null,
          executionMode: 'event_driven',
          awaitCompletion: false,
          context: ctx,
        });
      },
    },
    {
      name: 'inspect',
      category: 'execution',
      scope: 'atax:read',
      description: 'Inspect a persisted Techne Workflow, its revision history, node graph, and recent run receipts.',
      inputSchema: schema({
        workflow_id: textField('Workflow ID.', 120),
        workflowId: textField('Alias for workflow_id.', 120),
      }, [], true),
      handler: async (a, db, p) => service.inspectWorkflow({
        db,
        principal: p,
        workflowId: a?.workflow_id || a?.workflowId,
      }),
    },
    {
      name: 'edit',
      category: 'workflow',
      scope: 'atax:write',
      description: 'Edit a persisted Techne Workflow definition, metadata, or budgets (increments revision and revalidates transitive graph).',
      inputSchema: schema({
        workflow_id: textField('Workflow ID to edit.', 120),
        workflowId: textField('Alias for workflow_id.', 120),
        name: textField('Updated name.', 200),
        description: textField('Updated description.', 2000),
        tags: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 64 } },
        nodes: { type: 'array', maxItems: 64, items: { type: 'object' } },
        edges: { type: 'array', maxItems: 192, items: { type: 'object' } },
        output_node_id: textField('Updated output node ID.', 120),
        outputNodeId: textField('Alias for output_node_id.', 120),
        definition: { type: 'object', description: 'Updated Workflow graph definition.' },
      }, [], true),
      handler: async (a, db, p) => service.editWorkflow({
        db,
        principal: p,
        workflowId: a?.workflow_id || a?.workflowId,
        patch: {
          ...(a?.name !== undefined ? { name: a.name } : {}),
          ...(a?.description !== undefined ? { description: a.description } : {}),
          ...(a?.tags !== undefined ? { tags: a.tags } : {}),
          ...(a?.nodes !== undefined ? { nodes: a.nodes } : {}),
          ...(a?.edges !== undefined ? { edges: a.edges } : {}),
          ...((a?.output_node_id ?? a?.outputNodeId) !== undefined ? { outputNodeId: a.output_node_id ?? a.outputNodeId } : {}),
          ...(a?.definition !== undefined ? { definition: a.definition } : {}),
        },
      }),
    },
    {
      name: 'rerun',
      category: 'execution',
      scope: 'atax:write',
      description: 'Admit a new event-driven run of an existing persisted Techne Workflow (optionally with overridden inputs).',
      inputSchema: schema({
        workflow_id: textField('Workflow ID to rerun.', 120),
        workflowId: textField('Alias for workflow_id.', 120),
        inputs: { type: 'object' },
        confirmed: { type: 'boolean' },
        timeout_ms: { type: 'integer', minimum: 250, maximum: 600000 },
        timeoutMs: { type: 'integer', minimum: 250, maximum: 600000 },
        idempotency_key: textField('Optional idempotency key.', 160),
        idempotencyKey: textField('Alias for idempotency_key.', 160),
      }, [], true),
      handler: async (a, db, p, ctx = {}) => service.rerunWorkflow({
        db,
        principal: p,
        env: ctx.env || {},
        fetcher: ctx.fetcher || globalThis.fetch,
        workflowId: a?.workflow_id || a?.workflowId,
        inputs: a?.inputs || {},
        confirmed: Boolean(a?.confirmed),
        timeoutMs: a?.timeout_ms ?? a?.timeoutMs,
        idempotencyKey: a?.idempotency_key || a?.idempotencyKey || null,
        context: ctx,
      }),
    },
    {
      name: 'resume',
      category: 'execution',
      scope: 'atax:write',
      description: 'Reconcile and report an interrupted event-driven Workflow run; external workers continue from durable dispatches.',
      inputSchema: schema({
        workflow_id: textField('Workflow ID.', 120),
        workflowId: textField('Alias for workflow_id.', 120),
        run_id: textField('Run ID to resume.', 120),
        runId: textField('Alias for run_id.', 120),
        inputs: { type: 'object' },
        confirmed: { type: 'boolean' },
        timeout_ms: { type: 'integer', minimum: 250, maximum: 600000 },
        timeoutMs: { type: 'integer', minimum: 250, maximum: 600000 },
      }, [], true),
      handler: async (a, db, p, ctx = {}) => service.resumeWorkflowRun({
        db,
        principal: p,
        env: ctx.env || {},
        fetcher: ctx.fetcher || globalThis.fetch,
        workflowId: a?.workflow_id || a?.workflowId,
        runId: a?.run_id || a?.runId,
        inputs: a?.inputs || {},
        confirmed: Boolean(a?.confirmed),
        timeoutMs: a?.timeout_ms ?? a?.timeoutMs,
        context: ctx,
      }),
    },
    {
      name: 'cancel',
      category: 'execution',
      scope: 'atax:write',
      description: 'Cancel an active or queued Techne Workflow run and propagate cancellation to nested workflows and remote compute.',
      inputSchema: schema({
        run_id: textField('Run ID to cancel.', 120),
        runId: textField('Alias for run_id.', 120),
        reason: textField('Optional cancellation reason.', 500),
      }, [], true),
      handler: async (a, db, p, ctx = {}) => service.cancelWorkflowRun({
        db,
        principal: p,
        runId: a?.run_id || a?.runId,
        reason: a?.reason || 'cancelled_by_user',
        context: ctx,
      }),
    },
    {
      name: 'checkpoint',
      category: 'execution',
      scope: 'atax:read',
      description: 'Retrieve a durable input or output checkpoint payload for a Techne Workflow run node.',
      inputSchema: schema({
        workflow_id: textField('Workflow ID.', 120),
        workflowId: textField('Alias for workflow_id.', 120),
        run_id: textField('Run ID.', 120),
        runId: textField('Alias for run_id.', 120),
        node_id: textField('Node ID.', 120),
        nodeId: textField('Alias for node_id.', 120),
        phase: { type: 'string', enum: ['input', 'output'] },
      }, [], true),
      handler: async (a, db, p) => service.getCheckpoint({
        db,
        principal: p,
        workflowId: a?.workflow_id || a?.workflowId,
        runId: a?.run_id || a?.runId,
        nodeId: a?.node_id || a?.nodeId,
        phase: a?.phase,
      }),
    },
    {
      name: 'search',
      category: 'discovery',
      scope: 'atax:read',
      description: 'Search the persistent reusable Workflow registry (excludes temporary executions and deprecated workflows by default). Call before compose to reuse or compose existing workflows.',
      inputSchema: schema({
        query: textField('Optional keyword or intent query.', 240),
        tags: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 64 } },
        capability_id: textField('Filter by capability dependency ID or endpoint name.', 120),
        capabilityId: textField('Alias for capability_id.', 120),
        dependency_workflow_id: textField('Filter workflows that invoke a specific nested workflow ID.', 120),
        dependencyWorkflowId: textField('Alias for dependency_workflow_id.', 120),
        include_deprecated: { type: 'boolean', description: 'Include deprecated workflows (default false).' },
        includeDeprecated: { type: 'boolean', description: 'Alias for include_deprecated.' },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      }, [], true),
      handler: async (a, db, p) => service.searchReusableWorkflows({
        db,
        principal: p,
        query: a?.query || '',
        tags: Array.isArray(a?.tags) ? a.tags : null,
        capabilityId: a?.capability_id || a?.capabilityId || null,
        dependencyWorkflowId: a?.dependency_workflow_id || a?.dependencyWorkflowId || null,
        includeDeprecated: Boolean(a?.include_deprecated ?? a?.includeDeprecated ?? false),
        limit: a?.limit || 50,
      }),
    },
    {
      name: 'deprecate',
      category: 'workflow',
      scope: 'atax:write',
      description: 'Soft-deprecate a reusable Workflow while preserving its revision history and existing Goal/nested references.',
      inputSchema: schema({
        workflow_id: textField('Workflow ID to deprecate.', 120),
        workflowId: textField('Alias for workflow_id.', 120),
        reason: textField('Reason for deprecation.', 500),
        replacement_workflow_id: textField('Optional replacement workflow ID.', 120),
        replacementWorkflowId: textField('Alias for replacement_workflow_id.', 120),
      }, [], true),
      handler: async (a, db, p) => service.deprecateWorkflow({
        db,
        principal: p,
        workflowId: a?.workflow_id || a?.workflowId,
        reason: a?.reason || '',
        replacementWorkflowId: a?.replacement_workflow_id || a?.replacementWorkflowId || null,
      }),
    },
    {
      name: 'history',
      category: 'execution',
      scope: 'atax:read',
      description: 'List Techne Workflows and summary counts distinguishing temporary executions, saved reusable workflows, goal instances, and deprecated workflows.',
      inputSchema: schema({
        kind: { type: 'string', enum: ['temporary', 'saved'] },
        scope: { type: 'string', enum: ['temporary', 'reusable', 'goal_instance'] },
        tags: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 64 } },
        query: textField('Optional keyword query.', 160),
        capability_id: textField('Filter by capability dependency.', 120),
        capabilityId: textField('Alias for capability_id.', 120),
        dependency_workflow_id: textField('Filter by nested sub-workflow dependency.', 120),
        dependencyWorkflowId: textField('Alias for dependency_workflow_id.', 120),
        include_deprecated: { type: 'boolean', description: 'Include deprecated workflows (default true).' },
        includeDeprecated: { type: 'boolean', description: 'Alias for include_deprecated.' },
        deprecated_only: { type: 'boolean', description: 'Return only deprecated workflows (default false).' },
        deprecatedOnly: { type: 'boolean', description: 'Alias for deprecated_only.' },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      }, [], true),
      handler: async (a, db, p) => service.listWorkflowHistory({
        db,
        principal: p,
        kind: a?.kind || null,
        scope: a?.scope || null,
        tags: Array.isArray(a?.tags) ? a.tags : null,
        query: a?.query || '',
        capabilityId: a?.capability_id || a?.capabilityId || null,
        dependencyWorkflowId: a?.dependency_workflow_id || a?.dependencyWorkflowId || null,
        includeDeprecated: a?.include_deprecated !== false && a?.includeDeprecated !== false,
        deprecatedOnly: Boolean(a?.deprecated_only ?? a?.deprecatedOnly ?? false),
        limit: a?.limit || 50,
      }),
    },
    {
      name: 'save',
      category: 'workflow',
      scope: 'atax:write',
      description: 'Promote a temporary Techne Workflow to a durable reusable preset workflow.',
      inputSchema: schema({
        workflow_id: textField('Workflow ID to save/promote.', 120),
        workflowId: textField('Alias for workflow_id.', 120),
        name: textField('Optional preset name.', 200),
        description: textField('Optional preset description.', 2000),
        slug: textField('Optional reusable workflow slug.', 120),
        tags: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 64 } },
      }, [], true),
      handler: async (a, db, p) => service.saveWorkflow({
        db,
        principal: p,
        workflowId: a?.workflow_id || a?.workflowId,
        name: a?.name || null,
        description: a?.description ?? null,
        slug: a?.slug || null,
        tags: Array.isArray(a?.tags) ? a.tags : null,
      }),
    },
    {
      name: 'instantiate_for_goal',
      category: 'workflow',
      scope: 'atax:write',
      description: 'Instantiate a Goal-scoped Workflow node graph from a reusable preset Workflow with source provenance.',
      inputSchema: schema({
        source_workflow_id: textField('Reusable preset workflow ID.', 120),
        sourceWorkflowId: textField('Alias for source_workflow_id.', 120),
        goal_id: textField('Target Goal ID.', 120),
        goalId: textField('Alias for goal_id.', 120),
        goal_node_id: textField('Optional Goal workflow node ID.', 120),
        goalNodeId: textField('Alias for goal_node_id.', 120),
        label: textField('Optional display label.', 200),
      }, [], true),
      handler: async (a, db, p) => service.instantiateGoalWorkflowNode({
        db,
        principal: p,
        goalId: a?.goal_id || a?.goalId,
        sourceWorkflowId: a?.source_workflow_id || a?.sourceWorkflowId,
        goalNodeId: a?.goal_node_id || a?.goalNodeId || null,
        label: a?.label || null,
      }),
    },
    {
      name: 'save_back_to_preset',
      category: 'workflow',
      scope: 'atax:write',
      description: 'Explicitly save edits from a Goal-scoped Workflow instance back to its source reusable preset Workflow.',
      inputSchema: schema({
        instance_workflow_id: textField('Goal-scoped instance workflow ID.', 120),
        instanceWorkflowId: textField('Alias for instance_workflow_id.', 120),
      }, [], true),
      handler: async (a, db, p) => service.saveGoalWorkflowInstanceBack({
        db,
        principal: p,
        instanceWorkflowId: a?.instance_workflow_id || a?.instanceWorkflowId,
      }),
    },
    {
      name: 'reconcile_stale',
      category: 'maintenance',
      scope: 'atax:write',
      description: 'Reconcile stale running Techne Workflow runs whose remote or local lease has expired.',
      inputSchema: schema({
        stale_before_iso: textField('Optional ISO-8601 cutoff timestamp.', 64),
        staleBeforeIso: textField('Alias for stale_before_iso.', 64),
        limit: { type: 'integer', minimum: 1, maximum: 5000 },
      }, [], true),
      handler: async (a, db, p) => service.reconcileStaleRuns({
        db,
        principal: p,
        staleBeforeIso: a?.stale_before_iso || a?.staleBeforeIso || null,
        limit: a?.limit || 500,
      }),
    },
    {
      name: 'cleanup_expired',
      category: 'maintenance',
      scope: 'atax:write',
      description: 'Clean up expired temporary Techne Workflows and checkpoints.',
      inputSchema: schema({}, [], true),
      handler: async (_a, db, p) => service.cleanupExpiredWorkflows({ db, principal: p }),
    },
    {
      name: 'session.brain.options',
      category: 'session',
      scope: 'atax:read',
      description: 'List available Working Brains, inspect the current MCP session Working Brain binding, and optionally ask Indra to recommend a Working Brain for a stated intention.',
      inputSchema: schema({
        include_archived: { type: 'boolean' },
        intention: textField('Optional natural-language intention for Indra-assisted Working Brain recommendation.', 2000),
        assist: { type: 'boolean', description: 'Enable optional Indra-assisted Working Brain recommendation.' },
        indra_assist: { type: 'boolean', description: 'Alias for assist.' },
        indraAssist: { type: 'boolean', description: 'Alias for assist.' },
      }, [], true),
      handler: async (a, _db, p, ctx = {}) => {
        const forwardArgs = a && typeof a === 'object' && a.include_archived !== undefined
          ? { include_archived: Boolean(a.include_archived) }
          : {};
        const res = await invokeTool('atax_session_brain_options', forwardArgs, p, ctx.env, ctx.fetcher, {
          skipEnvelope: true,
          sessionId: ctx.sessionId,
          clientSessionId: ctx.clientSessionId,
          executionCtx: ctx.executionCtx,
        });
        const base = unwrapInternalResult(res);
        const intention = typeof a?.intention === 'string' ? a.intention.trim() : '';
        const wantsAssist = Boolean(intention || a?.assist || a?.indra_assist || a?.indraAssist);
        if (!wantsAssist) return base;
        const indra = createIndraService({ env: ctx.env || {}, principal: p });
        const workingBrains = Array.isArray(base?.working_brains)
          ? base.working_brains
          : Array.isArray(base?.available_working_brains)
            ? base.available_working_brains
            : Array.isArray(base?.options)
              ? base.options
              : listWorkingBrains();
        const recommendation = await indra.assistBrainSelection({
          intention: intention || 'Recommend the best Working Brain for the current session',
          workingBrains,
          persistentBrains: Array.isArray(base?.persistent_brains) ? base.persistent_brains : [],
          allowDeterministicFallback: true,
          env: ctx.env || {},
          principal: p,
        });
        return {
          ...(base && typeof base === 'object' ? base : { options: base }),
          indraRecommendation: recommendation,
        };
      },
    },
    {
      name: 'session.brain.select',
      category: 'session',
      scope: 'atax:write',
      description: 'Bind an existing Working Brain (or create and bind a new one) to the current MCP client session.',
      inputSchema: schema({
        working_brain_id: textField('Existing Working Brain ID to bind.', 160),
        workingBrainId: textField('Alias for working_brain_id.', 160),
        name: textField('Working Brain name to select.', 160),
        create: { type: 'object', description: 'Optional object { name, description, domain_tags } to create and bind a new Working Brain.' },
      }, [], true),
      handler: async (a, _db, p, ctx = {}) => {
        const res = await invokeTool('atax_session_brain_select', a || {}, p, ctx.env, ctx.fetcher, {
          skipEnvelope: true,
          sessionId: ctx.sessionId,
          clientSessionId: ctx.clientSessionId,
          executionCtx: ctx.executionCtx,
        });
        return unwrapInternalResult(res);
      },
    },
    {
      name: 'session.context.get',
      category: 'session',
      scope: 'atax:read',
      description: 'Lazily retrieve bounded, request-scoped Working Brain context using action_id or natural-language query.',
      inputSchema: schema({
        action_id: textField('Request-scoped action reference returned by a prior response.', 160),
        query: textField('Natural-language topic or problem statement.', 4000),
        working_brain_id: textField('Explicit Working Brain ID (propagated from session binding when omitted).', 160),
        workingBrainId: textField('Alias for working_brain_id.', 160),
        max_context_chars: { type: 'integer', minimum: 256, maximum: 64000 },
      }, [], true),
      handler: async (a, _db, p, ctx = {}) => {
        const enriched = { ...(a || {}) };
        if (!enriched.working_brain_id && !enriched.workingBrainId && ctx.workingBrainId) {
          enriched.working_brain_id = ctx.workingBrainId;
        }
        const res = await invokeTool('atax_context_get', enriched, p, ctx.env, ctx.fetcher, {
          skipEnvelope: true,
          sessionId: ctx.sessionId,
          clientSessionId: ctx.clientSessionId,
          executionCtx: ctx.executionCtx,
        });
        return unwrapInternalResult(res);
      },
    },
  ];

  const opMap = new Map(operations.map((op) => [op.name, op]));

  return {
    name: PUBLIC_MCP_WORKFLOW_TOOL_NAME,
    description:
      'ATAX 3.0 Techne Workflow interface (primary public MCP tool). Operations: operations.list, discover, compose, validate, execute, inspect, edit, rerun, resume, cancel, checkpoint, history, save, session.brain.options, session.brain.select, session.context.get. Plan first; batch independent nodes in parallel.',
    scope: 'atax:read',
    inputSchema: {
      type: 'object',
      properties: {
        operation: {
          type: 'string',
          minLength: 1,
          maxLength: 160,
          description:
            'Canonical Techne Workflow operation: operations.list, discover, compose, validate, execute, inspect, edit, rerun, resume, cancel, checkpoint, history, save, instantiate_for_goal, save_back_to_preset, reconcile_stale, cleanup_expired, session.brain.options, session.brain.select, or session.context.get.',
        },
        input: {
          type: 'object',
          description: 'Arguments for the selected operation.',
        },
        verbose: {
          type: 'boolean',
          description: 'Opt-in to include _guidance, _cortex, and working_brain_guidance.',
        },
      },
      required: ['operation'],
      additionalProperties: false,
    },
    invoke: async (args, db, principal, ctx = {}) => {
      const opName = typeof args?.operation === 'string' ? args.operation.trim() : '';
      if (!opName) {
        const err = new Error('Missing required argument "operation" on atax_workflow. Call operation "operations.list" to discover available operations.');
        err.code = 'MISSING_WORKFLOW_OPERATION';
        throw err;
      }
      const op = opMap.get(opName);
      if (!op) {
        const err = new Error(`UNKNOWN_WORKFLOW_OPERATION: Unknown atax_workflow operation "${opName.slice(0, 120)}". Call operation "operations.list" for authorized operations.`);
        err.code = 'UNKNOWN_WORKFLOW_OPERATION';
        throw err;
      }
      if (!canUseScope(principal, op.scope)) {
        const err = new Error(`UNAUTHORIZED_WORKFLOW_OPERATION: Operation "${op.name}" requires scope "${op.scope}".`);
        err.code = 'UNAUTHORIZED_WORKFLOW_OPERATION';
        throw err;
      }
      const opInput = args?.input && typeof args.input === 'object' && !Array.isArray(args.input) ? args.input : {};
      return op.handler(opInput, db, principal, ctx);
    },
  };
}

/**
 * Create the complete frozen public MCP tool set for ATAX 3.0:
 * `atax_workflow` plus the 4 read-only workflow companion endpoints and
 * `atax_working_brain_load` for MCP client Working Brain loading via
 * focal-viewport context retrieval (no full-brain dump).
 */
export function createWorkflowPublicTools({
  service,
  invokeTool,
  canUseScope = () => true,
  workingBrainSessionService = null,
} = {}) {
  if (!service) {
    throw new Error('createWorkflowPublicTools requires a capabilityWorkflowService instance.');
  }

  const primaryWorkflowTool = createSingleWorkflowTool({
    service,
    invokeTool,
    canUseScope,
  });

  const debugWorkflowTool = {
    name: PUBLIC_MCP_WORKFLOW_DEBUG_TOOL_NAME,
    description:
      'Debug an executed Techne Workflow run via durable checkpoints and inspect the redacted data flowing through each node and edge of the ran workflow.',
    scope: 'atax:read',
    inputSchema: schema({
      run_id: textField('Executed workflow run ID to debug (optional if workflow_id is provided to inspect its latest run).', 120),
      runId: textField('Alias for run_id.', 120),
      workflow_id: textField('Optional workflow ID (used to resolve the latest run when run_id is omitted, or to disambiguate).', 120),
      workflowId: textField('Alias for workflow_id.', 120),
      node_id: textField('Optional node ID filter to inspect checkpoints and data for a single node.', 120),
      nodeId: textField('Alias for node_id.', 120),
      edge_id: textField('Optional edge ID filter to inspect data flowing across a single edge.', 160),
      edgeId: textField('Alias for edge_id.', 160),
      include_payloads: { type: 'boolean', description: 'Include redacted node input/output, edge transfer, and checkpoint payloads (default true).' },
      includePayloads: { type: 'boolean', description: 'Alias for include_payloads.' },
      assist: { type: 'boolean', description: 'Enable optional Indra debugging analysis grounded in deterministic execution evidence.' },
      indra_assist: { type: 'boolean', description: 'Alias for assist.' },
      indraAssist: { type: 'boolean', description: 'Alias for assist.' },
    }),
    invoke: async (args, db, principal, ctx = {}) => service.debugWorkflowRun({
      db,
      principal,
      runId: args?.run_id || args?.runId || null,
      workflowId: args?.workflow_id || args?.workflowId || null,
      nodeId: args?.node_id || args?.nodeId || null,
      edgeId: args?.edge_id || args?.edgeId || null,
      includeEdgeData: args?.include_payloads !== false && args?.includePayloads !== false,
      includeCheckpoints: args?.include_payloads !== false && args?.includePayloads !== false,
      assist: Boolean(args?.assist || args?.indra_assist || args?.indraAssist),
      env: ctx?.env || {},
    }),
  };

  const listNodesTool = {
    name: PUBLIC_MCP_WORKFLOW_NODES_TOOL_NAME,
    description:
      'Fetch all available nodes that can be used in a Techne Workflow (built-in control/transform nodes, registered module-category adapters, and capability endpoints) along with their typed input/output handles.',
    scope: 'atax:read',
    inputSchema: schema({
      query: textField('Optional keyword filter across node IDs, names, descriptions, and capabilities.', 240),
      category: textField('Optional capability category filter (all, stock, custom).', 64),
      module_category: textField('Optional module category filter (neura, ferna, hydra, terra, agora, techne).', 64),
      moduleCategory: textField('Alias for module_category.', 64),
      include_builtins: { type: 'boolean', description: 'Include built-in workflow node types (default true).' },
      includeBuiltins: { type: 'boolean', description: 'Alias for include_builtins.' },
      include_module_nodes: { type: 'boolean', description: 'Include registered module-category adapter nodes (default true).' },
      includeModuleNodes: { type: 'boolean', description: 'Alias for include_module_nodes.' },
      include_capabilities: { type: 'boolean', description: 'Include capability endpoint nodes (default true).' },
      includeCapabilities: { type: 'boolean', description: 'Alias for include_capabilities.' },
    }),
    invoke: async (args, db, principal, ctx = {}) => service.listAvailableWorkflowNodes({
      db,
      principal,
      env: ctx.env || null,
      fetcher: ctx.fetcher || globalThis.fetch,
      query: args?.query || '',
      capabilityCategory: args?.category || 'all',
      moduleCategory: args?.module_category || args?.moduleCategory || null,
      includeBuiltins: args?.include_builtins !== false && args?.includeBuiltins !== false,
      includeModuleNodes: args?.include_module_nodes !== false && args?.includeModuleNodes !== false,
      includeCapabilities: args?.include_capabilities !== false && args?.includeCapabilities !== false,
    }),
  };

  const handleSuggestTool = {
    name: PUBLIC_MCP_WORKFLOW_HANDLE_SUGGEST_TOOL_NAME,
    description:
      'Target a specific handle of a node inside a Techne Workflow and return ranked suggestions of all compatible nodes (both existing graph nodes that avoid cycles and available catalog nodes) that can be connected there. Suggestions are filtered by handle compatibility first and then re-ranked using the active Working Brain 64D semantic distortions.',
    scope: 'atax:read',
    inputSchema: schema({
      workflow_id: textField('Persisted workflow ID containing the target node (provide workflow_id or definition).', 120),
      workflowId: textField('Alias for workflow_id.', 120),
      definition: { type: 'object', description: 'Inline Techne Workflow definition containing the target node.' },
      node_id: textField('Target node ID within the workflow.', 120),
      nodeId: textField('Alias for node_id.', 120),
      handle_id: textField('Optional handle ID on the target node (e.g., "output", "input", "true", "false", "items", "error"). Defaults to the primary handle for handle_direction.', 120),
      handleId: textField('Alias for handle_id.', 120),
      handle_direction: { type: 'string', enum: ['input', 'output'], description: 'Optional direction of the targeted handle ("input" or "output") to disambiguate or select default handle.' },
      handleDirection: { type: 'string', enum: ['input', 'output'], description: 'Alias for handle_direction.' },
      working_brain_id: textField('Optional Working Brain ID whose 64D semantic distortions re-rank compatible suggestions (defaults to the session-bound Working Brain).', 160),
      workingBrainId: textField('Alias for working_brain_id.', 160),
      query: textField('Optional keyword filter to narrow suggested compatible nodes.', 240),
      limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Maximum number of catalog suggestions to return (default 50).' },
    }),
    invoke: async (args, db, principal, ctx = null) => service.suggestCompatibleNodesForHandle({
      db,
      principal,
      workflowId: args?.workflow_id || args?.workflowId || null,
      definition: args?.definition || null,
      nodeId: args?.node_id || args?.nodeId || null,
      handle: args?.handle_id || args?.handleId || null,
      direction: args?.handle_direction || args?.handleDirection || null,
      workingBrainId: args?.working_brain_id || args?.workingBrainId || ctx?.workingBrainId || null,
      query: args?.query || '',
      limit: args?.limit || 50,
    }),
  };

  const runHistoryTool = {
    name: PUBLIC_MCP_WORKFLOW_RUN_HISTORY_TOOL_NAME,
    description:
      `List recently executed Techne Workflow runs. Defaults to the previous ${DEFAULT_WORKFLOW_RUN_HISTORY_MINUTES} minutes and accepts a custom history duration up to a maximum of ${MAX_WORKFLOW_RUN_HISTORY_DAYS} days.`,
    scope: 'atax:read',
    inputSchema: schema({
      duration: textField(`Optional lookback duration string such as "5m", "30m", "2h", "7d", or "30d" (default "${DEFAULT_WORKFLOW_RUN_HISTORY_MINUTES}m", max "${MAX_WORKFLOW_RUN_HISTORY_DAYS}d").`, 64),
      duration_minutes: { type: 'number', minimum: 0.01, maximum: MAX_WORKFLOW_RUN_HISTORY_DAYS * 24 * 60, description: 'Optional lookback duration in minutes (max 43200 = 30 days).' },
      durationMinutes: { type: 'number', minimum: 0.01, maximum: MAX_WORKFLOW_RUN_HISTORY_DAYS * 24 * 60, description: 'Alias for duration_minutes.' },
      duration_hours: { type: 'number', minimum: 0.001, maximum: MAX_WORKFLOW_RUN_HISTORY_DAYS * 24, description: 'Optional lookback duration in hours (max 720 = 30 days).' },
      durationHours: { type: 'number', minimum: 0.001, maximum: MAX_WORKFLOW_RUN_HISTORY_DAYS * 24, description: 'Alias for duration_hours.' },
      duration_days: { type: 'number', minimum: 0.001, maximum: MAX_WORKFLOW_RUN_HISTORY_DAYS, description: `Optional lookback duration in days (max ${MAX_WORKFLOW_RUN_HISTORY_DAYS}).` },
      durationDays: { type: 'number', minimum: 0.001, maximum: MAX_WORKFLOW_RUN_HISTORY_DAYS, description: 'Alias for duration_days.' },
      duration_seconds: { type: 'number', minimum: 1, maximum: MAX_WORKFLOW_RUN_HISTORY_DAYS * 24 * 60 * 60, description: 'Optional lookback duration in seconds (max 2592000 = 30 days).' },
      durationSeconds: { type: 'number', minimum: 1, maximum: MAX_WORKFLOW_RUN_HISTORY_DAYS * 24 * 60 * 60, description: 'Alias for duration_seconds.' },
      workflow_id: textField('Optional workflow ID filter.', 120),
      workflowId: textField('Alias for workflow_id.', 120),
      status: textField('Optional run status filter (e.g. completed, failed, cancelled, running).', 64),
      limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Maximum number of runs to return (default 100).' },
    }),
    invoke: async (args, db, principal) => service.listWorkflowRunHistory({
      db,
      principal,
      duration: args?.duration ?? null,
      durationMinutes: args?.duration_minutes ?? args?.durationMinutes ?? null,
      durationHours: args?.duration_hours ?? args?.durationHours ?? null,
      durationDays: args?.duration_days ?? args?.durationDays ?? null,
      durationSeconds: args?.duration_seconds ?? args?.durationSeconds ?? null,
      workflowId: args?.workflow_id || args?.workflowId || null,
      status: args?.status || null,
      limit: args?.limit || 100,
    }),
  };

  const workingBrainLoadTool = {
    name: PUBLIC_MCP_WORKING_BRAIN_LOAD_TOOL_NAME,
    description:
      'Load, bind, or navigate a Working Brain for this MCP client session so ATAX functions as a second brain. Never dumps the full brain: uses focal-point-based context retrieval (current focal node, 1-hop neighbors, local guardrails, and back/forward exploration trail). Call with no arguments (or list_only: true) on first contact to list available Working Brains, pass working_brain_id / name (or create) to bind and open the focal viewport, or pass navigation/query/tag/target_id to move the focal viewport.',
    scope: 'atax:read',
    inputSchema: schema({
      working_brain_id: textField('Existing Working Brain ID (or scopeKey) to load and bind to this MCP session.', 160),
      workingBrainId: textField('Alias for working_brain_id.', 160),
      working_brain: textField('Alias for working_brain_id (accepts ID, scopeKey, or exact name).', 160),
      name: textField('Exact Working Brain name to load and bind to this MCP session.', 160),
      create: {
        type: 'object',
        description: 'Create and bind a new topic-specific Working Brain when no existing one fits (requires atax:write scope).',
        properties: {
          name: textField('Human-readable topic-specific Working Brain name.', 120),
          description: textField('Topic/subject description for this Working Brain.', 1000),
          domain_tags: { type: 'array', maxItems: 24, items: textField('Domain tag.', 80) },
        },
        required: ['name', 'description'],
        additionalProperties: false,
      },
      list_only: { type: 'boolean', description: 'List available Working Brains and current session binding without changing selection or hydrating context.' },
      listOnly: { type: 'boolean', description: 'Alias for list_only.' },
      navigation: {
        type: 'string',
        enum: ['get', 'jump', 'step', 'back', 'forward'],
        description: 'Focal viewport navigation action on the loaded Working Brain (default "get", or automatically "jump" when query/tag/node_id/brain_id is provided, or "step" when target_id is provided).',
      },
      query: textField('Keyword or topic phrase to jump the focal viewport cursor to an entry point without dumping the full brain.', 240),
      focus_query: textField('Alias for query.', 240),
      tag: textField('Domain tag to jump the focal viewport cursor to.', 80),
      focus_tag: textField('Alias for tag.', 80),
      brain_id: textField('Optional Long-Term Brain ID mounted in the Working Brain to focus within.', 120),
      focus_brain_id: textField('Alias for brain_id.', 120),
      node_id: textField('Optional exact node ID to jump the focal viewport cursor to.', 160),
      focus_node_id: textField('Alias for node_id.', 160),
      target_id: textField('1-hop neighbor or node ID to step the focal viewport cursor to.', 160),
      targetId: textField('Alias for target_id.', 160),
      steps: { type: 'integer', minimum: 1, maximum: 10, description: 'Number of exploration trail steps for "back" or "forward" navigation (default 1).' },
      max_neighbors: { type: 'integer', minimum: 1, maximum: 10, description: 'Maximum number of 1-hop neighbors to include in the focal viewport (default 6).' },
      maxNeighbors: { type: 'integer', minimum: 1, maximum: 10, description: 'Alias for max_neighbors.' },
      intention: textField('Optional natural-language intention for Indra-assisted Working Brain selection or creation recommendation using authorized Brain catalogues.', 1000),
      assist: { type: 'boolean', description: 'Enable Indra-assisted Working Brain recommendation without implicitly binding a global or default Brain.' },
    }),
    invoke: async (args, db, principal, ctx = {}) => {
      const sessionId = ctx.sessionId || ctx.clientSessionId || null;
      if (!sessionId) {
        const err = new Error('A stable MCP client session identity is required to load a Working Brain. Send Mcp-Session-Id or X-Atax-Client-Id.');
        err.code = 'MCP_SESSION_ID_REQUIRED';
        throw err;
      }

      const listOnly = Boolean(args?.list_only || args?.listOnly);
      const intention = typeof args?.intention === 'string' ? args.intention.trim() : '';
      const rawSelector = args?.working_brain_id || args?.workingBrainId || args?.working_brain || args?.name || null;
      const createSpec = args?.create && typeof args.create === 'object' ? args.create : null;
      if (intention && !rawSelector && !createSpec) {
        const opts = workingBrainSessionService
          ? await workingBrainSessionService.options({ principal, sessionId, db })
          : await invokeTool('atax_session_brain_options', {}, principal, ctx.env, ctx.fetcher, { skipEnvelope: true, sessionId, clientSessionId: sessionId });
        const workingBrains = Array.isArray(opts?.available_working_brains)
          ? opts.available_working_brains
          : (Array.isArray(opts?.workingBrains) ? opts.workingBrains : []);
        const persistentBrains = Array.isArray(opts?.available_persistent_brains)
          ? opts.available_persistent_brains
          : (Array.isArray(opts?.persistentBrains) ? opts.persistentBrains : []);
        const currentSessionBrainId = opts?.current_working_brain_id || opts?.workingBrainId || null;
        const indra = createIndraService({ env: ctx?.env || {}, principal });
        const recommendation = await indra.assistBrainSelection({
          intention,
          workingBrains,
          persistentBrains,
          currentSessionBrainId,
        });
        return {
          session_id: sessionId,
          bound: Boolean(currentSessionBrainId),
          current_working_brain_id: currentSessionBrainId,
          auto_bound: false,
          indra_recommendation: recommendation,
          available_working_brains: workingBrains,
          available_persistent_brains: persistentBrains,
          guidance: 'Explicitly bind a Working Brain by passing working_brain_id / name or create: { name, description }.',
        };
      }
      if (rawSelector && createSpec) {
        const err = new Error('Provide either an existing Working Brain selector (working_brain_id / name) or create, not both.');
        err.code = 'INVALID_WORKING_BRAIN_LOAD';
        throw err;
      }

      const getOptions = async () => {
        if (workingBrainSessionService) {
          return workingBrainSessionService.options({ principal, sessionId, db });
        }
        const res = await invokeTool('atax_session_brain_options', {}, principal, ctx.env, ctx.fetcher, {
          skipEnvelope: true,
          sessionId,
          clientSessionId: sessionId,
          executionCtx: ctx.executionCtx,
        });
        return unwrapInternalResult(res);
      };

      const selectBrain = async ({ workingBrainId = null, create = null }) => {
        if (workingBrainSessionService) {
          return workingBrainSessionService.select({ principal, sessionId, workingBrainId, create, db });
        }
        const res = await invokeTool(
          'atax_session_brain_select',
          create ? { create } : { working_brain_id: workingBrainId },
          principal,
          ctx.env,
          ctx.fetcher,
          {
            skipEnvelope: true,
            sessionId,
            clientSessionId: sessionId,
            executionCtx: ctx.executionCtx,
          },
        );
        return unwrapInternalResult(res);
      };

      if (listOnly) {
        const options = await getOptions();
        return {
          loaded: false,
          selection_required: !options?.selected_working_brain_id,
          context_mode: 'focal_viewport',
          full_brain_dumped: false,
          ...options,
        };
      }

      let resolvedBrainId = null;
      let sessionBinding = null;
      let compactBrain = null;

      if (createSpec) {
        if (!canUseScope(principal, 'atax:write')) {
          const err = new Error('UNAUTHORIZED_WORKING_BRAIN_CREATE: Creating a new Working Brain requires scope "atax:write".');
          err.code = 'UNAUTHORIZED_WORKING_BRAIN_CREATE';
          throw err;
        }
        const selected = await selectBrain({ create: createSpec });
        resolvedBrainId = selected?.working_brain?.id || selected?.session_binding?.working_brain_id || null;
        sessionBinding = selected?.session_binding || null;
        compactBrain = selected?.working_brain || null;
      } else if (rawSelector) {
        const needle = String(rawSelector).trim();
        const allBrains = listWorkingBrains();
        const matched = allBrains.find(
          (w) => w.id === needle
            || w.scopeKey === needle
            || String(w.name || '').trim().toLowerCase() === needle.toLowerCase(),
        );
        const targetId = matched?.id || needle;
        const selected = await selectBrain({ workingBrainId: targetId });
        resolvedBrainId = selected?.working_brain?.id || selected?.session_binding?.working_brain_id || targetId;
        sessionBinding = selected?.session_binding || null;
        compactBrain = selected?.working_brain || null;
      } else {
        const options = await getOptions();
        const currentId = options?.selected_working_brain_id || null;
        if (!currentId) {
          return {
            loaded: false,
            selection_required: true,
            context_mode: 'focal_viewport',
            full_brain_dumped: false,
            ...options,
            guidance:
              'Select a Working Brain by calling atax_working_brain_load with working_brain_id (or name), or pass create: { name, description } to start a new topic workspace. Context is retrieved strictly via the focal viewport (no full-brain dump).',
          };
        }
        resolvedBrainId = currentId;
        if (workingBrainSessionService) {
          const resolved = await workingBrainSessionService.resolve({ principal, sessionId, requestedWorkingBrainId: currentId, db });
          sessionBinding = resolved?.binding || { session_id: sessionId, working_brain_id: currentId };
        } else {
          sessionBinding = { session_id: sessionId, working_brain_id: currentId };
        }
        try {
          compactBrain = getWorkingBrainSummary(currentId);
        } catch {
          compactBrain = { id: currentId };
        }
      }

      if (!compactBrain && resolvedBrainId) {
        try {
          compactBrain = getWorkingBrainSummary(resolvedBrainId);
        } catch {
          compactBrain = { id: resolvedBrainId };
        }
      }

      const maxNeighbors = args?.max_neighbors ?? args?.maxNeighbors ?? 6;
      const focusQuery = args?.query || args?.focus_query || null;
      const focusTag = args?.tag || args?.focus_tag || null;
      const focusBrainId = args?.brain_id || args?.focus_brain_id || null;
      const focusNodeId = args?.node_id || args?.focus_node_id || null;
      const targetId = args?.target_id || args?.targetId || null;
      const hasJumpCriteria = Boolean(focusQuery || focusTag || focusBrainId || focusNodeId);

      const navAction = args?.navigation
        || (targetId ? 'step' : (hasJumpCriteria ? 'jump' : 'get'));

      let viewportResult;
      if (navAction === 'jump') {
        viewportResult = jumpWorkingBrainViewport(
          {
            query: focusQuery || undefined,
            tag: focusTag || undefined,
            brainId: focusBrainId || undefined,
            nodeId: focusNodeId || undefined,
          },
          { workingBrainId: resolvedBrainId, maxNeighbors },
        );
      } else if (navAction === 'step') {
        if (!targetId) {
          const err = new Error('target_id is required when navigation is "step".');
          err.code = 'MISSING_VIEWPORT_TARGET_ID';
          throw err;
        }
        viewportResult = stepWorkingBrainViewport(targetId, {
          workingBrainId: resolvedBrainId,
          maxNeighbors,
        });
      } else if (navAction === 'back') {
        viewportResult = moveWorkingBrainViewportBack({
          steps: args?.steps ?? 1,
          workingBrainId: resolvedBrainId,
          maxNeighbors,
        });
      } else if (navAction === 'forward') {
        viewportResult = moveWorkingBrainViewportForward({
          steps: args?.steps ?? 1,
          workingBrainId: resolvedBrainId,
          maxNeighbors,
        });
      } else {
        viewportResult = getWorkingBrainViewport({
          workingBrainId: resolvedBrainId,
          maxNeighbors,
          persist: false,
        });
      }

      const viewport = viewportResult?.viewport || viewportResult;
      const availableWorkingBrains = listWorkingBrains().map((w) => ({
        id: w.id,
        name: w.name,
        description: w.description || '',
      }));

      return {
        loaded: true,
        context_mode: 'focal_viewport',
        full_brain_dumped: false,
        working_brain_id: resolvedBrainId,
        working_brain: compactBrain,
        session_binding: sessionBinding,
        navigation_action: navAction,
        viewport,
        available_working_brains: availableWorkingBrains,
      };
    },
  };

  const planTool = {
    name: PUBLIC_MCP_PLAN_TOOL_NAME,
    description:
      'Top-level planning orchestrator: assess requests, create_visions (acyclic DAG + auto-flesh Goals/Workflows), inspect status, or edit Visions/Goals.',
    scope: 'atax:read',
    inputSchema: schema({
      action: {
        type: 'string',
        enum: ['assess', 'create_visions', 'status', 'inspect', 'edit'],
        description: 'Action (auto-inferred if omitted).',
      },
      objective: textField('Objective to assess.', 2000),
      domain_tags: { type: 'array', maxItems: 24, items: textField('Tag.', 80) },
      working_brain_id: textField('Working Brain ID or scopeKey.', 160),
      working_brain_name: textField('Working Brain name.', 160),
      create_working_brain: {
        type: 'object',
        description: 'Create and bind a Working Brain ({ name, description, domain_tags? }).',
        properties: {
          name: textField('Name.', 120),
          description: textField('Description.', 1000),
          domain_tags: { type: 'array', maxItems: 24, items: textField('Tag.', 80) },
        },
        required: ['name', 'description'],
        additionalProperties: false,
      },
      visions: {
        type: 'array',
        maxItems: 30,
        description: 'Visions for create_visions ({ title, key?, description?, domain_tags?, depends_on? }).',
        items: {
          type: 'object',
          properties: {
            key: textField('Symbolic key.', 80),
            title: textField('Title.', 140),
            description: textField('Scope.', 1000),
            domain_tags: { type: 'array', maxItems: 24, items: textField('Tag.', 80) },
            depends_on: { type: 'array', maxItems: 20, items: textField('Upstream key/ID.', 120) },
          },
          required: ['title'],
          additionalProperties: false,
        },
      },
      connections: {
        type: 'array',
        maxItems: 60,
        description: 'Acyclic Vision edges ({ from, to, label? }).',
        items: {
          type: 'object',
          properties: {
            from: textField('Source.', 120),
            to: textField('Target.', 120),
            label: textField('Label.', 64),
          },
          required: ['from', 'to'],
          additionalProperties: false,
        },
      },
      auto_flesh: { type: 'boolean', description: 'Auto-flesh Visions into Goals/Workflows (default true).' },
      await_fleshing: { type: 'boolean', description: 'Wait for fleshing to finish (default false).' },
      provider_id: textField('Preferred LLM provider ID.', 64),
      model_id: textField('Preferred LLM model ID.', 120),
      update_visions: { type: 'array', maxItems: 30, description: 'Vision patches for edit.', items: { type: 'object' } },
      add_visions: { type: 'array', maxItems: 20, description: 'Visions to add.', items: { type: 'object' } },
      remove_vision_ids: { type: 'array', maxItems: 20, items: textField('Vision ID.', 120) },
      add_connections: { type: 'array', maxItems: 40, description: 'Connections to add.', items: { type: 'object' } },
      remove_connection_ids: { type: 'array', maxItems: 40, items: textField('Edge ID.', 120) },
      update_goals: { type: 'array', maxItems: 40, description: 'Goal patches for edit.', items: { type: 'object' } },
      reflesh_vision_ids: { type: 'array', maxItems: 20, items: textField('Vision ID to re-flesh.', 120) },
      reflesh_edited: { type: 'boolean', description: 'Re-flesh edited Visions.' },
      verbose: { type: 'boolean', description: 'Include _guidance, _cortex, and working_brain_guidance.' },
    }),
    invoke: async (args, db, principal, ctx = {}) => executePlanEndpoint({
      args,
      db,
      principal,
      ctx,
      workflowService: service,
      workingBrainSessionService,
      canUseScope,
    }),
  };

  return [
    primaryWorkflowTool,
    debugWorkflowTool,
    listNodesTool,
    handleSuggestTool,
    runHistoryTool,
    workingBrainLoadTool,
    planTool,
  ];
}
