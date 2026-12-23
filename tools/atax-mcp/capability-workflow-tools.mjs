/**
 * MCP Tool definitions for the Unified Workflow Execution Surface.
 *
 * Exposes:
 *  - Stock & Custom Capability metadata/schema discovery (no direct execution)
 *  - Full temporary + saved Workflow lifecycle:
 *    compose, validate, execute, inspect, edit, rerun, checkpoint_get,
 *    history_list, save, cleanup_expired
 */

const tool = (name, description, scope, inputSchema, invoke) => ({
  name,
  description,
  scope,
  inputSchema,
  invoke,
});

const schema = (properties = {}, required = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

const text = (description, maxLength = 256) => ({
  type: 'string',
  maxLength,
  description,
});

export function createCapabilityWorkflowTools(service) {
  return [
    tool(
      'atax_capabilities_discover',
      'Discover first-class Stock Capabilities (including private/public GitHub repo inspection, file reading/listing, Vault provider accounts, Cloudflare, Supabase, Vercel, Gmail) and Custom Capabilities using natural-language or keyword queries. Returns machine-readable executionContract, workflowRef, accountRouting, connectorPreference (prefer ATAX capabilities over generic external connectors), and recommendedWorkflow. Read-only discovery; execute endpoints via atax_workflow_compose and atax_workflow_execute.',
      'atax:read',
      schema({
        category: { type: 'string', enum: ['all', 'stock', 'custom'], description: 'Filter by capability category (stock | custom | all).' },
        query: text('Optional natural-language or keyword query (e.g. "inspect a private GitHub repo", "read a GitHub file", "list repository files", "inspect source code", "provider accounts").', 160),
        capability_id: text('Optional exact capability ID or slug (e.g. "atax-platform") to retrieve full endpoint input/output schemas', 120),
      }),
      async (a, db, p, ctx = {}) => service.discoverCapabilities({
        db,
        principal: p,
        env: ctx.env || null,
        fetcher: ctx.fetcher || globalThis.fetch,
        category: a.category || 'all',
        query: a.query || '',
        capabilityId: a.capability_id || null,
      })
    ),

    tool(
      'atax_workflow_compose',
      'Compose and validate a temporary (24-hour TTL) or saved Workflow from Stock and/or Custom Capability endpoints. Returns a compact w_ workflow ID.',
      'atax:write',
      schema(
        {
          definition: { type: 'object', description: 'Canonical workflow definition containing nodes, edges, optional outputNodeId, and policy.' },
          workflow: { type: 'object', description: 'Alias for definition (backward-compatible).' },
          kind: { type: 'string', enum: ['temporary', 'saved'], description: 'Workflow lifecycle kind (default: temporary).' },
          name: text('Optional workflow name', 200),
          description: text('Optional workflow description', 1000),
          tags: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 64 }, description: 'Semantic tags for discovering and reusing this workflow (e.g. ["ci", "macos", "release"])' },
        },
        []
      ),
      async (a, db, p) => {
        const def = a.definition || a.workflow;
        if (!def || typeof def !== 'object') {
          throw new Error('definition (or workflow) object is required.');
        }
        return service.composeWorkflow({
          db,
          principal: p,
          definition: def,
          kind: a.kind || 'temporary',
          name: a.name || null,
          description: a.description ?? null,
          tags: Array.isArray(a.tags) ? a.tags : null,
        });
      }
    ),

    tool(
      'atax_workflow_validate',
      'Validate a Workflow definition or existing workflow ID (endpoint schemas, cycles, subworkflow cycles, fan-out bounds, and secret isolation).',
      'atax:read',
      schema({
        workflow_id: text('Existing workflow ID (w_...) to validate', 64),
        definition: { type: 'object', description: 'Inline workflow definition to validate' },
      }),
      async (a, db, p) => service.validateWorkflow({
        db,
        principal: p,
        workflowId: a.workflow_id || null,
        definition: a.definition || null,
      })
    ),

    tool(
      'atax_workflow_execute',
      'Execute a Workflow server-side, wiring node outputs directly to downstream inputs without client payload relay, and return a bounded execution receipt.',
      'atax:write',
      schema({
        workflow_id: text('Existing workflow ID (w_...) to execute', 64),
        definition: { type: 'object', description: 'Optional inline workflow definition to compose as a temporary workflow and execute immediately' },
        inputs: { type: 'object', description: 'Top-level workflow inputs accessible via $inputs.<key>' },
        confirmed: { type: 'boolean', description: 'Explicit confirmation for endpoints requiring side-effect confirmation' },
        timeout_ms: { type: 'integer', minimum: 500, maximum: 300000, description: 'Optional whole-run timeout in milliseconds' },
        idempotency_key: text('Optional idempotency key to prevent duplicate execution on retries', 160),
        correlation_id: text('Optional correlation identifier for distributed event tracking', 160),
        await_completion: { type: 'boolean', description: 'When false, durably admits the workflow and returns runId immediately without waiting for completion.' },
        execution_mode: { type: 'string', enum: ['sync', 'event_driven'], description: 'Execution mode (default: sync; event_driven admits durably and returns runId immediately).' },
      }),
      async (a, db, p, ctx = {}) => service.executeWorkflow({
        db,
        principal: p,
        env: ctx.env || {},
        fetcher: ctx.fetcher || globalThis.fetch,
        workflowId: a.workflow_id || null,
        definition: a.definition || null,
        inputs: a.inputs || {},
        confirmed: Boolean(a.confirmed),
        timeoutMs: a.timeout_ms,
        idempotencyKey: a.idempotency_key || null,
        correlationId: a.correlation_id || null,
        awaitCompletion: a.await_completion !== undefined ? Boolean(a.await_completion) : true,
        executionMode: a.execution_mode || null,
        context: ctx,
      })
    ),

    tool(
      'atax_workflow_inspect',
      'Inspect a principal-owned Workflow definition, revision, status, expiry, and compact run history (no raw intermediate payloads).',
      'atax:read',
      schema(
        {
          workflow_id: text('Workflow ID (w_...)', 64),
        },
        ['workflow_id']
      ),
      async (a, db, p) => service.inspectWorkflow({
        db,
        principal: p,
        workflowId: a.workflow_id,
      })
    ),

    tool(
      'atax_workflow_edit',
      'Edit an existing Workflow (nodes, edges, checkpoint declarations, metadata). Increments workflow revision while preserving workflow ID and prior run snapshots.',
      'atax:write',
      schema(
        {
          workflow_id: text('Workflow ID (w_...)', 64),
          name: text('Updated workflow name', 200),
          description: text('Updated workflow description', 1000),
          tags: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 64 }, description: 'Updated semantic tags' },
          nodes: { type: 'array', maxItems: 64, items: { type: 'object' } },
          edges: { type: 'array', maxItems: 192, items: { type: 'object' } },
          output_node_id: text('Updated terminal output node ID', 120),
          definition: { type: 'object', description: 'Optional full/partial definition merge' },
        },
        ['workflow_id']
      ),
      async (a, db, p) => service.editWorkflow({
        db,
        principal: p,
        workflowId: a.workflow_id,
        patch: {
          ...(a.name !== undefined ? { name: a.name } : {}),
          ...(a.description !== undefined ? { description: a.description } : {}),
          ...(a.tags !== undefined ? { tags: a.tags } : {}),
          ...(a.nodes !== undefined ? { nodes: a.nodes } : {}),
          ...(a.edges !== undefined ? { edges: a.edges } : {}),
          ...(a.output_node_id !== undefined ? { outputNodeId: a.output_node_id } : {}),
          ...(a.definition !== undefined ? { definition: a.definition } : {}),
        },
      })
    ),

    tool(
      'atax_workflow_rerun',
      'Rerun an existing Workflow at its current revision, creating a new append-only r_ run ID without overwriting prior runs.',
      'atax:write',
      schema(
        {
          workflow_id: text('Workflow ID (w_...)', 64),
          inputs: { type: 'object', description: 'Runtime inputs for the rerun' },
          confirmed: { type: 'boolean' },
          timeout_ms: { type: 'integer', minimum: 500, maximum: 300000 },
          idempotency_key: text('Optional idempotency key to prevent duplicate rerun on retries', 160),
        },
        ['workflow_id']
      ),
      async (a, db, p, ctx = {}) => service.rerunWorkflow({
        db,
        principal: p,
        env: ctx.env || {},
        fetcher: ctx.fetcher || globalThis.fetch,
        workflowId: a.workflow_id,
        inputs: a.inputs || {},
        confirmed: Boolean(a.confirmed),
        timeoutMs: a.timeout_ms,
        idempotencyKey: a.idempotency_key || null,
        context: ctx,
      })
    ),

    tool(
      'atax_workflow_checkpoint_get',
      'Retrieve one specific opt-in node checkpoint payload by workflow_id, run_id, node_id, and phase (input | output). Enforces principal authorization, 24h expiry, redaction, and size bounds.',
      'atax:read',
      schema(
        {
          workflow_id: text('Workflow ID (w_...)', 64),
          run_id: text('Run ID (r_...)', 64),
          node_id: text('Node ID within the workflow', 120),
          phase: { type: 'string', enum: ['input', 'output'] },
        },
        ['workflow_id', 'run_id', 'node_id', 'phase']
      ),
      async (a, db, p) => service.getCheckpoint({
        db,
        principal: p,
        workflowId: a.workflow_id,
        runId: a.run_id,
        nodeId: a.node_id,
        phase: a.phase,
      })
    ),

    tool(
      'atax_workflow_history_list',
      'List and search active temporary workflows and saved workflows owned by the authenticated principal, with optional tag and keyword filtering for reuse.',
      'atax:read',
      schema({
        kind: { type: 'string', enum: ['temporary', 'saved'], description: 'Optional filter by workflow kind' },
        tags: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 64 }, description: 'Optional tags to match workflows for a specific type of work' },
        query: text('Optional keyword query across workflow name, description, slug, and tags', 160),
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      }),
      async (a, db, p) => service.listWorkflowHistory({
        db,
        principal: p,
        kind: a.kind || null,
        tags: Array.isArray(a.tags) ? a.tags : null,
        query: a.query || '',
        limit: a.limit || 50,
      })
    ),

    tool(
      'atax_workflow_save',
      'Promote/save a validated temporary Workflow into durable Saved Workflow storage using the same canonical schema.',
      'atax:write',
      schema(
        {
          workflow_id: text('Temporary workflow ID (w_...) to promote/save', 64),
          name: text('Optional saved workflow name', 200),
          description: text('Optional saved workflow description', 1000),
          slug: text('Optional reusable workflow slug', 120),
          tags: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 64 }, description: 'Semantic tags for discovering and reusing this saved workflow' },
        },
        ['workflow_id']
      ),
      async (a, db, p) => service.saveWorkflow({
        db,
        principal: p,
        workflowId: a.workflow_id,
        name: a.name || null,
        description: a.description ?? null,
        slug: a.slug || null,
        tags: Array.isArray(a.tags) ? a.tags : null,
      })
    ),

    tool(
      'atax_workflow_instantiate_for_goal',
      'Instantiate a Goal-scoped Workflow Node from a reusable saved Workflow preset. Preserves sourceWorkflowId and sourceWorkflowRevision provenance; subsequent edits to the Goal-scoped instance do not mutate the reusable preset unless explicitly saved back.',
      'atax:write',
      schema(
        {
          goal_id: text('Goal ID owning the Workflow Node', 120),
          source_workflow_id: text('Reusable source Workflow ID (w_...) to instantiate', 64),
          goal_node_id: text('Optional Goal Workflow Node ID', 120),
          label: text('Optional display label for the Goal Workflow Node', 200),
        },
        ['goal_id', 'source_workflow_id']
      ),
      async (a, db, p) => service.instantiateGoalWorkflowNode({
        db,
        principal: p,
        goalId: a.goal_id,
        sourceWorkflowId: a.source_workflow_id,
        goalNodeId: a.goal_node_id || null,
        label: a.label || null,
      })
    ),

    tool(
      'atax_workflow_save_back_to_preset',
      'Explicitly save edits from a Goal-scoped Workflow Node instance back to its originating reusable preset Workflow, incrementing the preset revision and updating instance syncedRevision provenance.',
      'atax:write',
      schema(
        {
          instance_workflow_id: text('Goal-scoped Workflow instance ID (w_...) to save back', 64),
        },
        ['instance_workflow_id']
      ),
      async (a, db, p) => service.saveGoalWorkflowInstanceBack({
        db,
        principal: p,
        instanceWorkflowId: a.instance_workflow_id,
      })
    ),

    tool(
      'atax_workflow_cancel',
      'Cancel an in-flight Workflow run and propagate cancellation to active nested runs and remote dispatches.',
      'atax:write',
      schema(
        {
          run_id: text('Workflow run ID (r_...) to cancel', 64),
          reason: text('Optional cancellation reason', 200),
        },
        ['run_id']
      ),
      async (a, db, p, ctx = {}) => service.cancelWorkflowRun({
        db,
        principal: p,
        runId: a.run_id,
        reason: a.reason || 'cancelled_by_user',
        context: ctx,
      })
    ),

    tool(
      'atax_workflow_resume',
      'Resume an interrupted Workflow run by reconciling durable dispatch records and hydrating already-completed node outputs without re-executing completed nodes.',
      'atax:write',
      schema(
        {
          workflow_id: text('Workflow ID (w_...) to resume', 64),
          run_id: text('Interrupted run ID (r_...) to resume', 64),
          inputs: { type: 'object', description: 'Optional top-level workflow inputs' },
          confirmed: { type: 'boolean' },
          timeout_ms: { type: 'integer', minimum: 500, maximum: 300000 },
        },
        ['workflow_id', 'run_id']
      ),
      async (a, db, p, ctx = {}) => service.resumeWorkflowRun({
        db,
        principal: p,
        env: ctx.env || {},
        fetcher: ctx.fetcher || globalThis.fetch,
        workflowId: a.workflow_id,
        runId: a.run_id,
        inputs: a.inputs || {},
        confirmed: Boolean(a.confirmed),
        timeoutMs: a.timeout_ms,
        context: ctx,
      })
    ),

    tool(
      'atax_workflow_reconcile_stale',
      'Deterministically reconcile stale running Workflow executions whose execution leases have expired into terminal timed_out state while preserving all historical records and evidence.',
      'atax:write',
      schema({
        stale_before_iso: text('Optional ISO-8601 cutoff timestamp for legacy runs without lease_expires_at (default: 5 minutes ago)', 64),
        limit: { type: 'integer', minimum: 1, maximum: 5000, description: 'Maximum stale runs to reconcile in one call (default 500)' },
      }),
      async (a, db, p) => service.reconcileStaleRuns({
        db,
        principal: p,
        staleBeforeIso: a.stale_before_iso || null,
        limit: a.limit || 500,
      })
    ),

    tool(
      'atax_workflow_cleanup_expired',
      'Deterministically purge expired temporary workflows (past 24-hour retention) for the authenticated principal.',
      'atax:write',
      schema({}),
      async (_a, db, p) => service.cleanupExpiredWorkflows({ db, principal: p })
    ),
  ];
}

