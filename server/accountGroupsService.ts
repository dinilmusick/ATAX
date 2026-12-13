/**
 * Account Groups & Provider Service Connections Service.
 *
 * Design invariants:
 *  - Groups organize related services under a user-visible identity container
 *    (e.g. `xyz@gmail.com` -> Gmail, Drive, Calendar, Google Cloud, AI Studio / Gemini).
 *  - NEVER merges distinct accounts solely because an email string matches;
 *    auto-grouping requires a verified canonical provider subject (`provider + canonicalSubject`,
 *    such as Google OIDC `sub`) or explicit user action.
 *  - Group deletion requires an explicit `deleteMode`:
 *      - `keep_services_ungrouped`: removes the group container and keeps service connections intact.
 *      - `revoke_and_delete_services`: revokes associated credentials and removes child connections.
 *  - Existing GitHub and infrastructure provider accounts continue to work without regression.
 */

import type { CredentialVaultService } from "./credentialVaultService.ts";

export type AccountGroupProvider = "google" | "meta" | "github" | "custom";
export type ServiceAuthMode = "oauth" | "api_key" | "service_account" | "password" | "custom";
export type ServiceConnectionStatus = "connected" | "pending" | "expired" | "revoked" | "error";
export type GroupDeleteMode = "keep_services_ungrouped" | "revoke_and_delete_services";

