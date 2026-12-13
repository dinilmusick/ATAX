/**
 * Direct provider execution grants & durable control-plane broker.
 *
 * ATAX authenticates, authorizes, and issues a provider-native, narrowly scoped grant.
 * The caller then talks directly to the provider; ATAX does not proxy the data plane.
 * Provider adapters must mint credentials that the provider itself enforces. An ATAX
 * signature alone is never represented as provider authorization.
 *
 * SECURITY INVARIANT:
 * Secret-bearing grant fields (`authorization`, signed URL query strings, bearer tokens,
 * JWTs) are response-only: NEVER persist, log, cache in Cortex/WorkSocket context, or
 * include in error messages. Persist only the redacted grant metadata and audit trail.
 */

export type DirectGrantMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export type ExecutionMode =
  | "direct_delegated"
  | "direct_signed_operation"
  | "mediated";

export type GrantMode =
  | "single_use"
  | "limited_use"
  | "reusable_window";

export type GrantStatus = "active" | "expired" | "revoked" | "exhausted";

export type DirectGrantAuthorization =
  | { kind: "bearer"; headerName: "Authorization"; value: string }
  | { kind: "header"; headerName: string; value: string }
  | { kind: "supabase_rls"; publishableKey: string; userJwt: string }
  | { kind: "signed_url"; value: string };

export interface DirectGrantRequest {
  ownerSubject: string;
  actorId: string;
  provider: string;
  accountAlias?: string;
  operation: string;
  resource: string;
  method: DirectGrantMethod;
  ttlSeconds?: number;
  maxUses?: number;
  grantMode?: GrantMode;
  renewable?: boolean;
  idempotencyKey?: string;
  audience?: string;
  purpose: string;
}

export interface ProviderIssuedDirectGrant {
  endpoint: string;
  method: DirectGrantMethod;
  resource: string;
  expiresAt: string;
  maxUses: number;
  authorization: DirectGrantAuthorization;
  executionMode?: Exclude<ExecutionMode, "mediated">;
  providerEnforcesUseLimit?: boolean;
  revocationSupported?: boolean;
  executionInstructions?: Record<string, unknown>;
}

export interface DirectExecutionGrant extends ProviderIssuedDirectGrant {
  grantId: string;
  provider: string;
  accountAlias?: string;
  operation: string;
  ownerSubject: string;
  actorId: string;
  issuedAt: string;
  delivery: "direct";
  executionMode: Exclude<ExecutionMode, "mediated">;
  grantMode: GrantMode;
  providerEnforcesUseLimit: boolean;
  renewable: boolean;
  renewedFromGrantId?: string;
  revocationSupported: boolean;
}

/**
 * Redacted durable metadata record. Deliberately omits `authorization` and
 * signed URL query parameters so secrets never touch persistent storage.
 */
export interface DurableGrantRecord {
  grantId: string;
  ownerSubject: string;
  actorId: string;
  provider: string;
  accountAlias?: string;
  operation: string;
  resource: string;
  method: DirectGrantMethod;
  executionMode: ExecutionMode;
  grantMode: GrantMode;
  maxUses: number | null;
  usesRecorded: number;
  providerEnforcesUseLimit: boolean;
  renewable: boolean;
  renewedFromGrantId?: string;
  idempotencyKey?: string;
  status: GrantStatus;
  endpointOrigin: string;
  purpose: string;
  issuedAt: string;
  expiresAt: string;
  revokedAt?: string;
  revocationReason?: string;
  providerRevoked: boolean;
}

export interface ProviderDirectGrantAdapter {
  readonly provider: string;
  /** Exact HTTPS origins this adapter is permitted to return. */
  readonly allowedOrigins: readonly string[];
  readonly executionMode?: Exclude<ExecutionMode, "mediated">;
  readonly providerEnforcesUseLimit?: boolean;
  readonly revocationSupported?: boolean;
  readonly corsBrowserCompatible?: boolean;
  issueGrant(
    request: DirectGrantRequest & {
      ttlSeconds: number;
      maxUses: number;
      grantMode: GrantMode;
    }
  ): Promise<ProviderIssuedDirectGrant>;
  revokeGrant?(grant: DirectExecutionGrant | DurableGrantRecord): Promise<boolean | void>;
}

export interface DirectGrantAuditEvent {
  event:
    | "direct_grant_issued"
    | "direct_grant_renewed"
    | "direct_grant_denied"
    | "direct_grant_revoked"
    | "direct_grant_used"
    | "direct_grant_fallback_mediated";
  grantId?: string;
  ownerSubject: string;
  actorId: string;
  provider: string;
  operation: string;
  resource: string;
  method: DirectGrantMethod;
  executionMode?: ExecutionMode;
  expiresAt?: string;
  reason?: string;
  /** Deliberately excludes authorization material and signed URL query strings. */
  endpointOrigin?: string;
  timestamp: string;
}

