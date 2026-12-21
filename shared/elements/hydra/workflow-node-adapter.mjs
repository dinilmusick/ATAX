/**
 * Hydra — Module-Owned Techne Workflow Node Extension & Runtime Adapter.
 *
 * Aligns Hydra storage/repository/artifact operations (`hydra_drive`) with the
 * canonical ATAX 3.0 Techne Workflow extension contract while preserving strict
 * Hydra module ownership, mandatory Primary Hydrive routing, H3 zero-credential
 * invariants, and typed port compatibility.
 *
 * Runtime-agnostic (Cloudflare Workers + Node + Browser).
 */

import {
  HYDRA_ASSET_KINDS,
  HYDRA_AUTO_BACKUP_POLICY,
  HYDRA_CATEGORIES,
  HYDRA_DRIVE_NODE_KIND,
  HYDRA_DRIVE_OPERATIONS,
  HYDRA_MANDATORY_INVARIANTS,
  HYDRA_PRIMARY_DRIVE_ALIAS,
  classifyHydraAsset,
  hasForbiddenHydraCredentials,
  resolveMandatoryDriveAlias,
  validateHydraDriveNode,
} from './contract.mjs';

export const HYDRA_WORKFLOW_EXTENSION_VERSION = '3.0.0';

export const HYDRA_WORKFLOW_OPERATION_SPECS = Object.freeze({
  overview: Object.freeze({
    operation: 'overview',
    toolName: 'atax_hydra_overview',
    httpMethod: 'GET',
    httpPath: '/api/hydra/overview',
    mutating: false,
    requiresConfirmation: false,
    requiredAnyFields: Object.freeze([]),
    emits: Object.freeze(['hydra_asset']),
    description: 'Inspect Primary Hydrive topology, shard health, mirror compliance, and capacity summary.',
  }),
  read: Object.freeze({
    operation: 'read',
    toolName: 'atax_hydra_asset_read',
    httpMethod: 'GET',
    httpPath: '/api/hydra/assets/read',
    mutating: false,
    requiresConfirmation: false,
    requiredAnyFields: Object.freeze(['logicalPath', 'assetId']),
    emits: Object.freeze(['hydra_asset', 'hydra_file', 'hydra_document', 'hydra_script', 'hydra_media', 'hydra_database']),
    description: 'Read a Hydrive asset by logicalPath or assetId with automatic self-healing failover.',
  }),
  write: Object.freeze({
    operation: 'write',
    toolName: 'atax_hydra_asset_write',
    httpMethod: 'POST',
    httpPath: '/api/hydra/assets',
    mutating: true,
    requiresConfirmation: true,
    requiredAnyFields: Object.freeze(['logicalPath']),
    emits: Object.freeze(['hydra_asset', 'hydra_repo', 'hydra_folder', 'hydra_file', 'hydra_script', 'hydra_media', 'hydra_document', 'hydra_database']),
    description: 'Write an asset to Primary Hydrive with automatic shard classification and deterministic mirror replication.',
  }),
  list: Object.freeze({
    operation: 'list',
    toolName: 'atax_hydra_asset_list',
    httpMethod: 'GET',
    httpPath: '/api/hydra/assets',
    mutating: false,
    requiresConfirmation: false,
    requiredAnyFields: Object.freeze([]),
    emits: Object.freeze(['hydra_asset', 'hydra_folder']),
    description: 'List Hydrive assets filtered by category, pathPrefix, or tombstone status.',
  }),
  search: Object.freeze({
    operation: 'search',
    toolName: 'atax_hydra_asset_search',
    httpMethod: 'GET',
    httpPath: '/api/hydra/assets/search',
    mutating: false,
    requiresConfirmation: false,
    requiredAnyFields: Object.freeze([]),
    emits: Object.freeze(['hydra_asset', 'hydra_repo', 'hydra_folder', 'hydra_file', 'hydra_script', 'hydra_document', 'hydra_media']),
    description: 'Fuzzy/similarity search across Hydrive assets, repos, folders, scripts, and documents.',
  }),
  delete: Object.freeze({
    operation: 'delete',
    toolName: 'atax_hydra_asset_delete',
    httpMethod: 'DELETE',
    httpPath: '/api/hydra/assets/:assetId',
    mutating: true,
    requiresConfirmation: true,
    requiredAnyFields: Object.freeze(['assetId', 'logicalPath']),
    emits: Object.freeze(['hydra_asset']),
    description: 'Safely tombstone a Hydrive asset within the configured retention window.',
  }),
  restore: Object.freeze({
    operation: 'restore',
    toolName: 'atax_hydra_asset_restore',
    httpMethod: 'POST',
    httpPath: '/api/hydra/assets/:assetId/restore',
    mutating: true,
    requiresConfirmation: true,
    requiredAnyFields: Object.freeze(['assetId', 'logicalPath']),
    emits: Object.freeze(['hydra_asset']),
    description: 'Restore a tombstoned Hydrive asset from primary or mirror replicas.',
  }),
  sync: Object.freeze({
    operation: 'sync',
    toolName: 'atax_hydra_sync',
    httpMethod: 'POST',
    httpPath: '/api/hydra/sync',
    mutating: true,
    requiresConfirmation: true,
    requiredAnyFields: Object.freeze([]),
    emits: Object.freeze(['hydra_asset']),
    description: 'Trigger Hydrive primary-to-mirror synchronization and replication verification.',
  }),
  preview_onboarding: Object.freeze({
    operation: 'preview_onboarding',
    toolName: 'atax_hydra_overview',
    httpMethod: 'POST',
    httpPath: '/api/hydra/onboarding/preview',
    mutating: false,
    requiresConfirmation: false,
    requiredAnyFields: Object.freeze([]),
    emits: Object.freeze(['hydra_asset']),
    description: 'Preview automatic storage provider onboarding and lane assignments without mutating shards.',
  }),
  reconcile_accounts: Object.freeze({
    operation: 'reconcile_accounts',
    toolName: 'atax_hydra_sync',
    httpMethod: 'POST',
    httpPath: '/api/hydra/onboarding/reconcile',
    mutating: true,
    requiresConfirmation: true,
    requiredAnyFields: Object.freeze([]),
    emits: Object.freeze(['hydra_asset']),
    description: 'Discover storage resources across connected Vault accounts and auto-provision Hydra shards.',
  }),
  backfill: Object.freeze({
    operation: 'backfill',
    toolName: 'atax_hydra_sync',
    httpMethod: 'POST',
    httpPath: '/api/hydra/backfill',
    mutating: true,
    requiresConfirmation: true,
    requiredAnyFields: Object.freeze([]),
    emits: Object.freeze(['hydra_asset']),
    description: 'Backfill existing verified assets onto a newly onboarded mirror lane.',
  }),
  rebalance: Object.freeze({
    operation: 'rebalance',
    toolName: 'atax_hydra_sync',
    httpMethod: 'POST',
    httpPath: '/api/hydra/rebalance',
    mutating: true,
    requiresConfirmation: true,
    requiredAnyFields: Object.freeze([]),
    emits: Object.freeze(['hydra_asset']),
    description: 'Rebalance mirror placements safely via copy -> verify -> persist -> retire.',
  }),
  verify: Object.freeze({
    operation: 'verify',
    toolName: 'atax_hydra_sync',
    httpMethod: 'POST',
    httpPath: '/api/hydra/verify',
    mutating: false,
    requiresConfirmation: false,
    requiredAnyFields: Object.freeze([]),
    emits: Object.freeze(['hydra_asset']),
    description: 'Independently verify backup integrity across Primary and all Mirror lanes.',
  }),
  lane_health: Object.freeze({
    operation: 'lane_health',
    toolName: 'atax_hydra_overview',
    httpMethod: 'GET',
    httpPath: '/api/hydra/lanes',
    mutating: false,
    requiresConfirmation: false,
    requiredAnyFields: Object.freeze([]),
    emits: Object.freeze(['hydra_asset']),
    description: 'Inspect per-lane health, capacity, verification timestamps, and failure-domain diversity.',
  }),
});