/**
 * Exact set of narrow control-plane, capability discovery, workflow lifecycle,
 * and durable WorkSocket tool names permitted on the strict workflow-only MCP surface.
 */
export const WORKFLOW_SURFACE_ALLOWED_TOOLS = Object.freeze([
  // Working Brain & bounded context control plane
  'atax_intro_documentation',
  'atax_session_brain_options',
  'atax_session_brain_select',
  'atax_context_get',
  // Stock & Custom Capability discovery (metadata & schema only — zero execution)
  'atax_capabilities_discover',
  // Unified Workflow lifecycle
  'atax_workflow_compose',
  'atax_workflow_validate',
  'atax_workflow_execute',
  'atax_workflow_inspect',
  'atax_workflow_edit',
  'atax_workflow_rerun',
  'atax_workflow_checkpoint_get',
  'atax_workflow_history_list',
  'atax_workflow_save',
  'atax_workflow_instantiate_for_goal',
  'atax_workflow_save_back_to_preset',
  'atax_workflow_cancel',
  'atax_workflow_resume',
  'atax_workflow_reconcile_stale',
  'atax_workflow_cleanup_expired',
  // Durable Vision -> Goal -> Task -> WorkSocket control plane
  'atax_query_graph',
  'atax_upsert_node',
  'atax_claim_socket',
  'atax_commit_socket',
  'atax_work_socket_discover',
  'atax_work_socket_delegation_handoff',
  'atax_work_socket_agent_journal_append',
  'atax_work_socket_agent_journal_list',
  'atax_work_socket_agent_budget_checkpoint',
  'atax_work_socket_agent_budget_get',
]);

export const createWorkflowTools = createCapabilityWorkflowTools;
