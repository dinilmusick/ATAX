/**
 * shared/atax-remote-contracts.mjs
 *
 * Shared, zero-dependency contracts for ATAX Remote:
 * - Versioned & revisioned Desired / Effective Remote Configuration
 * - Requested vs Locally Authorized vs Effective Capability & Permission Evaluation
 * - Persistent Application Instance Lifecycle & Isolated Environment Policy
 * - Endpoint Declaration, Verification, Binding & Health-Aware Load Balancing
 * - Narrowly Scoped Privileged Helper IPC Operation Contract
 *
 * Compatible with Cloudflare Workers, Node.js (>= 18), and browser bundles.
 */

export const REMOTE_CONFIG_SCHEMA_VERSION = 1;

export const REMOTE_ACCESS_MODES = Object.freeze([
  'restricted_application',
  'trusted_machine',
]);

export const APP_INSTANCE_STATES = Object.freeze([
  'provisioning',
  'starting',
  'running',
  'stopping',
  'stopped',
  'failed',
]);

export const APP_DESIRED_STATES = Object.freeze([
  'running',
  'stopped',
  'removed',
]);

export const ENDPOINT_HEALTH_STATES = Object.freeze([
  'healthy',
  'unhealthy',
  'unknown',
  'stopped',
]);

export const CONFIG_APPLY_STATES = Object.freeze([
  'pending',
  'applied',
  'rejected',
  'failed',
  'rolled_back',
]);

/**
 * Strictly enumerated operations permitted over the optional macOS privileged
 * helper IPC channel. Arbitrary shell execution is explicitly excluded.
 */
export const PRIVILEGED_HELPER_OPS = Object.freeze([
  'health_ping',
  'service_install',
  'service_restart',
  'service_uninstall',
  'diagnostics_collect',
  'dir_ownership_prepare',
]);

const PRIVILEGED_HELPER_OP_SET = new Set(PRIVILEGED_HELPER_OPS);

/**
 * Environment variable names and prefixes that must NEVER be inherited by or
 * injected into hosted application processes.
 */
export const FORBIDDEN_APP_ENV_EXACT = Object.freeze([
  'ATAX_WORKER_TOKEN',
  'ATAX_LOCAL_WORKER_TOKEN',
  'ATAX_LOCAL_WORKER_TOKEN_SHA256',
  'ATAX_SUPABASE_SECRET_KEY',
  'ATAX_SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_SECRET_KEY',
  'SUPABASE_ANON_KEY',
  'MCP_SHARED_TOKEN',
  'MCP_SHARED_TOKEN_SHA256',
  'MCP_ATAX_AUTH_TOKEN',
  'GITHUB_TOKEN',
  'GH_TOKEN',
  'CLOUDFLARE_API_TOKEN',
  'VERCEL_TOKEN',
  'RENDER_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'DATABASE_URL',
]);

export const FORBIDDEN_APP_ENV_PREFIXES = Object.freeze([
  'ATAX_WORKER_',
  'ATAX_LOCAL_WORKER_',
  'ATAX_SUPABASE_',
  'ATAX_HELPER_',
  'MCP_',
  'SUPABASE_',
]);

const FORBIDDEN_APP_ENV_EXACT_SET = new Set(FORBIDDEN_APP_ENV_EXACT);

const ALLOWED_BASE_ENV_KEYS = Object.freeze([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'TMP',
  'TEMP',
  'LANG',
  'LC_ALL',
  'TZ',
]);

const WORKER_ID_RE = /^[a-zA-Z0-9._-]{2,80}$/;
const SAFE_ID_RE = /^[a-zA-Z0-9._-]{1,100}$/;
const BUNDLE_ID_RE = /^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+){1,12}$/;

const APP_STATE_TRANSITIONS = Object.freeze({
  provisioning: new Set(['provisioning', 'starting', 'stopping', 'stopped', 'failed']),
  starting: new Set(['starting', 'running', 'stopping', 'stopped', 'failed']),
  running: new Set(['running', 'stopping', 'stopped', 'failed', 'provisioning']),
  stopping: new Set(['stopping', 'stopped', 'failed']),
  stopped: new Set(['stopped', 'provisioning', 'starting', 'failed']),
  failed: new Set(['failed', 'provisioning', 'starting', 'stopped']),
});

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function isValidWorkerId(workerId) {
  return typeof workerId === 'string' && WORKER_ID_RE.test(workerId.trim());
}

export function normalizeAbsoluteDirPath(rawPath) {
  if (typeof rawPath !== 'string') return null;
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.length > 512) return null;
  if (trimmed.includes('\0') || trimmed.includes('\n') || trimmed.includes('\r')) return null;
  // Require POSIX absolute path (macOS / Linux)
  if (!trimmed.startsWith('/')) return null;
  const parts = trimmed.split('/').filter(Boolean);
  if (parts.some((seg) => seg === '..' || seg === '.')) return null;
  return '/' + parts.join('/');
}

export const VAULT_BINDINGS_ENV_KEY = '$ataxVaultBindings';
const VAULT_PROVIDER_ID_RE = /^[a-z][a-z0-9_-]{1,63}$/;
const VAULT_ALIAS_RE = /^[A-Z][A-Z0-9_]{0,47}$/;
const SAFE_ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const SAFE_META_KEY_RE = /^[a-zA-Z0-9_.-]{1,64}$/;

export function validateVaultBindings(input) {
  if (input === undefined || input === null) {
    return { valid: true, bindings: [] };
  }
  if (!Array.isArray(input) || input.length > 16) {
    return { valid: false, errors: ['vaultBindings must be an array of at most 16 binding entries'] };
  }
  const errors = [];
  const bindings = [];
  const usedEnvVars = new Set();

  for (let i = 0; i < input.length; i += 1) {
    const raw = input[i];
    if (!isPlainObject(raw)) {
      errors.push(`vaultBindings[${i}] must be an object`);
      continue;
    }
    const provider = String(raw.provider || '').trim().toLowerCase();
    if (!VAULT_PROVIDER_ID_RE.test(provider)) {
      errors.push(`vaultBindings[${i}].provider "${provider}" is invalid`);
      continue;
    }
    let alias = null;
    if (raw.alias !== undefined && raw.alias !== null && String(raw.alias).trim() !== '') {
      alias = String(raw.alias).trim().toUpperCase();
      if (!VAULT_ALIAS_RE.test(alias)) {
        errors.push(`vaultBindings[${i}].alias "${alias}" must match ^[A-Z][A-Z0-9_]{0,47}$`);
        continue;
      }
    }

    const claimEnvVar = (envKey, fieldLabel) => {
      const cleaned = String(envKey || '').trim();
      if (!SAFE_ENV_KEY_RE.test(cleaned)) {
        errors.push(`vaultBindings[${i}].${fieldLabel} "${cleaned}" is not a valid environment variable name`);
        return null;
      }
      if (isForbiddenAppEnvKey(cleaned)) {
        errors.push(`vaultBindings[${i}].${fieldLabel} "${cleaned}" targets a forbidden daemon/MCP/Supabase key`);
        return null;
      }
      if (usedEnvVars.has(cleaned)) {
        errors.push(`vaultBindings[${i}].${fieldLabel} "${cleaned}" is mapped more than once`);
        return null;
      }
      usedEnvVars.add(cleaned);
      return cleaned;
    };

    const tokenEnvVar = raw.tokenEnvVar ? claimEnvVar(raw.tokenEnvVar, 'tokenEnvVar') : null;
    const accountIdEnvVar = raw.accountIdEnvVar ? claimEnvVar(raw.accountIdEnvVar, 'accountIdEnvVar') : null;

    const metadataEnvMap = {};
    if (raw.metadataEnvMap !== undefined && raw.metadataEnvMap !== null) {
      if (!isPlainObject(raw.metadataEnvMap)) {
        errors.push(`vaultBindings[${i}].metadataEnvMap must be a plain object`);
      } else {
        const entries = Object.entries(raw.metadataEnvMap);
        if (entries.length > 16) {
          errors.push(`vaultBindings[${i}].metadataEnvMap supports at most 16 entries`);
        } else {
          for (const [metaKeyRaw, targetEnvRaw] of entries) {
            const metaKey = String(metaKeyRaw || '').trim();
            if (!SAFE_META_KEY_RE.test(metaKey)) {
              errors.push(`vaultBindings[${i}].metadataEnvMap key "${metaKey}" is invalid`);
              continue;
            }
            const targetEnv = claimEnvVar(targetEnvRaw, `metadataEnvMap.${metaKey}`);
            if (targetEnv) metadataEnvMap[metaKey] = targetEnv;
          }
        }
      }
    }

    if (!tokenEnvVar && !accountIdEnvVar && Object.keys(metadataEnvMap).length === 0) {
      errors.push(`vaultBindings[${i}] must specify at least one of tokenEnvVar, accountIdEnvVar, or metadataEnvMap`);
      continue;
    }

    bindings.push({
      provider,
      alias,
      tokenEnvVar,
      accountIdEnvVar,
      metadataEnvMap,
      required: Boolean(raw.required),
    });
  }

  if (errors.length > 0) return { valid: false, errors };
  return { valid: true, bindings };
}

