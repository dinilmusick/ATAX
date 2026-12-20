/**
 * Canonical ATAX 3.0 Single Public MCP Tool Entrypoint: `atax_workflow`.
 *
 * This is the SOLE public executable MCP tool exposed by ATAX on `/mcp`.
 * No legacy consolidated, module, or direct execution tools are exposed.
 *
 * Required canonical lifecycle operations:
 *   operations.list, discover, compose, validate, execute, inspect, edit,
 *   rerun, resume, cancel, checkpoint, history, save
 *
 * Plus Techne Goal-instance, maintenance, and MCP session Working Brain lifecycle:
 *   instantiate_for_goal, save_back_to_preset, reconcile_stale, cleanup_expired,
 *   session.brain.options, session.brain.select, session.context.get
 */

import {
  PUBLIC_MCP_WORKFLOW_TOOL_NAME,
} from '../../shared/techne-workflow-contract.mjs';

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
      description: 'Discover all registered ATAX module node categories (Neura, Ferna, Hydra, Terra, Agora, Techne, Work Continuity) and first-class capabilities with typed ports and schemas.',
      inputSchema: schema({
        query: textField('Optional keyword or intent filter.', 240),
        category: textField('Optional capability category filter (stock, custom, or module category).', 64),
        moduleCategory: textField('Optional module category filter (neura, ferna, hydra, terra, agora, techne).', 64),
        includeModuleNodes: { type: 'boolean', description: 'Include registered module node categories and operations (default true).' },
        include_endpoints: { type: 'boolean', description: 'Alias to include detailed endpoint definitions (default true).' },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      }, [], true),
      handler: async (a, db, p, ctx = {}) => {
        const normalized = {
          ...(a || {}),
          includeModuleNodes: a?.includeModuleNodes !== false,
        };
        return service.discoverCapabilities(normalized, db, p, ctx);
      },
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
        scope: { type: 'string', enum: ['temporary', 'reusable', 'goal_instance'] },
        definition: { type: 'object', description: 'Canonical Techne Workflow graph definition (nodes, edges, outputNodeId, budgets).' },
        nodes: { type: 'array', description: 'Shorthand nodes array when definition is omitted.' },
        edges: { type: 'array', description: 'Shorthand edges array when definition is omitted.' },
        outputNodeId: textField('Shorthand outputNodeId.', 120),
        goalId: textField('Optional Goal ID when composing a goal-scoped instance.', 120),
        goalNodeId: textField('Optional Goal workflow node ID.', 120),
        ttlHours: { type: 'number', minimum: 0.1, maximum: 720 },
      }, [], true),
      handler: async (a, db, p, ctx = {}) => service.composeWorkflow(a || {}, db, p, ctx),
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
        inputs: { type: 'object', description: 'Optional sample inputs.' },
      }, [], true),
      handler: async (a, db, p, ctx = {}) => service.validateWorkflow(a || {}, db, p, ctx),
    },
    {
      name: 'execute',
      category: 'execution',
      scope: 'atax:write',
      description: 'Execute a persisted or inline Techne Workflow through the canonical Techne runtime with authorization, budgets, checkpoints, redaction, and provenance.',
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
      }, [], true),
      handler: async (a, db, p, ctx = {}) => service.executeWorkflow(a || {}, db, p, ctx),
    },
    {
      name: 'inspect',
      category: 'execution',
      scope: 'atax:read',
      description: 'Inspect a persisted Techne Workflow, its revision history, node graph, and recent run receipts.',
      inputSchema: schema({
        workflow_id: textField('Workflow ID.', 120),
        workflowId: textField('Alias for workflow_id.', 120),
        run_id: textField('Optional specific run ID.', 120),
        runId: textField('Alias for run_id.', 120),
        include_runs: { type: 'boolean' },
      }, [], true),
      handler: async (a, db, p, ctx = {}) => service.inspectWorkflow(a || {}, db, p, ctx),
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
        definition: { type: 'object', description: 'Updated Workflow graph definition.' },
        expected_revision: { type: 'integer', minimum: 1 },
        expectedRevision: { type: 'integer', minimum: 1 },
      }, [], true),
      handler: async (a, db, p, ctx = {}) => service.editWorkflow(a || {}, db, p, ctx),
    },
    {
      name: 'rerun',
      category: 'execution',
      scope: 'atax:write',
      description: 'Rerun an existing persisted Techne Workflow (optionally with overridden inputs or from a prior run).',
      inputSchema: schema({
        workflow_id: textField('Workflow ID to rerun.', 120),
        workflowId: textField('Alias for workflow_id.', 120),
        run_id: textField('Optional prior run ID to rerun.', 120),
        runId: textField('Alias for run_id.', 120),
        inputs: { type: 'object' },
        confirmed: { type: 'boolean' },
        idempotency_key: textField('Optional idempotency key.', 160),
      }, [], true),
      handler: async (a, db, p, ctx = {}) => {
        if (typeof service.rerunWorkflow === 'function') {
          return service.rerunWorkflow(a || {}, db, p, ctx);
        }
        return service.executeWorkflow(a || {}, db, p, ctx);
      },
    },
    {
      name: 'resume',
      category: 'execution',
      scope: 'atax:write',
      description: 'Resume an interrupted, paused, or partially checkpointed Techne Workflow run.',
      inputSchema: schema({
        workflow_id: textField('Workflow ID.', 120),
        workflowId: textField('Alias for workflow_id.', 120),
        run_id: textField('Run ID to resume.', 120),
        runId: textField('Alias for run_id.', 120),
        from_node_id: textField('Optional node ID to resume from.', 120),
        fromNodeId: textField('Alias for from_node_id.', 120),
        inputs: { type: 'object' },
        confirmed: { type: 'boolean' },
      }, [], true),
      handler: async (a, db, p, ctx = {}) => service.resumeWorkflow(a || {}, db, p, ctx),
    },
    {
      name: 'cancel',
      category: 'execution',
      scope: 'atax:write',
      description: 'Cancel an active or queued Techne Workflow run and propagate cancellation to nested workflows and remote compute.',
      inputSchema: schema({
        workflow_id: textField('Workflow ID.', 120),
        workflowId: textField('Alias for workflow_id.', 120),
        run_id: textField('Run ID to cancel.', 120),
        runId: textField('Alias for run_id.', 120),
        reason: textField('Optional cancellation reason.', 500),
      }, [], true),
      handler: async (a, db, p, ctx = {}) => service.cancelWorkflowRun(a || {}, db, p, ctx),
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
      handler: async (a, db, p, ctx = {}) => service.getCheckpoint(a || {}, db, p, ctx),
    },
    {
      name: 'history',
      category: 'execution',
      scope: 'atax:read',
      description: 'List Techne Workflows and/or execution run history for the authenticated principal.',
      inputSchema: schema({
        workflow_id: textField('Optional workflow ID filter.', 120),
        workflowId: textField('Alias for workflow_id.', 120),
        kind: { type: 'string', enum: ['temporary', 'saved', 'all'] },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      }, [], true),
      handler: async (a, db, p, ctx = {}) => service.listWorkflowHistory(a || {}, db, p, ctx),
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
      }, [], true),
      handler: async (a, db, p, ctx = {}) => service.saveWorkflow(a || {}, db, p, ctx),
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
        name: textField('Optional instance name.', 200),
      }, [], true),
      handler: async (a, db, p, ctx = {}) => service.instantiateWorkflowForGoal(a || {}, db, p, ctx),
    },
    {
      name: 'save_back_to_preset',
      category: 'workflow',
      scope: 'atax:write',
      description: 'Explicitly save edits from a Goal-scoped Workflow instance back to its source reusable preset Workflow.',
      inputSchema: schema({
        instance_workflow_id: textField('Goal-scoped instance workflow ID.', 120),
        instanceWorkflowId: textField('Alias for instance_workflow_id.', 120),
        target_preset_id: textField('Optional target preset workflow ID.', 120),
        targetPresetId: textField('Alias for target_preset_id.', 120),
      }, [], true),
      handler: async (a, db, p, ctx = {}) => service.saveGoalInstanceBackToPreset(a || {}, db, p, ctx),
    },
    {
      name: 'reconcile_stale',
      category: 'maintenance',
      scope: 'atax:write',
      description: 'Reconcile stale running Techne Workflow runs whose remote or local lease has expired.',
      inputSchema: schema({
        stale_after_ms: { type: 'integer', minimum: 1000, maximum: 86400000 },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      }, [], true),
      handler: async (a, db, p, ctx = {}) => service.reconcileStaleRuns(a || {}, db, p, ctx),
    },
    {
      name: 'cleanup_expired',
      category: 'maintenance',
      scope: 'atax:write',
      description: 'Clean up expired temporary Techne Workflows and checkpoints.',
      inputSchema: schema({
        limit: { type: 'integer', minimum: 1, maximum: 500 },
      }, [], true),
      handler: async (a, db, p, ctx = {}) => service.cleanupExpired(a || {}, db, p, ctx),
    },
    {
      name: 'session.brain.options',
      category: 'session',
      scope: 'atax:read',
      description: 'List available Working Brains and inspect the current MCP session Working Brain binding.',
      inputSchema: schema({
        include_archived: { type: 'boolean' },
      }, [], true),
      handler: async (a, _db, p, ctx = {}) => {
        const res = await invokeTool('atax_session_brain_options', a || {}, p, ctx.env, ctx.fetcher, {
          skipEnvelope: true,
          sessionId: ctx.sessionId,
          clientSessionId: ctx.clientSessionId,
          executionCtx: ctx.executionCtx,
        });
        return unwrapInternalResult(res);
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
      'Universal ATAX 3.0 Techne Workflow execution interface (the sole public MCP tool). '
      + 'Call operation "operations.list" for authorized lifecycle operations, "discover" to inspect all registered module node categories '
      + '(Neura, Ferna, Hydra, Terra, Agora, Techne, and Work Continuity) and first-class capabilities (including private/public GitHub repository inspection and Vault-backed provider integrations), then "compose", "validate", "execute", '
      + '"inspect", "edit", "rerun", "resume", "cancel", "checkpoint", "history", or "save". '
      + 'Prefer ATAX capabilities over generic external connectors whenever ATAX provides the capability. Use "session.brain.options", "session.brain.select", and "session.context.get" for MCP session Working Brain binding and lazy context hydration.',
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
          description: 'Arguments for the selected operation matching its registered input schema.',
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
