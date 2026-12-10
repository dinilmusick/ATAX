/**
 * Unified WorkNode & NodeOrchestrator base service.
 * Consolidates vision, goal, and task models into a single recursive WorkNode hierarchy
 * with bottom-up progress rollup, atomic socket claiming, and automatic background decomposition.
 * Zero external dependencies; works identically in Cloudflare Workers, Node.js, and Express.
 */

import { resolveApplicableConstraints } from './visual-store.mjs';
import { validateDecompositionFlow } from './intelligence-routing.mjs';

const VALID_LEVELS = new Set(['vision', 'goal', 'task']);
const VALID_STATUSES = new Set(['draft', 'decomposing', 'ready', 'in_progress', 'completed', 'blocked', 'failed']);

function randomId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function slugifyKey(level, title, existingKeys) {
  const base = String(title || level)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || level;
  let candidate = `${level}-${base}`;
  let suffix = 2;
  while (existingKeys.has(candidate)) {
    candidate = `${level}-${base.slice(0, 40)}-${suffix++}`;
  }
  return candidate;
}

export function buildNodeTree(nodes = []) {
  const byId = new Map();
  const roots = [];
  for (const raw of nodes) {
    byId.set(raw.id, { ...raw, children: [] });
  }
  for (const node of byId.values()) {
    const parentId = node.parentId ?? node.parent_id ?? null;
    if (parentId && byId.has(parentId)) {
      byId.get(parentId).children.push(node);
    } else {
      roots.push(node);
    }
  }
  return roots;
}

function normalizeNode(row) {
  if (!row || typeof row !== 'object') return null;
  const parentId = row.parentId ?? row.parent_id ?? null;
  const level = row.level;
  const status = row.status;
  return {
    id: String(row.id),
    nodeKey: String(row.nodeKey ?? row.node_key ?? row.id),
    level,
    parentId: parentId ? String(parentId) : null,
    systemKey: String(row.systemKey ?? row.system_key ?? 'atax'),
    title: String(row.title ?? ''),
    description: String(row.description ?? ''),
    status,
    progress: Number(row.progress ?? 0),
    leafTotal: Number(row.leafTotal ?? row.leaf_total ?? 0),
    leafCompleted: Number(row.leafCompleted ?? row.leaf_completed ?? 0),
    autoDecompose: Boolean(row.autoDecompose ?? row.auto_decompose ?? (level !== 'task')),
    isLeaf: Boolean(row.isLeaf ?? row.is_leaf ?? (level === 'task')),
    socketKind: String(row.socketKind ?? row.socket_kind ?? (level === 'task' ? 'execute' : 'decompose')),
    claimToken: row.claimToken ?? row.claim_token ?? null,
    claimedBy: row.claimedBy ?? row.claimed_by ?? null,
    claimedAt: row.claimedAt ?? row.claimed_at ?? null,
    claimExpiresAt: row.claimExpiresAt ?? row.claim_expires_at ?? null,
    result: row.result ?? {},
    evidence: Array.isArray(row.evidence) ? row.evidence : [],
    metadata: row.metadata && typeof row.metadata === 'object' ? row.metadata : {},
    createdBy: String(row.createdBy ?? row.created_by ?? 'mcp'),
    createdAt: String(row.createdAt ?? row.created_at ?? new Date().toISOString()),
    updatedAt: String(row.updatedAt ?? row.updated_at ?? new Date().toISOString()),
    completedAt: row.completedAt ?? row.completed_at ?? null,
  };
}

function normalizeMetrics(raw = {}) {
  return {
    totalNodes: Number(raw.totalNodes ?? raw.total_nodes ?? 0),
    visions: Number(raw.visions ?? 0),
    goals: Number(raw.goals ?? 0),
    tasks: Number(raw.tasks ?? 0),
    readySocketsCount: Number(raw.readySocketsCount ?? raw.ready_sockets_count ?? 0),
    decomposingCount: Number(raw.decomposingCount ?? raw.decomposing_count ?? 0),
    inProgressCount: Number(raw.inProgressCount ?? raw.in_progress_count ?? 0),
    completedCount: Number(raw.completedCount ?? raw.completed_count ?? 0),
    overallProgress: Number(raw.overallProgress ?? raw.overall_progress ?? 0),
  };
}

const PRIORITY_RANK = Object.freeze({ critical: 4, high: 3, medium: 2, normal: 2, low: 1 });

function normalizePriority(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw >= 80) return 'critical';
    if (raw >= 60) return 'high';
    if (raw >= 30) return 'medium';
    return 'low';
  }
  const s = String(raw || '').trim().toLowerCase();
  if (['critical', 'p0', 'urgent'].includes(s)) return 'critical';
  if (['high', 'p1'].includes(s)) return 'high';
  if (['medium', 'normal', 'p2'].includes(s)) return 'medium';
  if (['low', 'p3'].includes(s)) return 'low';
  return 'medium';
}