export function extractVaultBindingsFromAppRow(row) {
  if (!row || typeof row !== 'object') return [];
  if (Array.isArray(row.vault_bindings)) return row.vault_bindings;
  if (Array.isArray(row.vaultBindings)) return row.vaultBindings;
  const raw = row.env && typeof row.env === 'object' ? row.env[VAULT_BINDINGS_ENV_KEY] : null;
  if (!Array.isArray(raw)) return [];
  const checked = validateVaultBindings(raw);
  return checked.valid ? checked.bindings : [];
}

export function stripInternalAppEnvKeys(envObj) {
  if (!isPlainObject(envObj)) return {};
  const out = {};
  for (const [k, v] of Object.entries(envObj)) {
    if (k === VAULT_BINDINGS_ENV_KEY || k.startsWith('$')) continue;
    out[k] = v;
  }
  return out;
}

export function isForbiddenAppEnvKey(key) {
  const upper = String(key || '').trim().toUpperCase();
  if (!upper) return true;
  if (FORBIDDEN_APP_ENV_EXACT_SET.has(upper)) return true;
  return FORBIDDEN_APP_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix));
}

export function defaultDesiredRemoteConfig(workerId, overrides = {}) {
  const base = {
    schemaVersion: REMOTE_CONFIG_SCHEMA_VERSION,
    workerId: String(workerId || '').trim(),
    revision: 1,
    accessMode: 'restricted_application',
    workspaceRoots: [],
    additionalAuthorizedDirs: [],
    appHostingPolicy: {
      enabled: true,
      maxConcurrentApps: 5,
      allowAutoRestart: true,
      maxRestartsPerWindow: 5,
      restartWindowSeconds: 300,
      allowedRepoPatterns: ['*'],
      deniedEnvKeys: [...FORBIDDEN_APP_ENV_EXACT],
    },
    nativeAppPolicy: {
      enabled: false,
      allowInteractiveLaunch: true,
      allowAnyInstalled: false,
      allowlist: [],
    },
    endpointExposurePolicy: {
      enabled: true,
      allowLocalhostOnly: true,
      allowedPorts: [],
      allowedPathPrefixes: ['/'],
      requireHealthCheck: true,
      maxEndpointsPerApp: 8,
      authMode: 'atax_authenticated',
    },
    localMcpPolicy: {
      enabled: false,
      allowDiscovery: false,
      defaultTimeoutMs: 15_000,
      maxResponseBytes: 1_048_576,
      allowlist: [],
    },
    privilegedHelperPolicy: {
      enabled: false,
      allowedOperations: ['health_ping', 'diagnostics_collect'],
    },
    computeJobsPolicy: {
      enabled: true,
      maxTimeoutMs: 900_000,
    },
    rollbackOfRevision: null,
  };
  return {
    ...base,
    ...overrides,
    appHostingPolicy: {
      ...base.appHostingPolicy,
      ...(isPlainObject(overrides.appHostingPolicy) ? overrides.appHostingPolicy : {}),
    },
    nativeAppPolicy: {
      ...base.nativeAppPolicy,
      ...(isPlainObject(overrides.nativeAppPolicy) ? overrides.nativeAppPolicy : {}),
    },
    endpointExposurePolicy: {
      ...base.endpointExposurePolicy,
      ...(isPlainObject(overrides.endpointExposurePolicy) ? overrides.endpointExposurePolicy : {}),
    },
    localMcpPolicy: {
      ...base.localMcpPolicy,
      ...(isPlainObject(overrides.localMcpPolicy) ? overrides.localMcpPolicy : {}),
    },
    privilegedHelperPolicy: {
      ...base.privilegedHelperPolicy,
      ...(isPlainObject(overrides.privilegedHelperPolicy) ? overrides.privilegedHelperPolicy : {}),
    },
    computeJobsPolicy: {
      ...base.computeJobsPolicy,
      ...(isPlainObject(overrides.computeJobsPolicy) ? overrides.computeJobsPolicy : {}),
    },
  };
}

/**
 * Validates and normalizes a Desired Remote Configuration object.
 * Returns `{ valid: true, config }` or `{ valid: false, errors }`.
 */
