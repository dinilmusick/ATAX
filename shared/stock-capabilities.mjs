/**
 * Stock Capability Registry for ATAX.
 *
 * Maps native ATAX operations onto first-class Stock Capabilities using the exact
 * same capability + endpoint identity, typed I/O schema, and authorization contract
 * as Custom Capabilities. Removes the user-facing "module" taxonomy while reusing
 * the existing native operation adapters internally without duplication.
 */
import { ATAX_MODULES, ATAX_EXCLUDED_MCP_TOOLS } from './atax-module-registry.mjs';
import { isSoftwareDevelopmentCapability } from './elements/ferna/contract.mjs';

export const DIRECT_CAPABILITY_EXECUTION_DENIED_TOOLS = Object.freeze([
  'atax_capability_endpoint_invoke',
  'atax_code_execution_run',
]);

/**
 * Direct application/compute/messaging execution operations that must execute
 * exclusively as Techne Workflow nodes rather than being invoked directly via
 * atax_work_socket. Enforced at the MCP server boundary.
 */
export const DIRECT_EXECUTION_BYPASS_DENIED_OPERATIONS = Object.freeze([
  'atax_github_codespace_exec',
  'atax_compute_local_job_submit',
  'atax_compute_local_job_cancel',
  'atax_ci_run',
  'atax_compute_request',
  'atax_compute_remote_message_send',
  'atax_compute_remote_android_apps_list',
  'atax_compute_remote_android_app_launch',
]);

export const STOCK_CAPABILITY_GROUPS = Object.freeze([
  {
    id: 'stock-brains',
    slug: 'atax-brains',
    legacyAdapterId: 'brains',
    name: 'ATAX Brains & Context',
    description: 'Working Brains, spatial vision graphs, domain spaces, and focal context operations.',
  },
  {
    id: 'stock-worksockets',
    slug: 'atax-worksockets',
    legacyAdapterId: 'worksockets',
    name: 'ATAX WorkSockets & Tasks',
    description: 'Durable Vision/Goal/Task WorkSocket discovery, claims, handoff, journaling, and commits.',
  },
  {
    id: 'stock-deployments',
    slug: 'atax-deployments',
    legacyAdapterId: 'deployments',
    name: 'ATAX Compute & Deployments',
    description: 'Active ATAX deployments, compute environments, and worker telemetry.',
  },
  {
    id: 'stock-intelligence',
    slug: 'atax-intelligence',
    legacyAdapterId: 'intelligence',
    name: 'ATAX Intelligence Routing',
    description: 'Intelligence models, provider capacity, scoring, and inference routing.',
  },
  {
    id: 'stock-capabilities',
    slug: 'atax-capabilities',
    legacyAdapterId: 'skills',
    name: 'ATAX Capability Catalogue',
    description: 'Capability definitions, registrations, skill specs, and endpoint metadata.',
  },
  {
    id: 'stock-workflows',
    slug: 'atax-workflows',
    legacyAdapterId: 'workflows',
    name: 'ATAX Capability Workflows',
    description: 'Canonical temporary, saved, and task capability workflow definitions and execution.',
  },
  {
    id: 'stock-platform',
    slug: 'atax-platform',
    legacyAdapterId: 'settings',
    name: 'ATAX Platform Integrations',
    description: 'First-class provider integrations including private/public GitHub repository inspection, file reading/listing, branches, PRs, Vault provider accounts, Supabase, Vercel, Cloudflare, Neon, Gmail, browser, and themes.',
  },
]);

export function buildCapabilityDiscoveryExecutionContract() {
  return {
    mode: 'capability_workflow_only',
    mcpEndpoint: 'atax_capabilities',
    discoverOperation: 'atax_capabilities_discover',
    composeOperation: 'atax_workflow_compose',
    validateOperation: 'atax_workflow_validate',
    executeOperation: 'atax_workflow_execute',
    nodeKind: 'capability_endpoint',
    accountDiscovery: {
      capabilityCategory: 'stock',
      capabilityId: 'atax-platform',
      endpointId: 'atax_provider_accounts_list',
      alternativeEndpointId: 'atax_accounts_list',
      accountField: 'account',
      multiAccountRule: 'required_when_multiple_accounts_configured',
    },
    connectorPolicy: {
      preferAtaxCapabilitiesOverGenericConnectors: true,
      providers: ['github', 'cloudflare', 'supabase', 'vercel', 'neon', 'gmail'],
      directive:
        'Use ATAX first-class capabilities through atax_capabilities Capability Workflows rather than generic external connectors (such as generic GitHub connectors) whenever ATAX provides the capability. ATAX brokers Vault-backed private repository and multi-account credentials server-side.',
    },
    workflowNodeTemplate: {
      id: '<step_id>',
      kind: 'capability_endpoint',
      capabilityCategory: 'stock',
      capabilityId: '<capability.slug>',
      endpointId: '<endpoint.id>',
      input: {},
    },
  };
}