export interface DirectGrantStore {
  saveGrant(record: DurableGrantRecord): Promise<void>;
  getGrant(grantId: string, ownerSubject: string): Promise<DurableGrantRecord | null>;
  findByIdempotencyKey(
    ownerSubject: string,
    actorId: string,
    idempotencyKey: string
  ): Promise<DurableGrantRecord | null>;
  listGrants(
    ownerSubject: string,
    filter?: { status?: GrantStatus; provider?: string; actorId?: string }
  ): Promise<DurableGrantRecord[]>;
  countActiveGrants(ownerSubject: string, actorId: string, nowIso: string): Promise<number>;
  countRecentGrants(ownerSubject: string, actorId: string, sinceIso: string): Promise<number>;
  markRevoked(
    grantId: string,
    ownerSubject: string,
    reason: string,
    revokedAt: string,
    providerRevoked: boolean
  ): Promise<DurableGrantRecord | null>;
  recordUsage(
    grantId: string,
    ownerSubject: string,
    actorId: string,
    nowIso: string
  ): Promise<DurableGrantRecord>;
  appendAudit(event: DirectGrantAuditEvent): Promise<void>;
  listAudit(ownerSubject: string, limit?: number): Promise<DirectGrantAuditEvent[]>;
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

export function redactDelegatedSecrets(input: unknown): unknown {
  if (typeof input === "string") {
    return input
      .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}\b/gi, "$1[REDACTED]")
      .replace(/\b(gh[pousr]_[A-Za-z0-9_]{10,})\b/g, "[REDACTED_GH_TOKEN]")
      .replace(/\b(eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,})\b/g, "[REDACTED_JWT]")
      .replace(/([?&](?:Authorization|token|access_token|sig|signature|X-Amz-Signature)=)[^&\s]+/gi, "$1[REDACTED]");
  }
  if (Array.isArray(input)) return input.map(redactDelegatedSecrets);
  if (input && typeof input === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      if (/^(authorization|userjwt|publishablekey|secret|token|password|apikey|credential|signedurl)$/i.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactDelegatedSecrets(v);
      }
    }
    return out;
  }
  return input;
}

function validIdentifier(value: string): boolean {
  return /^[a-z][a-z0-9_.:-]{1,95}$/.test(value);
}

function validateResource(resource: string): void {
  if (!resource || resource.length > 512 || /[\*{}\n\r]/.test(resource)) {
    throw new DirectGrantError("A concrete, bounded resource scope is required.", "RESOURCE_SCOPE_INVALID");
  }
}

function decodeBase64Url(input: string): string {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  if (typeof atob === "function") return atob(padded);
  return Buffer.from(padded, "base64").toString("utf8");
}

function generateGrantId(): string {
  if (typeof globalThis.crypto !== "undefined" && typeof globalThis.crypto.randomUUID === "function") {
    return `dgr_${globalThis.crypto.randomUUID().replace(/-/g, "")}`;
  }
  return `dgr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 14)}`;
}

export function validateAuthorization(auth: DirectGrantAuthorization, nowMs = Date.now()): void {
  if (!auth || typeof auth !== "object") {
    throw new DirectGrantError("Provider did not return authorization material.", "PROVIDER_GRANT_INVALID", 502);
  }
  if (auth.kind === "supabase_rls") {
    if (!auth.publishableKey || !auth.userJwt) {
      throw new DirectGrantError(
        "Supabase direct grants require a publishable key and user JWT.",
        "SUPABASE_RLS_GRANT_INVALID",
        502
      );
    }
    const parts = auth.userJwt.split(".");
    if (parts.length !== 3) {
      throw new DirectGrantError(
        "Supabase direct grants require a user access JWT.",
        "SUPABASE_RLS_GRANT_INVALID",
        502
      );
    }
    try {
      const payload = JSON.parse(decodeBase64Url(parts[1]));
      if (payload.role !== "authenticated" || typeof payload.sub !== "string" || !payload.sub) {
        throw new Error("JWT is not an authenticated user token.");
      }
      if (typeof payload.exp === "number" && payload.exp * 1000 <= nowMs) {
        throw new Error("User JWT is expired.");
      }
    } catch {
      throw new DirectGrantError(
        "Service-role, anon-role, malformed, expired, or unverifiable JWTs cannot be delegated as user grants.",
        "SUPABASE_RLS_GRANT_INVALID",
        502
      );
    }
    return;
  }
  if (auth.kind === "signed_url") {
    let signed: URL;
    try {
      signed = new URL(auth.value);
    } catch {
      throw new DirectGrantError("Provider returned an invalid signed URL.", "PROVIDER_GRANT_INVALID", 502);
    }
    if (signed.protocol !== "https:" || signed.username || signed.password) {
      throw new DirectGrantError(
        "Signed URLs must use HTTPS and contain no URL credentials.",
        "PROVIDER_GRANT_INVALID",
        502
      );
    }
    return;
  }
  if ((auth.kind === "bearer" || auth.kind === "header") && auth.value.trim()) {
    if (
      auth.kind === "header" &&
      (!/^[A-Za-z0-9-]{1,64}$/.test(auth.headerName) || /^(cookie|host|origin|referer)$/i.test(auth.headerName))
    ) {
      throw new DirectGrantError(
        "Provider returned a prohibited authorization header.",
        "PROVIDER_GRANT_INVALID",
        502
      );
    }
    return;
  }
  throw new DirectGrantError(
    "Provider returned empty or unsupported authorization material.",
    "PROVIDER_GRANT_INVALID",
    502
  );
}