export const HYDRA_WORKFLOW_PORTS = Object.freeze({
  emits: Object.freeze([
    'hydra_asset',
    'hydra_repo',
    'hydra_folder',
    'hydra_file',
    'hydra_script',
    'hydra_media',
    'hydra_document',
    'hydra_database',
  ]),
  accepts: Object.freeze([
    'any',
    'brain_context',
    'furnace_artifact',
    'furnace_output',
    'capability_output',
    'script_output',
    'terra_deployment',
  ]),
});

const ASSET_KIND_TO_PORTS = Object.freeze({
  folder_repo: Object.freeze(['hydra_asset', 'hydra_repo', 'hydra_folder']),
  document: Object.freeze(['hydra_asset', 'hydra_document', 'hydra_file']),
  script: Object.freeze(['hydra_asset', 'hydra_script', 'hydra_file']),
  media: Object.freeze(['hydra_asset', 'hydra_media']),
  database: Object.freeze(['hydra_asset', 'hydra_database']),
  file: Object.freeze(['hydra_asset', 'hydra_file']),
});

function hasBindingFor(node, fieldNames) {
  const bindings = node?.inputBindings;
  if (!bindings || typeof bindings !== 'object') return false;
  return fieldNames.some((field) => bindings[field] !== undefined && bindings[field] !== null);
}