export function validateDesiredRemoteConfig(input, expectedWorkerId = null) {
  const errors = [];
  if (!isPlainObject(input)) {
    return { valid: false, errors: ['Desired remote configuration must be a JSON object'] };
  }

  const schemaVersion = input.schemaVersion === undefined ? REMOTE_CONFIG_SCHEMA_VERSION : Number(input.schemaVersion);
  if (!Number.isInteger(schemaVersion) || schemaVersion !== REMOTE_CONFIG_SCHEMA_VERSION) {
    errors.push(`Unsupported schemaVersion "${input.schemaVersion}"; expected ${REMOTE_CONFIG_SCHEMA_VERSION}`);
  }

  const workerId = String(input.workerId || expectedWorkerId || '').trim();
  if (!isValidWorkerId(workerId)) {
    errors.push('workerId must be 2-80 chars of letters, digits, ., _, or -');
  }
  if (expectedWorkerId && workerId && workerId !== expectedWorkerId) {
    errors.push(`Configuration target workerId "${workerId}" does not match expected "${expectedWorkerId}"`);
  }

  const revision = input.revision === undefined ? 1 : Number(input.revision);
  if (!Number.isInteger(revision) || revision < 1) {
    errors.push('revision must be a positive integer');
  }

  const accessMode = input.accessMode === undefined ? 'restricted_application' : String(input.accessMode).trim();
  if (!REMOTE_ACCESS_MODES.includes(accessMode)) {
    errors.push(`accessMode must be one of: ${REMOTE_ACCESS_MODES.join(', ')}`);
  }

  const normalizeDirs = (arr, fieldName) => {
    if (arr === undefined) return [];
    if (!Array.isArray(arr)) {
      errors.push(`${fieldName} must be an array of absolute directory paths`);
      return [];
    }
    if (arr.length > 64) {
      errors.push(`${fieldName} cannot exceed 64 entries`);
      return [];
    }
    const out = [];
    const seen = new Set();
    for (const entry of arr) {
      const norm = normalizeAbsoluteDirPath(entry);
      if (!norm) {
        errors.push(`Invalid directory path in ${fieldName}: "${String(entry).slice(0, 80)}"`);
        continue;
      }
      if (!seen.has(norm)) {
        seen.add(norm);
        out.push(norm);
      }
    }
    return out;
  };

  const workspaceRoots = normalizeDirs(input.workspaceRoots, 'workspaceRoots');
  const additionalAuthorizedDirs = normalizeDirs(input.additionalAuthorizedDirs, 'additionalAuthorizedDirs');

  const defaults = defaultDesiredRemoteConfig(workerId);

  const rawHosting = isPlainObject(input.appHostingPolicy) ? input.appHostingPolicy : {};
  const maxConcurrentApps = rawHosting.maxConcurrentApps === undefined
    ? defaults.appHostingPolicy.maxConcurrentApps
    : Number(rawHosting.maxConcurrentApps);
  if (!Number.isInteger(maxConcurrentApps) || maxConcurrentApps < 0 || maxConcurrentApps > 100) {
    errors.push('appHostingPolicy.maxConcurrentApps must be an integer between 0 and 100');
  }
  const maxRestartsPerWindow = rawHosting.maxRestartsPerWindow === undefined
    ? defaults.appHostingPolicy.maxRestartsPerWindow
    : Number(rawHosting.maxRestartsPerWindow);
  if (!Number.isInteger(maxRestartsPerWindow) || maxRestartsPerWindow < 0 || maxRestartsPerWindow > 50) {
    errors.push('appHostingPolicy.maxRestartsPerWindow must be an integer between 0 and 50');
  }
  const restartWindowSeconds = rawHosting.restartWindowSeconds === undefined
    ? defaults.appHostingPolicy.restartWindowSeconds
    : Number(rawHosting.restartWindowSeconds);
  if (!Number.isInteger(restartWindowSeconds) || restartWindowSeconds < 10 || restartWindowSeconds > 86400) {
    errors.push('appHostingPolicy.restartWindowSeconds must be an integer between 10 and 86400');
  }
  const allowedRepoPatterns = Array.isArray(rawHosting.allowedRepoPatterns)
    ? rawHosting.allowedRepoPatterns.slice(0, 64).map((p) => String(p).trim()).filter(Boolean)
    : defaults.appHostingPolicy.allowedRepoPatterns;
  const deniedEnvKeys = Array.from(new Set([
    ...FORBIDDEN_APP_ENV_EXACT,
    ...(Array.isArray(rawHosting.deniedEnvKeys)
      ? rawHosting.deniedEnvKeys.map((k) => String(k).trim().toUpperCase()).filter(Boolean)
      : []),
  ]));

  const rawNative = isPlainObject(input.nativeAppPolicy) ? input.nativeAppPolicy : {};
  const nativeAllowlist = [];
  if (rawNative.allowlist !== undefined) {
    if (!Array.isArray(rawNative.allowlist)) {
      errors.push('nativeAppPolicy.allowlist must be an array');
    } else {
      for (const item of rawNative.allowlist.slice(0, 64)) {
        if (!isPlainObject(item)) {
          errors.push('Each nativeAppPolicy.allowlist entry must be an object');
          continue;
        }
        const appId = String(item.appId || item.name || '').trim();
        if (!SAFE_ID_RE.test(appId)) {
          errors.push(`Invalid native app allowlist appId "${appId}"`);
          continue;
        }
        const bundleId = item.bundleId ? String(item.bundleId).trim() : null;
        if (bundleId && !BUNDLE_ID_RE.test(bundleId)) {
          errors.push(`Invalid macOS bundleId "${bundleId}" for native app "${appId}"`);
          continue;
        }
        const appPath = item.path ? normalizeAbsoluteDirPath(item.path) : null;
        if (item.path && !appPath) {
          errors.push(`Native app path must be an absolute path for "${appId}"`);
          continue;
        }
        nativeAllowlist.push({
          appId,
          name: String(item.name || appId).trim().slice(0, 120),
          bundleId,
          path: appPath,
          teamId: item.teamId ? String(item.teamId).trim().slice(0, 32) : null,
          requireCodeSign: item.requireCodeSign !== false,
        });
      }
    }
  }

  const rawEndpoint = isPlainObject(input.endpointExposurePolicy) ? input.endpointExposurePolicy : {};
  const allowedPorts = [];
  if (rawEndpoint.allowedPorts !== undefined) {
    if (!Array.isArray(rawEndpoint.allowedPorts)) {
      errors.push('endpointExposurePolicy.allowedPorts must be an array of TCP port numbers');
    } else {
      for (const p of rawEndpoint.allowedPorts.slice(0, 128)) {
        const num = Number(p);
        if (!Number.isInteger(num) || num < 1024 || num > 65535) {
          errors.push(`Invalid TCP port in endpointExposurePolicy.allowedPorts: "${p}" (must be 1024-65535)`);
        } else {
          allowedPorts.push(num);
        }
      }
    }
  }
  const authMode = rawEndpoint.authMode === undefined
    ? defaults.endpointExposurePolicy.authMode
    : String(rawEndpoint.authMode).trim();
  if (!['atax_authenticated', 'owner_only'].includes(authMode)) {
    errors.push('endpointExposurePolicy.authMode must be "atax_authenticated" or "owner_only"');
  }
  const maxEndpointsPerApp = rawEndpoint.maxEndpointsPerApp === undefined
    ? defaults.endpointExposurePolicy.maxEndpointsPerApp
    : Number(rawEndpoint.maxEndpointsPerApp);
  if (!Number.isInteger(maxEndpointsPerApp) || maxEndpointsPerApp < 1 || maxEndpointsPerApp > 32) {
    errors.push('endpointExposurePolicy.maxEndpointsPerApp must be an integer between 1 and 32');
  }

  const rawHelper = isPlainObject(input.privilegedHelperPolicy) ? input.privilegedHelperPolicy : {};
  const allowedOperations = [];
  const rawOps = rawHelper.allowedOperations === undefined
    ? defaults.privilegedHelperPolicy.allowedOperations
    : rawHelper.allowedOperations;
  if (!Array.isArray(rawOps)) {
    errors.push('privilegedHelperPolicy.allowedOperations must be an array');
  } else {
    for (const op of rawOps) {
      const name = String(op || '').trim();
      if (!PRIVILEGED_HELPER_OP_SET.has(name)) {
        errors.push(`Disallowed privileged helper operation "${name}"; allowed: ${PRIVILEGED_HELPER_OPS.join(', ')}`);
      } else if (!allowedOperations.includes(name)) {
        allowedOperations.push(name);
      }
    }
  }

  const rawCompute = isPlainObject(input.computeJobsPolicy) ? input.computeJobsPolicy : {};
  const maxTimeoutMs = rawCompute.maxTimeoutMs === undefined
    ? defaults.computeJobsPolicy.maxTimeoutMs
    : Number(rawCompute.maxTimeoutMs);
  if (!Number.isInteger(maxTimeoutMs) || maxTimeoutMs < 5000 || maxTimeoutMs > 3_600_000) {
    errors.push('computeJobsPolicy.maxTimeoutMs must be an integer between 5000 and 3600000');
  }

  const rawLocalMcp = isPlainObject(input.localMcpPolicy) ? input.localMcpPolicy : {};
  const localMcpDefaultTimeoutMs = Number(rawLocalMcp.defaultTimeoutMs ?? 15_000);
  if (!Number.isInteger(localMcpDefaultTimeoutMs) || localMcpDefaultTimeoutMs < 1_000 || localMcpDefaultTimeoutMs > 60_000) {
    errors.push('localMcpPolicy.defaultTimeoutMs must be an integer between 1000 and 60000.');
  }
  const localMcpMaxResponseBytes = Number(rawLocalMcp.maxResponseBytes ?? 1_048_576);
  if (!Number.isInteger(localMcpMaxResponseBytes) || localMcpMaxResponseBytes < 4_096 || localMcpMaxResponseBytes > 4_194_304) {
    errors.push('localMcpPolicy.maxResponseBytes must be an integer between 4096 and 4194304.');
  }
  const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
  const localMcpAllowlist = [];
  if (rawLocalMcp.allowlist !== undefined) {
    if (!Array.isArray(rawLocalMcp.allowlist)) {
      errors.push('localMcpPolicy.allowlist must be an array.');
    } else {
      for (const entry of rawLocalMcp.allowlist.slice(0, 64)) {
        if (!isPlainObject(entry)) {
          errors.push('localMcpPolicy.allowlist entries must be objects.');
          continue;
        }
        const host = String(entry.host || '127.0.0.1').trim().toLowerCase();
        if (!LOOPBACK_HOSTS.has(host)) {
          errors.push(`localMcpPolicy.allowlist host "${host}" must be a loopback address (127.0.0.1, localhost, or ::1).`);
          continue;
        }
        const port = Number(entry.port);
        if (!Number.isInteger(port) || port < 1024 || port > 65535) {
          errors.push(`localMcpPolicy.allowlist port "${entry.port}" must be an integer between 1024 and 65535.`);
          continue;
        }
        const transport = String(entry.transport || entry.protocol || 'http').trim().toLowerCase();
        if (transport !== 'http') {
          errors.push(`localMcpPolicy.allowlist transport "${transport}" must be "http".`);
          continue;
        }
        const rawPath = String(entry.pathPrefix ?? entry.path ?? '/mcp').trim() || '/mcp';
        if (!rawPath.startsWith('/') || rawPath.includes('\0') || rawPath.includes('..') || /\s/.test(rawPath)) {
          errors.push(`localMcpPolicy.allowlist pathPrefix "${rawPath}" is invalid.`);
          continue;
        }
        const pathPrefix = rawPath.replace(/\/{2,}/g, '/');
        const appId = String(entry.appId || entry.id || `local-mcp-${port}`).trim();
        if (!/^[a-zA-Z0-9._:@-]{1,120}$/.test(appId)) {
          errors.push(`localMcpPolicy.allowlist appId "${appId}" is invalid.`);
          continue;
        }
        const allowedMethods = Array.isArray(entry.allowedMethods) && entry.allowedMethods.length > 0
          ? entry.allowedMethods.map((m) => String(m || '').trim()).filter(Boolean).slice(0, 128)
          : ['*'];
        localMcpAllowlist.push({
          appId,
          name: typeof (entry.name || entry.label) === 'string' && String(entry.name || entry.label).trim()
            ? String(entry.name || entry.label).trim().slice(0, 120)
            : appId,
          bundleId: typeof entry.bundleId === 'string' && entry.bundleId.trim()
            ? entry.bundleId.trim().slice(0, 160)
            : null,
          transport: 'http',
          port,
          pathPrefix,
          allowedMethods,
        });
      }
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    config: {
      schemaVersion,
      workerId,
      revision,
      accessMode,
      workspaceRoots,
      additionalAuthorizedDirs,
      appHostingPolicy: {
        enabled: rawHosting.enabled !== false,
        maxConcurrentApps,
        allowAutoRestart: rawHosting.allowAutoRestart !== false,
        maxRestartsPerWindow,
        restartWindowSeconds,
        allowedRepoPatterns,
        deniedEnvKeys,
      },
      nativeAppPolicy: {
        enabled: Boolean(rawNative.enabled),
        allowInteractiveLaunch: rawNative.allowInteractiveLaunch !== false,
        allowAnyInstalled: Boolean(rawNative.allowAnyInstalled),
        allowlist: nativeAllowlist,
      },
      endpointExposurePolicy: {
        enabled: rawEndpoint.enabled !== false,
        allowLocalhostOnly: rawEndpoint.allowLocalhostOnly !== false,
        allowedPorts,
        allowedPathPrefixes: Array.isArray(rawEndpoint.allowedPathPrefixes) && rawEndpoint.allowedPathPrefixes.length > 0
          ? rawEndpoint.allowedPathPrefixes.map((p) => String(p).startsWith('/') ? String(p) : `/${p}`).slice(0, 32)
          : ['/'],
        requireHealthCheck: rawEndpoint.requireHealthCheck !== false,
        maxEndpointsPerApp,
        authMode,
      },
      localMcpPolicy: {
        enabled: Boolean(rawLocalMcp.enabled),
        allowDiscovery: Boolean(rawLocalMcp.allowDiscovery),
        defaultTimeoutMs: localMcpDefaultTimeoutMs,
        maxResponseBytes: localMcpMaxResponseBytes,
        allowlist: localMcpAllowlist,
      },
      privilegedHelperPolicy: {
        enabled: Boolean(rawHelper.enabled),
        allowedOperations,
      },
      computeJobsPolicy: {
        enabled: rawCompute.enabled !== false,
        maxTimeoutMs,
      },
      rollbackOfRevision: Number.isInteger(Number(input.rollbackOfRevision)) && Number(input.rollbackOfRevision) > 0
        ? Number(input.rollbackOfRevision)
        : null,
    },
  };
}

/**
 * Evaluates effective configuration and permission state by intersecting:
 *   1. Central desired config (requested)
 *   2. Local machine policy ceiling / hard-deny (locallyAuthorized)
 *   3. Detected OS / TCC / helper capabilities (machineCapabilities)
 *
 * Local hard-deny and OS boundaries always win over central desired state.
 */
export function evaluateEffectiveConfiguration(desiredConfig, localCeiling = {}, machineCapabilities = {}) {
  const ceiling = {
    allowTrustedMachine: Boolean(localCeiling.allowTrustedMachine),
    allowAppHosting: localCeiling.allowAppHosting !== false,
    allowNativeApps: Boolean(localCeiling.allowNativeApps),
    allowEndpointExposure: localCeiling.allowEndpointExposure !== false,
    allowLocalMcpBridge: Boolean(localCeiling.allowLocalMcpBridge),
    allowLocalMcpDiscovery: Boolean(localCeiling.allowLocalMcpDiscovery),
    allowPrivilegedHelper: Boolean(localCeiling.allowPrivilegedHelper),
    hardDeniedDirs: Array.isArray(localCeiling.hardDeniedDirs) ? localCeiling.hardDeniedDirs : [],
    hardDeniedNativeApps: Array.isArray(localCeiling.hardDeniedNativeApps) ? localCeiling.hardDeniedNativeApps : [],
    hardDeniedLocalMcpPorts: Array.isArray(localCeiling.hardDeniedLocalMcpPorts)
      ? localCeiling.hardDeniedLocalMcpPorts.map((p) => Number(p)).filter((p) => Number.isInteger(p) && p >= 1 && p <= 65535)
      : [],
    maxConcurrentAppsCeiling: Number.isInteger(localCeiling.maxConcurrentAppsCeiling)
      ? localCeiling.maxConcurrentAppsCeiling
      : 10,
    allowedHelperOperationsCeiling: Array.isArray(localCeiling.allowedHelperOperationsCeiling)
      ? localCeiling.allowedHelperOperationsCeiling.filter((op) => PRIVILEGED_HELPER_OP_SET.has(op))
      : ['health_ping', 'diagnostics_collect'],
  };

  const caps = {
    platform: machineCapabilities.platform || 'unknown',
    arch: machineCapabilities.arch || 'unknown',
    hasGuiSession: Boolean(machineCapabilities.hasGuiSession),
    fullDiskAccess: machineCapabilities.fullDiskAccess || 'unknown',
    helperInstalled: Boolean(machineCapabilities.helperInstalled),
    helperReachable: Boolean(machineCapabilities.helperReachable),
    tools: Array.isArray(machineCapabilities.tools) ? machineCapabilities.tools : [],
  };

  const pendingOwnerApproval = [];
  const deniedReasons = [];

  // 1. Access Mode
  const requestedTrusted = desiredConfig.accessMode === 'trusted_machine';
  let effectiveAccessMode = desiredConfig.accessMode;
  if (requestedTrusted && !ceiling.allowTrustedMachine) {
    effectiveAccessMode = 'restricted_application';
    pendingOwnerApproval.push({
      capability: 'trusted_machine',
      reason: 'Central config requested Trusted Machine mode, but local machine policy has not opted in.',
      remediation: 'Re-run local enrollment with --trusted-machine or update local policy ceiling on the machine.',
    });
  }

  // 2. Directories (local hard-deny always wins)
  const isHardDeniedDir = (dir) => ceiling.hardDeniedDirs.some(
    (denied) => dir === denied || dir.startsWith(`${denied}/`)
  );
  const effectiveWorkspaceRoots = (desiredConfig.workspaceRoots || []).filter((dir) => {
    if (isHardDeniedDir(dir)) {
      deniedReasons.push(`Workspace root "${dir}" is blocked by local hard-deny policy.`);
      return false;
    }
    return true;
  });
  const effectiveAdditionalDirs = (desiredConfig.additionalAuthorizedDirs || []).filter((dir) => {
    if (isHardDeniedDir(dir)) {
      deniedReasons.push(`Authorized directory "${dir}" is blocked by local hard-deny policy.`);
      return false;
    }
    if (effectiveAccessMode !== 'trusted_machine') {
      pendingOwnerApproval.push({
        capability: `directory:${dir}`,
        reason: `Additional directory "${dir}" requires Trusted Machine mode.`,
        remediation: 'Enable Trusted Machine mode locally to authorize directories outside the workspace root.',
      });
      return false;
    }
    return true;
  });

  // 3. App hosting policy
  const effectiveAppHostingEnabled = Boolean(desiredConfig.appHostingPolicy.enabled) && ceiling.allowAppHosting;
  if (desiredConfig.appHostingPolicy.enabled && !ceiling.allowAppHosting) {
    deniedReasons.push('Persistent app hosting is disabled by local machine policy.');
  }
  const effectiveMaxApps = Math.min(
    desiredConfig.appHostingPolicy.maxConcurrentApps,
    ceiling.maxConcurrentAppsCeiling
  );

  // 4. Native macOS app policy
  let effectiveNativeEnabled = Boolean(desiredConfig.nativeAppPolicy.enabled) && ceiling.allowNativeApps;
  if (desiredConfig.nativeAppPolicy.enabled && !ceiling.allowNativeApps) {
    pendingOwnerApproval.push({
      capability: 'native_app_management',
      reason: 'Central config requested native application management, but local policy has not authorized it.',
      remediation: 'Authorize native app launching in the local ATAX Remote policy file or enrollment.',
    });
  }
  if (effectiveNativeEnabled && caps.platform !== 'darwin' && caps.platform !== 'linux') {
    effectiveNativeEnabled = false;
    deniedReasons.push(`Native desktop app launching is unsupported on platform "${caps.platform}".`);
  } else if (effectiveNativeEnabled && !caps.hasGuiSession) {
    pendingOwnerApproval.push({
      capability: caps.platform === 'linux' ? 'linux_gui_session' : 'macos_gui_session',
      reason: caps.platform === 'linux'
        ? 'No active Linux X11/Wayland desktop session detected; interactive GUI app launches require an active display session.'
        : 'No logged-in macOS Aqua GUI user session detected; interactive native app launches require a user session.',
      remediation: caps.platform === 'linux'
        ? 'Run the ATAX Remote worker with DISPLAY or WAYLAND_DISPLAY set in the logged-in desktop session.'
        : 'Ensure the ATAX Remote LaunchAgent runs in the logged-in user GUI session.',
    });
  }
  const effectiveNativeAllowlist = effectiveNativeEnabled
    ? (desiredConfig.nativeAppPolicy.allowlist || []).filter(
        (entry) => !ceiling.hardDeniedNativeApps.includes(entry.appId) &&
          !(entry.bundleId && ceiling.hardDeniedNativeApps.includes(entry.bundleId))
      )
    : [];

  // 5. Endpoint exposure policy
  const effectiveEndpointEnabled = Boolean(desiredConfig.endpointExposurePolicy.enabled) &&
    ceiling.allowEndpointExposure &&
    effectiveAppHostingEnabled;
  if (desiredConfig.endpointExposurePolicy.enabled && !ceiling.allowEndpointExposure) {
    deniedReasons.push('Application endpoint exposure is disabled by local machine policy.');
  }

  // 5b. Generic local loopback MCP bridge policy (default-deny; local ceiling always wins)
  const rawLocalMcpPolicy = desiredConfig.localMcpPolicy || {
    enabled: false,
    allowDiscovery: false,
    defaultTimeoutMs: 15_000,
    maxResponseBytes: 1_048_576,
    allowlist: [],
  };
  const effectiveLocalMcpEnabled = Boolean(rawLocalMcpPolicy.enabled) && ceiling.allowLocalMcpBridge;
  if (rawLocalMcpPolicy.enabled && !ceiling.allowLocalMcpBridge) {
    pendingOwnerApproval.push({
      capability: 'local_mcp_bridge',
      reason: 'Central config requested generic local loopback MCP calls, but local machine policy ceiling disables local MCP bridge.',
      remediation: 'Enable "Allow local loopback MCP bridge" in the ATAX Remote desktop app or local policy file.',
    });
  }
  const effectiveLocalMcpDiscovery = effectiveLocalMcpEnabled &&
    Boolean(rawLocalMcpPolicy.allowDiscovery) &&
    ceiling.allowLocalMcpDiscovery;
  const effectiveLocalMcpAllowlist = effectiveLocalMcpEnabled
    ? (Array.isArray(rawLocalMcpPolicy.allowlist) ? rawLocalMcpPolicy.allowlist : []).filter(
        (entry) => !ceiling.hardDeniedLocalMcpPorts.includes(Number(entry.port))
      )
    : [];

  // 6. Privileged helper policy
  let effectiveHelperEnabled = Boolean(desiredConfig.privilegedHelperPolicy.enabled) &&
    ceiling.allowPrivilegedHelper &&
    caps.helperInstalled &&
    caps.helperReachable;
  if (desiredConfig.privilegedHelperPolicy.enabled && !ceiling.allowPrivilegedHelper) {
    pendingOwnerApproval.push({
      capability: 'privileged_helper',
      reason: 'Central config requested privileged helper operations, but local policy does not permit the helper.',
      remediation: 'Install and authorize the narrowly scoped ATAX privileged helper locally with administrator approval.',
    });
  } else if (desiredConfig.privilegedHelperPolicy.enabled && (!caps.helperInstalled || !caps.helperReachable)) {
    pendingOwnerApproval.push({
      capability: 'privileged_helper_install',
      reason: 'Privileged helper is enabled in policy but not installed or reachable on this machine.',
      remediation: 'Run install-privileged-helper.sh from the desktop ATAX Remote repository as administrator.',
    });
  }
  const effectiveHelperOps = effectiveHelperEnabled
    ? (desiredConfig.privilegedHelperPolicy.allowedOperations || []).filter((op) =>
        ceiling.allowedHelperOperationsCeiling.includes(op)
      )
    : [];

  // 7. Honest macOS Full Disk Access reporting (never claimed automatically via root)
  if (caps.platform === 'darwin' && effectiveAccessMode === 'trusted_machine' && caps.fullDiskAccess !== 'granted') {
    pendingOwnerApproval.push({
      capability: 'macos_full_disk_access',
      reason: `macOS Full Disk Access status is "${caps.fullDiskAccess}". Root privileges do not bypass macOS TCC.`,
      remediation: 'Grant Full Disk Access to the ATAX Remote Node runtime in System Settings -> Privacy & Security -> Full Disk Access.',
    });
  }

  const effectiveConfig = {
    ...desiredConfig,
    accessMode: effectiveAccessMode,
    workspaceRoots: effectiveWorkspaceRoots,
    additionalAuthorizedDirs: effectiveAdditionalDirs,
    appHostingPolicy: {
      ...desiredConfig.appHostingPolicy,
      enabled: effectiveAppHostingEnabled,
      maxConcurrentApps: effectiveMaxApps,
    },
    nativeAppPolicy: {
      ...desiredConfig.nativeAppPolicy,
      enabled: effectiveNativeEnabled,
      allowlist: effectiveNativeAllowlist,
    },
    endpointExposurePolicy: {
      ...desiredConfig.endpointExposurePolicy,
      enabled: effectiveEndpointEnabled,
    },
    localMcpPolicy: {
      ...rawLocalMcpPolicy,
      enabled: effectiveLocalMcpEnabled,
      allowDiscovery: effectiveLocalMcpDiscovery,
      allowlist: effectiveLocalMcpAllowlist,
    },
    privilegedHelperPolicy: {
      ...desiredConfig.privilegedHelperPolicy,
      enabled: effectiveHelperEnabled,
      allowedOperations: effectiveHelperOps,
    },
  };

  const permissionReport = {
    requested: {
      accessMode: desiredConfig.accessMode,
      workspaceRoots: desiredConfig.workspaceRoots,
      additionalAuthorizedDirs: desiredConfig.additionalAuthorizedDirs,
      appHosting: Boolean(desiredConfig.appHostingPolicy.enabled),
      nativeApps: Boolean(desiredConfig.nativeAppPolicy.enabled),
      endpointExposure: Boolean(desiredConfig.endpointExposurePolicy.enabled),
      privilegedHelper: Boolean(desiredConfig.privilegedHelperPolicy.enabled),
      privilegedHelperOps: desiredConfig.privilegedHelperPolicy.allowedOperations,
    },
    locallyAuthorized: {
      trustedMachine: ceiling.allowTrustedMachine,
      appHosting: ceiling.allowAppHosting,
      nativeApps: ceiling.allowNativeApps,
      endpointExposure: ceiling.allowEndpointExposure,
      privilegedHelper: ceiling.allowPrivilegedHelper,
      maxConcurrentAppsCeiling: ceiling.maxConcurrentAppsCeiling,
      allowedHelperOperationsCeiling: ceiling.allowedHelperOperationsCeiling,
    },
    effective: {
      accessMode: effectiveAccessMode,
      workspaceRoots: effectiveWorkspaceRoots,
      additionalAuthorizedDirs: effectiveAdditionalDirs,
      appHosting: effectiveAppHostingEnabled,
      nativeApps: effectiveNativeEnabled,
      endpointExposure: effectiveEndpointEnabled,
      privilegedHelper: effectiveHelperEnabled,
      privilegedHelperOps: effectiveHelperOps,
      fullDiskAccess: caps.fullDiskAccess,
      hasGuiSession: caps.hasGuiSession,
    },
    pendingOwnerApproval,
    deniedReasons,
  };

  return { effectiveConfig, permissionReport };
}

/**
 * Builds an explicit minimal environment for hosted application processes.
 * Never inherits Remote bearer tokens, MCP credentials, Supabase keys, or
 * unrelated daemon secrets.
 */
export function buildIsolatedAppEnv(appEnv = {}, hostEnv = {}, extraDeniedKeys = []) {
  const deniedSet = new Set([
    ...FORBIDDEN_APP_ENV_EXACT,
    ...(Array.isArray(extraDeniedKeys) ? extraDeniedKeys.map((k) => String(k).toUpperCase()) : []),
  ]);
  const out = {};

  for (const baseKey of ALLOWED_BASE_ENV_KEYS) {
    if (typeof hostEnv[baseKey] === 'string' && hostEnv[baseKey].length > 0) {
      out[baseKey] = hostEnv[baseKey];
    }
  }
  if (!out.NODE_ENV) out.NODE_ENV = 'production';

  if (isPlainObject(appEnv)) {
    for (const [rawKey, rawVal] of Object.entries(appEnv)) {
      const key = String(rawKey || '').trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key)) continue;
      const upper = key.toUpperCase();
      if (deniedSet.has(upper) || isForbiddenAppEnvKey(upper)) continue;
      if (rawVal === null || rawVal === undefined) continue;
      out[key] = String(rawVal);
    }
  }
  return out;
}

