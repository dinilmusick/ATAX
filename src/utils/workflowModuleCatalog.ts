import type {
  AtaxModuleId,
  BranchingNodeKind,
  CapabilityRecord,
  WorkflowDefinition,
  WorkflowSubWorkflowNodeItem,
} from '../types/substrate';
import {
  BRAIN_CONTEXT_NODE_OPERATIONS,
  WORKFLOW_NODE_KINDS,
} from '../../shared/capability-workflow-contract.mjs';
import { isSoftwareDevelopmentCapability } from '../../shared/elements/ferna/contract.mjs';
import { getCallableWorkflowOptions, wouldCreateWorkflowCycle } from './workflowComposition';
import { ATAX_MODULE_BY_ID } from './ataxModuleTaxonomy';

export type WorkflowOperationPermissionScope = 'read' | 'write' | 'execute' | 'destructive';

export type WorkflowOperationSource =
  | 'registered_contract'
  | 'live_capability'
  | 'nested_workflow'
  | 'remote_worker'
  | 'backend_registry';

export interface DiscoveredRemoteWorkflowEntry {
  id: string;
  name: string;
  description?: string;
  sourceType?: 'local' | 'global';
  revision?: number;
  tags?: string[];
  inputSchema?: Record<string, unknown> | null;
  outputSchema?: Record<string, unknown> | null;
}

export interface DiscoveredRemoteWorker {
  workerId: string;
  hostname?: string;
  os: string;
  arch?: string;
  availability: string;
  online: boolean;
  automationDriver?: {
    engine?: string;
    driver?: string | null;
    ready?: boolean;
    installed?: boolean;
    maturity?: string;
  };
  capabilities?: Array<{
    id: string;
    name: string;
    description?: string;
    enabled?: boolean;
    healthy?: boolean;
  }>;
  localWorkflows?: DiscoveredRemoteWorkflowEntry[];
}

export interface DiscoveredWorkflowOperation {
  id: string;
  moduleId: AtaxModuleId;
  nodeKind:
    | 'capability_endpoint'
    | 'workflow_invoke'
    | 'sub_workflow'
    | 'remote_workflow'
    | 'branch'
    | 'brain_context'
    | 'neura_brain_context'
    | 'neura_model_rank'
    | 'neura_llm_inference'
    | 'neura_intelligence'
    | 'hydra_drive'
    | 'ferna_furnace'
    | 'terra_burrow'
    | 'agora_message';
  operation: string;
  label: string;
  description: string;
  source: WorkflowOperationSource;
  inputPorts: string[];
  outputPorts: string[];
  requiresConfirmation: boolean;
  permissionScope: WorkflowOperationPermissionScope;
  capabilityId?: string;
  capabilitySlug?: string;
  targetWorkflowId?: string;
  remoteWorkerId?: string;
  remoteOs?: string;
  remoteAvailability?: string;
  remoteWorkflowName?: string;
  remoteCapabilities?: string[];
  inputSchema?: Record<string, unknown> | null;
  outputSchema?: Record<string, unknown> | null;
  branchKind?: BranchingNodeKind;
}

export interface ExcludedCyclicWorkflowInfo {
  workflowId: string;
  workflowName: string;
  reason: string;
}

export interface WorkflowModuleCategoryCatalog {
  moduleId: AtaxModuleId;
  name: string;
  tagline: string;
  accentColor: string;
  operations: DiscoveredWorkflowOperation[];
  registeredNodeKinds: string[];
  pendingBackendNotice: string | null;
  excludedCyclicWorkflows?: ExcludedCyclicWorkflowInfo[];
}

export interface BackendRegisteredOperationRecord {
  id?: string;
  moduleId: AtaxModuleId;
  nodeKind: string;
  operation: string;
  label: string;
  description?: string;
  inputPorts?: string[];
  outputPorts?: string[];
  requiresConfirmation?: boolean;
  permissionScope?: WorkflowOperationPermissionScope;
}

const REGISTERED_NODE_KINDS_SET = new Set<string>(WORKFLOW_NODE_KINDS as readonly string[]);