function measureContentBytes(content, contentBase64) {
  if (typeof content === 'string') {
    return new TextEncoder().encode(content).byteLength;
  }
  if (typeof contentBase64 === 'string' && contentBase64.length > 0) {
    const cleaned = contentBase64.replace(/\s+/g, '');
    const padding = cleaned.endsWith('==') ? 2 : cleaned.endsWith('=') ? 1 : 0;
    return Math.max(0, Math.floor((cleaned.length * 3) / 4) - padding);
  }
  return 0;
}

export function resolveHydraEmittedPortTypes(node = {}) {
  const emitted = new Set(['hydra_asset']);
  const assetKind = String(node.assetKind || '').trim().toLowerCase();
  if (assetKind && ASSET_KIND_TO_PORTS[assetKind]) {
    for (const p of ASSET_KIND_TO_PORTS[assetKind]) emitted.add(p);
  }
  const tags = Array.isArray(node.tags) ? node.tags.map((t) => String(t).trim().toLowerCase()) : [];
  if (tags.includes('repo') || tags.includes('repository')) emitted.add('hydra_repo');
  if (tags.includes('folder') || tags.includes('directory')) emitted.add('hydra_folder');
  if (tags.includes('script')) emitted.add('hydra_script');
  if (tags.includes('media')) emitted.add('hydra_media');
  if (tags.includes('document') || tags.includes('doc')) emitted.add('hydra_document');
  if (tags.includes('database') || tags.includes('db')) emitted.add('hydra_database');

  const shardCategory = String(node.shardCategory || '').trim().toLowerCase();
  if (shardCategory === 'database') emitted.add('hydra_database');

  if (emitted.size === 1) {
    const op = String(node.operation || 'read').trim().toLowerCase();
    const spec = HYDRA_WORKFLOW_OPERATION_SPECS[op];
    if (spec) {
      for (const p of spec.emits) emitted.add(p);
    }
  }
  return Array.from(emitted);
}

export function validateHydraWorkflowNode(node) {
  const base = validateHydraDriveNode(node);
  const errors = [...base.errors];
  const warnings = [];
  if (!node || typeof node !== 'object') {
    return { valid: false, errors, warnings, normalizedNode: null };
  }

  const id = typeof node.id === 'string' && node.id.trim() ? node.id.trim() : '(unnamed)';
  const op = typeof node.operation === 'string' && node.operation.trim()
    ? node.operation.trim().toLowerCase()
    : 'read';

  if (node.assetKind !== undefined && node.assetKind !== null && String(node.assetKind).trim() !== '') {
    const normalizedKind = String(node.assetKind).trim().toLowerCase();
    if (!HYDRA_ASSET_KINDS.includes(normalizedKind)) {
      errors.push(
        `Hydra Drive node "${id}" has invalid assetKind "${node.assetKind}". Expected one of: ${HYDRA_ASSET_KINDS.join(', ')}.`,
      );
    }
  }

  if (node.limit !== undefined && node.limit !== null) {
    const lim = Number(node.limit);
    if (!Number.isInteger(lim) || lim < 1 || lim > 500) {
      errors.push(`Hydra Drive node "${id}" has invalid limit "${node.limit}". Expected an integer between 1 and 500.`);
    }
  }

  const spec = HYDRA_WORKFLOW_OPERATION_SPECS[op];
  if (spec && spec.requiredAnyFields.length > 0) {
    const hasStatic = spec.requiredAnyFields.some((f) => {
      const val = node[f];
      return typeof val === 'string' ? val.trim().length > 0 : val !== undefined && val !== null;
    });
    const hasBound = hasBindingFor(node, [...spec.requiredAnyFields, 'path']);
    if (!hasStatic && !hasBound) {
      warnings.push(
        `Hydra Drive node "${id}" operation "${op}" typically requires one of [${spec.requiredAnyFields.join(', ')}] statically or via inputBindings.`,
      );
    }
  }

  const normalizedNode = {
    ...node,
    kind: HYDRA_DRIVE_NODE_KIND,
    operation: op,
    driveId: resolveMandatoryDriveAlias(node.driveId),
    shardCategory:
      node.shardCategory !== undefined && node.shardCategory !== null && String(node.shardCategory).trim() !== ''
        ? String(node.shardCategory).trim().toLowerCase()
        : 'auto',
    sensitivity: node.sensitivity || 'standard',
    mandatoryPrimaryDrive: HYDRA_MANDATORY_INVARIANTS.primaryDriveRequired,
    autoMirrorBackup: HYDRA_AUTO_BACKUP_POLICY.enabled,
  };

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    normalizedNode,
  };
}