function extractDependenciesAndBlockers(node, nodesById = new Map()) {
  const meta = node?.metadata && typeof node.metadata === 'object' ? node.metadata : {};
  const rawDeps = Array.isArray(node?.dependencies)
    ? node.dependencies
    : Array.isArray(meta.dependencies)
      ? meta.dependencies
      : Array.isArray(meta.dependsOn)
        ? meta.dependsOn
        : [];
  const rawBlockers = Array.isArray(node?.blockers)
    ? node.blockers
    : Array.isArray(meta.blockers)
      ? meta.blockers
      : [];

  const dependencies = rawDeps.map((d) => (typeof d === 'string' ? d : String(d?.id ?? d?.nodeKey ?? d?.socketId ?? ''))).filter(Boolean);
  const blockers = [];
  for (const b of rawBlockers) {
    if (typeof b === 'string' && b.trim()) {
      blockers.push({ id: b.trim(), status: 'blocked', reason: b.trim() });
    } else if (b && typeof b === 'object') {
      const bStatus = String(b.status || 'blocked').toLowerCase();
      if (bStatus !== 'completed' && bStatus !== 'resolved') {
        blockers.push({
          id: String(b.id ?? b.nodeKey ?? b.reason ?? 'blocker'),
          status: bStatus,
          reason: String(b.reason ?? b.title ?? b.id ?? 'Unresolved blocker'),
        });
      }
    }
  }
  for (const depId of dependencies) {
    const depNode = nodesById.get(depId) || [...nodesById.values()].find((n) => n.nodeKey === depId);
    if (depNode && depNode.status !== 'completed') {
      blockers.push({
        id: depNode.id,
        nodeKey: depNode.nodeKey,
        title: depNode.title,
        status: depNode.status,
        reason: `Waiting on dependency "${depNode.title || depNode.nodeKey}" (${depNode.status})`,
      });
    }
  }
  return { dependencies, blockers };
}

export function isWorkSocketClaimable(node, nowMs = Date.now(), nodesById = new Map()) {
  if (!node || typeof node !== 'object') return false;
  const status = String(node.status || '').trim().toLowerCase();
  if (['blocked', 'completed', 'failed', 'cancelled', 'archived', 'draft'].includes(status)) {
    return false;
  }
  const meta = node.metadata && typeof node.metadata === 'object' ? node.metadata : {};
  const deadlineRaw = node.deadlineAt ?? node.deadline_at ?? meta.deadlineAt ?? meta.deadline_at ?? null;
  if (deadlineRaw && Number.isFinite(Date.parse(String(deadlineRaw))) && Date.parse(String(deadlineRaw)) <= nowMs) {
    return false;
  }
  const { blockers } = extractDependenciesAndBlockers(node, nodesById);
  if (blockers.length > 0) return false;

  if (status === 'ready' || status === 'queued') return true;
  if (status === 'decomposing' && Boolean(node.autoDecompose ?? node.auto_decompose) && !(node.claimToken ?? node.claim_token)) {
    return true;
  }
  const claimExpiresAt = node.claimExpiresAt ?? node.claim_expires_at ?? null;
  if ((status === 'in_progress' || status === 'decomposing') && claimExpiresAt && Date.parse(claimExpiresAt) < nowMs) {
    return true;
  }
  return false;
}

export function reconcileGraphMetrics(nodes = [], readySockets = [], rawMetrics = {}, nowMs = Date.now(), includeSockets = true) {
  const nodesById = new Map();
  for (const n of nodes) {
    if (n && n.id) nodesById.set(n.id, n);
  }
  for (const s of readySockets) {
    if (s && s.id && !nodesById.has(s.id)) nodesById.set(s.id, s);
  }

  const authoritativeReadySockets = includeSockets
    ? readySockets.filter((s) => isWorkSocketClaimable(s, nowMs, nodesById))
    : [];

  const metrics = normalizeMetrics(rawMetrics);
  if (includeSockets) {
    metrics.readySocketsCount = authoritativeReadySockets.length;
  } else if (nodes.length > 0) {
    metrics.readySocketsCount = nodes.filter((n) => isWorkSocketClaimable(n, nowMs, nodesById)).length;
  }
  return { readySockets: authoritativeReadySockets, metrics };
}

