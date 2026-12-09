/**
 * shared/vision-to-system.mjs
 * Pure, deterministic Vision -> System conversion engine.
 *
 * Converts a Vision node (and its nested Goals and Tasks) into a System node
 * (with Subsystems and nested internal Subsystems) directly inside the Visions graph:
 * - Preserves title (name), description (functional description), and typed I/O ports/fields.
 * - Drops runtime Capabilities (`in-cap:*`) and Context (`in-ctx:*`) inputs.
 * - Links a required base repository with selectable `monorepo` or `polyrepo` topology.
 * - Transfers attached capabilities from Vision, Goals, and Tasks into native code asset
 *   manifests targeting the linked repository (or per-subsystem repositories in polyrepo mode).
 */

export const VALID_REPO_TOPOLOGIES = Object.freeze(['monorepo', 'polyrepo']);

export function slugifySegment(value, fallback = 'module') {
  const cleaned = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || fallback;
}

export function normalizeLinkedRepo(input, defaultTopology = 'monorepo') {
  const rawRepo =
    typeof input === 'string'
      ? input
      : input && typeof input === 'object'
        ? input.repository
        : '';
  const repository = String(rawRepo || '').trim();
  if (!repository) {
    throw new Error('A base repository (e.g. owner/repo) is required to convert a Vision into a System.');
  }
  const branch =
    input && typeof input === 'object' && typeof input.branch === 'string' && input.branch.trim()
      ? input.branch.trim().slice(0, 120)
      : 'main';
  const rawTopology =
    input && typeof input === 'object' && typeof input.topology === 'string'
      ? input.topology.trim().toLowerCase()
      : defaultTopology;
  const topology = VALID_REPO_TOPOLOGIES.includes(rawTopology) ? rawTopology : 'monorepo';
  const path =
    input && typeof input === 'object' && typeof input.path === 'string' && input.path.trim()
      ? input.path.trim().replace(/^\/+|\/+$/g, '').slice(0, 240)
      : undefined;

  return {
    repository: repository.slice(0, 240),
    branch,
    topology,
    ...(path ? { path } : {}),
  };
}

function isCapabilityOrContextHandle(handleId) {
  if (!handleId || typeof handleId !== 'string') return false;
  return (
    handleId.startsWith('in-cap') ||
    handleId.startsWith('out-cap') ||
    handleId.startsWith('in-ctx') ||
    handleId.startsWith('out-ctx')
  );
}