/**
 * In-memory durable store implementation (primarily for unit tests and local dev).
 */
export class InMemoryDirectGrantStore implements DirectGrantStore {
  private readonly grants = new Map<string, DurableGrantRecord>();
  private readonly audits: DirectGrantAuditEvent[] = [];

  async saveGrant(record: DurableGrantRecord): Promise<void> {
    this.grants.set(record.grantId, { ...record });
  }

  async getGrant(grantId: string, ownerSubject: string): Promise<DurableGrantRecord | null> {
    const rec = this.grants.get(grantId);
    if (!rec || rec.ownerSubject !== ownerSubject) return null;
    return { ...rec };
  }

  async findByIdempotencyKey(
    ownerSubject: string,
    actorId: string,
    idempotencyKey: string
  ): Promise<DurableGrantRecord | null> {
    for (const rec of this.grants.values()) {
      if (
        rec.ownerSubject === ownerSubject &&
        rec.actorId === actorId &&
        rec.idempotencyKey === idempotencyKey
      ) {
        return { ...rec };
      }
    }
    return null;
  }

  async listGrants(
    ownerSubject: string,
    filter?: { status?: GrantStatus; provider?: string; actorId?: string }
  ): Promise<DurableGrantRecord[]> {
    return [...this.grants.values()]
      .filter((rec) => {
        if (rec.ownerSubject !== ownerSubject) return false;
        if (filter?.status && rec.status !== filter.status) return false;
        if (filter?.provider && rec.provider !== filter.provider) return false;
        if (filter?.actorId && rec.actorId !== filter.actorId) return false;
        return true;
      })
      .map((r) => ({ ...r }));
  }

  async countActiveGrants(ownerSubject: string, actorId: string, nowIso: string): Promise<number> {
    const nowMs = Date.parse(nowIso);
    let count = 0;
    for (const rec of this.grants.values()) {
      if (
        rec.ownerSubject === ownerSubject &&
        rec.actorId === actorId &&
        rec.status === "active" &&
        Date.parse(rec.expiresAt) > nowMs
      ) {
        count += 1;
      }
    }
    return count;
  }

  async countRecentGrants(ownerSubject: string, actorId: string, sinceIso: string): Promise<number> {
    const sinceMs = Date.parse(sinceIso);
    let count = 0;
    for (const rec of this.grants.values()) {
      if (
        rec.ownerSubject === ownerSubject &&
        rec.actorId === actorId &&
        Date.parse(rec.issuedAt) >= sinceMs
      ) {
        count += 1;
      }
    }
    return count;
  }

  async markRevoked(
    grantId: string,
    ownerSubject: string,
    reason: string,
    revokedAt: string,
    providerRevoked: boolean
  ): Promise<DurableGrantRecord | null> {
    const rec = this.grants.get(grantId);
    if (!rec || rec.ownerSubject !== ownerSubject) return null;
    rec.status = "revoked";
    rec.revokedAt = rec.revokedAt || revokedAt;
    rec.revocationReason = reason;
    rec.providerRevoked = rec.providerRevoked || providerRevoked;
    return { ...rec };
  }

  async recordUsage(
    grantId: string,
    ownerSubject: string,
    actorId: string,
    nowIso: string
  ): Promise<DurableGrantRecord> {
    const rec = this.grants.get(grantId);
    if (!rec || rec.ownerSubject !== ownerSubject || rec.actorId !== actorId) {
      throw new DirectGrantError("Delegated execution grant not found or access denied.", "GRANT_NOT_FOUND", 404);
    }
    if (rec.status === "revoked") {
      throw new DirectGrantError("Delegated execution grant has been revoked.", "GRANT_REVOKED", 403);
    }
    if (Date.parse(rec.expiresAt) <= Date.parse(nowIso)) {
      rec.status = "expired";
      throw new DirectGrantError("Delegated execution grant has expired.", "GRANT_EXPIRED", 403);
    }
    if (rec.maxUses !== null && rec.usesRecorded >= rec.maxUses) {
      rec.status = "exhausted";
      throw new DirectGrantError("Delegated execution grant use limit reached.", "GRANT_EXHAUSTED", 403);
    }
    rec.usesRecorded += 1;
    if (rec.maxUses !== null && rec.usesRecorded >= rec.maxUses) {
      rec.status = "exhausted";
    }
    return { ...rec };
  }

  async appendAudit(event: DirectGrantAuditEvent): Promise<void> {
    this.audits.push({ ...event });
    if (this.audits.length > 5000) this.audits.splice(0, this.audits.length - 5000);
  }

  async listAudit(ownerSubject: string, limit = 100): Promise<DirectGrantAuditEvent[]> {
    return this.audits
      .filter((e) => e.ownerSubject === ownerSubject)
      .slice(-Math.max(1, Math.min(limit, 500)));
  }
}

/**
 * Canonical Supabase PostgREST/Data API durable store for grant metadata & audit logs.
 * Persists strictly redacted metadata; zero secret columns exist in the schema.
 */