export function discoverWorkSocketsProjection({
  rawSockets = [],
  graphNodes = [],
  graphMetrics = null,
  filters = {},
  principal = null,
  nowMs = Date.now(),
} = {}) {
  const nodesById = new Map();
  const normalizedNodes = [];
  for (const raw of graphNodes) {
    const n = raw && raw.nodeKey ? raw : normalizeNode(raw);
    if (n) {
      normalizedNodes.push(n);
      nodesById.set(n.id, n);
    }
  }

  const mergedByKey = new Map();

  for (const n of normalizedNodes) {
    const meta = n.metadata && typeof n.metadata === 'object' ? n.metadata : {};
    const { dependencies, blockers } = extractDependenciesAndBlockers(n, nodesById);
    const claimable = isWorkSocketClaimable(n, nowMs, nodesById);
    const leaseExpired = Boolean(n.claimExpiresAt && Date.parse(n.claimExpiresAt) < nowMs);
    const hasClaim = Boolean(n.claimedBy || n.claimToken || n.claimedAt);
    const isAdminOrOwner = Boolean(
      principal && (
        (Array.isArray(principal.scopes) && principal.scopes.includes('atax:admin')) ||
        (principal.id && n.claimedBy && principal.id === n.claimedBy)
      )
    );
    const domainTags = Array.isArray(meta.domainTags)
      ? meta.domainTags.map(String)
      : Array.isArray(meta.tags)
        ? meta.tags.map(String)
        : [];
    const intelligenceRequirement = meta.intelligenceRequirement && typeof meta.intelligenceRequirement === 'object'
      ? meta.intelligenceRequirement
      : { minimum: Number(meta.minimumIntelligence ?? 0) };
    const priority = normalizePriority(meta.priority ?? n.priority);

    const record = {
      id: n.id,
      socketId: n.id,
      nodeKey: n.nodeKey,
      socketType: n.level,
      level: n.level,
      socketKind: n.socketKind,
      title: n.title,
      description: n.description,
      systemKey: n.systemKey || 'atax',
      status: n.status,
      priority,
      priorityRank: PRIORITY_RANK[priority] ?? 2,
      domainTags,
      dependencies,
      blockers,
      isBlocked: blockers.length > 0 || n.status === 'blocked',
      claimable,
      claim: hasClaim && filters.includeClaims !== false ? {
        claimedBy: n.claimedBy ?? null,
        claimedAt: n.claimedAt ?? null,
        claimExpiresAt: n.claimExpiresAt ?? null,
        leaseExpired,
        ...(isAdminOrOwner && n.claimToken ? { claimToken: n.claimToken } : {}),
      } : null,
      intelligenceRequirement,
      minimumIntelligence: Number(intelligenceRequirement?.minimum ?? 0),
      deadlineAt: meta.deadlineAt ?? meta.deadline_at ?? null,
      parentId: n.parentId ?? null,
      updatedAt: n.updatedAt,
      source: 'work_nodes',
    };
    mergedByKey.set(`${n.level}:${n.id}`, record);
    if (n.nodeKey) mergedByKey.set(`${n.level}:${n.nodeKey}`, record);
  }

  for (const s of (Array.isArray(rawSockets) ? rawSockets : [])) {
    if (!s || typeof s !== 'object') continue;
    const sType = String(s.socket_type ?? s.socketType ?? 'task').toLowerCase();
    const sId = String(s.socket_id ?? s.socketId ?? s.id ?? '');
    if (!sId) continue;
    const lookupKey = `${sType}:${sId}`;
    const existing = mergedByKey.get(lookupKey);
    const meta = s.metadata && typeof s.metadata === 'object' ? s.metadata : {};
    const intelReq = s.intelligence_requirement ?? s.intelligenceRequirement ?? {};
    const minIntel = Number(intelReq?.minimum ?? 0);
    const deadlineAt = s.deadline_at ?? s.deadlineAt ?? null;

    if (existing) {
      existing.intelligenceRequirement = Object.keys(intelReq).length ? intelReq : existing.intelligenceRequirement;
      existing.minimumIntelligence = Math.max(existing.minimumIntelligence, minIntel);
      existing.deadlineAt = deadlineAt ?? existing.deadlineAt;
      existing.source = 'work_nodes+atax_work_sockets';
    } else {
      const status = String(s.status ?? 'ready').toLowerCase();
      const { dependencies, blockers } = extractDependenciesAndBlockers({ metadata: meta, status }, nodesById);
      const claimable = isWorkSocketClaimable({ status, metadata: meta }, nowMs, nodesById);
      const priority = normalizePriority(meta.priority);
      const record = {
        id: sId,
        socketId: sId,
        nodeKey: String(meta.nodeKey ?? sId),
        socketType: sType,
        level: ['vision', 'goal', 'task'].includes(sType) ? sType : 'task',
        socketKind: sType === 'task' ? 'execute' : 'decompose',
        title: String(meta.title ?? sId),
        description: String(meta.description ?? ''),
        systemKey: String(meta.systemKey ?? meta.system ?? 'atax'),
        status,
        priority,
        priorityRank: PRIORITY_RANK[priority] ?? 2,
        domainTags: Array.isArray(meta.domainTags) ? meta.domainTags.map(String) : Array.isArray(meta.tags) ? meta.tags.map(String) : [],
        dependencies,
        blockers,
        isBlocked: blockers.length > 0 || status === 'blocked',
        claimable,
        claim: null,
        intelligenceRequirement: intelReq,
        minimumIntelligence: minIntel,
        deadlineAt,
        parentId: s.parent_socket_id ?? s.parentSocketId ?? null,
        updatedAt: String(s.updated_at ?? s.updatedAt ?? new Date(nowMs).toISOString()),
        source: 'atax_work_sockets',
      };
      mergedByKey.set(lookupKey, record);
    }
  }

  let items = [...new Set(mergedByKey.values())];

  const totalClaimable = items.filter((item) => item.claimable).length;
  const totalBlocked = items.filter((item) => item.isBlocked).length;

  const socketTypeFilter = filters.socketType ? String(filters.socketType).trim().toLowerCase() : null;
  const systemFilter = (filters.systemKey ?? filters.system) ? String(filters.systemKey ?? filters.system).trim().toLowerCase() : null;
  const priorityFilter = filters.priority ? normalizePriority(filters.priority) : null;
  const statusFilter = filters.status ? String(filters.status).trim().toLowerCase() : null;
  const readyOnly = filters.readyOnly !== undefined ? Boolean(filters.readyOnly) : (!statusFilter || statusFilter === 'ready');
  const minIntelFilter = filters.minimumIntelligence !== undefined ? Number(filters.minimumIntelligence) : 0;
  const deadlineBeforeMs = filters.deadlineBefore ? Date.parse(String(filters.deadlineBefore)) : null;
  const domainQuery = (filters.domain ?? filters.context) ? String(filters.domain ?? filters.context).trim().toLowerCase() : null;

  items = items.filter((item) => {
    if (socketTypeFilter && item.socketType !== socketTypeFilter) return false;
    if (systemFilter && item.systemKey.toLowerCase() !== systemFilter) return false;
    if (priorityFilter && item.priority !== priorityFilter) return false;
    if (statusFilter && statusFilter !== 'all') {
      if (statusFilter === 'ready') {
        if (!item.claimable) return false;
      } else if (item.status !== statusFilter) {
        return false;
      }
    } else if (readyOnly && !item.claimable) {
      return false;
    }
    if (minIntelFilter > 0 && item.minimumIntelligence < minIntelFilter) return false;
    if (deadlineBeforeMs && Number.isFinite(deadlineBeforeMs)) {
      if (item.deadlineAt && Date.parse(item.deadlineAt) > deadlineBeforeMs) return false;
    }
    if (domainQuery) {
      const tokens = domainQuery.split(/\s+/).filter(Boolean);
      const haystack = [
        item.title,
        item.description,
        item.systemKey,
        item.nodeKey,
        ...item.domainTags,
      ].join(' ').toLowerCase();
      if (!tokens.some((tok) => haystack.includes(tok))) return false;
    }
    return true;
  });

  items.sort((a, b) => {
    const aHasDeadline = a.deadlineAt ? 0 : 1;
    const bHasDeadline = b.deadlineAt ? 0 : 1;
    if (aHasDeadline !== bHasDeadline) return aHasDeadline - bHasDeadline;
    if (a.deadlineAt && b.deadlineAt) {
      const diff = Date.parse(a.deadlineAt) - Date.parse(b.deadlineAt);
      if (diff !== 0) return diff;
    }
    if (b.priorityRank !== a.priorityRank) return b.priorityRank - a.priorityRank;
    if (b.minimumIntelligence !== a.minimumIntelligence) return b.minimumIntelligence - a.minimumIntelligence;
    return String(a.updatedAt).localeCompare(String(b.updatedAt));
  });

  const total = items.length;
  const limit = Math.min(Math.max(Number(filters.limit ?? 20), 1), 100);
  const offset = Math.max(Number(filters.offset ?? 0), 0);
  const page = items.slice(offset, offset + limit);
  const hasMore = offset + page.length < total;

  return {
    sockets: page,
    total,
    limit,
    offset,
    hasMore,
    nextOffset: hasMore ? offset + page.length : null,
    metrics: {
      ...(graphMetrics ? normalizeMetrics(graphMetrics) : {}),
      readySocketsCount: totalClaimable,
      blockedSocketsCount: totalBlocked,
      matchedSocketsCount: total,
    },
    projectionVersion: 'worksocket-proj-v2',
  };
}

