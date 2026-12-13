/**
 * Direct provider execution grants.
 *
 * ATAX authenticates, authorizes and issues a provider-native, narrowly scoped grant.
 * The caller then talks directly to the provider; ATAX does not proxy the data plane.
 * Provider adapters must mint credentials that the provider itself enforces. An ATAX
 * signature alone is never represented as provider authorization.
 *
 * Secret-bearing grant fields are response-only: never persist, log, cache, or place
 * them in Cortex/WorkSocket context. Persist only the redacted audit metadata.
 */

export type DirectGrantMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export type DirectGrantAuthorization =
  | { kind: "bearer"; headerName: "Authorization"; value: string }
  | { kind: "header"; headerName: string; value: string }
  | { kind: "supabase_rls"; publishableKey: string; userJwt: string }
  | { kind: "signed_url"; value: string };

export interface DirectGrantRequest {
  ownerSubject: string;
  actorId: string;
  provider: string;
  operation: string;
  resource: string;
  method: DirectGrantMethod;
  ttlSeconds?: number;
  maxUses?: number;
  purpose: string;
}

export interface ProviderIssuedDirectGrant {
  endpoint: string;
  method: DirectGrantMethod;
  resource: string;
  expiresAt: string;
  maxUses: number;
  authorization: DirectGrantAuthorization;
}

export interface DirectExecutionGrant extends ProviderIssuedDirectGrant {
  grantId: string;
  provider: string;
  operation: string;
  ownerSubject: string;
  issuedAt: string;
  delivery: "direct";
}

export interface ProviderDirectGrantAdapter {
  readonly provider: string;
  /** Exact HTTPS origins this adapter is permitted to return. */
  readonly allowedOrigins: readonly string[];
  issueGrant(request: DirectGrantRequest & { ttlSeconds: number; maxUses: number }): Promise<ProviderIssuedDirectGrant>;
  revokeGrant?(grant: DirectExecutionGrant): Promise<void>;
}

export interface DirectGrantAuditEvent {
  event: "direct_grant_issued" | "direct_grant_denied" | "direct_grant_revoked";
  grantId?: string;
  ownerSubject: string;
  actorId: string;
  provider: string;
  operation: string;
  resource: string;
  method: DirectGrantMethod;
  expiresAt?: string;
  reason?: string;
  /** Deliberately excludes authorization material and signed URL query strings. */
  endpointOrigin?: string;
  timestamp: string;
}

export class DirectGrantError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(message: string, code = "DIRECT_GRANT_INVALID", statusCode = 400) {
    super(message);
    this.name = "DirectGrantError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

function validIdentifier(value: string): boolean {
  return /^[a-z][a-z0-9_.:-]{1,95}$/.test(value);
}

function validateResource(resource: string): void {
  if (!resource || resource.length > 512 || /[\*{}\n\r]/.test(resource)) {
    throw new DirectGrantError("A concrete, bounded resource scope is required.", "RESOURCE_SCOPE_INVALID");
  }
}

function validateAuthorization(auth: DirectGrantAuthorization): void {
  if (!auth || typeof auth !== "object") {
    throw new DirectGrantError("Provider did not return authorization material.", "PROVIDER_GRANT_INVALID", 502);
  }
  if (auth.kind === "supabase_rls") {
    if (!auth.publishableKey || !auth.userJwt) {
      throw new DirectGrantError("Supabase direct grants require a publishable key and user JWT.", "SUPABASE_RLS_GRANT_INVALID", 502);
    }
    const parts = auth.userJwt.split(".");
    if (parts.length !== 3) {
      throw new DirectGrantError("Supabase direct grants require a user access JWT.", "SUPABASE_RLS_GRANT_INVALID", 502);
    }
    try {
      const payload = JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/")));
      if (payload.role !== "authenticated" || typeof payload.sub !== "string" || !payload.sub) {
        throw new Error("JWT is not an authenticated user token.");
      }
    } catch {
      throw new DirectGrantError("Service-role, anon-role, malformed, or unverifiable JWTs cannot be delegated as user grants.", "SUPABASE_RLS_GRANT_INVALID", 502);
    }
    return;
  }
  if (auth.kind === "signed_url") {
    let signed: URL;
    try { signed = new URL(auth.value); } catch {
      throw new DirectGrantError("Provider returned an invalid signed URL.", "PROVIDER_GRANT_INVALID", 502);
    }
    if (signed.protocol !== "https:" || signed.username || signed.password) {
      throw new DirectGrantError("Signed URLs must use HTTPS and contain no URL credentials.", "PROVIDER_GRANT_INVALID", 502);
    }
    return;
  }
  if ((auth.kind === "bearer" || auth.kind === "header") && auth.value.trim()) {
    if (auth.kind === "header" && (!/^[A-Za-z0-9-]{1,64}$/.test(auth.headerName) || /^(cookie|host|origin|referer)$/i.test(auth.headerName))) {
      throw new DirectGrantError("Provider returned a prohibited authorization header.", "PROVIDER_GRANT_INVALID", 502);
    }
    return;
  }
  throw new DirectGrantError("Provider returned empty or unsupported authorization material.", "PROVIDER_GRANT_INVALID", 502);
}

export class DirectProviderExecutionBroker {
  private readonly adapters = new Map<string, ProviderDirectGrantAdapter>();
  private readonly issued = new Map<string, DirectExecutionGrant>();
  private readonly audit: DirectGrantAuditEvent[] = [];
  private readonly now: () => number;
  private readonly maxTtlSeconds: number;
  private readonly auditSink?: (event: DirectGrantAuditEvent) => Promise<void> | void;