export function isValidAppStateTransition(fromState, toState) {
  if (!APP_INSTANCE_STATES.includes(toState)) return false;
  if (!fromState) return toState === 'provisioning' || toState === 'stopped';
  const allowed = APP_STATE_TRANSITIONS[fromState];
  return Boolean(allowed && allowed.has(toState));
}

export function validateAppDeploySpec(input) {
  const errors = [];
  if (!isPlainObject(input)) {
    return { valid: false, errors: ['Application deploy specification must be a JSON object'] };
  }

  const appId = String(input.appId || '').trim();
  if (!SAFE_ID_RE.test(appId)) {
    errors.push('appId must match ^[a-zA-Z0-9._-]{1,100}$');
  }
  const workerId = String(input.workerId || '').trim();
  if (!isValidWorkerId(workerId)) {
    errors.push('workerId is required and must be a valid ATAX Remote machine ID');
  }
  const repoUrl = String(input.repoUrl || '').trim();
  if (!repoUrl || repoUrl.length > 500) {
    errors.push('repoUrl is required (max 500 chars)');
  }
  const repoName = String(input.repoName || appId).trim();
  if (!SAFE_ID_RE.test(repoName)) {
    errors.push('repoName must match ^[a-zA-Z0-9._-]{1,100}$');
  }
  const startCmd = String(input.startCmd || '').trim();
  if (!startCmd || startCmd.length > 1000) {
    errors.push('startCmd is required (max 1000 chars)');
  }

  const port = input.port === undefined || input.port === null ? null : Number(input.port);
  if (port !== null && (!Number.isInteger(port) || port < 1024 || port > 65535)) {
    errors.push('port must be an integer between 1024 and 65535');
  }

  const healthPath = input.healthPath === undefined || input.healthPath === null
    ? '/health'
    : String(input.healthPath).trim();
  if (healthPath && (!healthPath.startsWith('/') || healthPath.includes('..') || healthPath.includes('\0'))) {
    errors.push('healthPath must start with "/" and not contain path traversal');
  }

  const workingSubdir = input.workingSubdir ? String(input.workingSubdir).trim() : '';
  if (workingSubdir && (workingSubdir.startsWith('/') || workingSubdir.includes('..') || workingSubdir.includes('\0'))) {
    errors.push('workingSubdir must be a safe relative subdirectory');
  }

  const env = {};
  if (input.env !== undefined) {
    if (!isPlainObject(input.env)) {
      errors.push('env must be a plain object of non-secret key/value pairs');
    } else {
      for (const [k, v] of Object.entries(input.env)) {
        if (k === VAULT_BINDINGS_ENV_KEY) continue;
        if (isForbiddenAppEnvKey(k)) {
          errors.push(`Forbidden daemon/secret environment key "${k}" cannot be passed to hosted apps`);
          continue;
        }
        if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(k)) {
          errors.push(`Invalid environment variable key "${k}"`);
          continue;
        }
        env[k] = String(v ?? '');
      }
    }
  }

  const declaredEndpoints = [];
  if (Array.isArray(input.declaredEndpoints)) {
    for (const ep of input.declaredEndpoints.slice(0, 16)) {
      const checked = validateEndpointDeclaration(ep, port);
      if (!checked.valid) {
        errors.push(...checked.errors);
      } else {
        declaredEndpoints.push(checked.endpoint);
      }
    }
  }

  const rawBindings = input.vaultBindings ?? input.vault_bindings;
  const checkedBindings = validateVaultBindings(rawBindings);
  if (!checkedBindings.valid) {
    errors.push(...checkedBindings.errors);
  }

  if (errors.length > 0) return { valid: false, errors };

  return {
    valid: true,
    spec: {
      appId,
      workerId,
      repoUrl,
      repoName,
      ref: String(input.ref || 'main').trim().slice(0, 120),
      installCmd: input.installCmd ? String(input.installCmd).trim().slice(0, 1000) : '',
      buildCmd: input.buildCmd ? String(input.buildCmd).trim().slice(0, 1000) : '',
      startCmd,
      workingSubdir,
      port,
      healthPath: healthPath || '/health',
      env,
      vaultBindings: checkedBindings.bindings,
      declaredEndpoints,
      desiredState: APP_DESIRED_STATES.includes(input.desiredState) ? input.desiredState : 'running',
    },
  };
}