export class SupabaseDirectGrantStore implements DirectGrantStore {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetcher: typeof fetch;

  constructor(options: { supabaseUrl: string; serviceRoleKey: string; fetcher?: typeof fetch }) {
    if (!options.supabaseUrl || !options.serviceRoleKey) {
      throw new DirectGrantError("Supabase store requires supabaseUrl and serviceRoleKey.", "STORE_UNCONFIGURED", 503);
    }
    this.baseUrl = options.supabaseUrl.replace(/\/+$/, "");
    this.apiKey = options.serviceRoleKey;
    this.fetcher = options.fetcher || fetch;
  }

  private headers(prefer?: string): Record<string, string> {
    return {
      apikey: this.apiKey,
      Authorization: `Bearer ${this.apiKey}`,
      "Content-Type": "application/json",
      ...(prefer ? { Prefer: prefer } : {}),
    };
  }

  private static toRecord(row: Record<string, unknown>): DurableGrantRecord {
    return {
      grantId: String(row.grant_id),
      ownerSubject: String(row.owner_subject),
      actorId: String(row.actor_id),
      provider: String(row.provider),
      accountAlias: row.account_alias ? String(row.account_alias) : undefined,
      operation: String(row.operation),
      resource: String(row.resource),
      method: String(row.method) as DirectGrantMethod,
      executionMode: String(row.execution_mode) as ExecutionMode,
      grantMode: String(row.grant_mode) as GrantMode,
      maxUses: row.max_uses === null || row.max_uses === undefined ? null : Number(row.max_uses),
      usesRecorded: Number(row.uses_recorded || 0),
      providerEnforcesUseLimit: Boolean(row.provider_enforces_use_limit),
      renewable: Boolean(row.renewable),
      renewedFromGrantId: row.renewed_from_grant_id ? String(row.renewed_from_grant_id) : undefined,
      idempotencyKey: row.idempotency_key ? String(row.idempotency_key) : undefined,
      status: String(row.status) as GrantStatus,
      endpointOrigin: String(row.endpoint_origin),
      purpose: String(row.purpose),
      issuedAt: String(row.issued_at),
      expiresAt: String(row.expires_at),
      revokedAt: row.revoked_at ? String(row.revoked_at) : undefined,
      revocationReason: row.revocation_reason ? String(row.revocation_reason) : undefined,
      providerRevoked: Boolean(row.provider_revoked),
    };
  }

  async saveGrant(record: DurableGrantRecord): Promise<void> {
    const res = await this.fetcher(`${this.baseUrl}/rest/v1/delegated_execution_grants`, {
      method: "POST",
      headers: this.headers("return=minimal"),
      body: JSON.stringify({
        grant_id: record.grantId,
        owner_subject: record.ownerSubject,
        actor_id: record.actorId,
        provider: record.provider,
        account_alias: record.accountAlias ?? null,
        operation: record.operation,
        resource: record.resource,
        method: record.method,
        execution_mode: record.executionMode,
        grant_mode: record.grantMode,
        max_uses: record.maxUses,
        uses_recorded: record.usesRecorded,
        provider_enforces_use_limit: record.providerEnforcesUseLimit,
        renewable: record.renewable,
        renewed_from_grant_id: record.renewedFromGrantId ?? null,
        idempotency_key: record.idempotencyKey ?? null,
        status: record.status,
        endpoint_origin: record.endpointOrigin,
        purpose: record.purpose,
        issued_at: record.issuedAt,
        expires_at: record.expiresAt,
        provider_revoked: record.providerRevoked,
      }),
    });
    if (!res.ok) {
      throw new DirectGrantError(`Failed to persist grant metadata (HTTP ${res.status}).`, "STORE_WRITE_FAILED", 502);
    }
  }

  async getGrant(grantId: string, ownerSubject: string): Promise<DurableGrantRecord | null> {
    const qs = new URLSearchParams({
      grant_id: `eq.${grantId}`,
      owner_subject: `eq.${ownerSubject}`,
      limit: "1",
    });
    const res = await this.fetcher(`${this.baseUrl}/rest/v1/delegated_execution_grants?${qs}`, {
      headers: this.headers(),
    });
    if (!res.ok) return null;
    const rows = (await res.json()) as Record<string, unknown>[];
    return rows.length ? SupabaseDirectGrantStore.toRecord(rows[0]) : null;
  }

  async findByIdempotencyKey(
    ownerSubject: string,
    actorId: string,
    idempotencyKey: string
  ): Promise<DurableGrantRecord | null> {
    const qs = new URLSearchParams({
      owner_subject: `eq.${ownerSubject}`,
      actor_id: `eq.${actorId}`,
      idempotency_key: `eq.${idempotencyKey}`,
      limit: "1",
    });
    const res = await this.fetcher(`${this.baseUrl}/rest/v1/delegated_execution_grants?${qs}`, {
      headers: this.headers(),
    });
    if (!res.ok) return null;
    const rows = (await res.json()) as Record<string, unknown>[];
    return rows.length ? SupabaseDirectGrantStore.toRecord(rows[0]) : null;
  }