export function buildHydraAssetHandle(rawResult, payload) {
  const firstHit = Array.isArray(rawResult?.hits) && rawResult.hits.length > 0 ? rawResult.hits[0] : null;
  const resolvedAsset = rawResult?.asset || firstHit?.asset || null;
  return {
    kind: 'hydra_asset',
    driveId: rawResult?.driveId || payload.driveId || HYDRA_PRIMARY_DRIVE_ALIAS,
    assetId: resolvedAsset?.assetId || firstHit?.assetId || payload.assetId || null,
    logicalPath: resolvedAsset?.logicalPath || firstHit?.logicalPath || payload.logicalPath || null,
    shardId: rawResult?.shardId || resolvedAsset?.primaryShardId || payload.shardId || null,
    shardCategory: rawResult?.shardCategory || payload.shardCategory || 'auto',
    assetKind: rawResult?.assetKind || firstHit?.assetKind || payload.assetKind || null,
    tags: rawResult?.tags || firstHit?.tags || payload.tags || [],
    primaryUrl: rawResult?.primaryUrl || firstHit?.primaryUrl || null,
    mirrorUrl: rawResult?.mirrorUrl || firstHit?.mirrorUrl || null,
    contentText: rawResult?.contentText ?? null,
    protected: rawResult?.protected ?? null,
    autoMirrorBackup: payload.autoMirrorBackup !== false,
  };
}

