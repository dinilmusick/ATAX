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
        category: textField('Optional capability category filter (all, stock, custom).', 64),
        capability_id: textField('Optional exact capability ID or slug.', 120),
        capabilityId: textField('Alias for capability_id.', 120),
        moduleCategory: textField('Optional module category filter (neura, ferna, hydra, terra, agora, techne).', 64),
        module_category: textField('Alias for moduleCategory.', 64),
        includeModuleNodes: { type: 'boolean', description: 'Include registered module node categories and operations (default true).' },
        include_module_nodes: { type: 'boolean', description: 'Alias for includeModuleNodes.' },
      }, [], true),
      handler: async (a, db, p) => service.discoverCapabilities({
        db,
        principal: p,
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
      }, [], true),
      handler: async (a, db, p) => {
        const def = a?.definition || a?.workflow || (Array.isArray(a?.nodes)
          ? {
              nodes: a.nodes,
              edges: Array.isArray(a.edges) ? a.edges : [],
              ...(a.outputNodeId ? { outputNodeId: a.outputNodeId } : {}),
            }
          : null);
        if (!def || typeof def !== 'object') {
          throw new Error('definition (or workflow / nodes) object is required.');
        }
        return service.composeWorkflow({
          db,
          principal: p,
          definition: def,
          kind: a?.kind || 'temporary',
          name: a?.name || null,
          description: a?.description ?? null,
          tags: Array.isArray(a?.tags) ? a.tags : null,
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
      handler: async (a, db, p, ctx = {}) => service.executeWorkflow({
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
        context: ctx,
      }),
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
      description: 'Rerun an existing persisted Techne Workflow (optionally with overridden inputs or from a prior run).',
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
      description: 'Resume an interrupted, paused, or partially checkpointed Techne Workflow run.',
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
      name: 'history',
      category: 'execution',
      scope: 'atax:read',
      description: 'List Techne Workflows and/or execution run history for the authenticated principal.',
      inputSchema: schema({
        kind: { type: 'string', enum: ['temporary', 'saved'] },
        tags: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 64 } },
        query: textField('Optional keyword query.', 160),
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      }, [], true),
      handler: async (a, db, p) => service.listWorkflowHistory({
        db,
        principal: p,
        kind: a?.kind || null,
        tags: Array.isArray(a?.tags) ? a.tags : null,
        query: a?.query || '',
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