export function validateEndpointDeclaration(input, fallbackPort = null) {
  const errors = [];
  if (!isPlainObject(input)) {
    return { valid: false, errors: ['Endpoint declaration must be an object'] };
  }
  const name = String(input.name || 'default').trim();
  if (!SAFE_ID_RE.test(name)) {
    errors.push(`Invalid endpoint name "${name}"`);
  }
  const protocol = String(input.protocol || 'http').trim().toLowerCase();
  if (!['http', 'https'].includes(protocol)) {
    errors.push(`Endpoint protocol must be "http" or "https", got "${protocol}"`);
  }
  const localHost = String(input.localHost || input.local_host || '127.0.0.1').trim();
  if (!['127.0.0.1', 'localhost', '::1'].includes(localHost)) {
    errors.push(`Endpoint localHost must be loopback (127.0.0.1, localhost, or ::1), got "${localHost}"`);
  }
  const localPort = Number(input.localPort ?? input.local_port ?? fallbackPort);
  if (!Number.isInteger(localPort) || localPort < 1024 || localPort > 65535) {
    errors.push(`Endpoint localPort must be an integer between 1024 and 65535`);
  }
  const basePath = String(input.basePath || input.base_path || '/').trim();
  if (!basePath.startsWith('/') || basePath.includes('..') || basePath.includes('\0')) {
    errors.push(`Endpoint basePath must start with "/" without traversal`);
  }
  const healthPath = String(input.healthPath || input.health_path || '/health').trim();
  if (!healthPath.startsWith('/') || healthPath.includes('..') || healthPath.includes('\0')) {
    errors.push(`Endpoint healthPath must start with "/" without traversal`);
  }
  const discoveryMethod = String(input.discoveryMethod || input.discovery_method || 'declared').trim();
  if (!['declared', 'verified_manifest'].includes(discoveryMethod)) {
    errors.push(`Endpoint discoveryMethod must be "declared" or "verified_manifest"`);
  }
  const rawPublicPrefixes = input.publicPathPrefixes ?? input.public_path_prefixes;
  const publicPathPrefixes = [];
  if (rawPublicPrefixes !== undefined && rawPublicPrefixes !== null) {
    if (!Array.isArray(rawPublicPrefixes) || rawPublicPrefixes.length > 16) {
      errors.push('Endpoint publicPathPrefixes must be an array of at most 16 path prefixes');
    } else {
      for (const raw of rawPublicPrefixes) {
        const prefix = String(raw || '').trim();
        if (
          !prefix.startsWith('/') ||
          prefix === '/' ||
          prefix.length > 200 ||
          prefix.includes('..') ||
          prefix.includes('\0') ||
          prefix.includes('?') ||
          prefix.includes('#')
        ) {
          errors.push(`Invalid publicPathPrefix "${prefix}" (must be a scoped subpath starting with "/" and not "/")`);
        } else {
          publicPathPrefixes.push(prefix);
        }
      }
    }
  }
  if (errors.length > 0) return { valid: false, errors };

  return {
    valid: true,
    endpoint: {
      name,
      protocol,
      localHost,
      localPort,
      basePath,
      healthPath,
      discoveryMethod,
      publicPathPrefixes,
    },
  };
}

