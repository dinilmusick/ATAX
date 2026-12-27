/**
 * Canonical Shared-Core API & Service Boundary Contracts.
 *
 * Defines:
 *   1. Control-plane manifest & compatibility endpoint payloads (/api/remote/core/*).
 *   2. Server-side Agora principal + worker/device isolation enforcement.
 *   3. Server-side ATAX Vault authorization & sole-provider credential boundary.
 *   4. Canonical Supabase durable-state authority guard (no per-Remote shadow DBs).
 */

import { isForbiddenAppEnvKey, isValidWorkerId, validateVaultBindings } from '../atax-remote-contracts.mjs';
import { SHARED_CORE_COMPATIBILITY_POLICY } from './compatibility.mjs';
import { createSharedCoreError, SHARED_CORE_ERROR_CODES } from './errors.mjs';
import { LOCAL_MCP_ALLOWED_SHARED_TOOLS, LOCAL_MCP_CONTRACT_VERSION } from './local-mcp-contract.mjs';
import { SHARED_CORE_RECEIPT_DOMAINS, SHARED_CORE_RECEIPT_SCHEMA_VERSION } from './receipts.mjs';
import {
  SHARED_CORE_CANONICAL_STATE_AUTHORITY,
  SHARED_CORE_CONTRACT_DIGEST,
  SHARED_CORE_CONTRACT_VERSION,
  SHARED_CORE_HEADERS,
  SHARED_CORE_MIN_COMPATIBLE_VERSION,
  SHARED_CORE_MODULE_INVENTORY,
  SHARED_CORE_PACKAGE_NAME,
  SHARED_CORE_SUPPORTED_PLATFORMS,
  SHARED_CORE_VERSION,
} from './version.mjs';

export const SHARED_CORE_API_ENDPOINTS = Object.freeze({
  MANIFEST: '/api/remote/core/manifest',
  COMPATIBILITY: '/api/remote/core/compatibility',
  MCP: '/mcp',
  AGORA_MESSAGES: '/api/remote/messages',
  AGORA_CHAT_GROUPS: '/api/remote/chat-groups',
  VAULT_BROKER: '/api/remote/vault/broker',
  REMOTE_CONFIG: '/api/remote/config',
  REMOTE_DISPATCH_POLL: '/api/remote/dispatches/poll',
});

export const VAULT_PROVIDER_ID_RE = /^[a-z][a-z0-9_-]{1,63}$/;
export const VAULT_ALIAS_RE = /^[A-Z][A-Z0-9_]{0,47}$/;

export const VAULT_SOLE_PROVIDER_CONTRACT = Object.freeze({
  invariantId: 'atax-vault-sole-provider-v1',
  authority: 'atax_vault_supabase',
  remoteLocalVaultRole: 'device_scoped_reference_and_os_keychain_only',
  rawSecretsInListReadbackAllowed: false,
  staticRepoOrCiSecretsAllowed: false,
  leaseRedemptionMode: 'single_use_in_memory_only',
});

export function buildSharedCoreManifest(overrides = {}) {
  return Object.freeze({
    ok: true,
    packageName: SHARED_CORE_PACKAGE_NAME,
    version: SHARED_CORE_VERSION,
    contractVersion: SHARED_CORE_CONTRACT_VERSION,
    minCompatibleVersion: SHARED_CORE_MIN_COMPATIBLE_VERSION,
    contractDigest: SHARED_CORE_CONTRACT_DIGEST,
    canonicalStateAuthority: SHARED_CORE_CANONICAL_STATE_AUTHORITY,
    supportedPlatforms: SHARED_CORE_SUPPORTED_PLATFORMS,
    headers: SHARED_CORE_HEADERS,
    endpoints: SHARED_CORE_API_ENDPOINTS,
    receiptSchemaVersion: SHARED_CORE_RECEIPT_SCHEMA_VERSION,
    receiptDomains: SHARED_CORE_RECEIPT_DOMAINS,
    localMcp: Object.freeze({
      contractVersion: LOCAL_MCP_CONTRACT_VERSION,
      allowedSharedTools: LOCAL_MCP_ALLOWED_SHARED_TOOLS,
    }),
    vaultContract: VAULT_SOLE_PROVIDER_CONTRACT,
    compatibilityPolicy: SHARED_CORE_COMPATIBILITY_POLICY,
    modules: SHARED_CORE_MODULE_INVENTORY,
    ...(overrides && typeof overrides === 'object' ? overrides : {}),
  });
}

