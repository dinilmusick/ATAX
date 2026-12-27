/**
 * Canonical Shared-Core Error Taxonomy, Secret Redaction, and Offline Unavailability Reporting.
 *
 * Shared by Main ATAX and all four ATAX Remote applications (Android, iOS, macOS, Linux).
 */

import { redactIndraSecrets } from '../neura/indra-contract.mjs';
import { SHARED_CORE_CONTRACT_VERSION, SHARED_CORE_VERSION } from './version.mjs';

export const SHARED_CORE_ERROR_CODES = Object.freeze({
  INCOMPATIBLE_VERSION: 'SHARED_CORE_INCOMPATIBLE_VERSION',
  UPGRADE_REQUIRED: 'SHARED_CORE_UPGRADE_REQUIRED',
  OFFLINE_UNAVAILABLE: 'SHARED_CORE_OFFLINE_UNAVAILABLE',
  CONTRACT_VIOLATION: 'SHARED_CORE_CONTRACT_VIOLATION',
  DURABLE_STATE_VIOLATION: 'SHARED_CORE_DURABLE_STATE_VIOLATION',
  VAULT_AUTHORIZATION_DENIED: 'VAULT_AUTHORIZATION_DENIED',
  VAULT_CREDENTIAL_EXPOSURE_BLOCKED: 'VAULT_CREDENTIAL_EXPOSURE_BLOCKED',
  AGORA_WORKER_ISOLATION_VIOLATION: 'AGORA_WORKER_ISOLATION_VIOLATION',
  AGORA_UNAUTHORIZED_CHANNEL: 'AGORA_UNAUTHORIZED_CHANNEL',
  GRAVITY_NO_ELIGIBLE_CANDIDATE: 'GRAVITY_NO_ELIGIBLE_CANDIDATE',
  INDRA_CLASSIFICATION_FAILED: 'INDRA_CLASSIFICATION_FAILED',
  TECHNE_WORKFLOW_CYCLE_DETECTED: 'TECHNE_WORKFLOW_CYCLE_DETECTED',
  TECHNE_WORKFLOW_INVALID: 'TECHNE_WORKFLOW_INVALID',
  CHRISTOS_WORKING_BRAIN_REQUIRED: 'CHRISTOS_WORKING_BRAIN_REQUIRED',
  LOCAL_MCP_AUTH_REQUIRED: 'LOCAL_MCP_AUTH_REQUIRED',
  LOCAL_MCP_SCOPE_DENIED: 'LOCAL_MCP_SCOPE_DENIED',
});

export const SHARED_CORE_ERROR_HTTP_STATUS = Object.freeze({
  [SHARED_CORE_ERROR_CODES.INCOMPATIBLE_VERSION]: 426,
  [SHARED_CORE_ERROR_CODES.UPGRADE_REQUIRED]: 426,
  [SHARED_CORE_ERROR_CODES.OFFLINE_UNAVAILABLE]: 503,
  [SHARED_CORE_ERROR_CODES.CONTRACT_VIOLATION]: 400,
  [SHARED_CORE_ERROR_CODES.DURABLE_STATE_VIOLATION]: 409,
  [SHARED_CORE_ERROR_CODES.VAULT_AUTHORIZATION_DENIED]: 403,
  [SHARED_CORE_ERROR_CODES.VAULT_CREDENTIAL_EXPOSURE_BLOCKED]: 403,
  [SHARED_CORE_ERROR_CODES.AGORA_WORKER_ISOLATION_VIOLATION]: 403,
  [SHARED_CORE_ERROR_CODES.AGORA_UNAUTHORIZED_CHANNEL]: 403,
  [SHARED_CORE_ERROR_CODES.GRAVITY_NO_ELIGIBLE_CANDIDATE]: 503,
  [SHARED_CORE_ERROR_CODES.INDRA_CLASSIFICATION_FAILED]: 400,
  [SHARED_CORE_ERROR_CODES.TECHNE_WORKFLOW_CYCLE_DETECTED]: 400,
  [SHARED_CORE_ERROR_CODES.TECHNE_WORKFLOW_INVALID]: 400,
  [SHARED_CORE_ERROR_CODES.CHRISTOS_WORKING_BRAIN_REQUIRED]: 412,
  [SHARED_CORE_ERROR_CODES.LOCAL_MCP_AUTH_REQUIRED]: 401,
  [SHARED_CORE_ERROR_CODES.LOCAL_MCP_SCOPE_DENIED]: 403,
});