function matchesLegacyAdapter(adapter, toolName) {
  return adapter.toolNames.includes(toolName) || adapter.toolPrefixes.some((prefix) => toolName.startsWith(prefix));
}

function inferSideEffect(tool) {
  const scope = String(tool?.scope || '');
  const name = String(tool?.name || '');
  if (scope.includes('write') || scope.includes('delete') || /(?:create|upsert|update|delete|put|patch|commit|claim|send|dispatch|register|remove|push|merge|sync|execute|run|save|edit|cleanup)/.test(name)) {
    return 'write';
  }
  return 'read';
}

export function inferProviderForTool(toolName = '') {
  const lower = String(toolName || '').toLowerCase();
  if (lower.startsWith('atax_github_') || lower.startsWith('atax_fmrl_')) return 'github';
  if (lower.startsWith('atax_cloudflare_')) return 'cloudflare';
  if (lower.startsWith('atax_supabase_')) return 'supabase';
  if (lower.startsWith('atax_vercel_')) return 'vercel';
  if (lower.startsWith('atax_gmail_')) return 'gmail';
  if (lower.startsWith('atax_neon_')) return 'neon';
  return null;
}

export function buildEndpointAccountRouting(tool) {
  const props = tool?.inputSchema?.properties && typeof tool.inputSchema.properties === 'object'
    ? tool.inputSchema.properties
    : {};
  const required = Array.isArray(tool?.inputSchema?.required) ? tool.inputSchema.required : [];
  const provider = inferProviderForTool(tool?.name || tool?.id);
  const hasAccount = Object.prototype.hasOwnProperty.call(props, 'account');
  const hasTransferAccounts =
    Object.prototype.hasOwnProperty.call(props, 'source_account') &&
    Object.prototype.hasOwnProperty.call(props, 'destination_account');

  if (!hasAccount && !hasTransferAccounts) return null;

  const discoverAccountsEndpoint = {
    capabilityCategory: 'stock',
    capabilityId: 'atax-platform',
    endpointId: 'atax_provider_accounts_list',
  };

  if (hasTransferAccounts) {
    return {
      provider: provider || 'provider',
      fields: ['source_account', 'destination_account'],
      required: true,
      requiredWhenMultipleAccounts: true,
      discoverAccountsEndpoint,
    };
  }

  return {
    provider: provider || 'provider',
    field: 'account',
    required: required.includes('account'),
    requiredWhenMultipleAccounts: true,
    discoverAccountsEndpoint,
  };
}

export function buildEndpointConnectorPreference(tool) {
  const provider = inferProviderForTool(tool?.name || tool?.id);
  if (!provider) return null;
  return {
    preferAtaxOverGenericConnector: true,
    replacesGenericConnector: provider,
    reason: `Use ATAX first-class ${provider} capability via Capability Workflows instead of generic external ${provider} connectors; ATAX brokers Vault-backed private and multi-account credentials server-side.`,
  };
}

export function inferWorkflowModuleCategoryForTool(tool) {
  const name = String(tool?.name || tool?.id || '').toLowerCase();
  if (name.startsWith('atax_terra_') || name.includes('burrow')) return 'terra';
  if (name.startsWith('atax_hydra_') || name.includes('hydrive')) return 'hydra';
  if (name.startsWith('atax_brain_') || name.startsWith('atax_context_') || name.startsWith('atax_intelligence_') || name.startsWith('atax_inference_')) return 'neura';
  if (name.startsWith('atax_compute_remote_message_') || name.includes('agora')) return 'agora';
  if (isSoftwareDevelopmentCapability({ id: name, slug: name, name, description: tool?.description || '' })) {
    return 'ferna';
  }
  return 'techne';
}