function collectCapabilitiesForNode({
  nodeId,
  nodeScopeKey,
  innerScopeKey,
  attachedCapabilities = [],
  customEdges = [],
  capabilitiesCatalog = [],
  targetRepo,
  targetBasePath,
}) {
  const byKey = new Map();
  const matchedAttachedIds = new Set();

  const capCatalogById = new Map();
  const capCatalogBySlug = new Map();
  for (const cap of Array.isArray(capabilitiesCatalog) ? capabilitiesCatalog : []) {
    if (!cap || typeof cap !== 'object') continue;
    if (cap.id) capCatalogById.set(String(cap.id), cap);
    if (cap.slug) capCatalogBySlug.set(String(cap.slug).toLowerCase(), cap);
  }

  const attachedById = new Map();
  for (const ac of Array.isArray(attachedCapabilities) ? attachedCapabilities : []) {
    if (!ac || typeof ac !== 'object' || !ac.id) continue;
    attachedById.set(String(ac.id), ac);
  }

  const addAttached = (ac) => {
    if (!ac) return;
    matchedAttachedIds.add(ac.id);
    const slug = slugifySegment(ac.targetSlug || ac.title || ac.targetId, 'capability');
    const dedupeKey = `${ac.targetId || slug}`.toLowerCase();
    if (byKey.has(dedupeKey)) return;

    const catalogMatch =
      capCatalogById.get(String(ac.targetId || '')) ||
      capCatalogBySlug.get(String(ac.targetSlug || slug).toLowerCase()) ||
      null;

    const basePrefix = targetBasePath ? `${targetBasePath.replace(/\/+$/g, '')}/` : '';
    const targetPath = `${basePrefix}capabilities/${slug}`;

    byKey.set(dedupeKey, {
      id: `native-cap-${slug}-${slugifySegment(nodeId, 'node').slice(0, 12)}`,
      capabilityId: String(ac.targetId || slug),
      capabilitySlug: String(ac.targetSlug || slug),
      title: String(ac.title || catalogMatch?.name || slug),
      description: String(ac.description || catalogMatch?.description || ''),
      kind: ac.kind === 'workflow' ? 'workflow' : 'capability',
      sourceNodeId: nodeId,
      targetRepo,
      targetPath,
      transferStatus: 'manifest_ready',
      assets: {
        scripts: Array.isArray(catalogMatch?.scripts)
          ? catalogMatch.scripts.map((s) => ({ name: s.name, path: s.path, runtime: s.runtime || null }))
          : [],
        repos: Array.isArray(catalogMatch?.repos)
          ? catalogMatch.repos.map((r) => ({ repository: r.repository, branch: r.branch || 'main', path: r.path || null }))
          : [],
        endpoints: Array.isArray(catalogMatch?.endpoints)
          ? catalogMatch.endpoints.map((ep) => ({ name: ep.name, method: ep.method, urlTemplate: ep.urlTemplate }))
          : [],
      },
    });
  };

  const addAmbientCapability = (rawSourceId) => {
    const cleanSlug = String(rawSourceId || '').replace(/^semcap:/i, '').trim().toLowerCase();
    if (!cleanSlug) return;
    const catalogMatch =
      capCatalogBySlug.get(cleanSlug) ||
      capCatalogById.get(cleanSlug) ||
      null;
    const slug = slugifySegment(catalogMatch?.slug || cleanSlug, 'capability');
    const dedupeKey = `${catalogMatch?.id || slug}`.toLowerCase();
    if (byKey.has(dedupeKey)) return;
    const basePrefix = targetBasePath ? `${targetBasePath.replace(/\/+$/g, '')}/` : '';
    const targetPath = `${basePrefix}capabilities/${slug}`;
    byKey.set(dedupeKey, {
      id: `native-cap-${slug}-${slugifySegment(nodeId, 'node').slice(0, 12)}`,
      capabilityId: String(catalogMatch?.id || slug),
      capabilitySlug: String(catalogMatch?.slug || slug),
      title: String(catalogMatch?.name || slug),
      description: String(catalogMatch?.description || ''),
      kind: 'capability',
      sourceNodeId: nodeId,
      targetRepo,
      targetPath,
      transferStatus: 'manifest_ready',
      assets: {
        scripts: Array.isArray(catalogMatch?.scripts)
          ? catalogMatch.scripts.map((s) => ({ name: s.name, path: s.path, runtime: s.runtime || null }))
          : [],
        repos: Array.isArray(catalogMatch?.repos)
          ? catalogMatch.repos.map((r) => ({ repository: r.repository, branch: r.branch || 'main', path: r.path || null }))
          : [],
        endpoints: Array.isArray(catalogMatch?.endpoints)
          ? catalogMatch.endpoints.map((ep) => ({ name: ep.name, method: ep.method, urlTemplate: ep.urlTemplate }))
          : [],
      },
    });
  };

  // 1. Capabilities wired directly into this node's `in-cap:*` handle (both attachedCapabilities & ambient proximity `semcap:*`)
  for (const edge of Array.isArray(customEdges) ? customEdges : []) {
    if (!edge || edge.target !== nodeId) continue;
    if (edge.scopeKey && nodeScopeKey && edge.scopeKey !== nodeScopeKey) continue;
    if (
      (typeof edge.targetHandle === 'string' && edge.targetHandle.startsWith('in-cap')) ||
      String(edge.id || '').startsWith('auto-prox-cap:')
    ) {
      const ac = attachedById.get(edge.source);
      if (ac) {
        addAttached(ac);
      } else if (String(edge.source || '').startsWith('semcap:')) {
        addAmbientCapability(edge.source);
      }
    }
  }

  // 2. Capabilities attached inside this node's inner scope (not wired to a child node)
  if (innerScopeKey) {
    const childWiredSourceIds = new Set(
      (Array.isArray(customEdges) ? customEdges : [])
        .filter((e) => e && e.scopeKey === innerScopeKey && typeof e.targetHandle === 'string' && e.targetHandle.startsWith('in-cap'))
        .map((e) => e.source)
    );
    for (const ac of Array.isArray(attachedCapabilities) ? attachedCapabilities : []) {
      if (ac && ac.scopeKey === innerScopeKey && !childWiredSourceIds.has(ac.id)) {
        addAttached(ac);
      }
    }
  }

  return {
    transferredCapabilities: Array.from(byKey.values()),
    matchedAttachedIds: Array.from(matchedAttachedIds),
  };
}