export async function executeHydraWorkflowNode({
  node,
  nodeInput = {},
  principal = null,
  context = null,
  hydraDriveExecutor = null,
  invokeTool = null,
  redactSecrets = (v) => v,
}) {
  const runtimeOp = String(node?.operation || nodeInput?.operation || 'read').trim().toLowerCase();
  const runtimeShardCategory =
    node?.shardCategory !== undefined && node?.shardCategory !== null && node?.shardCategory !== ''
      ? node.shardCategory
      : (nodeInput?.shardCategory || 'auto');
  const runtimeShardId =
    node?.shardId !== undefined && node?.shardId !== null && node?.shardId !== ''
      ? node.shardId
      : (nodeInput?.shardId || null);
  const runtimePath =
    node?.logicalPath !== undefined && node?.logicalPath !== null && node?.logicalPath !== ''
      ? node.logicalPath
      : (nodeInput?.logicalPath !== undefined ? nodeInput.logicalPath : (nodeInput?.path || ''));
  const runtimeSensitivity = nodeInput?.sensitivity || node?.sensitivity || 'standard';
  const runtimeMimeType = nodeInput?.mimeType || node?.mimeType || '';
  const runtimeContent = nodeInput?.content ?? node?.content ?? null;
  const runtimeContentBase64 = nodeInput?.contentBase64 ?? node?.contentBase64 ?? null;
  const runtimeStructuredRecord = Boolean(nodeInput?.structuredRecord ?? node?.structuredRecord);
  const runtimeTableName = nodeInput?.tableName || node?.tableName || null;

  const runtimeValidation = validateHydraWorkflowNode({
    id: node?.id,
    operation: runtimeOp,
    shardCategory: runtimeShardCategory,
    shardId: runtimeShardId,
    logicalPath: runtimePath,
    sensitivity: runtimeSensitivity,
    assetKind: nodeInput?.assetKind || node?.assetKind,
    limit: nodeInput?.limit ?? node?.limit,
    driveId: nodeInput?.driveId || node?.driveId,
    ...(hasForbiddenHydraCredentials(nodeInput) ? nodeInput : {}),
  });
  if (!runtimeValidation.valid) {
    const err = new Error(runtimeValidation.errors.join(' '));
    err.code = 'HYDRA_NODE_INVALID';
    throw err;
  }

  const explicitCategory =
    runtimeShardCategory && runtimeShardCategory !== 'auto' ? runtimeShardCategory : null;
  const sizeBytes = measureContentBytes(runtimeContent, runtimeContentBase64);
  const classification = runtimePath
    ? classifyHydraAsset({
        logicalPath: runtimePath,
        mimeType: runtimeMimeType,
        sizeBytes,
        sensitivity: runtimeSensitivity,
        explicitCategory,
        structuredRecord: runtimeStructuredRecord,
        tableName: runtimeTableName,
      })
    : null;

  const payload = {
    driveId: resolveMandatoryDriveAlias(nodeInput?.driveId || node?.driveId),
    mandatoryPrimaryDrive: true,
    autoMirrorBackup: true,
    mirrorReplicationMode: HYDRA_AUTO_BACKUP_POLICY.mode,
    operation: runtimeOp,
    shardCategory: classification ? classification.category : (explicitCategory || 'auto'),
    requestedShardCategory: runtimeShardCategory,
    shardId: runtimeShardId,
    logicalPath: runtimePath || null,
    content: runtimeContent,
    contentBase64: runtimeContentBase64,
    mimeType: runtimeMimeType || null,
    sensitivity: runtimeSensitivity,
    structuredRecord: runtimeStructuredRecord,
    tableName: runtimeTableName,
    assetId: nodeInput?.assetId || node?.assetId || null,
    pathPrefix: nodeInput?.pathPrefix || node?.pathPrefix || null,
    query: nodeInput?.query || node?.query || null,
    tags: Array.isArray(nodeInput?.tags) ? nodeInput.tags : (Array.isArray(node?.tags) ? node.tags : []),
    assetKind: nodeInput?.assetKind || node?.assetKind || null,
    limit: nodeInput?.limit || node?.limit || null,
    reason: nodeInput?.reason || node?.reason || null,
    triggerType: nodeInput?.triggerType || node?.triggerType || 'manual',
    classification,
    principal,
    context,
  };

  let rawResult;
  if (typeof hydraDriveExecutor === 'function') {
    rawResult = await hydraDriveExecutor(payload);
  } else {
    const spec = HYDRA_WORKFLOW_OPERATION_SPECS[runtimeOp];
    if (!spec || typeof invokeTool !== 'function') {
      const err = new Error(
        !spec
          ? `Unsupported Hydra Drive operation "${runtimeOp}".`
          : `Hydra Drive node "${node?.id || '(unnamed)'}" requires hydraDriveExecutor or invokeTool.`,
      );
      err.code = !spec ? 'HYDRA_OPERATION_UNSUPPORTED' : 'HYDRA_EXECUTOR_UNAVAILABLE';
      throw err;
    }
    rawResult = await invokeTool(spec.toolName, {
      drive_id: payload.driveId,
      logical_path: payload.logicalPath || undefined,
      shard_category: explicitCategory || undefined,
      shard_id: payload.shardId || undefined,
      content: payload.content ?? undefined,
      content_base64: payload.contentBase64 ?? undefined,
      mime_type: payload.mimeType || undefined,
      sensitivity: payload.sensitivity,
      structured_record: payload.structuredRecord || undefined,
      table_name: payload.tableName || undefined,
      asset_id: payload.assetId || undefined,
      path_prefix: payload.pathPrefix || undefined,
      query: payload.query || undefined,
      tags: payload.tags && payload.tags.length > 0 ? payload.tags : undefined,
      limit: payload.limit || undefined,
      reason: payload.reason || undefined,
      trigger_type: payload.triggerType,
    });
  }

  const baseOutput = rawResult ?? {
    ok: true,
    driveId: payload.driveId,
    operation: runtimeOp,
    shardCategory: payload.shardCategory,
    shardId: payload.shardId,
    logicalPath: payload.logicalPath,
  };
  const assetHandle = buildHydraAssetHandle(baseOutput, payload);

  return redactSecrets({
    ...baseOutput,
    nodeKind: HYDRA_DRIVE_NODE_KIND,
    moduleId: 'hydra',
    operation: runtimeOp,
    assetHandle,
  });
}

export const HYDRA_WORKFLOW_NODE_EXTENSION = Object.freeze({
  contractVersion: HYDRA_WORKFLOW_EXTENSION_VERSION,
  moduleId: 'hydra',
  category: 'hydra',
  displayName: 'Hydra',
  unitName: 'Hydrive',
  nodeKind: HYDRA_DRIVE_NODE_KIND,
  categories: HYDRA_CATEGORIES,
  operations: HYDRA_DRIVE_OPERATIONS,
  operationSpecs: HYDRA_WORKFLOW_OPERATION_SPECS,
  ports: HYDRA_WORKFLOW_PORTS,
  invariants: HYDRA_MANDATORY_INVARIANTS,
  resolveEmittedPortTypes: resolveHydraEmittedPortTypes,
  validateNode: validateHydraWorkflowNode,
  executeNode: executeHydraWorkflowNode,
});