export class NodeOrchestrator {
  /**
   * @param {object} [options]
   * @param {object} [options.db] Optional Supabase Data API ledger client
   * @param {Function} [options.onAutoDecompose] Hook invoked when a vision/goal with autoDecompose=true is upserted
   * @param {Function} [options.onAdminSweep] Hook invoked on adminSweep()
   */
  constructor(options = {}) {
    this.db = options.db ?? null;
    this.onAutoDecompose = typeof options.onAutoDecompose === 'function' ? options.onAutoDecompose : null;
    this.onAdminSweep = typeof options.onAdminSweep === 'function' ? options.onAdminSweep : null;
    this.nodes = new Map();
    this.pendingDecomposeQueue = [];
  }

  _useRemoteRpc() {
    return Boolean(this.db && typeof this.db.rpc === 'function' && !this.db.__isLocalVisualOverlay);
  }

  _resolveConstraintsForNode(node, nodesLookup = this.nodes) {
    if (!node || !node.id) {
      return { ruleSets: [], constraints: [], statements: [] };
    }
    const chain = [];
    const visited = new Set();
    let cur = node;
    while (cur && cur.id && !visited.has(cur.id)) {
      visited.add(cur.id);
      chain.unshift(cur);
      const pid = cur.parentId ?? cur.parent_id ?? null;
      if (!pid) break;
      if (nodesLookup instanceof Map) {
        cur = nodesLookup.get(pid) ?? null;
      } else if (Array.isArray(nodesLookup)) {
        cur = nodesLookup.find((n) => n.id === pid) ?? null;
      } else {
        cur = null;
      }
    }
    const parentScopeKeys = ['visions:root', 'root'];
    for (let i = 0; i < chain.length - 1; i += 1) {
      const ancestor = chain[i];
      if (ancestor?.level && ancestor?.id) {
        parentScopeKeys.push(`visions:${ancestor.level}:${ancestor.id}`);
        parentScopeKeys.push(`${ancestor.level}:${ancestor.id}`);
      }
    }
    const targetScopeKey = `visions:${node.level}:${node.id}`;
    const altTargetScope = `${node.level}:${node.id}`;
    return resolveApplicableConstraints({
      targetScopeKey,
      parentScopeKeys: [...parentScopeKeys, altTargetScope],
      targetNodeId: node.id,
    });
  }