  constructor(options: {
    adapters?: ProviderDirectGrantAdapter[];
    now?: () => number;
    maxTtlSeconds?: number;
    auditSink?: (event: DirectGrantAuditEvent) => Promise<void> | void;
  } = {}) {
    this.now = options.now || (() => Date.now());
    this.maxTtlSeconds = Math.min(900, Math.max(1, options.maxTtlSeconds ?? 300));
    this.auditSink = options.auditSink;
    for (const adapter of options.adapters || []) {
      const key = adapter.provider.toLowerCase();
      if (!validIdentifier(key) || this.adapters.has(key)) {
        throw new DirectGrantError("Provider adapter identifiers must be unique and valid.", "ADAPTER_REGISTRATION_INVALID");
      }
      this.adapters.set(key, adapter);
    }
  }

  private async record(event: DirectGrantAuditEvent): Promise<void> {
    this.audit.push(event);
    if (this.audit.length > 1000) this.audit.splice(0, this.audit.length - 1000);
    await this.auditSink?.(event);
  }

  async issue(request: DirectGrantRequest): Promise<DirectExecutionGrant> {
    const provider = String(request.provider || "").toLowerCase();
    const operation = String(request.operation || "").toLowerCase();
    const nowMs = this.now();
    const ttlSeconds = request.ttlSeconds ?? 120;
    const maxUses = request.maxUses ?? 1;

    if (!request.ownerSubject || !request.actorId || !request.purpose) {
      throw new DirectGrantError("Owner, actor and purpose are required.", "GRANT_PRINCIPAL_REQUIRED");
    }
    if (!validIdentifier(provider) || !validIdentifier(operation)) {
      throw new DirectGrantError("Provider and operation identifiers are invalid.", "OPERATION_INVALID");
    }
    validateResource(request.resource);
    if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(request.method)) {
      throw new DirectGrantError("Unsupported provider method.", "METHOD_INVALID");
    }
    if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > this.maxTtlSeconds) {
      throw new DirectGrantError(`Grant TTL must be between 1 and ${this.maxTtlSeconds} seconds.`, "GRANT_TTL_INVALID");
    }
    if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 100) {
      throw new DirectGrantError("Grant maxUses must be between 1 and 100.", "GRANT_USE_LIMIT_INVALID");
    }

    const adapter = this.adapters.get(provider);
    if (!adapter) {
      await this.record({
        event: "direct_grant_denied", ownerSubject: request.ownerSubject, actorId: request.actorId,
        provider, operation, resource: request.resource, method: request.method,
        reason: "No provider-native delegation adapter is configured.", timestamp: new Date(nowMs).toISOString(),
      });
      throw new DirectGrantError("Direct delegation is not configured for this provider; use an explicitly authorized mediated operation.", "DIRECT_DELEGATION_UNAVAILABLE", 409);
    }

    const issued = await adapter.issueGrant({ ...request, provider, operation, ttlSeconds, maxUses });
    const endpoint = new URL(issued.endpoint);
    if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.hash) {
      throw new DirectGrantError("Provider endpoint must be an HTTPS URL without embedded credentials or fragments.", "PROVIDER_ENDPOINT_INVALID", 502);
    }
    if (!adapter.allowedOrigins.includes(endpoint.origin)) {
      throw new DirectGrantError("Provider adapter returned an endpoint outside its declared origin allowlist.", "PROVIDER_ORIGIN_REJECTED", 502);
    }
    if (issued.method !== request.method || issued.resource !== request.resource) {
      throw new DirectGrantError("Provider grant widened or changed the requested method/resource scope.", "PROVIDER_SCOPE_WIDENED", 502);
    }
    const expiresAtMs = Date.parse(issued.expiresAt);
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs || expiresAtMs > nowMs + ttlSeconds * 1000 + 2_000) {
      throw new DirectGrantError("Provider grant expiry is invalid or exceeds the requested lifetime.", "PROVIDER_EXPIRY_INVALID", 502);
    }
    if (!Number.isInteger(issued.maxUses) || issued.maxUses < 1 || issued.maxUses > maxUses) {
      throw new DirectGrantError("Provider grant use limit exceeds the requested limit.", "PROVIDER_USE_LIMIT_INVALID", 502);
    }
    validateAuthorization(issued.authorization);

    const grant: DirectExecutionGrant = {
      ...issued,
      grantId: `dgrant_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`,
      provider,
      operation,
      ownerSubject: request.ownerSubject,
      issuedAt: new Date(nowMs).toISOString(),
      delivery: "direct",
    };
    this.issued.set(grant.grantId, grant);
    await this.record({
      event: "direct_grant_issued", grantId: grant.grantId, ownerSubject: request.ownerSubject,
      actorId: request.actorId, provider, operation, resource: request.resource, method: request.method,
      expiresAt: grant.expiresAt, endpointOrigin: endpoint.origin, timestamp: new Date(nowMs).toISOString(),
    });
    return grant;
  }

  async revoke(grantId: string, ownerSubject: string, actorId: string): Promise<boolean> {
    const grant = this.issued.get(grantId);
    if (!grant) return false;
    if (grant.ownerSubject !== ownerSubject) {
      throw new DirectGrantError("Grant belongs to another owner.", "GRANT_OWNER_MISMATCH", 403);
    }
    const adapter = this.adapters.get(grant.provider);
    await adapter?.revokeGrant?.(grant);
    this.issued.delete(grantId);
    await this.record({
      event: "direct_grant_revoked", grantId, ownerSubject, actorId, provider: grant.provider,
      operation: grant.operation, resource: grant.resource, method: grant.method,
      timestamp: new Date(this.now()).toISOString(),
    });
    return true;
  }

  listAudit(ownerSubject: string): DirectGrantAuditEvent[] {
    return this.audit.filter((event) => event.ownerSubject === ownerSubject).map((event) => ({ ...event }));
  }
}