  async listGrants(
    ownerSubject: string,
    filter?: { status?: GrantStatus; provider?: string; actorId?: string }
  ): Promise<DurableGrantRecord[]> {
    const qs = new URLSearchParams({
      owner_subject: `eq.${ownerSubject}`,
      order: "issued_at.desc",
      limit: "200",
    });
    if (filter?.status) qs.set("status", `eq.${filter.status}`);
    if (filter?.provider) qs.set("provider", `eq.${filter.provider}`);
    if (filter?.actorId) qs.set("actor_id", `eq.${filter.actorId}`);
    const res = await this.fetcher(`${this.baseUrl}/rest/v1/delegated_execution_grants?${qs}`, {
      headers: this.headers(),
    });
    if (!res.ok) return [];
    const rows = (await res.json()) as Record<string, unknown>[];
    return rows.map(SupabaseDirectGrantStore.toRecord);
  }

  async countActiveGrants(ownerSubject: string, actorId: string, nowIso: string): Promise<number> {
    const qs = new URLSearchParams({
      owner_subject: `eq.${ownerSubject}`,
      actor_id: `eq.${actorId}`,
      status: "eq.active",
      expires_at: `gt.${nowIso}`,
      select: "grant_id",
    });
    const res = await this.fetcher(`${this.baseUrl}/rest/v1/delegated_execution_grants?${qs}`, {
      headers: this.headers(),
    });
    if (!res.ok) return 0;
    const rows = (await res.json()) as unknown[];
    return rows.length;
  }

  async countRecentGrants(ownerSubject: string, actorId: string, sinceIso: string): Promise<number> {
    const qs = new URLSearchParams({
      owner_subject: `eq.${ownerSubject}`,
      actor_id: `eq.${actorId}`,
      issued_at: `gte.${sinceIso}`,
      select: "grant_id",
    });
    const res = await this.fetcher(`${this.baseUrl}/rest/v1/delegated_execution_grants?${qs}`, {
      headers: this.headers(),
    });
    if (!res.ok) return 0;
    const rows = (await res.json()) as unknown[];
    return rows.length;
  }

  async markRevoked(
    grantId: string,
    ownerSubject: string,
    reason: string,
    _revokedAt: string,
    providerRevoked: boolean
  ): Promise<DurableGrantRecord | null> {
    const res = await this.fetcher(`${this.baseUrl}/rest/v1/rpc/atax_direct_grant_revoke_v1`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({
        grant_id_in: grantId,
        owner_subject_in: ownerSubject,
        reason_in: reason,
        provider_revoked_in: providerRevoked,
      }),
    });
    if (!res.ok) return null;
    return this.getGrant(grantId, ownerSubject);
  }

  async recordUsage(
    grantId: string,
    ownerSubject: string,
    actorId: string,
    _nowIso: string
  ): Promise<DurableGrantRecord> {
    const res = await this.fetcher(`${this.baseUrl}/rest/v1/rpc/atax_direct_grant_record_usage_v1`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({
        grant_id_in: grantId,
        owner_subject_in: ownerSubject,
        actor_id_in: actorId,
      }),
    });
    if (!res.ok) {
      throw new DirectGrantError(`Failed to record grant usage (HTTP ${res.status}).`, "GRANT_USAGE_FAILED", 403);
    }
    const updated = await this.getGrant(grantId, ownerSubject);
    if (!updated) throw new DirectGrantError("Delegated execution grant not found.", "GRANT_NOT_FOUND", 404);
    return updated;
  }

  async appendAudit(event: DirectGrantAuditEvent): Promise<void> {
    await this.fetcher(`${this.baseUrl}/rest/v1/delegated_execution_audit_events`, {
      method: "POST",
      headers: this.headers("return=minimal"),
      body: JSON.stringify({
        event_type: event.event,
        grant_id: event.grantId ?? null,
        owner_subject: event.ownerSubject,
        actor_id: event.actorId,
        provider: event.provider,
        operation: event.operation,
        resource: event.resource,
        method: event.method,
        execution_mode: event.executionMode ?? "direct_delegated",
        endpoint_origin: event.endpointOrigin ?? null,
        reason: event.reason ?? null,
        expires_at: event.expiresAt ?? null,
        created_at: event.timestamp,
      }),
    });
  }

  async listAudit(ownerSubject: string, limit = 100): Promise<DirectGrantAuditEvent[]> {
    const qs = new URLSearchParams({
      owner_subject: `eq.${ownerSubject}`,
      order: "created_at.desc",
      limit: String(Math.max(1, Math.min(limit, 500))),
    });
    const res = await this.fetcher(`${this.baseUrl}/rest/v1/delegated_execution_audit_events?${qs}`, {
      headers: this.headers(),
    });
    if (!res.ok) return [];
    const rows = (await res.json()) as Record<string, unknown>[];
    return rows.map((r) => ({
      event: String(r.event_type) as DirectGrantAuditEvent["event"],
      grantId: r.grant_id ? String(r.grant_id) : undefined,
      ownerSubject: String(r.owner_subject),
      actorId: String(r.actor_id),
      provider: String(r.provider),
      operation: String(r.operation),
      resource: String(r.resource),
      method: String(r.method) as DirectGrantMethod,
      executionMode: r.execution_mode ? (String(r.execution_mode) as ExecutionMode) : undefined,
      endpointOrigin: r.endpoint_origin ? String(r.endpoint_origin) : undefined,
      reason: r.reason ? String(r.reason) : undefined,
      expiresAt: r.expires_at ? String(r.expires_at) : undefined,
      timestamp: String(r.created_at),
    }));
  }
}