/**
 * Converts a Vision node and its nested Goals and Tasks into a System node with
 * Subsystems (from Goals) and nested internal Subsystems (from Tasks).
 */
export function convertVisionHierarchyToSystem({
  vision,
  goals = [],
  tasks = [],
  attachedCapabilities = [],
  customEdges = [],
  capabilitiesCatalog = [],
  linkedRepo,
  subsystemRepoOverrides = {},
  sourceScopeKey,
  targetScopeKey,
  autoCreateInAtaxAccount = false,
  ataxGitHubAccount = null,
  idPrefix,
}) {
  if (!vision || typeof vision !== 'object' || !vision.id) {
    throw new Error('A valid Vision node is required for conversion.');
  }

  const effectiveSourceScope = String(sourceScopeKey || vision.scopeKey || 'visions:root').trim() || 'visions:root';
  const effectiveTargetScope = String(targetScopeKey || effectiveSourceScope).trim() || 'visions:root';
  const systemId = idPrefix
    ? `sys-${slugifySegment(idPrefix, 'app')}`
    : `sys-from-${slugifySegment(vision.id, 'vision')}-${Date.now().toString(36)}`;
  const systemSlug = slugifySegment(vision.title || vision.readableKey || vision.id, 'system');
  const systemKey = `SYS-${systemSlug.toUpperCase().slice(0, 18)}`;

  const hasExplicitRepo =
    (typeof linkedRepo === 'string' && linkedRepo.trim().length > 0) ||
    (linkedRepo && typeof linkedRepo === 'object' && typeof linkedRepo.repository === 'string' && linkedRepo.repository.trim().length > 0);

  let normalizedBaseRepo;
  let managedAsAtaxCapability = false;
  if (hasExplicitRepo) {
    normalizedBaseRepo = normalizeLinkedRepo(linkedRepo);
  } else if (autoCreateInAtaxAccount) {
    const owner = String(ataxGitHubAccount?.owner || '').trim();
    const alias = String(ataxGitHubAccount?.alias || '').trim();
    if (!owner || !alias) {
      throw new Error(
        'No ATAX Storage GitHub Account is configured yet. Please designate a dedicated GitHub account in Settings (or pass an explicit linkedRepo for an external app).'
      );
    }
    const topology =
      linkedRepo && typeof linkedRepo === 'object' && VALID_REPO_TOPOLOGIES.includes(String(linkedRepo.topology || '').toLowerCase())
        ? String(linkedRepo.topology).toLowerCase()
        : 'monorepo';
    normalizedBaseRepo = normalizeLinkedRepo({
      repository: `${owner}/atax-sys-${systemSlug}`,
      branch: (linkedRepo && typeof linkedRepo === 'object' && linkedRepo.branch) || 'main',
      topology,
      ...(linkedRepo && typeof linkedRepo === 'object' && linkedRepo.path ? { path: linkedRepo.path } : {}),
    });
    managedAsAtaxCapability = true;
  } else {
    throw new Error(
      'A base repository (e.g. owner/repo) is required to convert a Vision into a System — or enable autoCreateInAtaxAccount to store it as a reusable capability repo in your ATAX GitHub Account.'
    );
  }

  const visionCaps = collectCapabilitiesForNode({
    nodeId: vision.id,
    nodeScopeKey: effectiveSourceScope,
    innerScopeKey: `visions:vision:${vision.id}`,
    attachedCapabilities,
    customEdges,
    capabilitiesCatalog,
    targetRepo: normalizedBaseRepo.repository,
    targetBasePath: normalizedBaseRepo.path || '',
  });

  const systemNode = {
    id: systemId,
    scopeKey: effectiveTargetScope,
    domainKind: 'system',
    parentId: null,
    inputType: vision.inputType || 'string',
    outputType: vision.outputType || 'string',
    inputFields: Array.isArray(vision.inputFields) ? vision.inputFields : [],
    outputFields: Array.isArray(vision.outputFields) ? vision.outputFields : [],
    readableKey: systemKey,
    title: String(vision.title || 'Converted System').trim(),
    description: String(vision.description || '').trim(),
    status: 'active',
    subtitle: managedAsAtaxCapability
      ? 'atax-capability-system'
      : normalizedBaseRepo.topology === 'polyrepo'
        ? 'polyrepo-app'
        : 'monorepo-app',
    x: Math.round(vision.position?.x ?? vision.x ?? 240),
    y: Math.round(vision.position?.y ?? vision.y ?? 240),
    linkedRepo: normalizedBaseRepo,
    managedAsAtaxCapability,
    ...(managedAsAtaxCapability && ataxGitHubAccount?.alias ? { storageAccountAlias: ataxGitHubAccount.alias } : {}),
    convertedFromVisionId: vision.id,
    convertedFromKind: 'vision',
    subsystemRole: 'service',
    transferredCapabilities: visionCaps.transferredCapabilities,
    ...(Array.isArray(vision.domainTags) && vision.domainTags.length > 0
      ? { domainTags: [...vision.domainTags] }
      : {}),
  };

  const idMap = new Map([[vision.id, systemId]]);
  const scopeMap = new Map([
    [`visions:vision:${vision.id}`, `visions:system:${systemId}`],
  ]);
  const removedAttachedIds = new Set(visionCaps.matchedAttachedIds);

  const visionGoals = (Array.isArray(goals) ? goals : []).filter(
    (g) => g && g.visionId === vision.id
  );
  const subsystemNodes = [];
  const nestedSubsystemNodes = [];

  visionGoals.forEach((goal, gIdx) => {
    const subId = `sub-${slugifySegment(goal.id, `g${gIdx + 1}`)}-${Date.now().toString(36)}-${gIdx}`;
    const goalSlug = slugifySegment(goal.title || goal.readableKey || goal.id, `service-${gIdx + 1}`);
    idMap.set(goal.id, subId);
    scopeMap.set(`visions:goal:${goal.id}`, `visions:subsystem:${subId}`);

    const overrideRepo = subsystemRepoOverrides?.[goal.id];
    const subLinkedRepo =
      normalizedBaseRepo.topology === 'polyrepo' && overrideRepo && String(overrideRepo).trim()
        ? normalizeLinkedRepo({ repository: String(overrideRepo).trim(), branch: normalizedBaseRepo.branch, topology: 'polyrepo' })
        : {
            repository: normalizedBaseRepo.repository,
            branch: normalizedBaseRepo.branch,
            topology: normalizedBaseRepo.topology,
            path: normalizedBaseRepo.path
              ? `${normalizedBaseRepo.path}/services/${goalSlug}`
              : `services/${goalSlug}`,
          };

    const goalCaps = collectCapabilitiesForNode({
      nodeId: goal.id,
      nodeScopeKey: `visions:vision:${vision.id}`,
      innerScopeKey: `visions:goal:${goal.id}`,
      attachedCapabilities,
      customEdges,
      capabilitiesCatalog,
      targetRepo: subLinkedRepo.repository,
      targetBasePath: subLinkedRepo.path || '',
    });
    for (const acId of goalCaps.matchedAttachedIds) removedAttachedIds.add(acId);

    const subNode = {
      id: subId,
      scopeKey: `visions:system:${systemId}`,
      domainKind: 'subsystem',
      parentId: systemId,
      inputType: goal.inputType || 'string',
      outputType: goal.outputType || 'string',
      inputFields: Array.isArray(goal.inputFields) ? goal.inputFields : [],
      outputFields: Array.isArray(goal.outputFields) ? goal.outputFields : [],
      readableKey: `SUB-${goalSlug.toUpperCase().slice(0, 16)}`,
      title: String(goal.title || `Subsystem ${gIdx + 1}`).trim(),
      description: String(goal.description || '').trim(),
      status: 'active',
      subtitle: 'microservice',
      x: Math.round(goal.position?.x ?? goal.x ?? 80 + (gIdx % 3) * 340),
      y: Math.round(goal.position?.y ?? goal.y ?? 80 + Math.floor(gIdx / 3) * 180),
      linkedRepo: subLinkedRepo,
      convertedFromVisionId: vision.id,
      convertedFromKind: 'goal',
      subsystemRole: 'service',
      transferredCapabilities: goalCaps.transferredCapabilities,
      ...(Array.isArray(goal.domainTags) && goal.domainTags.length > 0
        ? { domainTags: [...goal.domainTags] }
        : {}),
    };
    subsystemNodes.push(subNode);

    const goalTasks = (Array.isArray(tasks) ? tasks : []).filter(
      (t) => t && t.goalId === goal.id
    );
    goalTasks.forEach((task, tIdx) => {
      const nestedId = `sub-int-${slugifySegment(task.id, `t${tIdx + 1}`)}-${Date.now().toString(36)}-${gIdx}-${tIdx}`;
      const taskSlug = slugifySegment(task.title || task.readableKey || task.id, `module-${tIdx + 1}`);
      idMap.set(task.id, nestedId);
      scopeMap.set(`visions:task:${task.id}`, `visions:subsystem:${nestedId}`);

      const taskOverrideRepo = subsystemRepoOverrides?.[task.id];
      const nestedLinkedRepo =
        normalizedBaseRepo.topology === 'polyrepo' && taskOverrideRepo && String(taskOverrideRepo).trim()
          ? normalizeLinkedRepo({ repository: String(taskOverrideRepo).trim(), branch: normalizedBaseRepo.branch, topology: 'polyrepo' })
          : {
              repository: subLinkedRepo.repository,
              branch: subLinkedRepo.branch,
              topology: subLinkedRepo.topology,
              path: subLinkedRepo.path
                ? `${subLinkedRepo.path}/modules/${taskSlug}`
                : `modules/${taskSlug}`,
            };

      const taskCaps = collectCapabilitiesForNode({
        nodeId: task.id,
        nodeScopeKey: `visions:goal:${goal.id}`,
        innerScopeKey: `visions:task:${task.id}`,
        attachedCapabilities,
        customEdges,
        capabilitiesCatalog,
        targetRepo: nestedLinkedRepo.repository,
        targetBasePath: nestedLinkedRepo.path || '',
      });
      for (const acId of taskCaps.matchedAttachedIds) removedAttachedIds.add(acId);

      nestedSubsystemNodes.push({
        id: nestedId,
        scopeKey: `visions:subsystem:${subId}`,
        domainKind: 'subsystem',
        parentId: subId,
        inputType: task.inputType || 'string',
        outputType: task.outputType || 'string',
        inputFields: Array.isArray(task.inputFields) ? task.inputFields : [],
        outputFields: Array.isArray(task.outputFields) ? task.outputFields : [],
        readableKey: `MOD-${taskSlug.toUpperCase().slice(0, 16)}`,
        title: String(task.title || `Internal Subsystem ${tIdx + 1}`).trim(),
        description: String(task.description || '').trim(),
        status: 'active',
        subtitle: 'internal_subsystem',
        x: Math.round(task.position?.x ?? task.x ?? 80 + (tIdx % 3) * 320),
        y: Math.round(task.position?.y ?? task.y ?? 80 + Math.floor(tIdx / 3) * 160),
        linkedRepo: nestedLinkedRepo,
        convertedFromVisionId: vision.id,
        convertedFromKind: 'task',
        subsystemRole: 'internal_subsystem',
        transferredCapabilities: taskCaps.transferredCapabilities,
        ...(Array.isArray(task.domainTags) && task.domainTags.length > 0
          ? { domainTags: [...task.domainTags] }
          : {}),
      });
    });
  });

  // Remap typed edges and drop capability/context wires targeting converted nodes
  const remappedEdges = [];
  const removedEdgeIds = [];
  for (const edge of Array.isArray(customEdges) ? customEdges : []) {
    if (!edge || !edge.id) continue;
    const srcConverted = idMap.has(edge.source);
    const tgtConverted = idMap.has(edge.target);
    const scopeConverted = scopeMap.has(edge.scopeKey);
    if (!srcConverted && !tgtConverted && !scopeConverted) continue;

    // Drop capability and context inputs/outputs on converted System/Subsystems
    if (
      (tgtConverted && isCapabilityOrContextHandle(edge.targetHandle)) ||
      (srcConverted && isCapabilityOrContextHandle(edge.sourceHandle)) ||
      removedAttachedIds.has(edge.source) ||
      removedAttachedIds.has(edge.target)
    ) {
      removedEdgeIds.push(edge.id);
      continue;
    }

    const nextSource = idMap.get(edge.source) || edge.source;
    const nextTarget = idMap.get(edge.target) || edge.target;
    const nextScope = scopeMap.get(edge.scopeKey) || edge.scopeKey;
    removedEdgeIds.push(edge.id);
    remappedEdges.push({
      ...edge,
      id: `cedge-sys-${slugifySegment(edge.id, 'edge')}-${Date.now().toString(36)}`,
      scopeKey: nextScope,
      source: nextSource,
      target: nextTarget,
    });
  }

  const allNodes = [systemNode, ...subsystemNodes, ...nestedSubsystemNodes];
  const capabilityTransferManifest = allNodes.flatMap((n) =>
    (n.transferredCapabilities || []).map((cap) => ({
      ...cap,
      targetNodeId: n.id,
      targetNodeTitle: n.title,
      targetNodeKind: n.domainKind,
    }))
  );

  // When stored in the ATAX GitHub Account (not explicitly linked to an external app repo),
  // produce standard Capability Ledger entries so Systems & Subsystems sync back into ATAX as reusable global capabilities.
  const generatedCapabilityEntries = managedAsAtaxCapability
    ? [systemNode, ...subsystemNodes].map((node) => {
        const capSlug = slugifySegment(
          `${node.domainKind === 'system' ? 'sys' : 'sub'}-${node.title || node.readableKey || node.id}`,
          'capability'
        );
        return {
          slug: capSlug,
          name: node.title,
          description:
            node.description ||
            `Reusable ${node.domainKind} capability generated from Vision "${systemNode.title}".`,
          status: 'active',
          tags: Array.isArray(node.domainTags) ? [...node.domainTags] : [],
          sourceSystemId: systemNode.id,
          sourceNodeId: node.id,
          sourceNodeKind: node.domainKind,
          storageAccountAlias: ataxGitHubAccount?.alias || null,
          repos: node.linkedRepo
            ? [
                {
                  repository: node.linkedRepo.repository,
                  branch: node.linkedRepo.branch || 'main',
                  ...(node.linkedRepo.path ? { path: node.linkedRepo.path } : {}),
                  role: node.domainKind,
                },
              ]
            : [],
          metadata: {
            managedAsAtaxCapability: true,
            convertedFromVisionId: vision.id,
            readableKey: node.readableKey,
            transferredCapabilityCount: (node.transferredCapabilities || []).length,
          },
        };
      })
    : [];

  return {
    systemNode,
    subsystemNodes,
    nestedSubsystemNodes,
    allNodes,
    idMap: Object.fromEntries(idMap.entries()),
    scopeMap: Object.fromEntries(scopeMap.entries()),
    remappedEdges,
    removedEdgeIds,
    removedAttachedCapabilityIds: Array.from(removedAttachedIds),
    capabilityTransferManifest,
    managedAsAtaxCapability,
    generatedCapabilityEntries,
  };
}

