/**
 * MCP tools for ATAX Delegated Execution Control Plane & Worker Telemetry (Phases 1-4)
 *
 * Security invariants:
 * - Never persists raw secret-bearing grant material (tokens, JWTs, signed URL query strings)
 *   in Supabase, Cortex context, Working Brain state, WorkSocket payloads, or logs.
 * - Never delegates Supabase service_role keys or broad GitHub PATs as user credentials.
 * - Pure .mjs module so both Cloudflare Workers and plain `node --test` execute cleanly.
 */

import {
  EXECUTION_MODES,
  findProviderCapability,
  listProviderCapabilities,
  summarizeProviderCapabilities,
  validateCapabilityResource,
} from '../../shared/provider-capability-registry.mjs';
import {
  globalWorkerTelemetry,
  redactTelemetryValue,
} from './worker-telemetry.mjs';

const DEFAULT_MAX_GRANTS_PER_MINUTE = 60;

// In-memory fallback store used when Supabase REST adapter is not provided (e.g., local unit tests)
class InMemoryMcpGrantStore {
  constructor() {
    this.grants = new Map();
    this.idempotency = new Map();
    this.audit = [];
    this.rateCounters = new Map();
  }

  checkRateLimit(actorId, nowMs, limit = DEFAULT_MAX_GRANTS_PER_MINUTE) {
    const windowKey = `${actorId}:${Math.floor(nowMs / 60_000)}`;
    const count = (this.rateCounters.get(windowKey) || 0) + 1;
    this.rateCounters.set(windowKey, count);
    return count <= limit;
  }

  async saveGrant(meta) {
    this.grants.set(meta.grant_id, { ...meta });
    if (meta.idempotency_key) {
      this.idempotency.set(`${meta.owner_id}:${meta.idempotency_key}`, meta.grant_id);
    }
    return meta;
  }

  async getGrant(grantId) {
    return this.grants.get(grantId) || null;
  }

  async findByIdempotency(ownerId, key) {
    const id = this.idempotency.get(`${ownerId}:${key}`);
    return id ? this.grants.get(id) || null : null;
  }

  async revokeGrant(grantId, ownerId, reason) {
    const g = this.grants.get(grantId);
    if (!g) return null;
    if (g.owner_id !== ownerId) {
      throw new Error('Grant ownership mismatch.');
    }
    g.status = 'revoked';
    g.revoked_at = new Date().toISOString();
    g.revocation_reason = reason || 'revoked_by_owner';
    return g;
  }

  async appendAudit(event) {
    const sanitized = redactTelemetryValue({
      ...event,
      created_at: event.created_at || new Date().toISOString(),
    });
    this.audit.push(sanitized);
    if (this.audit.length > 500) this.audit.splice(0, this.audit.length - 500);
    return sanitized;
  }

  async listGrants({ ownerId, provider, status, limit = 50 }) {
    let rows = Array.from(this.grants.values()).filter((g) => g.owner_id === ownerId);
    if (provider) rows = rows.filter((g) => g.provider === provider);
    if (status) rows = rows.filter((g) => g.status === status);
    return rows.slice(-Math.min(Math.max(1, limit), 200));
  }

  async listAudit({ ownerId, grantId, limit = 50 }) {
    let rows = this.audit.filter((e) => e.owner_id === ownerId);
    if (grantId) rows = rows.filter((e) => e.grant_id === grantId);
    return rows.slice(-Math.min(Math.max(1, limit), 200));
  }
}