const HYDRA_REGISTERED_OPS: ReadonlyArray<{
  op: 'overview' | 'read' | 'write' | 'list' | 'search' | 'delete' | 'restore' | 'sync';
  label: string;
  description: string;
  permissionScope: WorkflowOperationPermissionScope;
  requiresConfirmation: boolean;
}> = [
  { op: 'overview', label: 'Hydrive Overview', description: 'Inspect Hydrive shards, replication health, and routing state.', permissionScope: 'read', requiresConfirmation: false },
  { op: 'read', label: 'Read Asset', description: 'Read a file, repo artifact, or document from a Hydrive shard.', permissionScope: 'read', requiresConfirmation: false },
  { op: 'write', label: 'Push Asset', description: 'Write an artifact to primary Hydrive with mirror replication.', permissionScope: 'write', requiresConfirmation: false },
  { op: 'list', label: 'List Assets', description: 'List stored assets in a Hydrive path or shard category.', permissionScope: 'read', requiresConfirmation: false },
  { op: 'search', label: 'Search / Resolve', description: 'Resolve assets across Hydrive shards by query or tags.', permissionScope: 'read', requiresConfirmation: false },
  { op: 'sync', label: 'Sync Mirrors', description: 'Synchronize primary Hydrive state across mirror shards.', permissionScope: 'write', requiresConfirmation: false },
  { op: 'restore', label: 'Restore Asset', description: 'Restore a tombstoned or archived asset from Hydrive.', permissionScope: 'write', requiresConfirmation: true },
  { op: 'delete', label: 'Tombstone Asset', description: 'Tombstone an asset in Hydrive (requires explicit confirmation).', permissionScope: 'destructive', requiresConfirmation: true },
];

const FERNA_REGISTERED_OPS: ReadonlyArray<{
  op: 'run' | 'build' | 'attach_repo' | 'exec_script' | 'inspect';
  label: string;
  description: string;
  permissionScope: WorkflowOperationPermissionScope;
  requiresConfirmation: boolean;
}> = [
  { op: 'inspect', label: 'Inspect Furnace', description: 'Inspect Furnace shards, runner health, and build environment.', permissionScope: 'read', requiresConfirmation: false },
  { op: 'attach_repo', label: 'Attach Repo', description: 'Attach a Hydra repository shard into a Ferna Furnace workspace.', permissionScope: 'write', requiresConfirmation: false },
  { op: 'build', label: 'Build Artifact', description: 'Compile or package source code into a deployable build artifact.', permissionScope: 'execute', requiresConfirmation: false },
  { op: 'run', label: 'Run / Dev', description: 'Execute a Furnace runtime command or dev server task.', permissionScope: 'execute', requiresConfirmation: true },
  { op: 'exec_script', label: 'Exec Script', description: 'Run a shell or build script inside the Furnace compute shard.', permissionScope: 'execute', requiresConfirmation: true },
];

const TERRA_REGISTERED_OPS: ReadonlyArray<{
  op: 'deploy' | 'redeploy' | 'health_check' | 'invoke' | 'restart' | 'pause' | 'resume' | 'inspect';
  label: string;
  description: string;
  permissionScope: WorkflowOperationPermissionScope;
  requiresConfirmation: boolean;
}> = [
  { op: 'inspect', label: 'Inspect Burrow', description: 'Read Burrow runtime metadata, URLs, and attached shards.', permissionScope: 'read', requiresConfirmation: false },
  { op: 'health_check', label: 'Health Check', description: 'Verify live Burrow availability and HTTP readiness.', permissionScope: 'read', requiresConfirmation: false },
  { op: 'invoke', label: 'Invoke App', description: 'Invoke a deployed Burrow endpoint or linked capability.', permissionScope: 'execute', requiresConfirmation: false },
  { op: 'deploy', label: 'Deploy Burrow', description: 'Deploy a build artifact or repo to a Terra Burrow.', permissionScope: 'write', requiresConfirmation: true },
  { op: 'redeploy', label: 'Redeploy Burrow', description: 'Trigger a fresh redeployment of an existing Terra Burrow.', permissionScope: 'write', requiresConfirmation: true },
  { op: 'restart', label: 'Restart Burrow', description: 'Restart the active runtime instance for a Terra Burrow.', permissionScope: 'execute', requiresConfirmation: true },
  { op: 'pause', label: 'Pause Burrow', description: 'Pause live execution of a Terra Burrow.', permissionScope: 'destructive', requiresConfirmation: true },
  { op: 'resume', label: 'Resume Burrow', description: 'Resume a paused Terra Burrow runtime.', permissionScope: 'execute', requiresConfirmation: false },
];