export const DEFAULT_ATAX_SKILLS_ONLY_REPO = 'atax-skills-capabilities';
export const DEFAULT_ATAX_CAPABILITIES_REPO = 'atax-capabilities';

/**
 * Classifies a capability for clean 2-repo storage in the designated ATAX GitHub Account:
 * - 'skills_only' -> `atax-skills-capabilities` (capabilities that only contain skills, no scripts/repos/endpoints/mcpServers)
 * - 'full'        -> `atax-capabilities` (capabilities with repos, scripts, API endpoints, MCP servers, or capability workflows)
 */
export function classifyCapabilityForAtaxRepo(capability = {}) {
  const hasScripts = Array.isArray(capability.scripts) && capability.scripts.length > 0;
  const hasRepos = Array.isArray(capability.repos) && capability.repos.length > 0;
  const hasEndpoints =
    Array.isArray(capability.endpoints) &&
    capability.endpoints.some(
      (ep) =>
        ep &&
        ep.endpointRole !== 'definition' &&
        (Boolean(ep.urlTemplate && String(ep.urlTemplate).trim()) ||
          (ep.executionKind && ep.executionKind !== 'none'))
    );
  const hasMcpServers = Array.isArray(capability.mcpServers) && capability.mcpServers.length > 0;
  const hasServices = Array.isArray(capability.services) && capability.services.length > 0;
  const isWorkflow = capability.kind === 'workflow' || Boolean(capability.sourceTaskId);

  if (hasScripts || hasRepos || hasEndpoints || hasMcpServers || hasServices || isWorkflow) {
    return 'full';
  }
  return 'skills_only';
}