function createSupabaseGrantStore(db) {
  return {
    checkRateLimit: () => true,
    async saveGrant(meta) {
      await db.rest('delegated_execution_grants', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: meta,
      });
      return meta;
    },
    async getGrant(grantId) {
      const rows = await db.rest(
        `delegated_execution_grants?grant_id=eq.${encodeURIComponent(grantId)}&limit=1`,
      );
      return Array.isArray(rows) && rows[0] ? rows[0] : null;
    },
    async findByIdempotency(ownerId, key) {
      const rows = await db.rest(
        `delegated_execution_grants?owner_id=eq.${encodeURIComponent(ownerId)}&idempotency_key=eq.${encodeURIComponent(key)}&limit=1`,
      );
      return Array.isArray(rows) && rows[0] ? rows[0] : null;
    },
    async revokeGrant(grantId, ownerId, reason) {
      const rows = await db.rest('rpc/atax_direct_grant_revoke_v1', {
        method: 'POST',
        body: {
          p_grant_id: grantId,
          p_owner_id: ownerId,
          p_reason: reason || 'revoked_by_owner',
        },
      });
      return Array.isArray(rows) ? rows[0] || null : rows || null;
    },
    async appendAudit(event) {
      const sanitized = redactTelemetryValue(event);
      await db.rest('delegated_execution_audit_events', {
        method: 'POST',
        headers: { Prefer: 'return=minimal' },
        body: sanitized,
      });
      return sanitized;
    },
    async listGrants({ ownerId, provider, status, limit = 50 }) {
      const filters = [`owner_id=eq.${encodeURIComponent(ownerId)}`];
      if (provider) filters.push(`provider=eq.${encodeURIComponent(provider)}`);
      if (status) filters.push(`status=eq.${encodeURIComponent(status)}`);
      filters.push('order=issued_at.desc');
      filters.push(`limit=${Math.min(Math.max(1, limit), 200)}`);
      const rows = await db.rest(`delegated_execution_grants?${filters.join('&')}`);
      return Array.isArray(rows) ? rows : [];
    },
    async listAudit({ ownerId, grantId, limit = 50 }) {
      const filters = [`owner_id=eq.${encodeURIComponent(ownerId)}`];
      if (grantId) filters.push(`grant_id=eq.${encodeURIComponent(grantId)}`);
      filters.push('order=created_at.desc');
      filters.push(`limit=${Math.min(Math.max(1, limit), 200)}`);
      const rows = await db.rest(`delegated_execution_audit_events?${filters.join('&')}`);
      return Array.isArray(rows) ? rows : [];
    },
  };
}

const fallbackStore = new InMemoryMcpGrantStore();

function resolveStore(db, ctx = {}) {
  if (ctx?.env?.__delegatedGrantStore) return ctx.env.__delegatedGrantStore;
  if (db && typeof db.rest === 'function') {
    return createSupabaseGrantStore(db);
  }
  return fallbackStore;
}

function generateGrantId() {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : Math.random().toString(36).slice(2, 18);
  return `grant_${Date.now().toString(36)}_${rand}`;
}

function decodeJwtPayloadUnsafe(jwt) {
  try {
    const parts = String(jwt || '').split('.');
    if (parts.length !== 3) return null;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const json =
      typeof atob === 'function'
        ? atob(base64)
        : Buffer.from(base64, 'base64').toString('utf8');
    return JSON.parse(json);
  } catch {
    return null;
  }
}

function resolveSupabaseDirectAuthorization({ capability, resource, env = {}, actorJwt }) {
  const supabaseUrl = String(env.SUPABASE_URL || env.VITE_SUPABASE_URL || '').replace(/\/$/, '');
  const publishableKey = String(
    env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY || '',
  );
  if (!supabaseUrl || !publishableKey) {
    return {
      mode: EXECUTION_MODES.MEDIATED,
      reason: 'Supabase direct endpoint or publishable key is not configured; falling back to mediated execution.',
    };
  }
  if (!actorJwt) {
    return {
      mode: EXECUTION_MODES.MEDIATED,
      reason: 'Authenticated user JWT is required for direct Supabase RLS execution; service_role keys are never delegated.',
    };
  }
  const claims = decodeJwtPayloadUnsafe(actorJwt);
  if (!claims || claims.role === 'service_role' || claims.role === 'supabase_admin') {
    throw new Error('SECURITY_VIOLATION: Refused to delegate Supabase service_role or admin JWT.');
  }
  const endpoint =
    capability.operation === 'rpc.execute'
      ? `${supabaseUrl}/rest/v1/rpc/${resource.replace(/^rpc:/, '')}`
      : `${supabaseUrl}/rest/v1/${resource.replace(/^table:/, '')}`;
  return {
    mode: EXECUTION_MODES.DIRECT_DELEGATED,
    endpoint,
    authorization: {
      scheme: 'bearer_jwt_rls',
      headers: {
        apikey: publishableKey,
        Authorization: `Bearer ${actorJwt}`,
      },
    },
    providerEnforcedBoundaries: [capability.grantRequirements?.securityBoundary].filter(Boolean),
    instructions:
      'Call Supabase REST directly with the provided headers. Row Level Security is enforced by Supabase using the authenticated user JWT.',
  };
}