const BRAIN_CONTEXT_OP_META: Record<
  string,
  { label: string; description: string; permissionScope: WorkflowOperationPermissionScope; requiresConfirmation: boolean }
> = {
  get_context: {
    label: 'Get Brain Context',
    description: 'Retrieve bounded Working Brain context for downstream workflow nodes.',
    permissionScope: 'read',
    requiresConfirmation: false,
  },
  viewport: {
    label: 'Focal Viewport',
    description: 'Read focused node, 1-hop neighbors, and local guardrails from a Brain.',
    permissionScope: 'read',
    requiresConfirmation: false,
  },
  search_memory: {
    label: 'Search Memory',
    description: 'Query domain-space memory notes inside the bound Working Brain.',
    permissionScope: 'read',
    requiresConfirmation: false,
  },
  store_memory: {
    label: 'Store Memory',
    description: 'Persist verified discoveries or execution notes into Working Brain memory.',
    permissionScope: 'write',
    requiresConfirmation: false,
  },
};

function classifyCapabilityModule(cap: CapabilityRecord): AtaxModuleId {
  const haystack = `${cap.slug} ${cap.name} ${cap.description}`.toLowerCase();
  if (/\bagora\b|\bworker[-_\s]?message|\bchat[-_\s]?group|\bmessaging\b/.test(haystack)) {
    return 'agora';
  }
  if (/\bneura\b|\bintelligence[-_\s]?router|\bllm[-_\s]?inference|\bbrain[-_\s]?context/.test(haystack)) {
    return 'neura';
  }
  if (/\bhydra\b|\bhydrive\b/.test(haystack)) {
    return 'hydra';
  }
  if (/\bterra\b|\bburrow\b/.test(haystack)) {
    return 'terra';
  }
  if (isSoftwareDevelopmentCapability(cap as unknown as Record<string, unknown>)) {
    return 'ferna';
  }
  return 'techne';
}

function deriveCapabilityPorts(cap: CapabilityRecord): { inputPorts: string[]; outputPorts: string[] } {
  const inputPorts: string[] = [];
  const outputPorts: string[] = [];
  if (cap.mcpServers.length > 0) {
    inputPorts.push('in:mcp');
    outputPorts.push('out:mcp');
  }
  if (cap.endpoints.length > 0) {
    inputPorts.push('in:api');
    outputPorts.push('out:api');
  }
  if (cap.scripts.length > 0) {
    inputPorts.push('in:scripts');
    outputPorts.push('out:scripts');
  }
  if (cap.repos.length > 0) {
    inputPorts.push('in:repo');
  }
  if (cap.skills.length > 0) {
    outputPorts.push('out:skills');
  }
  if (inputPorts.length === 0) inputPorts.push('in:any');
  if (outputPorts.length === 0) outputPorts.push('out:any');
  return { inputPorts, outputPorts };
}

function capabilityRequiresConfirmation(cap: CapabilityRecord): boolean {
  return cap.endpoints.some((ep) => {
    const method = String(ep.method || '').toUpperCase();
    return method === 'DELETE' || /delete|destroy|transfer|publish|deploy|merge/i.test(`${ep.name} ${ep.urlTemplate}`);
  });
}

/**
 * Discovers actual registered and live-available operations grouped by the
 * six canonical ATAX 3.0 modules: Techne, Neura, Hydra, Ferna, Terra, Agora.
 *
 * Never invents speculative operations for modules whose backend workflow
 * node kinds are not yet registered.
 */
