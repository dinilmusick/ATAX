/**
 * Repeatable 8-domain semantic retrieval & context-assembly evaluation harness.
 * Measures Precision@5, Recall@5, MRR, nDCG@5, Context Completeness (14 categories),
 * Relationship Recall, Provenance Coverage, and Latency (ms).
 */

import { performance } from 'node:perf_hooks';

export const CONTEXT_CATEGORIES_14 = Object.freeze([
  'visions',
  'goals',
  'tasks',
  'systems',
  'brains',
  'capabilities',
  'skills',
  'workflows',
  'memories',
  'applicableRules',
  'dependenciesAndBlockers',
  'recentExecutionAndFailures',
  'architectureAndConstraints',
  'openQuestionsAndGaps',
]);

export function buildEvalFixtureSubstrate() {
  const visions = [
    {
      id: 'vis-fmrl',
      node_key: 'vision-fmrl-ephemeral-runtime',
      level: 'vision',
      system_key: 'fmrl',
      title: 'FMRL Ephemeral Cloud Development & Workspace Provisioning',
      description: 'Multi-provider ephemeral runtime workspaces including GitHub Codespaces, workspace pools, and delegated OAuth repository access.',
      status: 'in_progress',
      metadata: { domainTags: ['fmrl', 'workspace', 'runtime', 'github', 'cloud-dev'] },
    },
    {
      id: 'vis-atax-mcp',
      node_key: 'vision-atax-mcp-cognitive-infra',
      level: 'vision',
      system_key: 'atax',
      title: 'ATAX Persistent Multi-Brain MCP Cognitive Infrastructure',
      description: 'Reliable WorkSocket discovery, graph consistency, semantic retrieval, and module state providers for external AI agents.',
      status: 'in_progress',
      metadata: { domainTags: ['atax', 'mcp', 'worksockets', 'semantic', 'brain'] },
    },
    {
      id: 'vis-security',
      node_key: 'vision-zero-trust-auth-db',
      level: 'vision',
      system_key: 'atax',
      title: 'Zero-Trust OAuth, JWKS & Supabase PostgreSQL RLS Governance',
      description: 'Delegated OAuth token verification, JWKS key rotation, RLS policies, and canonical RPC allowlists.',
      status: 'in_progress',
      metadata: { domainTags: ['oauth', 'security', 'jwks', 'supabase', 'postgres', 'rls'] },
    },
    {
      id: 'vis-ui-deploy',
      node_key: 'vision-dashboard-themes-cicd',
      level: 'vision',
      system_key: 'atax',
      title: 'ATAX Dashboard Themes, Sprites & Cloudflare Worker Release Pipeline',
      description: 'Theme pack asset management, dark mode UI sprites, and verified Cloudflare Worker deployment pipelines.',
      status: 'in_progress',
      metadata: { domainTags: ['theme', 'ui', 'sprites', 'cloudflare', 'deploy', 'pipeline'] },
    },
  ];

  const goals = [
    {
      id: 'goal-fmrl-codespaces',
      node_key: 'goal-fmrl-codespaces-provider',
      level: 'goal',
      parent_id: 'vis-fmrl',
      system_key: 'fmrl',
      title: 'GitHub Codespaces Runtime Provider & Pool Lifecycle',
      description: 'Provision, lease, release, and authenticate GitHub Codespaces workspaces inside FMRL.',
      status: 'in_progress',
      metadata: { domainTags: ['fmrl', 'codespaces', 'github', 'workspace-pool', 'provisioning'] },
    },
    {
      id: 'goal-worksocket-repair',
      node_key: 'goal-worksocket-discovery-repair',
      level: 'goal',
      parent_id: 'vis-atax-mcp',
      system_key: 'atax',
      title: 'WorkSocket Discovery & Graph Count Consistency',
      description: 'Fix canonical RPC allowlist and unify readySockets count with claimable socket array.',
      status: 'ready',
      metadata: { domainTags: ['atax', 'worksockets', 'rpc', 'graph', 'mcp'] },
    },
    {
      id: 'goal-oauth-jwks',
      node_key: 'goal-oauth-jwks-verification',
      level: 'goal',
      parent_id: 'vis-security',
      system_key: 'atax',
      title: 'Delegated OAuth & JWKS Token Verification',
      description: 'Enforce scope checks, JWKS rotation, and zero-trust identity boundaries.',
      status: 'in_progress',
      metadata: { domainTags: ['oauth', 'jwt', 'jwks', 'authentication', 'authorization'] },
    },
    {
      id: 'goal-supabase-rls',
      node_key: 'goal-supabase-rls-migrations',
      level: 'goal',
      parent_id: 'vis-security',
      system_key: 'atax',
      title: 'Supabase PostgreSQL RLS & Canonical RPC Allowlist Audit',
      description: 'Audit SQL migrations, service_role grants, and Data API allowlist parity.',
      status: 'ready',
      metadata: { domainTags: ['supabase', 'postgres', 'rls', 'migration', 'rpc'] },
    },
    {
      id: 'goal-cf-deploy',
      node_key: 'goal-cloudflare-release-pipeline',
      level: 'goal',
      parent_id: 'vis-ui-deploy',
      system_key: 'atax',
      title: 'Cloudflare Worker Build & Release Verification Pipeline',
      description: 'Automated build, lint, preview deploy, and SHA-bound release checks.',
      status: 'ready',
      metadata: { domainTags: ['cloudflare', 'worker', 'deploy', 'release', 'ci-cd', 'pipeline'] },
    },
    {
      id: 'goal-theme-packs',
      node_key: 'goal-dark-mode-theme-packs',
      level: 'goal',
      parent_id: 'vis-ui-deploy',
      system_key: 'atax',
      title: 'Dark Mode Theme Pack Sprites & Dashboard Layout',
      description: 'Manage SVG/WebP theme pack sprites in Supabase Storage and render in dashboard.',
      status: 'ready',
      metadata: { domainTags: ['theme', 'sprites', 'dark-mode', 'ui', 'dashboard'] },
    },
  ];

  const tasks = [
    {
      id: 'task-fmrl-cs-1',
      node_key: 'task-fmrl-codespaces-transport',
      level: 'task',
      parent_id: 'goal-fmrl-codespaces',
      system_key: 'fmrl',
      title: 'Implement GitHub Codespaces lifecycle and repository transport for FMRL',
      description: 'Wire Codespaces creation, OAuth repo access, and warm workspace pool leasing.',
      status: 'ready',
      metadata: { domainTags: ['fmrl', 'codespaces', 'github', 'oauth', 'workspace'], priority: 'high' },
    },
    {
      id: 'task-fmrl-pool-2',
      node_key: 'task-fmrl-pool-cleanup',
      level: 'task',
      parent_id: 'goal-fmrl-codespaces',
      system_key: 'fmrl',
      title: 'FMRL workspace pool lease expiry and cleanup lifecycle',
      description: 'Ensure disposable FMRL runtimes release and retire cleanly after execution.',
      status: 'blocked',
      metadata: { domainTags: ['fmrl', 'workspace-pool', 'runtime', 'cleanup'], dependencies: ['task-fmrl-cs-1'] },
    },
    {
      id: 'task-ws-discover',
      node_key: 'task-repair-worksocket-discover-rpc',
      level: 'task',
      parent_id: 'goal-worksocket-repair',
      system_key: 'atax',
      title: 'Allowlist atax_work_socket_discover_v1 and reconcile readySocketsCount',
      description: 'Move WorkSocket RPCs into CANONICAL_RPC_ALLOWLIST and align expired lease counting.',
      status: 'ready',
      metadata: { domainTags: ['atax', 'worksockets', 'rpc', 'mcp', 'graph'], priority: 'critical' },
    },
    {
      id: 'task-oauth-jwks',
      node_key: 'task-oauth-jwks-rotation',
      level: 'task',
      parent_id: 'goal-oauth-jwks',
      system_key: 'atax',
      title: 'Verify JWKS key rotation and delegated OAuth bearer scopes',
      description: 'Test OAuth token validation, audience matching, and fail-closed scope denial.',
      status: 'ready',
      metadata: { domainTags: ['oauth', 'jwks', 'jwt', 'token', 'security'] },
    },
    {
      id: 'task-rls-audit',
      node_key: 'task-supabase-rls-audit',
      level: 'task',
      parent_id: 'goal-supabase-rls',
      system_key: 'atax',
      title: 'Verify PostgreSQL RLS revoke-from-anon and RPC grant parity',
      description: 'Check every Supabase migration revokes public/anon/authenticated and grants service_role.',
      status: 'ready',
      metadata: { domainTags: ['supabase', 'postgres', 'rls', 'migration', 'security'] },
    },
    {
      id: 'task-cf-release',
      node_key: 'task-cloudflare-worker-release',
      level: 'task',
      parent_id: 'goal-cf-deploy',
      system_key: 'atax',
      title: 'Run release pipeline verification before Cloudflare Worker deploy',
      description: 'Validate build, tests, and preview health checks on Cloudflare Worker.',
      status: 'ready',
      metadata: { domainTags: ['cloudflare', 'worker', 'deploy', 'release', 'pipeline'] },
    },
    {
      id: 'task-theme-sprites',
      node_key: 'task-theme-pack-sprites',
      level: 'task',
      parent_id: 'goal-theme-packs',
      system_key: 'atax',
      title: 'Upload dark mode theme pack sprites and fix HTTP 400 bucket probe',
      description: 'Ensure missing Supabase Storage theme bucket returns empty pack list cleanly.',
      status: 'ready',
      metadata: { domainTags: ['theme', 'sprites', 'storage', 'ui', 'dashboard'] },
    },
    {
      id: 'task-brain-consolidation',
      node_key: 'task-consolidate-brain-memories',
      level: 'task',
      parent_id: 'goal-worksocket-repair',
      system_key: 'atax',
      title: 'Consolidate stale memories and enforce root rule_set invariants across Brains',
      description: 'Synthesize high-salience memories into rule_sets while preserving provenance.',
      status: 'ready',
      metadata: { domainTags: ['memory', 'brain', 'consolidation', 'rule-set', 'governance'] },
    },
  ];

  const capabilities = [
    {
      id: 'cap-fmrl-cloud-dev',
      slug: 'fmrl-cloud-dev',
      name: 'FMRL Cloud Dev Runtime',
      description: 'Provision and execute code inside ephemeral FMRL and GitHub Codespaces workspaces.',
      domainTags: ['fmrl', 'codespaces', 'github', 'runtime', 'workspace'],
    },
    {
      id: 'cap-supabase-ledger',
      slug: 'supabase-ledger',
      name: 'Supabase Canonical Ledger',
      description: 'Execute allowlisted PostgreSQL RPCs and inspect RLS migrations.',
      domainTags: ['supabase', 'postgres', 'rpc', 'rls', 'database'],
    },
    {
      id: 'cap-cloudflare-deploy',
      slug: 'cloudflare-deploy',
      name: 'Cloudflare Worker Deployment',
      description: 'Build, preview, and deploy Cloudflare Worker gateways and CI pipelines.',
      domainTags: ['cloudflare', 'worker', 'deploy', 'pipeline', 'release'],
    },
    {
      id: 'cap-theme-studio',
      slug: 'theme-studio',
      name: 'ATAX Theme Pack Studio',
      description: 'Inspect, upload, and validate dark/light theme pack sprites and UI assets.',
      domainTags: ['theme', 'sprites', 'ui', 'dashboard', 'storage'],
    },
  ];

  const stickyNotes = [
    {
      id: 'rule-root-invariants',
      noteType: 'rule_set',
      scopeKey: 'visions:root',
      title: 'Semantic Space & MCP Invariants',
      text: 'NEVER spawn or schedule agents inside ATAX. ALWAYS enforce CANONICAL_RPC_ALLOWLIST. Supabase remains canonical durable state.',
      rules: [
        'NEVER spawn or schedule agents inside ATAX',
        'ALWAYS enforce CANONICAL_RPC_ALLOWLIST',
        'Supabase remains canonical durable state',
      ],
      domainTags: ['atax', 'mcp', 'governance', 'invariants'],
      globalRule: true,
      salience: 1.8,
      provenance: { status: 'verified', source: 'visions:root' },
    },
    {
      id: 'rule-fmrl-security',
      noteType: 'rule_set',
      scopeKey: 'visions:vision:vis-fmrl',
      title: 'FMRL Workspace Provisioning Guardrails',
      text: 'Always lease FMRL workspaces through canonical pool RPCs and revoke OAuth tokens on teardown.',
      rules: [
        'Lease FMRL workspaces through canonical pool RPCs',
        'Revoke OAuth tokens on workspace teardown',
      ],
      domainTags: ['fmrl', 'workspace', 'oauth', 'runtime'],
      salience: 1.5,
      provenance: { status: 'verified', source: 'visions:vision:vis-fmrl' },
    },
    {
      id: 'mem-fmrl-codespaces-arch',
      noteType: 'memory',
      scopeKey: 'visions:vision:vis-fmrl',
      title: 'FMRL Codespaces Provider Architecture Decision',
      text: 'Codespaces joins Fly and Render as an ephemeral development workspace provider with GitHub OAuth repository access.',
      domainTags: ['github', 'workspace', 'runtime', 'oauth', 'provisioning'],
      salience: 1.4,
      provenance: { status: 'verified', source: 'adr-fmrl-014' },
    },
    {
      id: 'mem-worksocket-failure',
      noteType: 'memory',
      scopeKey: 'visions:vision:vis-atax-mcp',
      title: 'Diagnostic: atax_work_socket_discover_v1 RPC rejection',
      text: 'Failure observed: atax_work_socket_discover returned Invalid canonical RPC because it was in INSTANCE_CONTROL_PLANE_RPCS instead of CANONICAL_RPC_ALLOWLIST.',
      domainTags: ['worksockets', 'rpc', 'failure', 'diagnostic', 'mcp'],
      salience: 1.6,
      provenance: { status: 'verified', source: 'incident-2026-12-08' },
    },
    {
      id: 'mem-oauth-jwks-note',
      noteType: 'memory',
      scopeKey: 'visions:vision:vis-security',
      title: 'OAuth JWKS Cache & Scope Enforcement Note',
      text: 'JWKS keys are cached per issuer; missing or expired scopes fail closed with 403.',
      domainTags: ['oauth', 'jwks', 'authentication', 'authorization', 'security'],
      salience: 1.3,
      provenance: { status: 'verified', source: 'security-audit' },
    },
    {
      id: 'mem-rls-audit-note',
      noteType: 'memory',
      scopeKey: 'visions:vision:vis-security',
      title: 'PostgreSQL RLS & Service Role Migration Checklist',
      text: 'Every Supabase migration must revoke execute from public, anon, authenticated and grant execute only to service_role.',
      domainTags: ['supabase', 'postgres', 'rls', 'migration', 'database'],
      salience: 1.3,
      provenance: { status: 'verified', source: 'db-governance' },
    },
    {
      id: 'mem-cf-deploy-note',
      noteType: 'memory',
      scopeKey: 'visions:vision:vis-ui-deploy',
      title: 'Cloudflare Worker Release Verification Runbook',
      text: 'Run npm run lint, npm test, and preview smoke verification before promoting a Cloudflare Worker deployment.',
      domainTags: ['cloudflare', 'deploy', 'release', 'pipeline', 'verification'],
      salience: 1.2,
      provenance: { status: 'verified', source: 'release-runbook' },
    },
    {
      id: 'mem-theme-bucket-400',
      noteType: 'memory',
      scopeKey: 'visions:vision:vis-ui-deploy',
      title: 'Diagnostic: Supabase Storage HTTP 400 on missing theme bucket',
      text: 'Failure observed: Supabase Storage GET /bucket/atax-theme-packs returns HTTP 400 with Bucket not found when uninitialized.',
      domainTags: ['theme', 'storage', 'failure', 'diagnostic', 'ui'],
      salience: 1.3,
      provenance: { status: 'verified', source: 'incident-theme-400' },
    },
    {
      id: 'mem-brain-consolidation',
      noteType: 'memory',
      scopeKey: 'visions:root',
      title: 'Multi-Brain Memory Consolidation & Salience Decay',
      text: 'Stale memories below 0.35 salience are clustered and synthesized into rule_set constraints across Brains.',
      domainTags: ['memory', 'brain', 'consolidation', 'salience', 'governance'],
      salience: 1.4,
      provenance: { status: 'verified', source: 'brain-spec' },
    },
  ];

  const customEdges = [
    { id: 'edge-1', source: 'vis-fmrl', target: 'goal-fmrl-codespaces', label: 'decomposes_to' },
    { id: 'edge-2', source: 'goal-fmrl-codespaces', target: 'task-fmrl-cs-1', label: 'decomposes_to' },
    { id: 'edge-3', source: 'task-fmrl-cs-1', target: 'cap-fmrl-cloud-dev', label: 'uses_capability' },
    { id: 'edge-4', source: 'task-ws-discover', target: 'mem-worksocket-failure', label: 'diagnosed_by' },
  ];

  return { visions, goals, tasks, capabilities, stickyNotes, customEdges };
}