/**
 * Validates that an endpoint registration obeys the Remote's effective endpoint
 * exposure policy (prevents unauthorized exposure and port/path bypasses).
 */
export function checkEndpointPolicyAllowance(endpoint, policy) {
  if (!policy || policy.enabled === false) {
    return { allowed: false, reason: 'Endpoint exposure is disabled by effective Remote policy' };
  }
  if (policy.allowLocalhostOnly !== false && !['127.0.0.1', 'localhost', '::1'].includes(endpoint.localHost)) {
    return { allowed: false, reason: 'Only loopback endpoints are permitted by policy' };
  }
  if (Array.isArray(policy.allowedPorts) && policy.allowedPorts.length > 0 && !policy.allowedPorts.includes(endpoint.localPort)) {
    return { allowed: false, reason: `Port ${endpoint.localPort} is not in endpointExposurePolicy.allowedPorts` };
  }
  if (Array.isArray(policy.allowedPathPrefixes) && policy.allowedPathPrefixes.length > 0) {
    const matchesPrefix = policy.allowedPathPrefixes.some(
      (prefix) => prefix === '/' || endpoint.basePath === prefix || endpoint.basePath.startsWith(`${prefix}/`)
    );
    if (!matchesPrefix) {
      return { allowed: false, reason: `Path "${endpoint.basePath}" is not permitted by endpointExposurePolicy.allowedPathPrefixes` };
    }
  }
  return { allowed: true };
}

/**
 * Selects a healthy, verified endpoint instance for load-balanced routing.
 * Automatically filters out unhealthy, unverified, stopped, or offline-Remote endpoints.
 */
/**
 * Checks whether an unauthenticated external request subpath is explicitly allowlisted
 * on a registered endpoint's publicPathPrefixes (for external webhooks / OAuth callbacks).
 * Always denies root "/", path traversal "..", and endpoints without explicit prefixes.
 */
export function isPublicGatewaySubpathAllowed(subPath, endpoint) {
  const rawPath = String(subPath || '').split('?')[0].split('#')[0];
  if (!rawPath.startsWith('/') || rawPath === '/' || rawPath.includes('..') || rawPath.includes('\0')) {
    return false;
  }
  let decoded = rawPath;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return false;
  }
  if (decoded.includes('..') || decoded.includes('\0')) return false;
  const prefixes = endpoint?.metadata?.publicPathPrefixes || endpoint?.publicPathPrefixes;
  if (!Array.isArray(prefixes) || prefixes.length === 0) return false;
  return prefixes.some((raw) => {
    const prefix = String(raw || '').trim();
    if (!prefix.startsWith('/') || prefix === '/' || prefix.includes('..') || prefix.includes('\0')) return false;
    if (prefix.endsWith('/')) {
      return decoded.startsWith(prefix);
    }
    return decoded === prefix || decoded.startsWith(`${prefix}/`);
  });
}

export function selectHealthyEndpointInstance(endpoints, onlineWorkerIds, cursor = 0) {
  const onlineSet = onlineWorkerIds instanceof Set ? onlineWorkerIds : new Set(onlineWorkerIds || []);
  const eligible = (Array.isArray(endpoints) ? endpoints : [])
    .filter((ep) =>
      ep &&
      ep.verified === true &&
      ep.health_status === 'healthy' &&
      onlineSet.has(ep.worker_id)
    )
    .sort((a, b) => String(a.endpoint_id || '').localeCompare(String(b.endpoint_id || '')));

  if (eligible.length === 0) {
    return { selected: null, eligibleCount: 0, nextCursor: cursor };
  }
  const index = Math.abs(Number(cursor) || 0) % eligible.length;
  return {
    selected: eligible[index],
    eligibleCount: eligible.length,
    nextCursor: (index + 1) % eligible.length,
  };
}

