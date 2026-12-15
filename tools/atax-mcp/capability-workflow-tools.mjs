/**
 * MCP Tool definitions for the Unified Capability Workflow Execution Surface.
 *
 * Exposes:
 *  - Stock & Custom Capability metadata/schema discovery (no direct execution)
 *  - Full temporary + saved Capability Workflow lifecycle:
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
      'Discover Stock Capabilities and Custom Capabilities with compact metadata and endpoint schemas. Read-only discovery; execute endpoints via Capability Workflows.',
      'atax:read',
      schema({
        category: { type: 'string', enum: ['all', 'stock', 'custom'], description: 'Filter by capability category (stock | custom | all).' },
        query: text('Optional keyword filter across capability or endpoint names and descriptions', 160),
        capability_id: text('Optional exact capability ID or slug to retrieve full endpoint input/output schemas', 120),
      }),
      async (a, db, p) => service.discoverCapabilities({
        db,
        principal: p,
        category: a.category || 'all',
        query: a.query || '',
        capabilityId: a.capability_id || null,
      })
    ),

    tool(
      'atax_workflow_compose',
      'Compose and validate a temporary (24-hour TTL) or saved Capability Workflow from Stock and/or Custom Capability endpoints. Returns a compact w_ workflow ID.',
      'atax:write',
      schema(
        {
          definition: { type: 'object', description: 'Canonical workflow definition containing nodes, edges, optional outputNodeId, and policy.' },
          workflow: { type: 'object', description: 'Alias for definition (backward-compatible).' },
          kind: { type: 'string', enum: ['temporary', 'saved', 'task'], description: 'Workflow lifecycle kind (default: temporary).' },
          name: text('Optional workflow name', 200),
          description: text('Optional workflow description', 1000),
          task_id: text('Optional durable Task ID when kind is task', 120),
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
          taskId: a.task_id || null,
        });
      }
    ),

    tool(
      'atax_workflow_validate',
      'Validate a Capability Workflow definition or existing workflow ID (endpoint schemas, cycles, subworkflow cycles, fan-out bounds, and secret isolation).',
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
      'Execute a Capability Workflow server-side, wiring node outputs directly to downstream inputs without client payload relay, and return a bounded execution receipt.',
      'atax:write',
      schema({
        workflow_id: text('Existing workflow ID (w_...) to execute', 64),
        definition: { type: 'object', description: 'Optional inline workflow definition to compose as a temporary workflow and execute immediately' },
        inputs: { type: 'object', description: 'Top-level workflow inputs accessible via $inputs.<key>' },
        confirmed: { type: 'boolean', description: 'Explicit confirmation for endpoints requiring side-effect confirmation' },
        timeout_ms: { type: 'integer', minimum: 500, maximum: 300000, description: 'Optional whole-run timeout in milliseconds' },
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
        context: ctx,
      })
    ),

    // __MORE_WORKFLOW_TOOLS__
  ];
}

export const WORKFLOW_SURFACE_ALLOWED_TOOLS = Object.freeze([]);