export class DirectProviderExecutionBroker {
  private readonly adapters = new Map<string, ProviderDirectGrantAdapter>();
  private readonly store: DirectGrantStore;
  private readonly localAuditMirror: DirectGrantAuditEvent[] = [];
  private readonly ephemeralRevocationHandles = new Map<string, DirectExecutionGrant>();
  private readonly inFlightKeys = new Set<string>();
  private readonly now: () => number;
  private readonly maxTtlSeconds: number;
  private readonly maxActiveGrantsPerActor: number;
  private readonly maxGrantsPerMinute: number;
  private readonly auditSink?: (event: DirectGrantAuditEvent) => void | Promise<void>;

  constructor(options: {
    adapters?: ProviderDirectGrantAdapter[];
    store?: DirectGrantStore;
    now?: () => number;
    maxTtlSeconds?: number;
    maxActiveGrantsPerActor?: number;
    maxGrantsPerMinute?: number;
    auditSink?: (event: DirectGrantAuditEvent) => void | Promise<void>;
  } = {}) {
    this.now = options.now ?? (() => Date.now());
    this.maxTtlSeconds = Math.min(Math.max(options.maxTtlSeconds ?? 300, 15), 300);
    this.maxActiveGrantsPerActor = Math.max(options.maxActiveGrantsPerActor ?? 25, 1);
    this.maxGrantsPerMinute = Math.max(options.maxGrantsPerMinute ?? 60, 1);
    this.store = options.store ?? new InMemoryDirectGrantStore();
    this.auditSink = options.auditSink;
    for (const adapter of options.adapters ?? []) {
      this.registerAdapter(adapter);
    }
  }

  registerAdapter(adapter: ProviderDirectGrantAdapter): void {
    if (!validIdentifier(adapter.provider)) {
      throw new DirectGrantError("Invalid provider adapter identifier.", "ADAPTER_INVALID");
    }
    if (!adapter.allowedOrigins.length) {
      throw new DirectGrantError("Provider adapter must declare at least one HTTPS origin.", "ADAPTER_INVALID");
    }
    for (const origin of adapter.allowedOrigins) {
      const parsed = new URL(origin);
      if (parsed.protocol !== "https:" || parsed.origin !== origin) {
        throw new DirectGrantError(`Adapter origin must be an exact HTTPS origin: ${origin}`, "ADAPTER_INVALID");
      }
    }
    this.adapters.set(adapter.provider, adapter);
  }

  hasAdapter(provider: string): boolean {
    return this.adapters.has(provider);
  }

  getAdapter(provider: string): ProviderDirectGrantAdapter | undefined {
    return this.adapters.get(provider);
  }

  listRegisteredProviders(): string[] {
    return [...this.adapters.keys()];
  }

  private async emitAudit(event: DirectGrantAuditEvent): Promise<void> {
    this.localAuditMirror.push(event);
    if (this.localAuditMirror.length > 5000) {
      this.localAuditMirror.splice(0, this.localAuditMirror.length - 5000);
    }
    await this.store.appendAudit(event);
    if (this.auditSink) await this.auditSink(event);
  }

  async issue(
    request: DirectGrantRequest,
    internalOptions: { renewedFromGrantId?: string } = {}
  ): Promise<DirectExecutionGrant> {
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();

    if (!request.ownerSubject?.trim() || !request.actorId?.trim()) {
      throw new DirectGrantError("Authenticated ownerSubject and actorId are required.", "AUTH_REQUIRED", 401);
    }
    if (!validIdentifier(request.provider) || !validIdentifier(request.operation)) {
      throw new DirectGrantError("Valid provider and operation identifiers are required.");
    }
    validateResource(request.resource);
    if (!request.purpose?.trim() || request.purpose.length > 240) {
      throw new DirectGrantError("A concise grant purpose is required.");
    }

    const ttlSeconds = request.ttlSeconds ?? 120;
    if (!Number.isInteger(ttlSeconds) || ttlSeconds < 15 || ttlSeconds > this.maxTtlSeconds) {
      throw new DirectGrantError(`TTL must be between 15 and ${this.maxTtlSeconds} seconds.`, "TTL_INVALID");
    }

    const grantMode: GrantMode =
      request.grantMode ??
      (request.maxUses === 1 ? "single_use" : request.maxUses && request.maxUses > 1 ? "limited_use" : "single_use");

    const maxUses =
      grantMode === "single_use"
        ? 1
        : grantMode === "limited_use"
          ? request.maxUses ?? 10
          : request.maxUses ?? 100;

    if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 1000) {
      throw new DirectGrantError("maxUses must be between 1 and 1000.", "MAX_USES_INVALID");
    }

