/**
 * Stock Capability Registry for ATAX.
 *
 * Maps native ATAX operations onto first-class Stock Capabilities using the exact
 * same capability + endpoint identity, typed I/O schema, and authorization contract
 * as Custom Capabilities. Removes the user-facing "module" taxonomy while reusing
 * the existing native operation adapters internally without duplication.
 */
import { ATAX_MODULES, ATAX_EXCLUDED_MCP_TOOLS } from './atax-module-registry.mjs';

export const DIRECT_CAPABILITY_EXECUTION_DENIED_TOOLS = Object.freeze([
  'atax_capability_endpoint_invoke',
  'atax_code_execution_run',
]);

export const STOCK_CAPABILITY_GROUPS = Object.freeze([
  {
    id: 'stock-brains',
    slug: 'atax-brains',
    legacyAdapterId: 'visions',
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
    description: 'Provider accounts, GitHub, Supabase, Vercel, Neon, Gmail, browser, and theme integrations.',
  },
]);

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

function normalizeEndpointFromTool(tool, capabilityId, capabilitySlug) {
  return {
    id: tool.name,
    slug: tool.name,
    capabilityId,
    capabilitySlug,
    category: 'stock',
    name: tool.name,
    description: String(tool.description || tool.name).slice(0, 280),
    scope: tool.scope || 'atax:read',
    sideEffect: tool.sideEffect || inferSideEffect(tool),
    confirmationRequired: Boolean(tool.confirmationRequired),
    status: 'active',
    executionKind: 'stock',
    inputSchema: tool.inputSchema || { type: 'object', properties: {} },
    outputSchema: tool.outputSchema || { type: 'object' },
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
  const eligibleTools = tools.filter((entry) => entry && entry.name && !excluded.has(entry.name));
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
