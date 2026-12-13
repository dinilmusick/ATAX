/**
 * Unified Credential Vault Service extending ATAX's Supabase Vault architecture.
 *
 * - Never creates a parallel unencrypted secret store; wraps Vault persistence
 *   (delegating to Supabase Vault in production or an injected VaultBackend in tests).
 * - First-class credential types: password, oauth, api_key, service_account, provider_custom.
 * - Retains passwords durably in Vault with write-only readback (raw secrets never
 *   returned in list/metadata APIs or UI payloads).
 * - Issues opaque `credentialRef` handles (`cred_...`) for agents and browser sessions.
 * - Enforces auditable minimum-necessary scoped delivery.
 */

import { redactSensitiveText } from "../browser/security.ts";

export type CredentialType =
  | "password"
  | "oauth"
  | "api_key"
  | "service_account"
  | "provider_custom";

export type CredentialStatus = "active" | "rotated" | "revoked" | "deleted";

export interface CredentialMetadataRecord {
  credentialRef: string;
  ownerSubject: string;
  groupId: string | null;
  provider: string;
  alias: string;
  credentialType: CredentialType;
  vaultSecretId: string;
  version: number;
  status: CredentialStatus;
  allowedScopes: string[];
  metadata: Record<string, string | number | boolean | null>;
  createdAt: string;
  updatedAt: string;
  rotatedAt?: string;
  revokedAt?: string;
}

export interface CredentialAuditEntry {
  auditId: string;
  credentialRef: string;
  ownerSubject: string;
  action: "created" | "updated" | "rotated" | "revoked" | "deleted" | "scoped_delivery" | "delivery_denied";
  actorId: string;
  requestedScope?: string;
  timestamp: string;
  detail: string;
}

export interface VaultSecretBackend {
  storeSecret(name: string, secretValue: string, description?: string): Promise<{ vaultSecretId: string }>;
  rotateSecret(vaultSecretId: string, newSecretValue: string): Promise<{ vaultSecretId: string }>;
  readSecret(vaultSecretId: string): Promise<string | null>;
  deleteSecret(vaultSecretId: string): Promise<void>;
}

export class CredentialVaultError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, statusCode = 400, code = "CREDENTIAL_VAULT_ERROR") {
    super(message);
    this.name = "CredentialVaultError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function createInMemoryVaultBackend(): VaultSecretBackend {
  const secrets = new Map<string, string>();
  return {
    async storeSecret(_name, secretValue) {
      const vaultSecretId = `vs_${crypto.randomUUID()}`;
      secrets.set(vaultSecretId, secretValue);
      return { vaultSecretId };
    },
    async rotateSecret(vaultSecretId, newSecretValue) {
      const nextId = `vs_${crypto.randomUUID()}`;
      secrets.delete(vaultSecretId);
      secrets.set(nextId, newSecretValue);
      return { vaultSecretId: nextId };
    },
    async readSecret(vaultSecretId) {
      return secrets.get(vaultSecretId) ?? null;
    },
    async deleteSecret(vaultSecretId) {
      secrets.delete(vaultSecretId);
    },
  };
}

const VALID_TYPES = new Set<CredentialType>([
  "password",
  "oauth",
  "api_key",
  "service_account",
  "provider_custom",
]);

function sanitizeMetadata(
  raw?: Record<string, unknown>
): Record<string, string | number | boolean | null> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string | number | boolean | null> = {};
  for (const [key, val] of Object.entries(raw)) {
    if (/password|secret|token|cookie|private_key|refresh_token|access_token/i.test(key)) {
      continue;
    }
    if (val === null || typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
      out[key] = typeof val === "string" ? redactSensitiveText(val).slice(0, 500) : val;
    }
  }
  return out;
}

export class CredentialVaultService {
  private readonly backend: VaultSecretBackend;
  private readonly records = new Map<string, CredentialMetadataRecord>();
  private readonly auditLog: CredentialAuditEntry[] = [];
  private readonly now: () => number;

  constructor(options: { backend?: VaultSecretBackend; now?: () => number } = {}) {
    this.backend = options.backend || createInMemoryVaultBackend();
    this.now = options.now || (() => Date.now());
  }