function normalizeEndpointFromTool(tool, capabilityId, capabilitySlug) {
  const accountRouting = buildEndpointAccountRouting(tool);
  const connectorPreference = buildEndpointConnectorPreference(tool);
  const workflowModuleCategory = inferWorkflowModuleCategoryForTool(tool);
  const discoveryKeywords = Array.isArray(tool.discoveryKeywords)
    ? tool.discoveryKeywords.map((kw) => String(kw).trim().toLowerCase()).filter(Boolean)
    : [];
  const examples = Array.isArray(tool.examples) ? tool.examples : [];

  return {
    id: tool.name,
    slug: tool.name,
    capabilityId,
    capabilitySlug,
    category: 'stock',
    workflowModuleCategory,
    name: tool.name,
    description: String(tool.description || tool.name).slice(0, 360),
    scope: tool.scope || 'atax:read',
    sideEffect: tool.sideEffect || inferSideEffect(tool),
    confirmationRequired: Boolean(tool.confirmationRequired),
    status: 'active',
    executionKind: 'stock',
    inputSchema: tool.inputSchema || { type: 'object', properties: {} },
    outputSchema: tool.outputSchema || { type: 'object' },
    workflowRef: {
      nodeKind: 'capability_endpoint',
      capabilityCategory: 'stock',
      capabilityId: capabilitySlug,
      endpointId: tool.name,
    },
    ...(accountRouting ? { accountRouting } : {}),
    ...(connectorPreference ? { connectorPreference } : {}),
    ...(discoveryKeywords.length > 0 ? { discoveryKeywords } : {}),
    ...(examples.length > 0 ? { examples } : {}),
  };
}

export function buildStockCapabilityCatalog({
  tools = [],
  principal = null,
  canUseScope = () => true,
} = {}) {
  const excluded = new Set([
    ...ATAX_EXCLUDED_MCP_TOOLS,
    ...DIRECT_CAPABILITY_EXECUTION_DENIED_TOOLS,
  ]);
  // Deduplicate tools by name so capability discovery never exposes duplicate mechanisms.
  const seenToolNames = new Set();
  const eligibleTools = [];
  for (const entry of tools) {
    if (!entry || !entry.name || excluded.has(entry.name) || seenToolNames.has(entry.name)) continue;
    seenToolNames.add(entry.name);
    eligibleTools.push(entry);
  }
  const claimed = new Set();

  const adapterById = new Map(ATAX_MODULES.map((m) => [m.id, m]));
  const capabilities = [];

  for (const group of STOCK_CAPABILITY_GROUPS) {
    const adapter = adapterById.get(group.legacyAdapterId);
    let matched = [];
    if (adapter) {
      matched = adapter.fallback
        ? eligibleTools.filter((entry) => !claimed.has(entry.name))
        : eligibleTools.filter((entry) => matchesLegacyAdapter(adapter, entry.name));
    }
    for (const entry of matched) claimed.add(entry.name);

    const visibleEndpoints = matched
      .filter((entry) => !principal || canUseScope(principal, entry.scope))
      .map((entry) => normalizeEndpointFromTool(entry, group.id, group.slug));

    capabilities.push({
      id: group.id,
      slug: group.slug,
      category: 'stock',
      name: group.name,
      description: group.description,
      status: 'active',
      endpointCount: visibleEndpoints.length,
      endpoints: visibleEndpoints,
    });
  }

  return capabilities;
}

export function resolveStockCapabilityEndpoint({
  tools = [],
  capabilityId,
  endpointId,
  principal = null,
  canUseScope = () => true,
}) {
  const catalog = buildStockCapabilityCatalog({ tools, principal, canUseScope });
  const cleanCap = String(capabilityId || '').trim();
  const cleanEp = String(endpointId || '').trim();
  if (!cleanCap || !cleanEp) return null;

  const cap = catalog.find((c) => c.id === cleanCap || c.slug === cleanCap);
  if (!cap) return null;
  const endpoint = cap.endpoints.find((ep) => ep.id === cleanEp || ep.slug === cleanEp);
  if (!endpoint) return null;
  return { capability: cap, endpoint };
}