/**
 * Builds the deterministic backup manifest for the designated ATAX Storage GitHub Account.
 */
export function buildAtaxCapabilityRepoPlan({
  capabilities = [],
  workflows = [],
  ataxGitHubAccount = null,
}) {
  const alias = String(ataxGitHubAccount?.alias || '').trim() || null;
  const owner = String(ataxGitHubAccount?.owner || '').trim() || null;
  const skillsOnlyRepoName = String(ataxGitHubAccount?.skillsOnlyRepo || DEFAULT_ATAX_SKILLS_ONLY_REPO).trim();
  const capabilitiesRepoName = String(ataxGitHubAccount?.capabilitiesRepo || DEFAULT_ATAX_CAPABILITIES_REPO).trim();
  const configured = Boolean(alias && owner);

  const skillsOnlyItems = [];
  const fullCapabilityItems = [];

  for (const cap of Array.isArray(capabilities) ? capabilities : []) {
    if (!cap || typeof cap !== 'object') continue;
    const slug = slugifySegment(cap.slug || cap.name || cap.id, 'capability');
    const bucket = classifyCapabilityForAtaxRepo(cap);
    const entry = {
      id: cap.id || slug,
      slug,
      name: cap.name || slug,
      bucket,
      targetRepo: configured
        ? `${owner}/${bucket === 'skills_only' ? skillsOnlyRepoName : capabilitiesRepoName}`
        : bucket === 'skills_only'
          ? skillsOnlyRepoName
          : capabilitiesRepoName,
      manifestPath: `capabilities/${slug}/capability.json`,
      readmePath: `capabilities/${slug}/README.md`,
    };
    if (bucket === 'skills_only') skillsOnlyItems.push(entry);
    else fullCapabilityItems.push(entry);
  }

  const workflowItems = (Array.isArray(workflows) ? workflows : [])
    .filter((w) => w && typeof w === 'object' && w.id)
    .map((w) => {
      const slug = slugifySegment(w.name || w.id, 'workflow');
      return {
        id: w.id,
        slug,
        name: w.name || w.id,
        sourceTaskId: w.sourceTaskId || null,
        bucket: 'full',
        targetRepo: configured ? `${owner}/${capabilitiesRepoName}` : capabilitiesRepoName,
        manifestPath: `workflows/${slug}/workflow.json`,
      };
    });

  return {
    configured,
    accountAlias: alias,
    owner,
    repositories: {
      skillsOnly: {
        name: skillsOnlyRepoName,
        fullName: configured ? `${owner}/${skillsOnlyRepoName}` : null,
        count: skillsOnlyItems.length,
        items: skillsOnlyItems,
      },
      fullCapabilities: {
        name: capabilitiesRepoName,
        fullName: configured ? `${owner}/${capabilitiesRepoName}` : null,
        count: fullCapabilityItems.length + workflowItems.length,
        capabilities: fullCapabilityItems,
        workflows: workflowItems,
      },
    },
  };
}
