/**
 * Scoped Resource Mention & Authorization Grant Contract for ATAX Messaging.
 *
 * Core security invariant:
 * - Mentioning a resource IDENTIFIES it; it NEVER automatically grants the
 *   entire ATAX tool surface or ambient system-wide permissions.
 * - Authorization policy independently evaluates what operations the actor
 *   may perform on each mentioned resource.
 * - Every grant is run-scoped, auditable, revocable, and never exposes
 *   storage or provider credentials.
 */

export const MENTION_RESOURCE_KINDS = Object.freeze([
  'agent',
  'atax',
  'brain',
  'vision',
  'goal',
  'storage_volume',
  'capability_workflow',
]);

export const MENTION_ALLOWED_OPERATIONS_BY_KIND = Object.freeze({
  agent: Object.freeze(['notify', 'delegate']),
  atax: Object.freeze(['discover_capabilities', 'compose_workflow', 'validate_workflow', 'inspect_workflow', 'execute_workflow']),
  brain: Object.freeze(['read_viewport', 'query_context', 'store_memory']),
  vision: Object.freeze(['read', 'plan']),
  goal: Object.freeze(['read', 'compose_workflow']),
  storage_volume: Object.freeze(['read', 'write', 'list', 'delete']),
  capability_workflow: Object.freeze(['inspect', 'validate', 'execute', 'edit']),
});

const DEFAULT_GRANT_TTL_MS = 60 * 60 * 1000;
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function randomGrantId() {
  const bytes = new Uint8Array(9);
  if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `mg_${hex}`;
}