export const EVAL_BENCHMARK_CASES = Object.freeze([
  {
    id: 'eval-1-fmrl-codespaces',
    domain: 'FMRL & Codespaces',
    query: 'Implement Codespaces support in FMRL',
    expectedRelevantIds: ['vis-fmrl', 'goal-fmrl-codespaces', 'task-fmrl-cs-1', 'cap-fmrl-cloud-dev', 'mem-fmrl-codespaces-arch', 'rule-fmrl-security', 'rule-root-invariants'],
    expectedRelationships: ['vis-fmrl', 'goal-fmrl-codespaces', 'task-fmrl-cs-1'],
  },
  {
    id: 'eval-2-worksocket-repair',
    domain: 'ATAX MCP & WorkSockets',
    query: 'Repair WorkSocket discovery and graph consistency in ATAX MCP',
    expectedRelevantIds: ['vis-atax-mcp', 'goal-worksocket-repair', 'task-ws-discover', 'mem-worksocket-failure', 'rule-root-invariants'],
    expectedRelationships: ['vis-atax-mcp', 'goal-worksocket-repair', 'task-ws-discover'],
  },
  {
    id: 'eval-3-oauth-jwks',
    domain: 'OAuth & Authentication',
    query: 'Configure delegated OAuth token verification and JWKS rotation',
    expectedRelevantIds: ['vis-security', 'goal-oauth-jwks', 'task-oauth-jwks', 'mem-oauth-jwks-note', 'rule-root-invariants'],
    expectedRelationships: ['vis-security', 'goal-oauth-jwks', 'task-oauth-jwks'],
  },
  {
    id: 'eval-4-cf-deploy',
    domain: 'Deployment & CI/CD',
    query: 'Build and deploy Cloudflare Worker release pipeline with verification',
    expectedRelevantIds: ['vis-ui-deploy', 'goal-cf-deploy', 'task-cf-release', 'cap-cloudflare-deploy', 'mem-cf-deploy-note', 'rule-root-invariants'],
    expectedRelationships: ['vis-ui-deploy', 'goal-cf-deploy', 'task-cf-release'],
  },
  {
    id: 'eval-5-supabase-rls',
    domain: 'Database & Migrations',
    query: 'Audit Supabase PostgreSQL RLS policies and RPC allowlist migrations',
    expectedRelevantIds: ['vis-security', 'goal-supabase-rls', 'task-rls-audit', 'cap-supabase-ledger', 'mem-rls-audit-note', 'rule-root-invariants'],
    expectedRelationships: ['vis-security', 'goal-supabase-rls', 'task-rls-audit'],
  },
  {
    id: 'eval-6-brain-memory',
    domain: 'Multi-Brain Memory & Governance',
    query: 'Consolidate stale memories and enforce root rule_set invariants across Brains',
    expectedRelevantIds: ['vis-atax-mcp', 'task-brain-consolidation', 'mem-brain-consolidation', 'rule-root-invariants'],
    expectedRelationships: ['vis-atax-mcp', 'task-brain-consolidation'],
  },
  {
    id: 'eval-7-ui-themes',
    domain: 'Frontend UI & Theme Packs',
    query: 'Create dark mode theme pack sprites and inspect dashboard layout',
    expectedRelevantIds: ['vis-ui-deploy', 'goal-theme-packs', 'task-theme-sprites', 'cap-theme-studio', 'mem-theme-bucket-400', 'rule-root-invariants'],
    expectedRelationships: ['vis-ui-deploy', 'goal-theme-packs', 'task-theme-sprites'],
  },
  {
    id: 'eval-8-fmrl-onboarding',
    domain: 'Unfamiliar System Onboarding',
    query: 'Onboard onto FMRL workspace pool lifecycle and runtime provisioning',
    expectedRelevantIds: ['vis-fmrl', 'goal-fmrl-codespaces', 'task-fmrl-pool-2', 'cap-fmrl-cloud-dev', 'mem-fmrl-codespaces-arch', 'rule-fmrl-security', 'rule-root-invariants'],
    expectedRelationships: ['vis-fmrl', 'goal-fmrl-codespaces', 'task-fmrl-pool-2'],
  },
]);