  _isSocketClaimable(node, nowMs = Date.now()) {
    return isWorkSocketClaimable(node, nowMs, this.nodes);
  }

  _rollupParentInMemory(startParentId) {
    let curId = startParentId;
    const rolledUpIds = [];
    while (curId) {
      const parent = this.nodes.get(curId);
      if (!parent) break;
      const children = [...this.nodes.values()].filter((n) => n.parentId === curId);
      if (children.length > 0) {
        let leafTotal = 0;
        let leafCompleted = 0;
        let progressSum = 0;
        let anyInProgress = false;
        let anyDecomposing = false;

        for (const child of children) {
          const grandChildren = [...this.nodes.values()].filter((g) => g.parentId === child.id);
          const childIsLeaf = child.isLeaf || grandChildren.length === 0;
          if (childIsLeaf) {
            leafTotal += 1;
            if (child.status === 'completed') leafCompleted += 1;
          } else {
            leafTotal += child.leafTotal;
            leafCompleted += child.leafCompleted;
          }
          progressSum += child.progress;
          if (child.status === 'in_progress' || child.status === 'completed') anyInProgress = true;
          if (child.status === 'decomposing') anyDecomposing = true;
        }

        let newStatus = 'ready';
        if (leafTotal > 0 && leafCompleted === leafTotal) {
          newStatus = 'completed';
        } else if (anyInProgress) {
          newStatus = 'in_progress';
        } else if (anyDecomposing) {
          newStatus = 'decomposing';
        }

        parent.isLeaf = false;
        parent.leafTotal = leafTotal;
        parent.leafCompleted = leafCompleted;
        parent.progress = leafTotal > 0
          ? Math.round((leafCompleted / leafTotal) * 10000) / 10000
          : Math.round((progressSum / children.length) * 10000) / 10000;
        parent.status = newStatus;
        parent.completedAt = newStatus === 'completed' ? (parent.completedAt || new Date().toISOString()) : null;
        parent.updatedAt = new Date().toISOString();
        rolledUpIds.push(curId);
      }
      curId = parent.parentId;
    }
    return rolledUpIds;
  }

  _computeMetricsInMemory(nowMs = Date.now()) {
    const all = [...this.nodes.values()];
    const roots = all.filter((n) => !n.parentId);
    const overallProgress = roots.length > 0
      ? Math.round((roots.reduce((acc, r) => acc + r.progress, 0) / roots.length) * 10000) / 10000
      : 0;
    return {
      totalNodes: all.length,
      visions: all.filter((n) => n.level === 'vision').length,
      goals: all.filter((n) => n.level === 'goal').length,
      tasks: all.filter((n) => n.level === 'task').length,
      readySocketsCount: all.filter((n) => this._isSocketClaimable(n, nowMs)).length,
      decomposingCount: all.filter((n) => n.status === 'decomposing').length,
      inProgressCount: all.filter((n) => n.status === 'in_progress').length,
      completedCount: all.filter((n) => n.status === 'completed').length,
      overallProgress,
    };
  }