export interface AccountGroupRecord {
  groupId: string;
  ownerSubject: string;
  displayName: string;
  primaryProvider: AccountGroupProvider;
  /** Verified provider subject ID (e.g. Google OIDC `sub`). Never inferred from email alone. */
  canonicalSubject: string | null;
  identityVerified: boolean;
  emailHint: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderServiceConnection {
  connectionId: string;
  ownerSubject: string;
  groupId: string | null;
  provider: string;
  serviceKey: string;
  displayLabel: string;
  authMode: ServiceAuthMode;
  grantedScopes: string[];
  status: ServiceConnectionStatus;
  /** Opaque Vault credential reference; never a raw token or password. */
  credentialRef: string | null;
  verifiedProviderSubject: string | null;
  emailHint: string | null;
  metadata: Record<string, string | number | boolean | null>;
  lastVerifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export class AccountGroupError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, statusCode = 400, code = "ACCOUNT_GROUP_ERROR") {
    super(message);
    this.name = "AccountGroupError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export class AccountGroupsService {
  private readonly groups = new Map<string, AccountGroupRecord>();
  private readonly connections = new Map<string, ProviderServiceConnection>();
  private readonly vault?: CredentialVaultService;
  private readonly now: () => number;

  constructor(options: { vault?: CredentialVaultService; now?: () => number } = {}) {
    this.vault = options.vault;
    this.now = options.now || (() => Date.now());
  }

  private requireGroup(groupId: string, ownerSubject: string): AccountGroupRecord {
    const group = this.groups.get(groupId);
    if (!group) throw new AccountGroupError("Account group not found.", 404, "GROUP_NOT_FOUND");
    if (group.ownerSubject !== ownerSubject) {
      throw new AccountGroupError("Forbidden: account group belongs to another owner.", 403, "FORBIDDEN_OWNER");
    }
    return group;
  }

  private requireConnection(connectionId: string, ownerSubject: string): ProviderServiceConnection {
    const conn = this.connections.get(connectionId);
    if (!conn) throw new AccountGroupError("Service connection not found.", 404, "CONNECTION_NOT_FOUND");
    if (conn.ownerSubject !== ownerSubject) {
      throw new AccountGroupError("Forbidden: service connection belongs to another owner.", 403, "FORBIDDEN_OWNER");
    }
    return conn;
  }

  /**
   * Create a group or return the existing group ONLY when verified `(ownerSubject, primaryProvider, canonicalSubject)` matches.
   * Never merges on `emailHint` alone!
   */
  createOrResolveVerifiedGroup(input: {
    ownerSubject: string;
    displayName: string;
    primaryProvider?: AccountGroupProvider;
    canonicalSubject?: string | null;
    emailHint?: string | null;
  }): { group: AccountGroupRecord; matchedExistingVerifiedIdentity: boolean } {
    const displayName = String(input.displayName || "").trim();
    if (!displayName || displayName.length > 120) {
      throw new AccountGroupError("Group displayName must be between 1 and 120 characters.", 400);
    }
    const primaryProvider = input.primaryProvider || "custom";
    const canonicalSubject = input.canonicalSubject?.trim() || null;

    // Auto-match ONLY on verified canonicalSubject + primaryProvider (never emailHint!)
    if (canonicalSubject) {
      for (const existing of this.groups.values()) {
        if (
          existing.ownerSubject === input.ownerSubject &&
          existing.primaryProvider === primaryProvider &&
          existing.canonicalSubject === canonicalSubject
        ) {
          return { group: { ...existing }, matchedExistingVerifiedIdentity: true };
        }
      }
    }

    const nowIso = new Date(this.now()).toISOString();
    const group: AccountGroupRecord = {
      groupId: `grp_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
      ownerSubject: input.ownerSubject,
      displayName,
      primaryProvider,
      canonicalSubject,
      identityVerified: Boolean(canonicalSubject),
      emailHint: input.emailHint?.trim() || null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.groups.set(group.groupId, group);
    return { group: { ...group }, matchedExistingVerifiedIdentity: false };
  }

  renameGroup(input: { groupId: string; ownerSubject: string; displayName: string }): AccountGroupRecord {
    const group = this.requireGroup(input.groupId, input.ownerSubject);
    const nextName = String(input.displayName || "").trim();
    if (!nextName || nextName.length > 120) {
      throw new AccountGroupError("Group displayName must be between 1 and 120 characters.", 400);
    }
    group.displayName = nextName;
    group.updatedAt = new Date(this.now()).toISOString();
    return { ...group };
  }

  /**
   * Attach a provider service connection.
   * If `groupId` is not supplied, ONLY auto-attaches when `verifiedProviderSubject` matches a verified group;
   * otherwise keeps the connection ungrouped rather than guessing by email string.
   */
  attachServiceConnection(input: {
    ownerSubject: string;
    groupId?: string | null;
    provider: string;
    serviceKey: string;
    displayLabel: string;
    authMode: ServiceAuthMode;
    grantedScopes?: string[];
    status?: ServiceConnectionStatus;
    credentialRef?: string | null;
    verifiedProviderSubject?: string | null;
    emailHint?: string | null;
    metadata?: Record<string, string | number | boolean | null>;
  }): ProviderServiceConnection {
    let resolvedGroupId: string | null = null;
    if (input.groupId) {
      const targetGroup = this.requireGroup(input.groupId, input.ownerSubject);
      // Prevent silently merging a different verified subject into a verified group of the same provider
      if (
        targetGroup.canonicalSubject &&
        input.verifiedProviderSubject &&
        targetGroup.primaryProvider === input.provider.toLowerCase() &&
        targetGroup.canonicalSubject !== input.verifiedProviderSubject
      ) {
        throw new AccountGroupError(
          "Cannot attach a service with a different verified provider subject to this group.",
          409,
          "IDENTITY_SUBJECT_MISMATCH"
        );
      }
      resolvedGroupId = targetGroup.groupId;
    } else if (input.verifiedProviderSubject) {
      for (const group of this.groups.values()) {
        if (
          group.ownerSubject === input.ownerSubject &&
          group.primaryProvider === input.provider.toLowerCase() &&
          group.canonicalSubject === input.verifiedProviderSubject
        ) {
          resolvedGroupId = group.groupId;
          break;
        }
      }
    }

    const nowIso = new Date(this.now()).toISOString();
    const conn: ProviderServiceConnection = {
      connectionId: `svc_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
      ownerSubject: input.ownerSubject,
      groupId: resolvedGroupId,
      provider: input.provider.trim().toLowerCase(),
      serviceKey: input.serviceKey.trim().toLowerCase(),
      displayLabel: input.displayLabel.trim(),
      authMode: input.authMode,
      grantedScopes: Array.from(new Set((input.grantedScopes || []).map((s) => s.trim()).filter(Boolean))),
      status: input.status || "connected",
      credentialRef: input.credentialRef ?? null,
      verifiedProviderSubject: input.verifiedProviderSubject?.trim() || null,
      emailHint: input.emailHint?.trim() || null,
      metadata: { ...(input.metadata || {}) },
      lastVerifiedAt: input.status === "connected" || !input.status ? nowIso : null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    this.connections.set(conn.connectionId, conn);
    return { ...conn };
  }

  /** Move an existing service connection to another group or ungroup it (`targetGroupId: null`). */
  moveServiceConnection(input: {
    connectionId: string;
    ownerSubject: string;
    targetGroupId: string | null;
  }): ProviderServiceConnection {
    const conn = this.requireConnection(input.connectionId, input.ownerSubject);
    if (input.targetGroupId !== null) {
      this.requireGroup(input.targetGroupId, input.ownerSubject);
    }
    conn.groupId = input.targetGroupId;
    conn.updatedAt = new Date(this.now()).toISOString();
    return { ...conn };
  }

  /** Remove a service connection and optionally revoke its Vault credential. */
  async removeServiceConnection(input: {
    connectionId: string;
    ownerSubject: string;
    revokeCredential?: boolean;
  }): Promise<{ removed: true; connectionId: string; credentialRevoked: boolean }> {
    const conn = this.requireConnection(input.connectionId, input.ownerSubject);
    let credentialRevoked = false;
    if (input.revokeCredential && conn.credentialRef && this.vault) {
      await this.vault.revokeCredential({
        credentialRef: conn.credentialRef,
        ownerSubject: input.ownerSubject,
        reason: `Service connection ${conn.serviceKey} removed`,
      }).catch(() => undefined);
      credentialRevoked = true;
    }
    this.connections.delete(conn.connectionId);
    return { removed: true, connectionId: conn.connectionId, credentialRevoked };
  }

  /**
   * Explicit group deletion — callers MUST specify whether child services are kept ungrouped
   * or revoked & deleted. Ambiguous deletion is rejected.
   */
  async deleteGroup(input: {
    groupId: string;
    ownerSubject: string;
    deleteMode: GroupDeleteMode;
  }): Promise<{
    deletedGroupId: string;
    deleteMode: GroupDeleteMode;
    ungroupedConnections: string[];
    revokedConnections: string[];
  }> {
    if (
      input.deleteMode !== "keep_services_ungrouped" &&
      input.deleteMode !== "revoke_and_delete_services"
    ) {
      throw new AccountGroupError(
        'Explicit deleteMode is required ("keep_services_ungrouped" or "revoke_and_delete_services").',
        400,
        "EXPLICIT_DELETE_MODE_REQUIRED"
      );
    }

    const group = this.requireGroup(input.groupId, input.ownerSubject);
    const children = Array.from(this.connections.values()).filter(
      (c) => c.ownerSubject === input.ownerSubject && c.groupId === group.groupId
    );

    const ungroupedConnections: string[] = [];
    const revokedConnections: string[] = [];

    if (input.deleteMode === "keep_services_ungrouped") {
      const nowIso = new Date(this.now()).toISOString();
      for (const child of children) {
        child.groupId = null;
        child.updatedAt = nowIso;
        ungroupedConnections.push(child.connectionId);
      }
    } else {
      for (const child of children) {
        if (child.credentialRef && this.vault) {
          await this.vault.revokeCredential({
            credentialRef: child.credentialRef,
            ownerSubject: input.ownerSubject,
            reason: `Parent account group ${group.displayName} deleted`,
          }).catch(() => undefined);
        }
        this.connections.delete(child.connectionId);
        revokedConnections.push(child.connectionId);
      }
    }

    this.groups.delete(group.groupId);
    return {
      deletedGroupId: group.groupId,
      deleteMode: input.deleteMode,
      ungroupedConnections,
      revokedConnections,
    };
  }

  listAccountGroupsView(ownerSubject: string): {
    groups: Array<AccountGroupRecord & { services: ProviderServiceConnection[] }>;
    ungroupedServices: ProviderServiceConnection[];
  } {
    const ownerGroups = Array.from(this.groups.values())
      .filter((g) => g.ownerSubject === ownerSubject)
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));

    const ownerConns = Array.from(this.connections.values()).filter(
      (c) => c.ownerSubject === ownerSubject
    );

    const byGroup = new Map<string, ProviderServiceConnection[]>();
    const ungroupedServices: ProviderServiceConnection[] = [];
    for (const conn of ownerConns) {
      if (conn.groupId && this.groups.has(conn.groupId)) {
        const list = byGroup.get(conn.groupId) || [];
        list.push({ ...conn });
        byGroup.set(conn.groupId, list);
      } else {
        ungroupedServices.push({ ...conn });
      }
    }

    return {
      groups: ownerGroups.map((g) => ({
        ...g,
        services: byGroup.get(g.groupId) || [],
      })),
      ungroupedServices,
    };
  }
}