function buildTextResult(payload) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

function buildErrorResult(code, message, details = {}) {
  return {
    isError: true,
    content: [{ type: 'text', text: `[${code}] ${message}` }],
    structuredContent: {
      error: { code, message, details: redactTelemetryValue(details) },
    },
  };
}

export const delegatedExecutionTools = [
  {
    name: 'atax_direct_capabilities_list',
    description:
      'Discover provider operations in the canonical ATAX Provider Capability Registry, including preferred execution mode (direct_delegated, direct_signed_operation, or mediated), provider-enforced boundaries, max TTL, and mediation reasons.',
    inputSchema: {
      type: 'object',
      properties: {
        provider: {
          type: 'string',
          enum: ['supabase', 'github', 'backblaze_b2', 'google', 'cloudflare', 'meta'],
          description: 'Optional provider filter.',
        },
        mode: {
          type: 'string',
          enum: ['direct_delegated', 'direct_signed_operation', 'mediated'],
          description: 'Optional preferred execution mode filter.',
        },
        directOnly: {
          type: 'boolean',
          description: 'If true, return only capabilities that support direct or signed-operation execution.',
        },
        summary: {
          type: 'boolean',
          description: 'If true, return a per-provider summary alongside the capability list.',
        },
      },
    },
    async execute(args = {}) {
      const capabilities = listProviderCapabilities({
        provider: args.provider,
        mode: args.mode,
        directOnly: Boolean(args.directOnly),
      });
      return buildTextResult({
        count: capabilities.length,
        executionModes: EXECUTION_MODES,
        capabilities,
        ...(args.summary ? { summary: summarizeProviderCapabilities() } : {}),
      });
    },
  },

  {
    name: 'atax_direct_grant_issue',
    description:
      'Authorize and issue a short-lived, scoped provider-native direct execution grant (Mode A or Mode B), or return a mediated execution routing decision (Mode C) when direct execution is unsafe or unsupported. Never persists secret-bearing grant material in database records or logs.',
    inputSchema: {
      type: 'object',
      properties: {
        provider: {
          type: 'string',
          enum: ['supabase', 'github', 'backblaze_b2', 'google', 'cloudflare', 'meta'],
        },
        operation: { type: 'string', minLength: 1, maxLength: 120 },
        resource: { type: 'string', minLength: 1, maxLength: 500 },
        methods: {
          type: 'array',
          items: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'] },
        },
        accountAlias: { type: 'string', maxLength: 120 },
        ttlSeconds: { type: 'number', minimum: 10, maximum: 3600 },
        maxUses: { type: 'number', minimum: 1, maximum: 10000 },
        renewable: { type: 'boolean' },
        idempotencyKey: { type: 'string', maxLength: 160 },
        actorJwt: {
          type: 'string',
          description: 'Authenticated user JWT for Supabase RLS direct delegation (never persisted or logged).',
        },
      },
      required: ['provider', 'operation', 'resource'],
    },
    async execute(args = {}, { db, principal, env } = {}) {
      const telemetryHandle = globalWorkerTelemetry.startRequest({
        operation: 'atax_direct_grant_issue',
        executionMode: 'control_plane',
        provider: args.provider,
        accountAlias: args.accountAlias || null,
      });
      const grantStart = Date.now();
      const ownerId = String(principal?.userId || principal?.id || 'anonymous');
      const actorId = String(principal?.agentId || principal?.actorId || ownerId);

      try {
        const store = resolveStore(db, { env });
        if (typeof store.checkRateLimit === 'function' && !store.checkRateLimit(actorId, Date.now())) {
          telemetryHandle.finish({ status: 429, errorMessage: 'Grant issuance rate limit exceeded' });
          return buildErrorResult('RATE_LIMITED', 'Grant issuance rate limit exceeded for actor.');
        }

        const capability = findProviderCapability(args.provider, args.operation);
        if (!capability) {
          telemetryHandle.finish({ status: 200 });
          return buildTextResult({
            mode: EXECUTION_MODES.MEDIATED,
            provider: args.provider,
            operation: args.operation,
            resource: args.resource,
            mediationReason: `Operation "${args.provider}:${args.operation}" is not in the direct capability registry; use mediated ATAX execution.`,
          });
        }

        if (!validateCapabilityResource(capability, args.resource)) {
          telemetryHandle.finish({ status: 400, errorMessage: 'Invalid resource scope' });
          return buildErrorResult('INVALID_RESOURCE_SCOPE', `Resource "${args.resource}" does not match allowed pattern for ${capability.id}.`);
        }

        if (capability.defaultMode === EXECUTION_MODES.MEDIATED) {
          telemetryHandle.setExecutionMode(EXECUTION_MODES.MEDIATED);
          telemetryHandle.finish({ status: 200 });
          return buildTextResult({
            mode: EXECUTION_MODES.MEDIATED,
            capabilityId: capability.id,
            provider: capability.provider,
            operation: capability.operation,
            resource: args.resource,
            mediationReason: (capability.grantRequirements?.securityBoundary || 'Provider requires server-side mediation.'),
            providerEnforcedBoundaries: [capability.grantRequirements?.securityBoundary].filter(Boolean),
          });
        }

        // Idempotency check
        if (args.idempotencyKey) {
          const existing = await store.findByIdempotency(ownerId, args.idempotencyKey);
          if (existing) {
            telemetryHandle.finish({ status: 200 });
            return buildTextResult({
              idempotentReplay: true,
              grantId: existing.grant_id,
              mode: existing.execution_mode,
              provider: existing.provider,
              operation: existing.operation,
              resource: existing.resource_scope,
              status: existing.status,
              expiresAt: existing.expires_at,
              note: 'Metadata returned for idempotent replay; raw authorization material is never persisted and requires a new issuance if lost.',
            });
          }
        }

        const requestedMethods =
          Array.isArray(args.methods) && args.methods.length > 0
            ? args.methods.map((m) => String(m).toUpperCase())
            : [...capability.allowedMethods];
        const disallowed = requestedMethods.filter((m) => !capability.allowedMethods.includes(m));
        if (disallowed.length > 0) {
          telemetryHandle.finish({ status: 400, errorMessage: `Disallowed methods: ${disallowed.join(', ')}` });
          return buildErrorResult(
            'METHOD_NOT_ALLOWED',
            `Methods [${disallowed.join(', ')}] are not allowed for ${capability.id}.`,
          );
        }

        const ttlSeconds = Math.min(
          (capability.grantRequirements?.maxTtlSeconds ?? 300),
          Math.max(10, Number(args.ttlSeconds || (capability.grantRequirements?.defaultTtlSeconds ?? 120))),
        );
        const issuedAt = new Date();
        const expiresAt = new Date(issuedAt.getTime() + ttlSeconds * 1000);
        const grantId = generateGrantId();

        let directResult;
        if (env?.__directProviderIssuer && typeof env.__directProviderIssuer === 'function') {
          directResult = await env.__directProviderIssuer({
            capability,
            resource: args.resource,
            methods: requestedMethods,
            accountAlias: args.accountAlias,
            ttlSeconds,
            actorJwt: args.actorJwt,
          });
        } else if (capability.provider === 'supabase') {
          directResult = resolveSupabaseDirectAuthorization({
            capability,
            resource: args.resource,
            env,
            actorJwt: args.actorJwt,
          });
        } else {
          directResult = {
            mode: EXECUTION_MODES.MEDIATED,
            reason: `Provider "${capability.provider}" direct credential issuer is not bound in this runtime environment; routing to mediated execution.`,
          };
        }

        if (directResult.mode === EXECUTION_MODES.MEDIATED) {
          telemetryHandle.setExecutionMode(EXECUTION_MODES.MEDIATED);
          telemetryHandle.recordGrantIssuance(Date.now() - grantStart);
          telemetryHandle.finish({ status: 200 });
          return buildTextResult({
            mode: EXECUTION_MODES.MEDIATED,
            capabilityId: capability.id,
            provider: capability.provider,
            operation: capability.operation,
            resource: args.resource,
            mediationReason: directResult.reason,
          });
        }

        const maxUses = Number.isFinite(args.maxUses) ? Math.max(1, Math.floor(args.maxUses)) : null;
        const metadataRow = {
          grant_id: grantId,
          owner_id: ownerId,
          actor_id: actorId,
          provider: capability.provider,
          account_alias: args.accountAlias || null,
          capability_id: capability.id,
          operation: capability.operation,
          execution_mode: directResult.mode,
          resource_scope: args.resource,
          allowed_methods: requestedMethods,
          status: 'active',
          issued_at: issuedAt.toISOString(),
          expires_at: expiresAt.toISOString(),
          max_uses: maxUses,
          use_count: 0,
          provider_enforces_use_limit: Boolean(Boolean(capability.grantRequirements?.providerEnforcesUseLimit)),
          renewable: Boolean(args.renewable ?? true),
          renewal_count: 0,
          idempotency_key: args.idempotencyKey || null,
          metadata: {
            credentialMechanism: (capability.requiredAccountIdentity || capability.defaultMode),
            providerRevocable: Boolean(capability.grantRequirements?.revocationSupported),
          },
        };

        await store.saveGrant(metadataRow);
        await store.appendAudit({
          grant_id: grantId,
          owner_id: ownerId,
          actor_id: actorId,
          provider: capability.provider,
          event_type: 'grant_issued',
          execution_mode: directResult.mode,
          details: {
            capabilityId: capability.id,
            resource: args.resource,
            methods: requestedMethods,
            ttlSeconds,
            maxUses,
            providerEnforcesUseLimit: Boolean(Boolean(capability.grantRequirements?.providerEnforcesUseLimit)),
          },
        });

        telemetryHandle.setExecutionMode(directResult.mode);
        telemetryHandle.recordGrantIssuance(Date.now() - grantStart);
        telemetryHandle.finish({ status: 200 });

        return buildTextResult({
          grantId,
          mode: directResult.mode,
          provider: capability.provider,
          capabilityId: capability.id,
          operation: capability.operation,
          endpoint: directResult.endpoint,
          resource: args.resource,
          allowedMethods: requestedMethods,
          authorization: directResult.authorization,
          issuedAt: issuedAt.toISOString(),
          expiresAt: expiresAt.toISOString(),
          ttlSeconds,
          maxUses,
          providerEnforcesUseLimit: Boolean(Boolean(capability.grantRequirements?.providerEnforcesUseLimit)),
          providerEnforcedBoundaries: directResult.providerEnforcedBoundaries || [capability.grantRequirements?.securityBoundary].filter(Boolean),
          renewable: Boolean(args.renewable ?? true),
          instructions: directResult.instructions || null,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        telemetryHandle.finish({ status: 400, errorMessage: message });
        return buildErrorResult('GRANT_ISSUE_FAILED', message);
      }
    },
  },

  {
    name: 'atax_direct_grant_renew',
    description:
      'Renew an active, renewable delegated execution grant before expiration, extending its authorized execution window within the capability max TTL.',
    inputSchema: {
      type: 'object',
      properties: {
        grantId: { type: 'string', minLength: 1, maxLength: 120 },
        ttlSeconds: { type: 'number', minimum: 10, maximum: 3600 },
      },
      required: ['grantId'],
    },
    async execute(args = {}, { db, principal, env } = {}) {
      const ownerId = String(principal?.userId || principal?.id || 'anonymous');
      const actorId = String(principal?.agentId || principal?.actorId || ownerId);
      const store = resolveStore(db, { env });
      const existing = await store.getGrant(args.grantId);
      if (!existing) {
        return buildErrorResult('GRANT_NOT_FOUND', `Grant "${args.grantId}" was not found.`);
      }
      if (existing.owner_id !== ownerId) {
        return buildErrorResult('FORBIDDEN', 'You do not own this grant.');
      }
      if (existing.status !== 'active') {
        return buildErrorResult('GRANT_NOT_ACTIVE', `Cannot renew grant in status "${existing.status}".`);
      }
      if (!existing.renewable) {
        return buildErrorResult('GRANT_NOT_RENEWABLE', 'This grant was issued as non-renewable.');
      }
      const cap = findProviderCapability(existing.provider, existing.operation);
      const maxTtl = cap?.grantRequirements?.maxTtlSeconds ?? 600;
      const ttlSeconds = Math.min(maxTtl, Math.max(10, Number(args.ttlSeconds || cap?.grantRequirements?.defaultTtlSeconds || 120)));
      const newExpiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();
      const updated = {
        ...existing,
        expires_at: newExpiresAt,
        renewal_count: Number(existing.renewal_count || 0) + 1,
      };
      await store.saveGrant(updated);
      await store.appendAudit({
        grant_id: existing.grant_id,
        owner_id: ownerId,
        actor_id: actorId,
        provider: existing.provider,
        event_type: 'grant_renewed',
        execution_mode: existing.execution_mode,
        details: { ttlSeconds, renewalCount: updated.renewal_count },
      });
      return buildTextResult({
        grantId: updated.grant_id,
        status: updated.status,
        expiresAt: updated.expires_at,
        renewalCount: updated.renewal_count,
        ttlSeconds,
      });
    },
  },

  {
    name: 'atax_direct_grant_revoke',
    description:
      'Explicitly revoke an active delegated execution grant in durable storage and emit a redacted audit event.',
    inputSchema: {
      type: 'object',
      properties: {
        grantId: { type: 'string', minLength: 1, maxLength: 120 },
        reason: { type: 'string', maxLength: 300 },
      },
      required: ['grantId'],
    },
    async execute(args = {}, { db, principal, env } = {}) {
      const ownerId = String(principal?.userId || principal?.id || 'anonymous');
      const actorId = String(principal?.agentId || principal?.actorId || ownerId);
      const store = resolveStore(db, { env });
      try {
        const revoked = await store.revokeGrant(args.grantId, ownerId, args.reason || 'revoked_by_user');
        if (!revoked) {
          return buildErrorResult('GRANT_NOT_FOUND', `Grant "${args.grantId}" was not found.`);
        }
        await store.appendAudit({
          grant_id: args.grantId,
          owner_id: ownerId,
          actor_id: actorId,
          provider: revoked.provider || 'unknown',
          event_type: 'grant_revoked',
          execution_mode: revoked.execution_mode || null,
          details: { reason: args.reason || 'revoked_by_user' },
        });
        return buildTextResult({
          grantId: args.grantId,
          status: 'revoked',
          revokedAt: revoked.revoked_at || new Date().toISOString(),
          reason: args.reason || 'revoked_by_user',
        });
      } catch (err) {
        return buildErrorResult('GRANT_REVOKE_FAILED', err instanceof Error ? err.message : String(err));
      }
    },
  },

  {
    name: 'atax_direct_grant_audit',
    description:
      'Inspect durable delegated execution grant metadata and secret-redacted audit history for the authenticated owner.',
    inputSchema: {
      type: 'object',
      properties: {
        grantId: { type: 'string', maxLength: 120 },
        provider: { type: 'string', maxLength: 60 },
        status: { type: 'string', enum: ['active', 'expired', 'revoked', 'exhausted'] },
        limit: { type: 'number', minimum: 1, maximum: 200 },
      },
    },
    async execute(args = {}, { db, principal, env } = {}) {
      const ownerId = String(principal?.userId || principal?.id || 'anonymous');
      const store = resolveStore(db, { env });
      const [grants, auditEvents] = await Promise.all([
        store.listGrants({
          ownerId,
          provider: args.provider,
          status: args.status,
          limit: args.limit || 50,
        }),
        store.listAudit({
          ownerId,
          grantId: args.grantId,
          limit: args.limit || 50,
        }),
      ]);
      return buildTextResult({
        ownerId,
        grantCount: grants.length,
        auditEventCount: auditEvents.length,
        grants: redactTelemetryValue(grants),
        auditEvents: redactTelemetryValue(auditEvents),
      });
    },
  },

  {
    name: 'atax_worker_telemetry_summary',
    scope: 'atax:read',
    description:
      'Inspect Cloudflare Worker execution telemetry: latency percentiles (p50/p95/p99), subrequest counts, execution mode breakdown, and classified 503 root causes (secret-redacted).',
    inputSchema: {
      type: 'object',
      properties: {
        provider: { type: 'string', maxLength: 60 },
        executionMode: { type: 'string', maxLength: 60 },
        includeRecentEvents: { type: 'boolean' },
        onlyErrors: { type: 'boolean' },
        limit: { type: 'number', minimum: 1, maximum: 200 },
      },
    },
    async invoke(args = {}) {
      return this.execute(args);
    },
    async execute(args = {}) {
      const summary = globalWorkerTelemetry.summarize({
        provider: args.provider || null,
        executionMode: args.executionMode || null,
      });
      const payload = { summary };
      if (args.includeRecentEvents) {
        payload.recentEvents = globalWorkerTelemetry.listEvents({
          provider: args.provider || null,
          executionMode: args.executionMode || null,
          onlyErrors: Boolean(args.onlyErrors),
          limit: args.limit || 25,
        });
      }
      return buildTextResult(payload);
    },
  },
];

export { InMemoryMcpGrantStore };