    const adapter = this.adapters.get(request.provider);
    if (!adapter) {
      await this.emitAudit({
        event: "direct_grant_denied",
        ownerSubject: request.ownerSubject,
        actorId: request.actorId,
        provider: request.provider,
        operation: request.operation,
        resource: request.resource,
        method: request.method,
        reason: "no_provider_native_direct_adapter",
        timestamp: nowIso,
      });
      throw new DirectGrantError(
        `No provider-native direct delegation adapter is registered for ${request.provider}. Use mediated execution.`,
        "DIRECT_DELEGATION_UNAVAILABLE",
        501
      );
    }

    // Abuse & concurrency guard
    const concurrencyKey = `${request.ownerSubject}:${request.actorId}:${request.provider}:${request.operation}:${request.resource}:${request.idempotencyKey ?? ""}`;
    if (this.inFlightKeys.has(concurrencyKey)) {
      throw new DirectGrantError("Concurrent duplicate grant issuance rejected.", "CONCURRENT_GRANT_ISSUANCE", 409);
    }

    const [activeCount, recentCount] = await Promise.all([
      this.store.countActiveGrants(request.ownerSubject, request.actorId, nowIso),
      this.store.countRecentGrants(request.ownerSubject, request.actorId, new Date(nowMs - 60_000).toISOString()),
    ]);
    if (activeCount >= this.maxActiveGrantsPerActor) {
      throw new DirectGrantError("Active delegated grant limit reached for actor.", "ACTIVE_GRANT_LIMIT", 429);
    }
    if (recentCount >= this.maxGrantsPerMinute) {
      throw new DirectGrantError("Grant issuance rate limit exceeded for actor.", "GRANT_RATE_LIMITED", 429);
    }

    if (request.idempotencyKey) {
      const existing = await this.store.findByIdempotencyKey(
        request.ownerSubject,
        request.actorId,
        request.idempotencyKey
      );
      if (existing) {
        throw new DirectGrantError(
          `Idempotency key already used by grant ${existing.grantId}; secret material cannot be re-read after issuance.`,
          "IDEMPOTENCY_KEY_REPLAY",
          409
        );
      }
    }