export function discoverWorkflowModuleCatalog(params: {
  capabilities: CapabilityRecord[];
  workflows: WorkflowDefinition[];
  currentWorkflowId: string;
  allSubWorkflowNodes: WorkflowSubWorkflowNodeItem[];
  backendOperations?: BackendRegisteredOperationRecord[];
  remoteWorkers?: DiscoveredRemoteWorker[];
}): WorkflowModuleCategoryCatalog[] {
  const {
    capabilities,
    workflows,
    currentWorkflowId,
    allSubWorkflowNodes,
    backendOperations = [],
    remoteWorkers = [],
  } = params;

  const byModule: Record<AtaxModuleId, DiscoveredWorkflowOperation[]> = {
    techne: [],
    neura: [],
    hydra: [],
    ferna: [],
    terra: [],
    agora: [],
  };

  // 1. Discover live capabilities from /api/substrate/capabilities
  for (const cap of capabilities) {
    if (cap.status === 'disabled') continue;
    const moduleId = classifyCapabilityModule(cap);
    const { inputPorts, outputPorts } = deriveCapabilityPorts(cap);
    const requiresConfirmation = capabilityRequiresConfirmation(cap);
    const opItem: DiscoveredWorkflowOperation = {
      id: `cap:${cap.slug}`,
      moduleId,
      nodeKind: 'capability_endpoint',
      operation: cap.slug,
      label: cap.name || cap.slug,
      description:
        cap.description ||
        `${cap.endpoints.length} endpoints · ${cap.scripts.length} scripts · ${cap.mcpServers.length} MCP`,
      source: 'live_capability',
      inputPorts,
      outputPorts,
      requiresConfirmation,
      permissionScope: requiresConfirmation ? 'destructive' : cap.endpoints.length > 0 ? 'execute' : 'read',
      capabilityId: cap.id,
      capabilitySlug: cap.slug,
    };
    // Always surface capabilities under Techne as well if owned by Techne, or under their owning module
    byModule[moduleId].push(opItem);
  }

  // 2. Techne: Nested Workflow invocations (cycle-free) + Flow control primitives
  const callableWorkflows = getCallableWorkflowOptions(
    currentWorkflowId,
    workflows,
    allSubWorkflowNodes
  );
  const excludedCyclicWorkflows: ExcludedCyclicWorkflowInfo[] = workflows
    .filter(
      (wf) =>
        wf.id !== currentWorkflowId &&
        wouldCreateWorkflowCycle(currentWorkflowId, wf.id, allSubWorkflowNodes)
    )
    .map((wf) => ({
      workflowId: wf.id,
      workflowName: wf.name,
      reason: `Calling "${wf.name}" would create a direct or transitive workflow recursion cycle.`,
    }));

  if (REGISTERED_NODE_KINDS_SET.has('sub_workflow')) {
    for (const wf of callableWorkflows) {
      byModule.techne.push({
        id: `subwf:${wf.id}`,
        moduleId: 'techne',
        nodeKind: 'sub_workflow',
        operation: 'invoke_workflow',
        label: `Invoke Workflow: ${wf.name}`,
        description: wf.description || `Nested Techne Workflow (${wf.status})`,
        source: 'nested_workflow',
        inputPorts: ['wf-in:input'],
        outputPorts: ['wf-out:output'],
        requiresConfirmation: false,
        permissionScope: 'execute',
        targetWorkflowId: wf.id,
      });
    }
  }

  if (REGISTERED_NODE_KINDS_SET.has('remote_workflow')) {
    for (const rw of remoteWorkers) {
      const capIds = (rw.capabilities || []).filter((c) => c.enabled !== false).map((c) => c.id);
      const driverNote = rw.automationDriver?.driver
        ? `Appium/${rw.automationDriver.driver} (${rw.automationDriver.ready ? 'ready' : 'unavailable'})`
        : 'Appium status unreported';
      byModule.techne.push({
        id: `remote:${rw.workerId}`,
        moduleId: 'techne',
        nodeKind: 'remote_workflow',
        operation: 'discover_workflows',
        label: `Remote: ${rw.workerId} (${rw.os})`,
        description: `${rw.availability} · ${driverNote} · ${capIds.length} capabilities`,
        source: 'remote_worker',
        inputPorts: ['in'],
        outputPorts: ['out'],
        requiresConfirmation: false,
        permissionScope: 'read',
        remoteWorkerId: rw.workerId,
        remoteOs: rw.os,
        remoteAvailability: rw.availability,
        remoteCapabilities: capIds,
      });
      for (const lwf of rw.localWorkflows || []) {
        const inputProps = lwf.inputSchema && typeof lwf.inputSchema === 'object' && 'properties' in lwf.inputSchema
          ? Object.keys((lwf.inputSchema as { properties?: Record<string, unknown> }).properties || {})
          : [];
        const outputProps = lwf.outputSchema && typeof lwf.outputSchema === 'object' && 'properties' in lwf.outputSchema
          ? Object.keys((lwf.outputSchema as { properties?: Record<string, unknown> }).properties || {})
          : [];
        byModule.techne.push({
          id: `remote_wf:${rw.workerId}:${lwf.name}`,
          moduleId: 'techne',
          nodeKind: 'remote_workflow',
          operation: 'execute_workflow',
          label: `${rw.workerId} → ${lwf.name}`,
          description: lwf.description || `Remote ${lwf.sourceType || 'local'} workflow on ${rw.workerId} (${rw.os}, ${rw.availability})`,
          source: 'remote_worker',
          inputPorts: inputProps.length > 0 ? inputProps : ['inputs'],
          outputPorts: outputProps.length > 0 ? outputProps : ['output'],
          requiresConfirmation: false,
          permissionScope: 'execute',
          remoteWorkerId: rw.workerId,
          remoteOs: rw.os,
          remoteAvailability: rw.availability,
          remoteWorkflowName: lwf.name,
          remoteCapabilities: capIds,
          inputSchema: lwf.inputSchema || null,
          outputSchema: lwf.outputSchema || null,
        });
      }
    }
  }

  if (REGISTERED_NODE_KINDS_SET.has('branch')) {
    const branchOps: Array<{ kind: BranchingNodeKind; label: string; description: string }> = [
      { kind: 'multi_in_single_out', label: 'Multi-In Selector', description: 'Select one upstream branch into a single downstream output.' },
      { kind: 'single_in_multi_out', label: 'Branch Router', description: 'Route one upstream input to conditional output branches.' },
      { kind: 'fan_out', label: 'Fan-Out Fork', description: 'Dispatch one upstream payload to parallel downstream branches.' },
    ];
    for (const b of branchOps) {
      byModule.techne.push({
        id: `branch:${b.kind}`,
        moduleId: 'techne',
        nodeKind: 'branch',
        operation: b.kind,
        label: b.label,
        description: b.description,
        source: 'registered_contract',
        inputPorts: ['in:any'],
        outputPorts: ['out:any'],
        requiresConfirmation: false,
        permissionScope: 'execute',
        branchKind: b.kind,
      });
    }
  }

  // 3. Neura: Actual registered brain_context operations
  if (REGISTERED_NODE_KINDS_SET.has('brain_context')) {
    for (const op of BRAIN_CONTEXT_NODE_OPERATIONS as readonly string[]) {
      const meta = BRAIN_CONTEXT_OP_META[op] ?? {
        label: op,
        description: `Registered Neura Brain Context operation (${op}).`,
        permissionScope: 'read' as const,
        requiresConfirmation: false,
      };
      byModule.neura.push({
        id: `brain_context:${op}`,
        moduleId: 'neura',
        nodeKind: 'brain_context',
        operation: op,
        label: meta.label,
        description: meta.description,
        source: 'registered_contract',
        inputPorts: ['in:query'],
        outputPorts: ['out:context'],
        requiresConfirmation: meta.requiresConfirmation,
        permissionScope: meta.permissionScope,
      });
    }
  }

  // 4. Hydra: Actual registered hydra_drive operations
  if (REGISTERED_NODE_KINDS_SET.has('hydra_drive')) {
    for (const item of HYDRA_REGISTERED_OPS) {
      byModule.hydra.push({
        id: `hydra_drive:${item.op}`,
        moduleId: 'hydra',
        nodeKind: 'hydra_drive',
        operation: item.op,
        label: item.label,
        description: item.description,
        source: 'registered_contract',
        inputPorts: ['in:any'],
        outputPorts: ['out:hydra_asset'],
        requiresConfirmation: item.requiresConfirmation,
        permissionScope: item.permissionScope,
      });
    }
  }

  // 5. Ferna: Actual registered ferna_furnace operations
  if (REGISTERED_NODE_KINDS_SET.has('ferna_furnace')) {
    for (const item of FERNA_REGISTERED_OPS) {
      byModule.ferna.push({
        id: `ferna_furnace:${item.op}`,
        moduleId: 'ferna',
        nodeKind: 'ferna_furnace',
        operation: item.op,
        label: item.label,
        description: item.description,
        source: 'registered_contract',
        inputPorts: ['in:asset', 'in:context'],
        outputPorts: ['out:artifact'],
        requiresConfirmation: item.requiresConfirmation,
        permissionScope: item.permissionScope,
      });
    }
  }

  // 6. Terra: Actual registered terra_burrow operations
  if (REGISTERED_NODE_KINDS_SET.has('terra_burrow')) {
    for (const item of TERRA_REGISTERED_OPS) {
      byModule.terra.push({
        id: `terra_burrow:${item.op}`,
        moduleId: 'terra',
        nodeKind: 'terra_burrow',
        operation: item.op,
        label: item.label,
        description: item.description,
        source: 'registered_contract',
        inputPorts: ['in:deployable', 'in:context'],
        outputPorts: ['out:deployment'],
        requiresConfirmation: item.requiresConfirmation,
        permissionScope: item.permissionScope,
      });
    }
  }

  // 7. Merge any dynamically discovered backend registry operations (forward-compatible)
  for (const extra of backendOperations) {
    if (!byModule[extra.moduleId]) continue;
    const opId = extra.id || `${extra.nodeKind}:${extra.operation}`;
    if (byModule[extra.moduleId].some((existing) => existing.id === opId)) continue;
    byModule[extra.moduleId].push({
      id: opId,
      moduleId: extra.moduleId,
      nodeKind: extra.nodeKind as DiscoveredWorkflowOperation['nodeKind'],
      operation: extra.operation,
      label: extra.label,
      description: extra.description || `Registered ${extra.moduleId} operation`,
      source: 'backend_registry',
      inputPorts: extra.inputPorts || ['in:any'],
      outputPorts: extra.outputPorts || ['out:any'],
      requiresConfirmation: Boolean(extra.requiresConfirmation),
      permissionScope: extra.permissionScope || 'execute',
    });
  }

  const orderedModules: AtaxModuleId[] = ['techne', 'neura', 'hydra', 'ferna', 'terra', 'agora'];
  return orderedModules.map((moduleId) => {
    const mod = ATAX_MODULE_BY_ID[moduleId];
    const ops = byModule[moduleId];
    const registeredNodeKinds = Array.from(new Set(ops.map((o) => o.nodeKind)));

    let pendingBackendNotice: string | null = null;
    if (moduleId === 'neura') {
      const hasBackendNeuraInference = ops.some(
        (o) => o.source === 'backend_registry' || o.source === 'live_capability'
      );
      if (!hasBackendNeuraInference) {
        pendingBackendNotice =
          'Showing registered Brain Context operations. Additional Neura Intelligence Spec, model ranking, and LLM inference operations will appear once registered by the backend.';
      }
    } else if (moduleId === 'agora' && ops.length === 0) {
      pendingBackendNotice =
        'No Agora workflow operations are registered on the backend yet. Messaging and collaboration operations will appear here automatically once registered.';
    }

    return {
      moduleId,
      name: mod.name,
      tagline: mod.tagline,
      accentColor: mod.accentColor,
      operations: ops,
      registeredNodeKinds,
      pendingBackendNotice,
      ...(moduleId === 'techne' ? { excludedCyclicWorkflows } : {}),
    };
  });
}