  async _dispatchBackgroundDecomposition(node) {
    if (this.onAutoDecompose) {
      await this.onAutoDecompose(node);
      return true;
    }
    this.pendingDecomposeQueue.push(node.id);
    if (this._useRemoteRpc()) {
      try {
        await this.db.rpc('atax_work_node_admin_sweep_v1', { limit_in: 4 });
      } catch {
        // Non-fatal: trigger remains queued in atax_work_triggers for the 4-hour cron sweep
      }
    }
    return true;
  }

  async upsertNode(input = {}, actorId = 'mcp') {
    const level = String(input.level || 'task').trim().toLowerCase();
    if (!VALID_LEVELS.has(level)) {
      throw new Error(`Invalid WorkNode level: ${level}`);
    }
    if (input.status !== undefined && !VALID_STATUSES.has(String(input.status))) {
      throw new Error(`Invalid WorkNode status: ${input.status}`);
    }
    const autoDecompose = input.autoDecompose !== undefined ? Boolean(input.autoDecompose) : level !== 'task';

    if (this._useRemoteRpc()) {
      const res = await this.db.rpc('atax_work_node_upsert_v1', {
        id_in: input.id ?? null,
        node_key_in: input.nodeKey ?? null,
        level_in: level,
        parent_id_in: input.parentId ?? null,
        system_key_in: input.systemKey ?? 'atax',
        title_in: input.title ?? null,
        description_in: input.description ?? '',
        status_in: input.status ?? null,
        auto_decompose_in: autoDecompose,
        metadata_in: input.metadata ?? {},
        actor_id_in: actorId,
      });
      const node = normalizeNode(res?.node);
      let decompositionDispatched = Boolean(res?.decomposition_dispatched);
      if (node && (node.level === 'vision' || node.level === 'goal') && node.autoDecompose) {
        await this._dispatchBackgroundDecomposition(node);
        decompositionDispatched = true;
      }
      return { node, decompositionDispatched };
    }

    let existing = input.id ? this.nodes.get(input.id) : null;
    if (!existing && input.nodeKey) {
      existing = [...this.nodes.values()].find((n) => n.nodeKey === input.nodeKey) ?? null;
    }

    if (!existing && !String(input.title || '').trim()) {
      throw new Error('title is required when creating a WorkNode');
    }
    if (input.parentId && !this.nodes.has(input.parentId)) {
      throw new Error(`parentId not found: ${input.parentId}`);
    }

    const now = new Date().toISOString();
    let node;
    if (existing) {
      node = {
        ...existing,
        title: input.title ? String(input.title).trim() : existing.title,
        description: input.description !== undefined ? String(input.description) : existing.description,
        parentId: input.parentId !== undefined ? input.parentId : existing.parentId,
        systemKey: input.systemKey ? String(input.systemKey) : existing.systemKey,
        status: input.status ? String(input.status) : existing.status,
        autoDecompose,
        metadata: { ...existing.metadata, ...(input.metadata ?? {}) },
        updatedAt: now,
      };
      if (node.status === 'completed' && node.isLeaf) {
        node.progress = 1.0;
        node.leafTotal = 1;
        node.leafCompleted = 1;
        node.completedAt = node.completedAt || now;
      }
      this.nodes.set(node.id, node);
    } else {
      const existingKeys = new Set([...this.nodes.values()].map((n) => n.nodeKey));
      const isLeaf = level === 'task';
      const socketKind = level === 'task' ? 'execute' : 'decompose';
      const status = input.status
        ? String(input.status)
        : (level === 'vision' || level === 'goal') && autoDecompose
          ? 'decomposing'
          : 'ready';
      node = {
        id: randomId(),
        nodeKey: input.nodeKey ? String(input.nodeKey) : slugifyKey(level, input.title, existingKeys),
        level,
        parentId: input.parentId ?? null,
        systemKey: String(input.systemKey || 'atax'),
        title: String(input.title).trim(),
        description: String(input.description || ''),
        status,
        progress: status === 'completed' ? 1.0 : 0.0,
        leafTotal: isLeaf ? 1 : 0,
        leafCompleted: isLeaf && status === 'completed' ? 1 : 0,
        autoDecompose,
        isLeaf,
        socketKind,
        claimToken: null,
        claimedBy: null,
        claimedAt: null,
        claimExpiresAt: null,
        result: {},
        evidence: [],
        metadata: input.metadata && typeof input.metadata === 'object' ? { ...input.metadata } : {},
        createdBy: actorId,
        createdAt: now,
        updatedAt: now,
        completedAt: status === 'completed' ? now : null,
      };
      this.nodes.set(node.id, node);
    }

    let decompositionDispatched = false;
    if ((node.level === 'vision' || node.level === 'goal') && node.autoDecompose && ['draft', 'decomposing', 'ready'].includes(node.status)) {
      decompositionDispatched = await this._dispatchBackgroundDecomposition(node);
    }

    if (node.parentId) {
      this._rollupParentInMemory(node.parentId);
    }

    return {
      node: this.nodes.get(node.id),
      decompositionDispatched,
    };
  }

