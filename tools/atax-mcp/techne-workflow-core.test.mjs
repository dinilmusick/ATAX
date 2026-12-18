import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WORKFLOW_ENTITY_KIND,
  GOAL_WORKFLOW_NODE_TYPE,
  WORKFLOW_INVOKE_NODE_KIND,
  WORKFLOW_MODULE_CATEGORIES,
  createWorkflowReference,
  assertWorkflowReference,
  createGoalWorkflowNode,
  createWorkflowNodeAdapterRegistry,
  validateWorkflowDefinition,
  validateTransitiveWorkflowGraph,
} from '../../shared/capability-workflow-contract.mjs';
import {
  CAPABILITY_WORKFLOW_ENTITY_KIND,
} from '../../shared/capability-workflow-identity-contract.mjs';
import {
  createWorkflowService,
  createWorkflowPersistenceStore,
} from './capability-workflow-service.mjs';
import {
  createWorkflowTools,
  WORKFLOW_SURFACE_ALLOWED_TOOLS,
} from './capability-workflow-tools.mjs';

const PRINCIPAL = { id: 'principal-techne-core', scopes: ['atax:read', 'atax:write'] };

function makeService({ moduleAdapterRegistry = null, extraTools = [], invokeTool = null } = {}) {
  const store = createWorkflowPersistenceStore();
  const baseTools = [
    {
      name: 'atax_echo_op',
      description: 'Echo test capability',
      scope: 'atax:read',
      inputSchema: {
        type: 'object',
        properties: { text: { type: 'string' }, count: { type: 'integer' } },
      },
    },
    ...extraTools,
  ];
  const service = createWorkflowService({
    store,
    moduleAdapterRegistry,
    getTools: () => baseTools,
    invokeTool: invokeTool || (async (toolName, input) => ({
      structuredContent: { result: { toolName, echoed: input.text ?? null, count: input.count ?? 0 } },
    })),
    canUseScope: () => true,
  });
  return { service, store };
}
// __NEXT_CHUNK__