/**
 * Validates a request sent to the narrowly scoped macOS privileged helper over local IPC.
 * Rejects arbitrary shell execution and enforces strict per-operation parameter schemas.
 */
export function validatePrivilegedHelperRequest(req) {
  if (!isPlainObject(req)) {
    return { valid: false, error: 'Privileged helper request must be a JSON object' };
  }
  const op = String(req.operation || '').trim();
  if (!PRIVILEGED_HELPER_OP_SET.has(op)) {
    return {
      valid: false,
      error: `Rejected unauthorized privileged helper operation "${op}". Arbitrary shell execution is forbidden.`,
    };
  }
  const params = isPlainObject(req.params) ? req.params : {};
  if (op === 'dir_ownership_prepare') {
    const dir = normalizeAbsoluteDirPath(params.path);
    if (!dir) return { valid: false, error: 'dir_ownership_prepare requires a valid absolute path' };
    if (['/', '/System', '/usr', '/bin', '/sbin', '/etc', '/private/etc'].includes(dir)) {
      return { valid: false, error: `Refused to modify system root directory "${dir}"` };
    }
  }
  if (['service_install', 'service_restart', 'service_uninstall'].includes(op)) {
    const label = String(params.label || 'com.atax.local-worker').trim();
    if (!/^com\.atax\.[a-z0-9.-]{2,64}$/.test(label)) {
      return { valid: false, error: `Service label must stay within the com.atax.* namespace (got "${label}")` };
    }
  }
  return { valid: true, operation: op, params };
}

// ---------------------------------------------------------------------------
// Android Remote Phone Automation & Rich Message Contracts
// ---------------------------------------------------------------------------

export const REMOTE_MESSAGE_CONTENT_FORMATS = Object.freeze([
  'plain_text',
  'markdown',
  'html',
]);

const REMOTE_MESSAGE_CONTENT_FORMAT_SET = new Set(REMOTE_MESSAGE_CONTENT_FORMATS);

export function normalizeMessageContentFormat(rawFormat, metadata = null) {
  const candidate = rawFormat ?? metadata?.contentFormat ?? metadata?.content_format ?? 'plain_text';
  const normalized = String(candidate || 'plain_text').trim().toLowerCase();
  if (REMOTE_MESSAGE_CONTENT_FORMAT_SET.has(normalized)) {
    return normalized;
  }
  return 'plain_text';
}

export function validateMessageContentFormat(rawFormat) {
  if (rawFormat === undefined || rawFormat === null || String(rawFormat).trim() === '') {
    return { valid: true, contentFormat: 'plain_text' };
  }
  const normalized = String(rawFormat).trim().toLowerCase();
  if (!REMOTE_MESSAGE_CONTENT_FORMAT_SET.has(normalized)) {
    return {
      valid: false,
      error: `Unsupported contentFormat "${normalized}"; allowed: ${REMOTE_MESSAGE_CONTENT_FORMATS.join(', ')}`,
    };
  }
  return { valid: true, contentFormat: normalized };
}

export const ANDROID_AUTOMATION_ACTIONS = Object.freeze([
  'list_apps',
  'launch_app',
  'open_url',
  'accessibility_status',
  'ui_inspect',
  'ui_click',
  'ui_scroll',
  'ui_swipe',
  'ui_input_text',
  'ui_focus',
  'ui_navigate',
  'ui_wait_for',
]);

export const ANDROID_ACCESSIBILITY_ACTIONS = Object.freeze([
  'ui_inspect',
  'ui_click',
  'ui_scroll',
  'ui_swipe',
  'ui_input_text',
  'ui_focus',
  'ui_navigate',
  'ui_wait_for',
]);

export const ANDROID_COMMAND_STATUSES = Object.freeze([
  'queued',
  'dispatched',
  'accepted',
  'running',
  'succeeded',
  'failed',
  'expired',
  'cancelled',
  'requires_user_action',
]);

export const ANDROID_TERMINAL_STATUSES = Object.freeze([
  'succeeded',
  'failed',
  'expired',
  'cancelled',
  'requires_user_action',
]);

export const ANDROID_NAVIGATION_ACTIONS = Object.freeze([
  'back',
  'home',
  'recents',
  'notifications',
  'quick_settings',
]);

export const ANDROID_SCROLL_DIRECTIONS = Object.freeze([
  'up',
  'down',
  'left',
  'right',
  'forward',
  'backward',
]);

const ANDROID_AUTOMATION_ACTION_SET = new Set(ANDROID_AUTOMATION_ACTIONS);
const ANDROID_ACCESSIBILITY_ACTION_SET = new Set(ANDROID_ACCESSIBILITY_ACTIONS);
const ANDROID_COMMAND_STATUS_SET = new Set(ANDROID_COMMAND_STATUSES);
const ANDROID_TERMINAL_STATUS_SET = new Set(ANDROID_TERMINAL_STATUSES);
const ANDROID_NAVIGATION_ACTION_SET = new Set(ANDROID_NAVIGATION_ACTIONS);
const ANDROID_SCROLL_DIRECTION_SET = new Set(ANDROID_SCROLL_DIRECTIONS);
const ANDROID_PACKAGE_NAME_RE = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/;
const ANDROID_IDEMPOTENCY_KEY_RE = /^[a-zA-Z0-9._:-]{1,120}$/;

const FORBIDDEN_URL_SCHEMES = [
  'javascript:',
  'file:',
  'content:',
  'data:',
  'intent:',
  'vbscript:',
  'blob:',
  'about:',
];

export function isAndroidAccessibilityAction(action) {
  return ANDROID_ACCESSIBILITY_ACTION_SET.has(String(action || '').trim());
}

export function isAndroidCommandTerminalStatus(status) {
  return ANDROID_TERMINAL_STATUS_SET.has(String(status || '').trim());
}

export function isValidAndroidCommandStatus(status) {
  return ANDROID_COMMAND_STATUS_SET.has(String(status || '').trim());
}

export function isValidAndroidPackageName(packageName) {
  if (typeof packageName !== 'string') return false;
  const trimmed = packageName.trim();
  return trimmed.length >= 3 && trimmed.length <= 160 && ANDROID_PACKAGE_NAME_RE.test(trimmed);
}

/**
 * Validates a URL for Android browser opening or rich-message clickable links.
 * Strictly allows validated HTTPS URLs and rejects dangerous schemes.
 */
export function validateHttpsNavigationUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || trimmed.length > 2048) {
    return { valid: false, error: 'url must be a non-empty HTTPS URL (max 2048 chars)' };
  }
  if (/[\u0000-\u001F\u007F\s]/.test(trimmed)) {
    return { valid: false, error: 'url must not contain whitespace or control characters' };
  }
  const lower = trimmed.toLowerCase();
  for (const scheme of FORBIDDEN_URL_SCHEMES) {
    if (lower.startsWith(scheme)) {
      return { valid: false, error: `Rejected unsafe URL scheme "${scheme}"` };
    }
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: 'url is not a valid URL' };
  }
  if (parsed.protocol !== 'https:') {
    return { valid: false, error: `Only HTTPS URLs are permitted (got "${parsed.protocol}")` };
  }
  if (!parsed.hostname || parsed.hostname.length > 253) {
    return { valid: false, error: 'url must include a valid hostname' };
  }
  return { valid: true, url: parsed.toString() };
}

function normalizeUiSelector(rawArgs, errors, required = false) {
  const nodeId = rawArgs.nodeId !== undefined && rawArgs.nodeId !== null ? String(rawArgs.nodeId).trim().slice(0, 120) : '';
  const viewId = rawArgs.viewId !== undefined && rawArgs.viewId !== null ? String(rawArgs.viewId).trim().slice(0, 160) : '';
  const text = rawArgs.text !== undefined && rawArgs.text !== null ? String(rawArgs.text).trim().slice(0, 200) : '';
  const contentDescription = rawArgs.contentDescription !== undefined && rawArgs.contentDescription !== null
    ? String(rawArgs.contentDescription).trim().slice(0, 200)
    : '';
  const hasAny = Boolean(nodeId || viewId || text || contentDescription);
  if (required && !hasAny) {
    errors.push('At least one selector (nodeId, viewId, text, or contentDescription) is required');
  }
  const out = {};
  if (nodeId) out.nodeId = nodeId;
  if (viewId) out.viewId = viewId;
  if (text) out.text = text;
  if (contentDescription) out.contentDescription = contentDescription;
  return out;
}

/**
 * Validates and normalizes an Android automation command against the typed allowlist.
 * Returns { valid: true, command } or { valid: false, errors }.
 */