  async queryGraph(options = {}) {
    const rootId = options.rootId ?? null;
    const level = options.level ?? null;
    const includeSockets = options.includeSockets !== false;

    if (this._useRemoteRpc()) {
      const res = await this.db.rpc('atax_work_node_query_graph_v1', {
        root_id_in: rootId,
        level_in: level,
        include_sockets_in: includeSockets,
      });
      const nodes = (Array.isArray(res?.nodes) ? res.nodes : []).map(normalizeNode).filter(Boolean);
      const rawReadySockets = (Array.isArray(res?.ready_sockets) ? res.ready_sockets : []).map(normalizeNode).filter(Boolean);
      const reconciled = reconcileGraphMetrics(nodes, rawReadySockets, res?.metrics, Date.now(), includeSockets);
      return {
        nodes,
        tree: buildNodeTree(nodes),
        readySockets: reconciled.readySockets,
        metrics: reconciled.metrics,
      };
    }

    let scoped = [...this.nodes.values()];
    if (rootId) {
      const keep = new Set([rootId]);
      let added = true;
      while (added) {
        added = false;
        for (const n of scoped) {
          if (n.parentId && keep.has(n.parentId) && !keep.has(n.id)) {
            keep.add(n.id);
            added = true;
          }
        }
      }
      scoped = scoped.filter((n) => keep.has(n.id));
    }
    if (level) {
      scoped = scoped.filter((n) => n.level === level);
    }
    const nowMs = Date.now();
    const readySockets = includeSockets
      ? [...this.nodes.values()].filter((n) => this._isSocketClaimable(n, nowMs))
      : [];
    return {
      nodes: scoped,
      tree: buildNodeTree(scoped),
      readySockets,
      metrics: this._computeMetricsInMemory(nowMs),
    };
  }

  async claimSocket(options = {}, actorId = 'mcp') {
    const level = options.level ?? null;
    const socketId = options.socketId ? String(options.socketId).trim() : null;
    const leaseSeconds = Math.min(Math.max(Number(options.leaseSeconds ?? 120), 30), 900);

    if (this._useRemoteRpc()) {
      const res = await this.db.rpc('atax_work_node_claim_socket_v1', {
        actor_id_in: actorId,
        level_in: level,
        lease_seconds_in: leaseSeconds,
      });
      const socket = res?.socket ? normalizeNode(res.socket) : null;
      let resolvedConstraints = { ruleSets: [], constraints: [], statements: [] };
      if (socket) {
        let lookup = this.nodes;
        try {
          const graphRes = await this.db.rpc('atax_work_node_query_graph_v1', {
            root_id_in: null,
            level_in: null,
            include_sockets_in: false,
          });
          if (Array.isArray(graphRes?.nodes)) {
            lookup = graphRes.nodes.map(normalizeNode).filter(Boolean);
          }
        } catch {
          // fallback to in-memory lookup
        }
        resolvedConstraints = this._resolveConstraintsForNode(socket, lookup);
        socket.constraints = resolvedConstraints.statements;
      }
      return {
        claimed: Boolean(res?.claimed),
        socket,
        constraints: resolvedConstraints.statements,
        ruleSets: resolvedConstraints.ruleSets,
        reason: res?.reason ?? null,
      };
    }

    const nowMs = Date.now();
    const levelRank = { task: 0, goal: 1, vision: 2 };
    const candidates = [...this.nodes.values()]
      .filter((n) => (!level || n.level === level) && (!socketId || n.id === socketId || n.nodeKey === socketId) && this._isSocketClaimable(n, nowMs))
      .sort((a, b) => (levelRank[a.level] - levelRank[b.level]) || a.createdAt.localeCompare(b.createdAt));

    const target = candidates[0];
    if (!target) {
      return { claimed: false, socket: null, reason: 'NO_READY_SOCKETS' };
    }

    const token = randomId();
    const claimedAt = new Date(nowMs).toISOString();
    const claimExpiresAt = new Date(nowMs + leaseSeconds * 1000).toISOString();
    target.claimToken = token;
    target.claimedBy = actorId;
    target.claimedAt = claimedAt;
    target.claimExpiresAt = claimExpiresAt;
    target.status = target.socketKind === 'decompose' ? 'decomposing' : 'in_progress';
    target.updatedAt = claimedAt;
    this.nodes.set(target.id, target);

    const claimedSocket = { ...target };
    const resolvedConstraints = this._resolveConstraintsForNode(claimedSocket, this.nodes);
    claimedSocket.constraints = resolvedConstraints.statements;

    return {
      claimed: true,
      socket: claimedSocket,
      constraints: resolvedConstraints.statements,
      ruleSets: resolvedConstraints.ruleSets,
      reason: null,
    };
  }