export function parseResourceMentions(text = '', { explicitMentions = [], knownAgents = [] } = {}) {
  const rawText = typeof text === 'string' ? text : '';
  const mentions = [];
  const seen = new Set();

  const pushMention = ({ kind, resourceId, label = null, requestedOperations = null, rawToken = null }) => {
    const cleanKind = String(kind || '').trim().toLowerCase();
    if (cleanKind === 'task') {
      throw new TypeError('Legacy "task" mentions are removed; reference a "capability_workflow" instead.');
    }
    if (!MENTION_RESOURCE_KINDS.includes(cleanKind)) return;
    const cleanId = String(resourceId || '').trim();
    if (!cleanId) return;
    const dedupKey = `${cleanKind}:${cleanId}`;
    if (seen.has(dedupKey)) return;
    seen.add(dedupKey);
    mentions.push(
      Object.freeze({
        kind: cleanKind,
        resourceId: cleanId,
        label: label || cleanId,
        requestedOperations: Array.isArray(requestedOperations)
          ? Object.freeze(requestedOperations.map((op) => String(op).trim().toLowerCase()).filter(Boolean))
          : null,
        rawToken: rawToken || `@${cleanKind}:${cleanId}`,
      })
    );
  };

  const ataxRe = /(^|[\s(])@(atax)\b/gi;
  let m;
  while ((m = ataxRe.exec(rawText)) !== null) {
    pushMention({ kind: 'atax', resourceId: 'atax', label: '@Atax', rawToken: `@${m[2]}` });
  }

  const typedRe = /(^|[\s(])@(agent|brain|vision|goal|volume|storage_volume|workflow|capability_workflow|task):([A-Za-z0-9._:/-]+)(?:\[([a-z_,]+)\])?/gi;
  while ((m = typedRe.exec(rawText)) !== null) {
    const rawKind = m[2].toLowerCase();
    const mappedKind =
      rawKind === 'volume'
        ? 'storage_volume'
        : rawKind === 'workflow'
          ? 'capability_workflow'
          : rawKind;
    const ops = m[4] ? m[4].split(',').map((s) => s.trim()).filter(Boolean) : null;
    pushMention({
      kind: mappedKind,
      resourceId: m[3],
      requestedOperations: ops,
      rawToken: m[0].trim(),
    });
  }

  if (Array.isArray(knownAgents) && knownAgents.length > 0) {
    const agentSet = new Set(knownAgents.map((a) => String(a).trim().toLowerCase()).filter(Boolean));
    const handleRe = /(^|[\s(])@([A-Za-z0-9._/-]+)\b/g;
    while ((m = handleRe.exec(rawText)) !== null) {
      const token = m[2];
      if (token.includes(':') || token.toLowerCase() === 'atax') continue;
      if (agentSet.has(token.toLowerCase())) {
        pushMention({ kind: 'agent', resourceId: token, label: `@${token}`, rawToken: `@${token}` });
      }
    }
  }

  for (const item of Array.isArray(explicitMentions) ? explicitMentions : []) {
    if (!isRecord(item)) continue;
    pushMention({
      kind: item.kind,
      resourceId: item.resourceId || item.id,
      label: item.label || item.name || null,
      requestedOperations: item.requestedOperations || item.operations || null,
      rawToken: item.rawToken || null,
    });
  }

  return Object.freeze(mentions);
}

export function createScopedMentionGrant({
  grantId = randomGrantId(),
  runId,
  actorId,
  resourceKind,
  resourceId,
  operations = [],
  issuedAt = new Date().toISOString(),
  expiresAt = null,
  reason = 'mention_policy_approved',
} = {}) {
  if (!runId || typeof runId !== 'string') throw new TypeError('Scoped mention grant requires a runId.');
  if (!actorId || typeof actorId !== 'string') throw new TypeError('Scoped mention grant requires an actorId.');
  if (!MENTION_RESOURCE_KINDS.includes(resourceKind)) throw new TypeError(`Unsupported mention resourceKind "${resourceKind}".`);
  const allowedForKind = MENTION_ALLOWED_OPERATIONS_BY_KIND[resourceKind];
  const cleanOps = [];
  for (const op of Array.isArray(operations) ? operations : []) {
    const norm = String(op).trim().toLowerCase();
    if (allowedForKind.includes(norm) && !cleanOps.includes(norm)) cleanOps.push(norm);
  }
  const issuedMs = Date.parse(issuedAt) || Date.now();
  const computedExpiresAt = expiresAt || new Date(issuedMs + DEFAULT_GRANT_TTL_MS).toISOString();

  return Object.freeze({
    grantId,
    runId,
    actorId,
    resourceKind,
    resourceId: String(resourceId || '').trim(),
    operations: Object.freeze(cleanOps),
    issuedAt,
    expiresAt: computedExpiresAt,
    revokedAt: null,
    revokedBy: null,
    reason,
    exposesCredentials: false,
  });
}

export function revokeMentionGrant(grant, { revokedBy = 'owner', reason = 'manual_revocation', revokedAt = new Date().toISOString() } = {}) {
  if (!isRecord(grant) || !grant.grantId) throw new TypeError('Valid mention grant is required for revocation.');
  const revokedGrant = Object.freeze({ ...grant, revokedAt, revokedBy, revocationReason: reason });
  return {
    grant: revokedGrant,
    auditEvent: Object.freeze({
      eventType: 'mention_grant_revoked',
      grantId: grant.grantId,
      runId: grant.runId,
      actorId: grant.actorId,
      resourceKind: grant.resourceKind,
      resourceId: grant.resourceId,
      revokedBy,
      reason,
      timestamp: revokedAt,
    }),
  };
}

export function evaluateMentionAuthorization({
  mentions = [],
  actorId,
  runId,
  policy = {},
  revokedGrantIds = new Set(),
  nowIso = new Date().toISOString(),
} = {}) {
  if (!actorId || !runId) throw new TypeError('evaluateMentionAuthorization requires actorId and runId.');
  const grants = [];
  const denied = [];
  const auditEvents = [];
  const resourcePolicies = isRecord(policy.resourcePolicies) ? policy.resourcePolicies : {};
  const defaultByKind = isRecord(policy.defaultOperationsByKind) ? policy.defaultOperationsByKind : {};

  for (const mention of Array.isArray(mentions) ? mentions : []) {
    if (!isRecord(mention) || !MENTION_RESOURCE_KINDS.includes(mention.kind)) continue;
    const key = `${mention.kind}:${mention.resourceId}`;
    const kindAllowed = MENTION_ALLOWED_OPERATIONS_BY_KIND[mention.kind];

    let permittedOps = [];
    if (mention.kind === 'agent') {
      permittedOps = Array.isArray(resourcePolicies[key])
        ? resourcePolicies[key].filter((op) => kindAllowed.includes(op))
        : ['notify'];
    } else if (mention.kind === 'atax') {
      const explicitAtax = Array.isArray(policy.allowAtaxOperations) ? policy.allowAtaxOperations : [];
      permittedOps = explicitAtax.filter((op) => kindAllowed.includes(op));
    } else if (mention.kind === 'storage_volume') {
      const explicitVol = Array.isArray(resourcePolicies[key]) ? resourcePolicies[key] : [];
      permittedOps = explicitVol.filter((op) => kindAllowed.includes(op));
    } else {
      const explicitRes = Array.isArray(resourcePolicies[key])
        ? resourcePolicies[key]
        : Array.isArray(defaultByKind[mention.kind])
          ? defaultByKind[mention.kind]
          : [];
      permittedOps = explicitRes.filter((op) => kindAllowed.includes(op));
    }

    const requested = Array.isArray(mention.requestedOperations) && mention.requestedOperations.length > 0
      ? mention.requestedOperations
      : permittedOps;
    const grantedOps = requested.filter((op) => permittedOps.includes(op));
    const rejectedOps = requested.filter((op) => !permittedOps.includes(op));

    if (grantedOps.length === 0) {
      denied.push(
        Object.freeze({
          resourceKind: mention.kind,
          resourceId: mention.resourceId,
          requestedOperations: Object.freeze([...requested]),
          reason:
            mention.kind === 'atax'
              ? 'no_explicit_atax_surface_authorized'
              : mention.kind === 'storage_volume'
                ? 'storage_volume_operations_not_authorized'
                : 'policy_denied',
        })
      );
      auditEvents.push(
        Object.freeze({
          eventType: 'mention_authorization_denied',
          runId,
          actorId,
          resourceKind: mention.kind,
          resourceId: mention.resourceId,
          requestedOperations: Object.freeze([...requested]),
          timestamp: nowIso,
        })
      );
      continue;
    }

    const grant = createScopedMentionGrant({
      runId,
      actorId,
      resourceKind: mention.kind,
      resourceId: mention.resourceId,
      operations: grantedOps,
      issuedAt: nowIso,
    });

    if (revokedGrantIds instanceof Set && revokedGrantIds.has(grant.grantId)) continue;

    grants.push(grant);
    auditEvents.push(
      Object.freeze({
        eventType: 'mention_grant_issued',
        grantId: grant.grantId,
        runId,
        actorId,
        resourceKind: grant.resourceKind,
        resourceId: grant.resourceId,
        operations: grant.operations,
        deniedOperations: Object.freeze(rejectedOps),
        timestamp: nowIso,
      })
    );
  }

  return Object.freeze({
    runId,
    actorId,
    grants: Object.freeze(grants),
    denied: Object.freeze(denied),
    auditEvents: Object.freeze(auditEvents),
    grantsFullToolSurface: false,
  });
}

export function assertMentionGrantAuthorized({
  grants = [],
  resourceKind,
  resourceId,
  operation,
  revokedGrantIds = new Set(),
  nowMs = Date.now(),
} = {}) {
  const cleanOp = String(operation || '').trim().toLowerCase();
  for (const grant of Array.isArray(grants) ? grants : []) {
    if (!isRecord(grant)) continue;
    if (grant.resourceKind !== resourceKind || grant.resourceId !== resourceId) continue;
    if (grant.revokedAt) continue;
    if (revokedGrantIds instanceof Set && revokedGrantIds.has(grant.grantId)) continue;
    if (grant.expiresAt && Date.parse(grant.expiresAt) <= nowMs) continue;
    if (Array.isArray(grant.operations) && grant.operations.includes(cleanOp)) {
      return { authorized: true, grantId: grant.grantId };
    }
  }
  throw new Error(
    `Unauthorized: no active scoped mention grant permits "${cleanOp}" on ${resourceKind}:${resourceId}.`
  );
}