const SECRET_KEY_RE = /(token|secret|password|passwd|api[_-]?key|private[_-]?key|authorization|cookie|credential_value|bearer)/i;
const SECRET_VALUE_RE = /\b(?:ghp|gho|ghu|ghs|github_pat|sk|rk|pk|AIza|xoxb|xoxp|eyJ)[A-Za-z0-9._-]{8,}\b/g;

export function redactSharedCoreValue(value, depth = 0) {
  if (depth > 8) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    const step1 = redactIndraSecrets(value);
    return step1.replace(SECRET_VALUE_RE, '[REDACTED]');
  }
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => redactSharedCoreValue(item, depth + 1));
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (SECRET_KEY_RE.test(k)) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = redactSharedCoreValue(v, depth + 1);
    }
  }
  return out;
}

export function createSharedCoreError(code, message, options = {}) {
  const normalizedCode = Object.values(SHARED_CORE_ERROR_CODES).includes(code)
    ? code
    : SHARED_CORE_ERROR_CODES.CONTRACT_VIOLATION;
  const httpStatus =
    Number.isInteger(options.httpStatus) && options.httpStatus >= 400 && options.httpStatus <= 599
      ? options.httpStatus
      : SHARED_CORE_ERROR_HTTP_STATUS[normalizedCode] || 400;

  return Object.freeze({
    ok: false,
    contractVersion: SHARED_CORE_CONTRACT_VERSION,
    sharedCoreVersion: SHARED_CORE_VERSION,
    error: Object.freeze({
      code: normalizedCode,
      message: redactSharedCoreValue(String(message || 'Shared-core contract error')),
      httpStatus,
      retryable: Boolean(options.retryable ?? (httpStatus === 503 || httpStatus === 429)),
      offlineAllowed: Boolean(options.offlineAllowed ?? false),
      domain: options.domain ? String(options.domain) : null,
      details: options.details ? redactSharedCoreValue(options.details) : null,
      remediation: options.remediation ? redactSharedCoreValue(String(options.remediation)) : null,
    }),
  });
}

export const DEFAULT_OFFLINE_SUPPORTED_OPERATIONS = Object.freeze([
  'local_catalog_read_cached',
  'local_theme_pack_render',
  'local_vault_metadata_list',
  'local_device_diagnostics',
  'local_mcp_declared_device_tools',
]);

/**
 * Deterministic offline/unavailability envelope when a Remote has no network
 * connectivity to the canonical ATAX control plane / Supabase backend.
 * Clearly reports shared-service unavailability while listing only explicitly
 * supported local/offline operations (never silently falling back to a shadow DB).
 */
export function buildOfflineUnavailabilityReport(input = {}) {
  const platform = String(input.platform || 'unknown').trim().toLowerCase();
  const requestedOperation = String(input.requestedOperation || 'shared_service_call').trim();
  const supportedOfflineOperations = Array.isArray(input.supportedOfflineOperations)
    ? input.supportedOfflineOperations.map((op) => String(op || '').trim()).filter(Boolean)
    : [...DEFAULT_OFFLINE_SUPPORTED_OPERATIONS];
  const canRunOffline = supportedOfflineOperations.includes(requestedOperation);

  if (canRunOffline) {
    return Object.freeze({
      ok: true,
      mode: 'offline_local_only',
      platform,
      requestedOperation,
      sharedServicesAvailable: false,
      durableStateWritable: false,
      cachedCatalogAvailable: Boolean(input.cachedCatalogAvailable),
      supportedOfflineOperations: Object.freeze(supportedOfflineOperations),
      contractVersion: SHARED_CORE_CONTRACT_VERSION,
      sharedCoreVersion: SHARED_CORE_VERSION,
    });
  }

  return Object.freeze({
    ...createSharedCoreError(
      SHARED_CORE_ERROR_CODES.OFFLINE_UNAVAILABLE,
      `Canonical ATAX shared services are unreachable while offline; operation "${requestedOperation}" requires control-plane connectivity.`,
      {
        httpStatus: 503,
        retryable: true,
        offlineAllowed: false,
        domain: 'connectivity',
        details: {
          platform,
          requestedOperation,
          sharedServicesAvailable: false,
          durableStateWritable: false,
          cachedCatalogAvailable: Boolean(input.cachedCatalogAvailable),
          supportedOfflineOperations,
        },
        remediation:
          'Reconnect to the paired ATAX control plane to access canonical Supabase state, or invoke an explicitly supported local/offline operation.',
      },
    ),
    mode: 'offline_blocked',
    sharedServicesAvailable: false,
    durableStateWritable: false,
    supportedOfflineOperations: Object.freeze(supportedOfflineOperations),
  });
}