export function validateAndroidAutomationCommand(input) {
  const errors = [];
  if (!isPlainObject(input)) {
    return { valid: false, errors: ['Android automation command must be a JSON object'] };
  }

  const workerId = String(input.workerId || '').trim();
  if (!isValidWorkerId(workerId)) {
    errors.push('workerId is required and must be a valid ATAX Remote worker ID');
  }

  const action = String(input.action || '').trim();
  if (!ANDROID_AUTOMATION_ACTION_SET.has(action)) {
    errors.push(`Unsupported Android automation action "${action}"; allowed: ${ANDROID_AUTOMATION_ACTIONS.join(', ')}`);
  }

  const timeoutMs = input.timeoutMs === undefined || input.timeoutMs === null ? 15000 : Number(input.timeoutMs);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 60000) {
    errors.push('timeoutMs must be an integer between 1000 and 60000');
  }

  const expiresInMs = input.expiresInMs === undefined || input.expiresInMs === null ? 120000 : Number(input.expiresInMs);
  if (!Number.isInteger(expiresInMs) || expiresInMs < 5000 || expiresInMs > 600000) {
    errors.push('expiresInMs must be an integer between 5000 and 600000');
  }

  let idempotencyKey = null;
  if (input.idempotencyKey !== undefined && input.idempotencyKey !== null && String(input.idempotencyKey).trim() !== '') {
    idempotencyKey = String(input.idempotencyKey).trim();
    if (!ANDROID_IDEMPOTENCY_KEY_RE.test(idempotencyKey)) {
      errors.push('idempotencyKey must match ^[a-zA-Z0-9._:-]{1,120}$');
    }
  }

  const rawArgs = isPlainObject(input.args) ? input.args : {};
  const normalizedArgs = {};

  if (action === 'list_apps') {
    const query = rawArgs.query !== undefined && rawArgs.query !== null ? String(rawArgs.query).trim().slice(0, 120) : '';
    const limit = rawArgs.limit === undefined || rawArgs.limit === null ? 50 : Number(rawArgs.limit);
    const offset = rawArgs.offset === undefined || rawArgs.offset === null ? 0 : Number(rawArgs.offset);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      errors.push('list_apps args.limit must be an integer between 1 and 200');
    }
    if (!Number.isInteger(offset) || offset < 0 || offset > 5000) {
      errors.push('list_apps args.offset must be an integer between 0 and 5000');
    }
    normalizedArgs.query = query;
    normalizedArgs.limit = limit;
    normalizedArgs.offset = offset;
    normalizedArgs.includeSystem = rawArgs.includeSystem !== false;
  } else if (action === 'launch_app') {
    const packageName = String(rawArgs.packageName || '').trim();
    if (!isValidAndroidPackageName(packageName)) {
      errors.push('launch_app requires a valid Android packageName (e.g., com.example.app)');
    } else {
      normalizedArgs.packageName = packageName;
    }
  } else if (action === 'open_url') {
    const checked = validateHttpsNavigationUrl(rawArgs.url);
    if (!checked.valid) {
      errors.push(checked.error);
    } else {
      normalizedArgs.url = checked.url;
    }
  } else if (action === 'accessibility_status') {
    // No required arguments
  } else if (action === 'ui_inspect') {
    const maxDepth = rawArgs.maxDepth === undefined || rawArgs.maxDepth === null ? 8 : Number(rawArgs.maxDepth);
    const maxNodes = rawArgs.maxNodes === undefined || rawArgs.maxNodes === null ? 100 : Number(rawArgs.maxNodes);
    if (!Number.isInteger(maxDepth) || maxDepth < 1 || maxDepth > 15) {
      errors.push('ui_inspect args.maxDepth must be an integer between 1 and 15');
    }
    if (!Number.isInteger(maxNodes) || maxNodes < 1 || maxNodes > 250) {
      errors.push('ui_inspect args.maxNodes must be an integer between 1 and 250');
    }
    normalizedArgs.maxDepth = maxDepth;
    normalizedArgs.maxNodes = maxNodes;
    normalizedArgs.includeInvisible = Boolean(rawArgs.includeInvisible);
  } else if (action === 'ui_click' || action === 'ui_focus') {
    Object.assign(normalizedArgs, normalizeUiSelector(rawArgs, errors, true));
    if (action === 'ui_click') {
      normalizedArgs.allowGestureFallback = Boolean(rawArgs.allowGestureFallback);
    }
  } else if (action === 'ui_scroll') {
    const direction = String(rawArgs.direction || 'down').trim().toLowerCase();
    if (!ANDROID_SCROLL_DIRECTION_SET.has(direction)) {
      errors.push(`ui_scroll args.direction must be one of: ${ANDROID_SCROLL_DIRECTIONS.join(', ')}`);
    }
    const maxSteps = rawArgs.maxSteps === undefined || rawArgs.maxSteps === null ? 1 : Number(rawArgs.maxSteps);
    if (!Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > 5) {
      errors.push('ui_scroll args.maxSteps must be an integer between 1 and 5');
    }
    Object.assign(normalizedArgs, normalizeUiSelector(rawArgs, errors, false));
    normalizedArgs.direction = direction;
    normalizedArgs.maxSteps = maxSteps;
  } else if (action === 'ui_swipe') {
    const direction = rawArgs.direction ? String(rawArgs.direction).trim().toLowerCase() : null;
    const durationMs = rawArgs.durationMs === undefined || rawArgs.durationMs === null ? 300 : Number(rawArgs.durationMs);
    if (!Number.isInteger(durationMs) || durationMs < 100 || durationMs > 1500) {
      errors.push('ui_swipe args.durationMs must be an integer between 100 and 1500');
    }
    if (direction) {
      if (!['up', 'down', 'left', 'right'].includes(direction)) {
        errors.push('ui_swipe args.direction must be up, down, left, or right');
      }
      normalizedArgs.direction = direction;
    } else {
      const coords = ['startX', 'startY', 'endX', 'endY'].map((k) => Number(rawArgs[k]));
      if (coords.some((n) => !Number.isFinite(n) || n < 0.05 || n > 0.95)) {
        errors.push('ui_swipe requires direction (up/down/left/right) or normalized startX/startY/endX/endY in [0.05, 0.95]');
      } else {
        normalizedArgs.startX = coords[0];
        normalizedArgs.startY = coords[1];
        normalizedArgs.endX = coords[2];
        normalizedArgs.endY = coords[3];
      }
    }
    normalizedArgs.durationMs = durationMs;
  } else if (action === 'ui_input_text') {
    Object.assign(normalizedArgs, normalizeUiSelector(rawArgs, errors, true));
    if (typeof rawArgs.inputText !== 'string') {
      errors.push('ui_input_text requires args.inputText string');
    } else if (rawArgs.inputText.length > 1000) {
      errors.push('ui_input_text args.inputText cannot exceed 1000 characters');
    } else {
      normalizedArgs.inputText = rawArgs.inputText;
    }
    normalizedArgs.clearExisting = Boolean(rawArgs.clearExisting);
    normalizedArgs.submit = Boolean(rawArgs.submit);
  } else if (action === 'ui_navigate') {
    const navigationAction = String(rawArgs.navigationAction || '').trim().toLowerCase();
    if (!ANDROID_NAVIGATION_ACTION_SET.has(navigationAction)) {
      errors.push(`ui_navigate args.navigationAction must be one of: ${ANDROID_NAVIGATION_ACTIONS.join(', ')}`);
    } else {
      normalizedArgs.navigationAction = navigationAction;
    }
  } else if (action === 'ui_wait_for') {
    const packageName = rawArgs.packageName ? String(rawArgs.packageName).trim() : '';
    if (packageName && !isValidAndroidPackageName(packageName)) {
      errors.push('ui_wait_for args.packageName must be a valid Android package name');
    }
    const sel = normalizeUiSelector(rawArgs, errors, false);
    if (!packageName && Object.keys(sel).length === 0) {
      errors.push('ui_wait_for requires at least one condition (packageName, nodeId, viewId, text, or contentDescription)');
    }
    const pollIntervalMs = rawArgs.pollIntervalMs === undefined || rawArgs.pollIntervalMs === null ? 400 : Number(rawArgs.pollIntervalMs);
    const waitTimeoutMs = rawArgs.waitTimeoutMs === undefined || rawArgs.waitTimeoutMs === null ? 5000 : Number(rawArgs.waitTimeoutMs);
    if (!Number.isInteger(pollIntervalMs) || pollIntervalMs < 200 || pollIntervalMs > 2000) {
      errors.push('ui_wait_for args.pollIntervalMs must be an integer between 200 and 2000');
    }
    if (!Number.isInteger(waitTimeoutMs) || waitTimeoutMs < 500 || waitTimeoutMs > 15000) {
      errors.push('ui_wait_for args.waitTimeoutMs must be an integer between 500 and 15000');
    }
    if (packageName) normalizedArgs.packageName = packageName;
    Object.assign(normalizedArgs, sel);
    normalizedArgs.pollIntervalMs = pollIntervalMs;
    normalizedArgs.waitTimeoutMs = waitTimeoutMs;
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    command: {
      workerId,
      action,
      args: normalizedArgs,
      timeoutMs,
      expiresInMs,
      idempotencyKey,
      requiresConfirmation: Boolean(input.requiresConfirmation),
    },
  };
}