    this.inFlightKeys.add(concurrencyKey);
    try {
      const issued = await adapter.issueGrant({ ...request, ttlSeconds, maxUses, grantMode });
      let endpoint: URL;
      try {
        endpoint = new URL(issued.endpoint);
      } catch {
        throw new DirectGrantError("Provider adapter returned an invalid endpoint URL.", "PROVIDER_GRANT_INVALID", 502);
      }
      if (endpoint.protocol !== "https:" || !adapter.allowedOrigins.includes(endpoint.origin)) {
        throw new DirectGrantError(
          "Provider adapter returned an endpoint outside its declared origin allowlist.",
          "PROVIDER_ORIGIN_DENIED",
          502
        );
      }
      if (issued.method !== request.method || issued.resource !== request.resource) {
        throw new DirectGrantError("Provider adapter widened or changed requested scope.", "PROVIDER_SCOPE_MISMATCH", 502);
      }
      const expiresMs = Date.parse(issued.expiresAt);
      if (!Number.isFinite(expiresMs) || expiresMs <= nowMs || expiresMs - nowMs > ttlSeconds * 1000 + 5_000) {
        throw new DirectGrantError("Provider adapter returned an invalid or excessive grant expiry.", "PROVIDER_TTL_INVALID", 502);
      }
      validateAuthorization(issued.authorization, nowMs);

      const executionMode: Exclude<ExecutionMode, "mediated"> =
        issued.executionMode ??
        adapter.executionMode ??
        (issued.authorization.kind === "signed_url" ? "direct_signed_operation" : "direct_delegated");

      const providerEnforcesUseLimit = Boolean(
        issued.providerEnforcesUseLimit ?? adapter.providerEnforcesUseLimit ?? false
      );
      const revocationSupported = Boolean(
        issued.revocationSupported ?? adapter.revocationSupported ?? typeof adapter.revokeGrant === "function"
      );
      const renewable = Boolean(request.renewable ?? false);

      const grant: DirectExecutionGrant = {
        ...issued,
        grantId: generateGrantId(),
        provider: request.provider,
        accountAlias: request.accountAlias,
        operation: request.operation,
        ownerSubject: request.ownerSubject,
        actorId: request.actorId,
        issuedAt: nowIso,
        delivery: "direct",
        executionMode,
        grantMode,
        providerEnforcesUseLimit,
        renewable,
        renewedFromGrantId: internalOptions.renewedFromGrantId,
        revocationSupported,
      };

      const durableRecord: DurableGrantRecord = {
        grantId: grant.grantId,
        ownerSubject: grant.ownerSubject,
        actorId: grant.actorId,
        provider: grant.provider,
        accountAlias: grant.accountAlias,
        operation: grant.operation,
        resource: grant.resource,
        method: grant.method,
        executionMode: grant.executionMode,
        grantMode: grant.grantMode,
        maxUses: grantMode === "reusable_window" && !request.maxUses ? null : grant.maxUses,
        usesRecorded: 0,
        providerEnforcesUseLimit: grant.providerEnforcesUseLimit,
        renewable: grant.renewable,
        renewedFromGrantId: grant.renewedFromGrantId,
        idempotencyKey: request.idempotencyKey,
        status: "active",
        endpointOrigin: endpoint.origin,
        purpose: request.purpose,
        issuedAt: grant.issuedAt,
        expiresAt: grant.expiresAt,
        providerRevoked: false,
      };

      await this.store.saveGrant(durableRecord);
      if (revocationSupported) {
        this.ephemeralRevocationHandles.set(grant.grantId, grant);
      }

      await this.emitAudit({
        event: internalOptions.renewedFromGrantId ? "direct_grant_renewed" : "direct_grant_issued",
        grantId: grant.grantId,
        ownerSubject: grant.ownerSubject,
        actorId: grant.actorId,
        provider: grant.provider,
        operation: grant.operation,
        resource: grant.resource,
        method: grant.method,
        executionMode: grant.executionMode,
        expiresAt: grant.expiresAt,
        endpointOrigin: endpoint.origin,
        timestamp: nowIso,
      });

      return grant;
    } finally {
      this.inFlightKeys.delete(concurrencyKey);
    }
  }

  async renew(
    grantId: string,
    ownerSubject: string,
    actorId: string,
    overrides: { ttlSeconds?: number; purpose?: string } = {}
  ): Promise<DirectExecutionGrant> {
    const existing = await this.store.getGrant(grantId, ownerSubject);
    if (!existing) {
      throw new DirectGrantError("Delegated execution grant not found.", "GRANT_NOT_FOUND", 404);
    }
    if (existing.actorId !== actorId) {
      throw new DirectGrantError("Grant renewal denied: actor mismatch.", "ACTOR_MISMATCH", 403);
    }
    if (!existing.renewable) {
      throw new DirectGrantError("Grant is not renewable.", "GRANT_NOT_RENEWABLE", 403);
    }
    if (existing.status === "revoked") {
      throw new DirectGrantError("Revoked grants cannot be renewed.", "GRANT_REVOKED", 403);
    }

    return this.issue(
      {
        ownerSubject: existing.ownerSubject,
        actorId: existing.actorId,
        provider: existing.provider,
        accountAlias: existing.accountAlias,
        operation: existing.operation,
        resource: existing.resource,
        method: existing.method,
        ttlSeconds: overrides.ttlSeconds ?? 120,
        grantMode: existing.grantMode,
        maxUses: existing.maxUses ?? undefined,
        renewable: existing.renewable,
        purpose: overrides.purpose ?? existing.purpose,
      },
      { renewedFromGrantId: existing.grantId }
    );
  }

  async recordUsage(grantId: string, ownerSubject: string, actorId: string): Promise<DurableGrantRecord> {
    const nowIso = new Date(this.now()).toISOString();
    const updated = await this.store.recordUsage(grantId, ownerSubject, actorId, nowIso);
    await this.emitAudit({
      event: "direct_grant_used",
      grantId: updated.grantId,
      ownerSubject: updated.ownerSubject,
      actorId: updated.actorId,
      provider: updated.provider,
      operation: updated.operation,
      resource: updated.resource,
      method: updated.method,
      executionMode: updated.executionMode,
      endpointOrigin: updated.endpointOrigin,
      expiresAt: updated.expiresAt,
      timestamp: nowIso,
    });
    return updated;
  }

  async revoke(
    grantId: string,
    ownerSubject: string,
    reason = "revoked_by_owner"
  ): Promise<{ revoked: boolean; providerRevoked: boolean }> {
    const record = await this.store.getGrant(grantId, ownerSubject);
    if (!record) return { revoked: false, providerRevoked: false };

    let providerRevoked = false;
    const adapter = this.adapters.get(record.provider);
    if (adapter?.revokeGrant) {
      const handle = this.ephemeralRevocationHandles.get(grantId) ?? record;
      const result = await adapter.revokeGrant(handle);
      providerRevoked = result !== false;
    }
    this.ephemeralRevocationHandles.delete(grantId);

    const nowIso = new Date(this.now()).toISOString();
    await this.store.markRevoked(grantId, ownerSubject, reason, nowIso, providerRevoked);
    await this.emitAudit({
      event: "direct_grant_revoked",
      grantId: record.grantId,
      ownerSubject: record.ownerSubject,
      actorId: record.actorId,
      provider: record.provider,
      operation: record.operation,
      resource: record.resource,
      method: record.method,
      executionMode: record.executionMode,
      endpointOrigin: record.endpointOrigin,
      reason,
      timestamp: nowIso,
    });
    return { revoked: true, providerRevoked };
  }

  async listGrants(
    ownerSubject: string,
    filter?: { status?: GrantStatus; provider?: string; actorId?: string }
  ): Promise<DurableGrantRecord[]> {
    return this.store.listGrants(ownerSubject, filter);
  }

  listAudit(ownerSubject: string): DirectGrantAuditEvent[] {
    return this.localAuditMirror.filter((event) => event.ownerSubject === ownerSubject);
  }

  async listDurableAudit(ownerSubject: string, limit = 100): Promise<DirectGrantAuditEvent[]> {
    return this.store.listAudit(ownerSubject, limit);
  }
}
