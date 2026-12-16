export const ATAX_MODULES = Object.freeze([
  {
    id: 'brains',
    label: 'Brains',
    description: 'Multi-Brain vision graphs, system, goal, task, 64D spatial semantic fabric distortion, proximity ghost wires, capability/workflow auto-suggestions, and graph state operations.',
    toolName: 'atax_module_brains',
    toolPrefixes: ['atax_brain_', 'atax_domain_space_', 'atax_context_', 'atax_session_brain_', 'atax_working_brain_'],
    toolNames: ['atax_query_graph', 'atax_upsert_node', 'atax_request', 'atax_request_commit'],
    stateTools: ['atax_query_graph'],
    frontendStatePath: '/api/substrate/brains-goals',
  },
  {
    id: 'worksockets',
    label: 'Compute Environments & Work Sockets',
    description: 'Compute environment availability and WorkSocket discovery, claims, execution handoff, and completion evidence.',
    toolName: 'atax_module_worksockets',
    toolPrefixes: ['atax_work_socket_', 'atax_decomposition_'],
    toolNames: ['atax_query_graph', 'atax_claim_socket', 'atax_commit_socket', 'atax_request', 'atax_request_commit'],
    stateTools: ['atax_query_graph'],
    frontendStatePath: '/api/substrate/worksockets',
  },
  {
    id: 'deployments',
    label: 'Active ATAX Deployments',
    description: 'Canonical ATAX application deployment registry, active deployment status, and compute environment operations.',
    toolName: 'atax_module_workers',
    toolPrefixes: ['atax_agent_', 'atax_agents_', 'atax_compute_', 'atax_local_worker_', 'atax_remote_workers_'],
    toolNames: ['atax_worker_telemetry_summary'],
    stateTools: ['atax_compute_status', 'atax_compute_account_usage'],
    frontendStatePath: '/api/atax-deployments',
  },
  {
    id: 'intelligence',
    label: 'Intelligence Score Router',
    description: 'Intelligence models, provider capacity, scoring, and inference routing.',
    toolName: 'atax_module_intelligence',
    toolPrefixes: ['atax_intelligence_', 'atax_inference_'],
    toolNames: ['atax_routing_evaluate'],
    stateTools: ['atax_intelligence_models', 'atax_inference_providers'],
    frontendStatePath: '/api/substrate/intelligence-models',
  },
  {
    id: 'skills',
    label: 'Capabilities',
    description: 'Capability and skill catalogue, definitions, registrations, and invocation.',
    toolName: 'atax_module_skills',
    toolPrefixes: ['atax_capability_', 'atax_capabilities_', 'atax_skill'],
    toolNames: ['atax_skills_search'],
    stateTools: ['atax_skills_search', 'atax_capabilities_search'],
    frontendStatePath: '/api/substrate/capabilities',
  },
  {
    id: 'workflows',
    label: 'Workflows',
    description: 'Capability workflow definitions, graphs, and operations.',
    toolName: 'atax_module_workflows',
    toolPrefixes: ['atax_workflow_'],
    toolNames: [],
    stateTools: ['atax_workflow_list'],
    frontendStatePath: '/api/substrate/workflows',
  },
  {
    id: 'settings',
    label: 'Settings & Accounts',
    description: 'Provider accounts, integrations, repository operations, themes, and settings.',
    toolName: 'atax_module_settings',
    toolPrefixes: [],
    toolNames: [],
    stateTools: ['atax_accounts_list', 'atax_providers_list', 'atax_theme_packs_list'],
    frontendStatePath: '/api/settings/status',
    fallback: true,
  },
]);

export const ATAX_EXCLUDED_MCP_TOOLS = Object.freeze([
  'atax_agents_spawn',
  'atax_admin_sweep',
  // Prevent reintroducing whole-substrate or whole-Brain MCP payloads.
  'atax_brain_state_get',
  'atax_brain_definition_get',
  // Retired legacy task-step and parallel task workflow tools (Capability Workflow-only).
  'atax_brain_task_step_create',
  'atax_brain_task_step_update',
  'atax_brain_task_step_delete',
  'atax_brain_task_workflow_execute',
  'atax_visual_task_step_create',
  'atax_visual_task_step_update',
  'atax_visual_task_step_delete',
  'atax_visual_task_workflow_execute',
]);

export function getAtaxModule(id) {
  return ATAX_MODULES.find((module) => module.id === id) || null;
}