function collectRankedIds(result) {
  const buckets = [
    ...(result?.visions || []),
    ...(result?.goals || []),
    ...(result?.tasks || []),
    ...(result?.capabilities || []),
    ...(result?.memories || []),
    ...(result?.applicableRules || []),
  ];
  buckets.sort((a, b) => Number(b.score ?? 0) - Number(a.score ?? 0));
  const seen = new Set();
  const ids = [];
  for (const item of buckets) {
    if (item?.id && !seen.has(item.id)) {
      seen.add(item.id);
      ids.push(item.id);
    }
  }
  return ids;
}

export function scoreEvalResult(result, benchCase, latencyMs) {
  const rankedIds = collectRankedIds(result);
  const expectedSet = new Set(benchCase.expectedRelevantIds);
  const k = 5;
  const topK = rankedIds.slice(0, k);
  const hitsAtK = topK.filter((id) => expectedSet.has(id)).length;
  const precisionAt5 = topK.length > 0 ? hitsAtK / Math.min(k, topK.length) : 0;
  const recallAt5 = expectedSet.size > 0 ? hitsAtK / Math.min(k, expectedSet.size) : 0;
  const totalRecall = expectedSet.size > 0 ? rankedIds.filter((id) => expectedSet.has(id)).length / expectedSet.size : 0;

  let mrr = 0;
  for (let i = 0; i < rankedIds.length; i += 1) {
    if (expectedSet.has(rankedIds[i])) {
      mrr = 1 / (i + 1);
      break;
    }
  }

  let dcg = 0;
  for (let i = 0; i < topK.length; i += 1) {
    if (expectedSet.has(topK[i])) {
      dcg += 1 / Math.log2(i + 2);
    }
  }
  let idcg = 0;
  const idealCount = Math.min(k, expectedSet.size);
  for (let i = 0; i < idealCount; i += 1) {
    idcg += 1 / Math.log2(i + 2);
  }
  const ndcgAt5 = idcg > 0 ? dcg / idcg : 0;

  // Relationship recall: how many expected parent->child chain IDs were retrieved together
  const relHits = benchCase.expectedRelationships.filter((id) => rankedIds.includes(id)).length;
  const relationshipRecall = benchCase.expectedRelationships.length > 0
    ? relHits / benchCase.expectedRelationships.length
    : 0;

  // Context completeness across 14 categories
  const completenessMap = result?.contextCompleteness && typeof result.contextCompleteness === 'object'
    ? result.contextCompleteness
    : null;
  let presentCategories = 0;
  for (const cat of CONTEXT_CATEGORIES_14) {
    if (completenessMap && completenessMap[cat]) {
      presentCategories += 1;
    } else if (Array.isArray(result?.[cat]) && result[cat].length > 0) {
      presentCategories += 1;
    }
  }
  const contextCompleteness = presentCategories / CONTEXT_CATEGORIES_14.length;

  // Provenance coverage
  const allItems = [
    ...(result?.visions || []),
    ...(result?.goals || []),
    ...(result?.tasks || []),
    ...(result?.capabilities || []),
    ...(result?.memories || []),
    ...(result?.applicableRules || []),
  ];
  const withProvenance = allItems.filter((item) => item && (item.provenance || item.provenanceStatus)).length;
  const provenanceCoverage = allItems.length > 0 ? withProvenance / allItems.length : 0;

  return {
    id: benchCase.id,
    domain: benchCase.domain,
    precisionAt5: Number(precisionAt5.toFixed(4)),
    recallAt5: Number(recallAt5.toFixed(4)),
    totalRecall: Number(totalRecall.toFixed(4)),
    mrr: Number(mrr.toFixed(4)),
    ndcgAt5: Number(ndcgAt5.toFixed(4)),
    relationshipRecall: Number(relationshipRecall.toFixed(4)),
    contextCompleteness: Number(contextCompleteness.toFixed(4)),
    provenanceCoverage: Number(provenanceCoverage.toFixed(4)),
    applicableRulesCount: Array.isArray(result?.applicableRules) ? result.applicableRules.length : 0,
    memoriesCount: Array.isArray(result?.memories) ? result.memories.length : 0,
    latencyMs: Number(latencyMs.toFixed(2)),
  };
}

export async function runSemanticEvaluationSuite(invokeContextPack) {
  const perCase = [];
  for (const benchCase of EVAL_BENCHMARK_CASES) {
    const start = performance.now();
    const result = await invokeContextPack({ query: benchCase.query, limit_per_type: 6 });
    const elapsed = performance.now() - start;
    perCase.push(scoreEvalResult(result, benchCase, elapsed));
  }
  const avg = (key) => Number((perCase.reduce((s, x) => s + x[key], 0) / perCase.length).toFixed(4));
  return {
    summary: {
      cases: perCase.length,
      precisionAt5: avg('precisionAt5'),
      recallAt5: avg('recallAt5'),
      totalRecall: avg('totalRecall'),
      mrr: avg('mrr'),
      ndcgAt5: avg('ndcgAt5'),
      relationshipRecall: avg('relationshipRecall'),
      contextCompleteness: avg('contextCompleteness'),
      provenanceCoverage: avg('provenanceCoverage'),
      avgApplicableRules: avg('applicableRulesCount'),
      avgMemories: avg('memoriesCount'),
      avgLatencyMs: avg('latencyMs'),
    },
    perCase,
  };
}