  private recordAudit(
    credentialRef: string,
    ownerSubject: string,
    action: CredentialAuditEntry["action"],
    actorId: string,
    detail: string,
    requestedScope?: string
  ): void {
    this.auditLog.push({
      auditId: `caud_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
      credentialRef,
      ownerSubject,
      action,
      actorId,
      ...(requestedScope ? { requestedScope } : {}),
      timestamp: new Date(this.now()).toISOString(),
      detail: redactSensitiveText(detail),
    });
  }

  private requireOwned(credentialRef: string, ownerSubject: string): CredentialMetadataRecord {
    const rec = this.records.get(credentialRef);
    if (!rec || rec.status === "deleted") {
      throw new CredentialVaultError("Credential reference not found.", 404, "CREDENTIAL_NOT_FOUND");
    }
    if (rec.ownerSubject !== ownerSubject) {
      throw new CredentialVaultError("Forbidden: credential belongs to another owner.", 403, "FORBIDDEN_OWNER");
    }
    return rec;
  }

  /** Store a new credential durably in Vault; returns metadata + opaque credentialRef (never the raw secret). */
  async createCredential(input: {
    ownerSubject: string;
    provider: string;
    alias: string;
    credentialType: CredentialType;
    secretValue: string;
    groupId?: string | null;
    allowedScopes?: string[];
    metadata?: Record<string, unknown>;
    actorId?: string;
  }): Promise<CredentialMetadataRecord> {
    if (!VALID_TYPES.has(input.credentialType)) {
      throw new CredentialVaultError(`Unsupported credential type: ${input.credentialType}`, 400);
    }
    const secretValue = String(input.secretValue || "");
    if (secretValue.length < 1 || secretValue.length > 65_536) {
      throw new CredentialVaultError("Credential secret value must be between 1 and 65536 characters.", 400);
    }
    const provider = String(input.provider || "").trim().toLowerCase();
    const alias = String(input.alias || "").trim();
    if (!provider || !alias) {
      throw new CredentialVaultError("Both provider and alias are required.", 400);
    }

    const credentialRef = `cred_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
    const vaultName = `atax_${provider}_${alias}_${credentialRef}`;
    const { vaultSecretId } = await this.backend.storeSecret(
      vaultName,
      secretValue,
      `ATAX ${input.credentialType} credential for ${provider}:${alias}`
    );

    const nowIso = new Date(this.now()).toISOString();
    const record: CredentialMetadataRecord = {
      credentialRef,
      ownerSubject: input.ownerSubject,
      groupId: input.groupId ?? null,
      provider,
      alias,
      credentialType: input.credentialType,
      vaultSecretId,
      version: 1,
      status: "active",
      allowedScopes: Array.from(new Set((input.allowedScopes || []).map((s) => s.trim()).filter(Boolean))),
      metadata: sanitizeMetadata(input.metadata),
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    this.records.set(credentialRef, record);
    this.recordAudit(
      credentialRef,
      input.ownerSubject,
      "created",
      input.actorId || input.ownerSubject,
      `Stored ${input.credentialType} credential for ${provider}:${alias} (v1)`
    );
    return { ...record };
  }

  /** Write-only metadata update (alias, groupId, scopes, non-secret metadata). */
  async updateMetadata(input: {
    credentialRef: string;
    ownerSubject: string;
    alias?: string;
    groupId?: string | null;
    allowedScopes?: string[];
    metadata?: Record<string, unknown>;
    actorId?: string;
  }): Promise<CredentialMetadataRecord> {
    const rec = this.requireOwned(input.credentialRef, input.ownerSubject);
    if (rec.status === "revoked") {
      throw new CredentialVaultError("Cannot update a revoked credential.", 409);
    }
    if (typeof input.alias === "string" && input.alias.trim()) {
      rec.alias = input.alias.trim();
    }
    if (input.groupId !== undefined) {
      rec.groupId = input.groupId;
    }
    if (Array.isArray(input.allowedScopes)) {
      rec.allowedScopes = Array.from(new Set(input.allowedScopes.map((s) => s.trim()).filter(Boolean)));
    }
    if (input.metadata) {
      rec.metadata = { ...rec.metadata, ...sanitizeMetadata(input.metadata) };
    }
    rec.updatedAt = new Date(this.now()).toISOString();
    this.recordAudit(
      rec.credentialRef,
      input.ownerSubject,
      "updated",
      input.actorId || input.ownerSubject,
      `Updated metadata for ${rec.provider}:${rec.alias}`
    );
    return { ...rec };
  }

  /** Rotate secret in Vault and bump credential version atomically. */
  async rotateCredential(input: {
    credentialRef: string;
    ownerSubject: string;
    newSecretValue: string;
    actorId?: string;
  }): Promise<CredentialMetadataRecord> {
    const rec = this.requireOwned(input.credentialRef, input.ownerSubject);
    if (rec.status === "revoked") {
      throw new CredentialVaultError("Cannot rotate a revoked credential.", 409, "CREDENTIAL_REVOKED");
    }
    const secretValue = String(input.newSecretValue || "");
    if (!secretValue) {
      throw new CredentialVaultError("New secret value is required for rotation.", 400);
    }

    const { vaultSecretId } = await this.backend.rotateSecret(rec.vaultSecretId, secretValue);
    const nowIso = new Date(this.now()).toISOString();
    rec.vaultSecretId = vaultSecretId;
    rec.version += 1;
    rec.status = "active";
    rec.rotatedAt = nowIso;
    rec.updatedAt = nowIso;

    this.recordAudit(
      rec.credentialRef,
      input.ownerSubject,
      "rotated",
      input.actorId || input.ownerSubject,
      `Rotated ${rec.credentialType} credential to v${rec.version}`
    );
    return { ...rec };
  }

  /** Revoke credential immediately so future scoped deliveries are denied. */
  async revokeCredential(input: {
    credentialRef: string;
    ownerSubject: string;
    reason?: string;
    actorId?: string;
  }): Promise<CredentialMetadataRecord> {
    const rec = this.requireOwned(input.credentialRef, input.ownerSubject);
    const nowIso = new Date(this.now()).toISOString();
    rec.status = "revoked";
    rec.revokedAt = nowIso;
    rec.updatedAt = nowIso;
    this.recordAudit(
      rec.credentialRef,
      input.ownerSubject,
      "revoked",
      input.actorId || input.ownerSubject,
      input.reason ? `Revoked: ${input.reason}` : "Credential revoked"
    );
    return { ...rec };
  }

  /** Permanently delete secret from Vault and mark credential deleted. */
  async deleteCredential(input: {
    credentialRef: string;
    ownerSubject: string;
    actorId?: string;
  }): Promise<{ deleted: true; credentialRef: string }> {
    const rec = this.requireOwned(input.credentialRef, input.ownerSubject);
    await this.backend.deleteSecret(rec.vaultSecretId);
    rec.status = "deleted";
    rec.updatedAt = new Date(this.now()).toISOString();
    this.recordAudit(
      rec.credentialRef,
      input.ownerSubject,
      "deleted",
      input.actorId || input.ownerSubject,
      `Deleted ${rec.provider}:${rec.alias} from Vault`
    );
    return { deleted: true, credentialRef: rec.credentialRef };
  }

  /** List non-secret credential metadata for an owner (write-only: raw secret never included). */
  listCredentials(ownerSubject: string, filter?: { provider?: string; groupId?: string }): CredentialMetadataRecord[] {
    return Array.from(this.records.values())
      .filter((r) => r.ownerSubject === ownerSubject && r.status !== "deleted")
      .filter((r) => !filter?.provider || r.provider === filter.provider.toLowerCase())
      .filter((r) => !filter?.groupId || r.groupId === filter.groupId)
      .map((r) => ({ ...r }))
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  }

  /**
   * Auditable, minimum-necessary scoped delivery for authorized server-side execution or browser login.
   * Never exposed to browser frontend UI or unauthenticated callers.
   */
  async deliverScopedCredential(input: {
    credentialRef: string;
    ownerSubject: string;
    requiredScope: string;
    actorId: string;
    purpose: string;
  }): Promise<{
    credentialRef: string;
    provider: string;
    credentialType: CredentialType;
    version: number;
    secretValue: string;
  }> {
    const rec = this.requireOwned(input.credentialRef, input.ownerSubject);
    if (rec.status !== "active") {
      this.recordAudit(
        rec.credentialRef,
        input.ownerSubject,
        "delivery_denied",
        input.actorId,
        `Denied delivery: credential status is ${rec.status}`,
        input.requiredScope
      );
      throw new CredentialVaultError(`Credential is not active (status: ${rec.status}).`, 403, "CREDENTIAL_INACTIVE");
    }

    if (rec.allowedScopes.length > 0 && !rec.allowedScopes.includes(input.requiredScope)) {
      this.recordAudit(
        rec.credentialRef,
        input.ownerSubject,
        "delivery_denied",
        input.actorId,
        `Denied delivery: scope "${input.requiredScope}" not in allowedScopes`,
        input.requiredScope
      );
      throw new CredentialVaultError(
        `Scope "${input.requiredScope}" is not permitted for credential ${rec.credentialRef}.`,
        403,
        "CREDENTIAL_SCOPE_DENIED"
      );
    }

    const secretValue = await this.backend.readSecret(rec.vaultSecretId);
    if (secretValue === null) {
      throw new CredentialVaultError("Vault secret payload missing.", 404, "VAULT_SECRET_MISSING");
    }

    this.recordAudit(
      rec.credentialRef,
      input.ownerSubject,
      "scoped_delivery",
      input.actorId,
      `Delivered for purpose: ${input.purpose}`,
      input.requiredScope
    );

    return {
      credentialRef: rec.credentialRef,
      provider: rec.provider,
      credentialType: rec.credentialType,
      version: rec.version,
      secretValue,
    };
  }

  listAuditEvents(ownerSubject: string, credentialRef?: string): CredentialAuditEntry[] {
    return this.auditLog
      .filter((e) => e.ownerSubject === ownerSubject)
      .filter((e) => !credentialRef || e.credentialRef === credentialRef);
  }
}