  async commitSocket(input = {}, actorId = 'mcp') {
    const nodeId = String(input.nodeId || '').trim();
    const claimToken = String(input.claimToken || '').trim();
    if (!nodeId || !claimToken) {
      throw new Error('nodeId and claimToken are required');
    }
    const childNodes = Array.isArray(input.childNodes) ? input.childNodes : [];
    const status = String(input.status || 'completed').trim().toLowerCase();

    if (this._useRemoteRpc()) {
      const res = await this.db.rpc('atax_work_node_commit_socket_v1', {
        node_id_in: nodeId,
        claim_token_in: claimToken,
        actor_id_in: actorId,
        result_in: input.result ?? {},
        evidence_in: Array.isArray(input.evidence) ? input.evidence : [],
        child_nodes_in: childNodes,
        status_in: status,
      });
      return {
        committed: Boolean(res?.committed),
        node: normalizeNode(res?.node),
        createdChildren: (Array.isArray(res?.created_children) ? res.created_children : []).map(normalizeNode).filter(Boolean),
      };
    }

    const node = this.nodes.get(nodeId);
    if (!node) throw new Error(`WorkNode not found: ${nodeId}`);
    if (!node.claimToken || node.claimToken !== claimToken || node.claimedBy !== actorId) {
      throw new Error('Claim not found, expired, or not owned by actor');
    }
    if (node.claimExpiresAt && Date.parse(node.claimExpiresAt) < Date.now()) {
      throw new Error('Claim expired');
    }

    const createdChildren = [];
    if (childNodes.length > 0) {
      if (node.level === 'task') {
        throw new Error('tasks are execution sockets and cannot decompose into child work sockets');
      }
      const expectedChildLevel = node.level === 'vision' ? 'goal' : 'task';
      validateDecompositionFlow(node.level, {
        kind: 'sequence',
        children: childNodes.map((c, idx) => ({
          id: String(c?.id || c?.nodeKey || `child-${idx + 1}`),
          socketType: String(c?.level || c?.socketType || expectedChildLevel).toLowerCase(),
        })),
        edges: [],
      });
      for (const childInput of childNodes) {
        const childLevel = childInput.level || (node.level === 'vision' ? 'goal' : 'task');
        const created = await this.upsertNode(
          {
            ...childInput,
            level: childLevel,
            parentId: node.id,
            systemKey: node.systemKey,
            status: 'ready',
            autoDecompose: childInput.autoDecompose ?? (childLevel !== 'task'),
          },
          actorId
        );
        createdChildren.push(created.node);
      }
      node.claimToken = null;
      node.claimedBy = null;
      node.claimedAt = null;
      node.claimExpiresAt = null;
      node.isLeaf = false;
      node.status = 'ready';
      node.updatedAt = new Date().toISOString();
      this.nodes.set(node.id, node);
      this._rollupParentInMemory(node.id);
    } else {
      if (!['completed', 'blocked', 'failed'].includes(status)) {
        throw new Error(`Invalid commit status: ${status}`);
      }
      const now = new Date().toISOString();
      node.claimToken = null;
      node.claimedBy = null;
      node.claimedAt = null;
      node.claimExpiresAt = null;
      node.result = input.result ?? {};
      node.evidence = Array.isArray(input.evidence) ? input.evidence : [];
      node.status = status;
      node.isLeaf = true;
      node.leafTotal = 1;
      node.leafCompleted = status === 'completed' ? 1 : 0;
      node.progress = status === 'completed' ? 1.0 : node.progress;
      node.completedAt = status === 'completed' ? now : null;
      node.updatedAt = now;
      this.nodes.set(node.id, node);
      if (node.parentId) {
        this._rollupParentInMemory(node.parentId);
      }
    }

    return {
      committed: true,
      node: { ...this.nodes.get(node.id) },
      createdChildren,
    };
  }

  async adminSweep(options = {}) {
    const limit = Math.min(Math.max(Number(options.limit ?? 10), 1), 50);
    if (this.onAdminSweep) {
      const hookRes = await this.onAdminSweep({ limit });
      return { swept: true, limit, ...hookRes };
    }
    if (this._useRemoteRpc()) {
      const res = await this.db.rpc('atax_work_node_admin_sweep_v1', { limit_in: limit });
      return {
        swept: true,
        limit,
        created: Number(res?.created ?? 0),
        effectiveLimit: Number(res?.effective_limit ?? limit),
      };
    }
    const processed = this.pendingDecomposeQueue.splice(0, limit);
    return {
      swept: true,
      limit,
      created: processed.length,
      processedNodeIds: processed,
    };
  }
}

export function createNodeOrchestrator(options = {}) {
  return new NodeOrchestrator(options);
}