/**
 * Enforce server-side Agora principal + worker/device scoping.
 * A Remote may read/send ONLY its own authorized worker channel or a group
 * channel of which it is an explicit member; it may NEVER enumerate or access
 * another worker's message stream.
 */
export function validateAgoraWorkerAccess(input = {}) {
  const callerPrincipalId = String(input.callerPrincipalId || '').trim();
  const channelPrincipalId = String(input.channelPrincipalId || callerPrincipalId).trim();
  const boundWorkerId = String(input.boundWorkerId || '').trim();
  const requestedWorkerId = String(input.requestedWorkerId || '').trim();
  const groupId = input.groupId ? String(input.groupId).trim() : null;
  const groupMemberWorkerIds = Array.isArray(input.groupMemberWorkerIds)
    ? input.groupMemberWorkerIds.map((w) => String(w || '').trim()).filter(Boolean)
    : [];

  if (!callerPrincipalId) {
    return {
      allowed: false,
      errorEnvelope: createSharedCoreError(
        SHARED_CORE_ERROR_CODES.AGORA_UNAUTHORIZED_CHANNEL,
        'Agora access requires an authenticated principalId.',
        { httpStatus: 403, domain: 'agora' },
      ),
    };
  }

  if (channelPrincipalId && channelPrincipalId !== callerPrincipalId) {
    return {
      allowed: false,
      errorEnvelope: createSharedCoreError(
        SHARED_CORE_ERROR_CODES.AGORA_WORKER_ISOLATION_VIOLATION,
        'Cross-principal Agora channel access is forbidden.',
        { httpStatus: 403, domain: 'agora' },
      ),
    };
  }

  if (boundWorkerId && requestedWorkerId && boundWorkerId !== requestedWorkerId) {
    return {
      allowed: false,
      errorEnvelope: createSharedCoreError(
        SHARED_CORE_ERROR_CODES.AGORA_WORKER_ISOLATION_VIOLATION,
        `Worker "${boundWorkerId}" is not permitted to access message streams belonging to worker "${requestedWorkerId}".`,
        {
          httpStatus: 403,
          domain: 'agora',
          details: { boundWorkerId, requestedWorkerId },
        },
      ),
    };
  }

  if (groupId) {
    const effectiveWorker = boundWorkerId || requestedWorkerId;
    if (!effectiveWorker || !groupMemberWorkerIds.includes(effectiveWorker)) {
      return {
        allowed: false,
        errorEnvelope: createSharedCoreError(
          SHARED_CORE_ERROR_CODES.AGORA_WORKER_ISOLATION_VIOLATION,
          `Worker "${effectiveWorker || 'unknown'}" is not a member of Agora group "${groupId}".`,
          {
            httpStatus: 403,
            domain: 'agora',
            details: { workerId: effectiveWorker || null, groupId },
          },
        ),
      };
    }
    return { allowed: true, scope: 'group', channelId: groupId, workerId: effectiveWorker, errorEnvelope: null };
  }

  const effectiveWorker = boundWorkerId || requestedWorkerId;
  if (!effectiveWorker || !isValidWorkerId(effectiveWorker)) {
    return {
      allowed: false,
      errorEnvelope: createSharedCoreError(
        SHARED_CORE_ERROR_CODES.AGORA_UNAUTHORIZED_CHANNEL,
        'Agora direct message access requires a valid workerId.',
        { httpStatus: 400, domain: 'agora' },
      ),
    };
  }

  return { allowed: true, scope: 'worker_direct', channelId: effectiveWorker, workerId: effectiveWorker, errorEnvelope: null };
}

/**
 * Validate a Vault broker authorization request against the sole-provider
 * invariant, strict provider/alias syntax, app-env isolation, and principal
 * ownership. Never returns or logs raw secrets.
 */
export function validateVaultBrokerRequest(input = {}) {
  const principalId = String(input.principalId || '').trim();
  const workerId = String(input.workerId || '').trim();
  const provider = String(input.provider || '').trim().toLowerCase();
  const alias = String(input.alias || '').trim();
  const requestedEnvKey = input.targetEnvKey ? String(input.targetEnvKey).trim() : null;

  if (!principalId || !workerId || !isValidWorkerId(workerId)) {
    return {
      authorized: false,
      errorEnvelope: createSharedCoreError(
        SHARED_CORE_ERROR_CODES.VAULT_AUTHORIZATION_DENIED,
        'Vault broker requires authenticated principalId and valid workerId.',
        { httpStatus: 403, domain: 'vault' },
      ),
    };
  }

  if (!VAULT_PROVIDER_ID_RE.test(provider)) {
    return {
      authorized: false,
      errorEnvelope: createSharedCoreError(
        SHARED_CORE_ERROR_CODES.VAULT_AUTHORIZATION_DENIED,
        `Invalid Vault provider identifier "${provider || 'empty'}".`,
        { httpStatus: 403, domain: 'vault' },
      ),
    };
  }

  if (!VAULT_ALIAS_RE.test(alias)) {
    return {
      authorized: false,
      errorEnvelope: createSharedCoreError(
        SHARED_CORE_ERROR_CODES.VAULT_AUTHORIZATION_DENIED,
        `Invalid Vault account alias "${alias || 'empty'}".`,
        { httpStatus: 403, domain: 'vault' },
      ),
    };
  }

  if (requestedEnvKey && isForbiddenAppEnvKey(requestedEnvKey)) {
    return {
      authorized: false,
      errorEnvelope: createSharedCoreError(
        SHARED_CORE_ERROR_CODES.VAULT_CREDENTIAL_EXPOSURE_BLOCKED,
        `Target environment key "${requestedEnvKey}" is forbidden for hosted application injection.`,
        { httpStatus: 403, domain: 'vault', details: { targetEnvKey: requestedEnvKey } },
      ),
    };
  }

  if (input.vaultBindings !== undefined) {
    const bindingCheck = validateVaultBindings(input.vaultBindings);
    if (!bindingCheck.valid) {
      return {
        authorized: false,
        errorEnvelope: createSharedCoreError(
          SHARED_CORE_ERROR_CODES.VAULT_AUTHORIZATION_DENIED,
          `Invalid Vault bindings: ${bindingCheck.errors.join('; ')}`,
          { httpStatus: 403, domain: 'vault', details: { errors: bindingCheck.errors } },
        ),
      };
    }
  }

  if (input.rawSecretInPayload === true || input.secret !== undefined || input.token !== undefined || input.apiKey !== undefined) {
    return {
      authorized: false,
      errorEnvelope: createSharedCoreError(
        SHARED_CORE_ERROR_CODES.VAULT_CREDENTIAL_EXPOSURE_BLOCKED,
        'Raw provider credentials must never be supplied in Vault broker request payloads; reference Vault aliases only.',
        { httpStatus: 403, domain: 'vault' },
      ),
    };
  }

  return {
    authorized: true,
    principalId,
    workerId,
    provider,
    alias,
    errorEnvelope: null,
  };
}

/**
 * Enforces that Supabase + Main ATAX backend remain the sole canonical durable
 * state for Brains, Intelligence specs, Capability registrations, and Workflows.
 */
export function assertCanonicalDurableStateBoundary(storageTarget = {}) {
  const authority = String(storageTarget.authority || '').trim().toLowerCase();
  const kind = String(storageTarget.kind || '').trim().toLowerCase();
  const isReadOnlyCache = storageTarget.readOnlyCache === true;

  if (authority === SHARED_CORE_CANONICAL_STATE_AUTHORITY) {
    return { valid: true, authority: SHARED_CORE_CANONICAL_STATE_AUTHORITY, errorEnvelope: null };
  }

  if (isReadOnlyCache && ['catalog_cache', 'theme_pack_cache', 'device_local_preferences'].includes(kind)) {
    return { valid: true, authority: 'device_readonly_cache', errorEnvelope: null };
  }

  return {
    valid: false,
    authority: authority || 'unknown',
    errorEnvelope: createSharedCoreError(
      SHARED_CORE_ERROR_CODES.DURABLE_STATE_VIOLATION,
      `Per-Remote shadow durable store ("${authority || 'unknown'}" / "${kind || 'unknown'}") is forbidden; Supabase is the sole canonical durable state for Brains, Workflows, and Capabilities.`,
      { httpStatus: 409, domain: 'durable_state', details: { authority, kind } },
    ),
  };
}
