/**
 * Karma Engine — Canonical Unified Execution Contract (karma.v1)
 *
 * Provider-independent request, receipt, result, log, artifact, and adapter
 * contracts for ATAX workload execution.
 *
 * Architectural boundaries:
 *   - Gravity selects WHERE a workload runs.
 *   - Karma handles HOW workloads are validated, staged, submitted, observed,
 *     cancelled, and collected through capability-qualified provider adapters.
 *   - Karma NEVER maintains a competing provider catalogue, account registry,
 *     quota model, scoring policy, or fallback policy.
 *
 * Pure ES module (zero external npm dependencies; Node 22 + Cloudflare Workers safe).
 */

import {
  GRAVITY_CLOUD_SANDBOX_PROVIDERS,
  GRAVITY_FORBIDDEN_COMPUTE_PROVIDERS,
  GRAVITY_GENERAL_CI_COMPUTE_PROVIDERS,
  GRAVITY_REPO_HOST_CI_PROVIDERS,
  isRepoHostCiProvider,
} from '../gravity-policy.mjs';

export const KARMA_CONTRACT_VERSION = 'karma.v1';

export const KARMA_STATUSES = Object.freeze({
  ACCEPTED: 'accepted',
  QUEUED: 'queued',
  PREPARING: 'preparing',
  RUNNING: 'running',
  SUCCEEDED: 'succeeded',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
  TIMED_OUT: 'timed_out',
  UNAVAILABLE: 'unavailable',
});

export const KARMA_STATUS_LIST = Object.freeze(Object.values(KARMA_STATUSES));

export const TERMINAL_KARMA_STATUSES = Object.freeze([
  KARMA_STATUSES.SUCCEEDED,
  KARMA_STATUSES.FAILED,
  KARMA_STATUSES.CANCELLED,
  KARMA_STATUSES.TIMED_OUT,
  KARMA_STATUSES.UNAVAILABLE,
]);

const TERMINAL_STATUS_SET = new Set(TERMINAL_KARMA_STATUSES);

export function isTerminalKarmaStatus(status) {
  return TERMINAL_STATUS_SET.has(String(status || '').trim().toLowerCase());
}

export const KARMA_WORKLOAD_KINDS = Object.freeze({
  CODE: 'code',
  SCRIPT: 'script',
  COMMAND: 'command',
  BUILD_TEST: 'build_test',
  ARTIFACT: 'artifact',
  DEPLOYMENT: 'deployment',
});

export const KARMA_WORKLOAD_KIND_LIST = Object.freeze(Object.values(KARMA_WORKLOAD_KINDS));
const WORKLOAD_KIND_SET = new Set(KARMA_WORKLOAD_KIND_LIST);

export const KARMA_ADAPTER_FAMILIES = Object.freeze({
  ATAX_REMOTE: 'atax_remote',
  CLOUD_SANDBOX: 'cloud_sandbox',
  NON_REPO_CI: 'non_repo_ci',
  REPO_CI: 'repo_ci',
  EDGE_SERVERLESS: 'edge_serverless',
  PERSISTENT_HOSTING: 'persistent_hosting',
});

export const KARMA_ADAPTER_FAMILY_LIST = Object.freeze(Object.values(KARMA_ADAPTER_FAMILIES));
const ADAPTER_FAMILY_SET = new Set(KARMA_ADAPTER_FAMILY_LIST);

export const KARMA_ADAPTER_OPERATIONS = Object.freeze([
  'prepare',
  'submit',
  'get',
  'logs',
  'collect',
  'cancel',
  'release',
]);

export const KARMA_EXCLUDED_PROVIDERS = Object.freeze([
  ...new Set([
    ...GRAVITY_FORBIDDEN_COMPUTE_PROVIDERS,
    'codespaces',
    'github_codespaces',
    'github-codespaces',
  ]),
]);

export const KARMA_FMRL_PROVIDERS = Object.freeze([
  'fmrl',
  'github_fmrl',
  'github-fmrl',
  'fmrl_bridge',
]);

export const KARMA_SUPABASE_PROVIDERS = Object.freeze([
  'supabase',
  'supabase_edge',
  'supabase_edge_functions',
  'supabase_functions',
]);

export const KARMA_LIMITS = Object.freeze({
  maxInlineSourceBytes: 256 * 1024,
  maxArgsCount: 128,
  maxEnvVars: 100,
  maxSecretRefs: 50,
  maxLogChunkChars: 32_768,
  maxLogPageLimit: 200,
  maxArtifactBytes: 50 * 1024 * 1024,
  defaultTimeoutSeconds: 300,
  maxTimeoutSeconds: 14_400,
  defaultMaxRetries: 2,
  maxRetriesCap: 5,
});

const SECRET_KEY_RE =
  /(?:token|secret|password|passwd|api[_-]?key|access[_-]?key|private[_-]?key|auth(?:orization)?|cookie|session[_-]?key|credential|bearer|pat|jwt|service[_-]?role)/i;

const SECRET_VALUE_PATTERNS = [
  /gh[pousr]_[A-Za-z0-9_]{16,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /glpat-[A-Za-z0-9_-]{16,}/g,
  /sk-[A-Za-z0-9_-]{16,}/g,
  /Bearer\s+[A-Za-z0-9._~+/=-]{12,}/gi,
  /FlyV1\s+[A-Za-z0-9._~+/=-]{12,}/gi,
  /rnd_[A-Za-z0-9_-]{16,}/g,
  /eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}/g,
];

function isPlainObject(v) {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

export function normalizeProviderName(provider) {
  return String(provider || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

export function isExcludedKarmaProvider(provider) {
  const norm = normalizeProviderName(provider);
  if (!norm) return false;
  return (
    KARMA_EXCLUDED_PROVIDERS.includes(norm) ||
    norm.includes('codespace')
  );
}

export function isFmrlProvider(provider) {
  const norm = normalizeProviderName(provider);
  return Boolean(norm && (KARMA_FMRL_PROVIDERS.includes(norm) || norm.includes('fmrl')));
}

export function isSupabaseProvider(provider) {
  const norm = normalizeProviderName(provider);
  return Boolean(norm && (KARMA_SUPABASE_PROVIDERS.includes(norm) || norm.startsWith('supabase')));
}

export function classifyProviderFamily(provider) {
  const norm = normalizeProviderName(provider);
  if (!norm) return null;
  if (norm === 'atax_remote' || norm === 'atax_remote_worker' || norm === 'local_worker') {
    return KARMA_ADAPTER_FAMILIES.ATAX_REMOTE;
  }
  if (GRAVITY_CLOUD_SANDBOX_PROVIDERS.includes(norm) || ['daytona', 'e2b', 'modal', 'blaxel'].includes(norm)) {
    return KARMA_ADAPTER_FAMILIES.CLOUD_SANDBOX;
  }
  if (GRAVITY_GENERAL_CI_COMPUTE_PROVIDERS.includes(norm) || ['circleci', 'semaphore', 'buildkite', 'buildkite_cloud', 'appveyor'].includes(norm)) {
    return KARMA_ADAPTER_FAMILIES.NON_REPO_CI;
  }
  if (isRepoHostCiProvider(norm) || GRAVITY_REPO_HOST_CI_PROVIDERS.includes(norm) || norm === 'github') {
    return KARMA_ADAPTER_FAMILIES.REPO_CI;
  }
  if (['cloudflare', 'cloudflare_workers', 'cloudflare_pages'].includes(norm)) {
    return KARMA_ADAPTER_FAMILIES.EDGE_SERVERLESS;
  }
  if (['render', 'fly', 'fly_io', 'vercel', 'railway'].includes(norm)) {
    return KARMA_ADAPTER_FAMILIES.PERSISTENT_HOSTING;
  }
  return null;
}

/**
 * Redact potential secrets from strings, objects, arrays, and errors so raw
 * credentials never appear in persisted requests, logs, receipts, or results.
 */
export function redactKarmaSecrets(value, depth = 0) {
  if (depth > 10 || value === null || value === undefined) return value;
  if (typeof value === 'string') {
    let out = value;
    for (const pattern of SECRET_VALUE_PATTERNS) {
      out = out.replace(pattern, '[REDACTED]');
    }
    return out;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactKarmaSecrets(item, depth + 1));
  }
  if (value instanceof Error) {
    return {
      name: value.name || 'Error',
      code: value.code || 'KARMA_ERROR',
      message: redactKarmaSecrets(String(value.message || 'Execution error'), depth + 1),
    };
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_KEY_RE.test(k)) {
        out[k] = v === null || v === undefined || v === '' ? null : '[REDACTED]';
      } else {
        out[k] = redactKarmaSecrets(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

function byteLengthUtf8(str) {
  return new TextEncoder().encode(String(str || '')).byteLength;
}

export async function computeSha256Hex(input) {
  const bytes = input instanceof Uint8Array
    ? input
    : new TextEncoder().encode(typeof input === 'string' ? input : JSON.stringify(input ?? ''));
  if (globalThis.crypto && globalThis.crypto.subtle) {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  throw new Error('Web Crypto subtle.digest(SHA-256) is required for Karma checksum verification.');
}

export function generateKarmaId(prefix = 'krm') {
  const bytes = new Uint8Array(10);
  if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `${prefix}_${hex}`;
}

/**
 * Evaluate hard Karma architectural policy boundaries against a request and/or
 * candidate provider.
 */
export function evaluateKarmaPolicyBoundaries({ provider = null, request = null } = {}) {
  const normProvider = normalizeProviderName(provider);
  const req = isPlainObject(request) ? request : {};
  const workload = isPlainObject(req.workload) ? req.workload : {};
  const policy = isPlainObject(req.policy) ? req.policy : {};
  const requirements = isPlainObject(req.requirements) ? req.requirements : {};
  const explicitTarget = isPlainObject(requirements.target) ? requirements.target : {};

  // 1. Codespaces is categorically excluded everywhere.
  const targetProvider = normalizeProviderName(explicitTarget.provider);
  if (isExcludedKarmaProvider(normProvider) || isExcludedKarmaProvider(targetProvider)) {
    return {
      allowed: false,
      code: 'KARMA_POLICY_CODESPACES_EXCLUDED',
      reason: 'GitHub Codespaces is categorically excluded from Karma and Gravity.',
    };
  }

  // 2. FMRL is never a default Karma adapter or automatic fallback.
  if (isFmrlProvider(normProvider) || isFmrlProvider(targetProvider)) {
    return {
      allowed: false,
      code: 'KARMA_POLICY_FMRL_EXPLICIT_LAST_RESORT_ONLY',
      reason: 'FMRL is a separately governed last-resort path and is never a default Karma adapter or automatic fallback.',
    };
  }

  // 3. Supabase is durable state/event substrate, not general heavy compute.
  if (isSupabaseProvider(normProvider) || isSupabaseProvider(targetProvider)) {
    const timeoutSec = Number(policy.timeoutSeconds || requirements.timeoutSeconds || 0);
    const lightweight = Boolean(policy.supabaseLightweightApproved);
    if (!lightweight || timeoutSec > 30 || workload.kind === KARMA_WORKLOAD_KINDS.BUILD_TEST || workload.kind === KARMA_WORKLOAD_KINDS.DEPLOYMENT) {
      return {
        allowed: false,
        code: 'KARMA_POLICY_SUPABASE_NOT_GENERAL_COMPUTE',
        reason: 'Supabase is the durable state/event substrate and is restricted to exceptional lightweight operations.',
      };
    }
  }

  // 4. Repository-hosted CI is eligible ONLY for jobs scoped to the owning repository's lifecycle.
  if (normProvider && isRepoHostCiProvider(normProvider)) {
    const sourceRepo = String(workload?.source?.repository || '').trim();
    const repoScoped = Boolean(
      sourceRepo &&
      (workload.kind === KARMA_WORKLOAD_KINDS.BUILD_TEST || workload.kind === KARMA_WORKLOAD_KINDS.DEPLOYMENT) &&
      policy.repositoryLifecycleScoped === true
    );
    if (!repoScoped) {
      return {
        allowed: false,
        code: 'KARMA_POLICY_REPO_CI_SCOPE_VIOLATION',
        reason: `Repository-hosted CI provider "${normProvider}" is restricted to its own repository build/test/release lifecycle and cannot run general compute workloads.`,
      };
    }
  }

  return { allowed: true, code: null, reason: null };
}

/**
 * Validate and normalize a KarmaExecutionRequest.
 * Rejects embedded plaintext secrets, invalid workload kinds, oversized inline
 * payloads, and hard policy violations.
 */
export function validateKarmaExecutionRequest(rawRequest) {
  const errors = [];
  if (!isPlainObject(rawRequest)) {
    return { valid: false, errors: ['Karma execution request must be a plain object.'], normalized: null };
  }

  const workload = rawRequest.workload;
  if (!isPlainObject(workload)) {
    errors.push('request.workload is required and must be an object.');
  }

  const kind = String(workload?.kind || '').trim().toLowerCase();
  if (!WORKLOAD_KIND_SET.has(kind)) {
    errors.push(`request.workload.kind must be one of: ${KARMA_WORKLOAD_KIND_LIST.join(', ')}.`);
  }

  const source = isPlainObject(workload?.source) ? workload.source : {};
  const hasInline = typeof source.inline === 'string' && source.inline.length > 0;
  const hasRepo = typeof source.repository === 'string' && source.repository.trim().length > 0;
  const hasArtifact = typeof source.artifactRef === 'string' && source.artifactRef.trim().length > 0;
  const hasImage = typeof source.image === 'string' && source.image.trim().length > 0;
  const hasCommand = typeof workload?.command === 'string' && workload.command.trim().length > 0;

  if (kind === KARMA_WORKLOAD_KINDS.CODE || kind === KARMA_WORKLOAD_KINDS.SCRIPT) {
    if (!hasInline && !hasRepo && !hasArtifact) {
      errors.push(`workload.source (inline, repository, or artifactRef) is required for kind "${kind}".`);
    }
  } else if (kind === KARMA_WORKLOAD_KINDS.COMMAND) {
    if (!hasCommand && !hasInline) {
      errors.push('workload.command (or source.inline) is required for kind "command".');
    }
  } else if (kind === KARMA_WORKLOAD_KINDS.ARTIFACT) {
    if (!hasArtifact && !hasImage) {
      errors.push('workload.source.artifactRef or workload.source.image is required for kind "artifact".');
    }
  } else if (kind === KARMA_WORKLOAD_KINDS.DEPLOYMENT) {
    if (!hasRepo && !hasImage && !hasArtifact && !hasInline) {
      errors.push('Deployment workload requires source.repository, source.image, source.artifactRef, or source.inline.');
    }
  }

  if (hasInline) {
    const inlineBytes = byteLengthUtf8(source.inline);
    if (inlineBytes > KARMA_LIMITS.maxInlineSourceBytes) {
      errors.push(`workload.source.inline exceeds maxInlineSourceBytes (${KARMA_LIMITS.maxInlineSourceBytes}).`);
    }
  }

  const args = Array.isArray(workload?.args) ? workload.args.map(String) : [];
  if (args.length > KARMA_LIMITS.maxArgsCount) {
    errors.push(`workload.args exceeds max count (${KARMA_LIMITS.maxArgsCount}).`);
  }

  // Validate environment variables — reject raw secret values in env!
  const env = isPlainObject(rawRequest.env) ? rawRequest.env : {};
  const envEntries = Object.entries(env);
  if (envEntries.length > KARMA_LIMITS.maxEnvVars) {
    errors.push(`request.env exceeds max entries (${KARMA_LIMITS.maxEnvVars}).`);
  }
  const normalizedEnv = {};
  for (const [k, v] of envEntries) {
    const key = String(k || '').trim();
    if (!key) continue;
    if (SECRET_KEY_RE.test(key)) {
      errors.push(`request.env["${key}"] looks like a secret; pass credentials via request.secretRefs (ATAX Vault references) instead of plaintext env.`);
      continue;
    }
    const strVal = String(v ?? '');
    if (SECRET_VALUE_PATTERNS.some((re) => { re.lastIndex = 0; return re.test(strVal); })) {
      errors.push(`request.env["${key}"] appears to contain a raw credential; use request.secretRefs instead.`);
      continue;
    }
    normalizedEnv[key] = strVal;
  }

  // Validate secretRefs (Vault grant references only; never raw values)
  const rawSecretRefs = Array.isArray(rawRequest.secretRefs) ? rawRequest.secretRefs : [];
  if (rawSecretRefs.length > KARMA_LIMITS.maxSecretRefs) {
    errors.push(`request.secretRefs exceeds max count (${KARMA_LIMITS.maxSecretRefs}).`);
  }
  const normalizedSecretRefs = [];
  for (const ref of rawSecretRefs) {
    if (!isPlainObject(ref)) {
      errors.push('Each entry in request.secretRefs must be an object { envVar, provider, alias, field? }.');
      continue;
    }
    if ('value' in ref || 'token' in ref || 'secret' in ref) {
      errors.push('request.secretRefs must reference Vault entries only and must never embed raw value/token/secret fields.');
      continue;
    }
    const envVar = String(ref.envVar || '').trim();
    const provider = normalizeProviderName(ref.provider);
    const alias = String(ref.alias || '').trim().toUpperCase();
    const field = String(ref.field || 'token').trim();
    if (!envVar || !provider || !alias) {
      errors.push('Each secretRef requires non-empty envVar, provider, and alias.');
      continue;
    }
    normalizedSecretRefs.push({ envVar, provider, alias, field });
  }

  const requirements = isPlainObject(rawRequest.requirements) ? rawRequest.requirements : {};
  const policy = isPlainObject(rawRequest.policy) ? rawRequest.policy : {};
  const correlation = isPlainObject(rawRequest.correlation) ? rawRequest.correlation : {};

  const timeoutSeconds = Math.min(
    KARMA_LIMITS.maxTimeoutSeconds,
    Math.max(
      1,
      Number(policy.timeoutSeconds ?? requirements.timeoutSeconds ?? KARMA_LIMITS.defaultTimeoutSeconds) ||
        KARMA_LIMITS.defaultTimeoutSeconds
    )
  );

  const maxRetries = Math.min(
    KARMA_LIMITS.maxRetriesCap,
    Math.max(0, Number(policy.maxRetries ?? KARMA_LIMITS.defaultMaxRetries) || 0)
  );

  const target = isPlainObject(requirements.target) ? requirements.target : null;
  const normalizedTarget = target
    ? {
        provider: target.provider ? normalizeProviderName(target.provider) : null,
        account: target.account ? String(target.account).trim() : null,
        workerId: target.workerId ? String(target.workerId).trim() : null,
        resourceId: target.resourceId ? String(target.resourceId).trim() : null,
        region: target.region ? String(target.region).trim() : null,
      }
    : null;

  const normalized = {
    contractVersion: KARMA_CONTRACT_VERSION,
    workload: {
      kind,
      source: {
        ...(hasInline ? { inline: source.inline } : {}),
        ...(hasRepo ? { repository: String(source.repository).trim() } : {}),
        ...(source.ref ? { ref: String(source.ref).trim() } : {}),
        ...(hasArtifact ? { artifactRef: String(source.artifactRef).trim() } : {}),
        ...(source.artifactSha256 ? { artifactSha256: String(source.artifactSha256).trim().toLowerCase() } : {}),
        ...(hasImage ? { image: String(source.image).trim() } : {}),
      },
      runtime: workload?.runtime ? String(workload.runtime).trim().toLowerCase() : null,
      entrypoint: workload?.entrypoint ? String(workload.entrypoint).trim() : null,
      command: hasCommand ? String(workload.command).trim() : null,
      args,
      cwd: workload?.cwd ? String(workload.cwd).trim() : null,
      deployment: kind === KARMA_WORKLOAD_KINDS.DEPLOYMENT && isPlainObject(workload?.deployment)
        ? {
            action: String(workload.deployment.action || 'deploy').trim().toLowerCase(),
            name: workload.deployment.name ? String(workload.deployment.name).trim() : null,
            serviceId: workload.deployment.serviceId ? String(workload.deployment.serviceId).trim() : null,
            appName: workload.deployment.appName ? String(workload.deployment.appName).trim() : null,
            machineId: workload.deployment.machineId ? String(workload.deployment.machineId).trim() : null,
            serviceType: workload.deployment.serviceType ? String(workload.deployment.serviceType).trim() : null,
            buildCommand: workload.deployment.buildCommand ? String(workload.deployment.buildCommand).trim() : null,
            startCommand: workload.deployment.startCommand ? String(workload.deployment.startCommand).trim() : null,
            healthCheckPath: workload.deployment.healthCheckPath ? String(workload.deployment.healthCheckPath).trim() : null,
            internalPort: workload.deployment.internalPort ? Number(workload.deployment.internalPort) : null,
            plan: workload.deployment.plan ? String(workload.deployment.plan).trim() : null,
            region: workload.deployment.region ? String(workload.deployment.region).trim() : null,
            autoDeploy: workload.deployment.autoDeploy,
            autoDestroy: Boolean(workload.deployment.autoDestroy),
            autoStop: workload.deployment.autoStop,
          }
        : null,
    },
    requirements: {
      architecture: Array.isArray(requirements.architecture)
        ? requirements.architecture.map((a) => String(a).trim().toLowerCase()).filter(Boolean)
        : requirements.architecture
          ? [String(requirements.architecture).trim().toLowerCase()]
          : [],
      os: requirements.os ? String(requirements.os).trim().toLowerCase() : null,
      cpu: typeof requirements.cpu === 'number' && Number.isFinite(requirements.cpu) ? requirements.cpu : null,
      memoryMb: typeof requirements.memoryMb === 'number' && Number.isFinite(requirements.memoryMb) ? requirements.memoryMb : null,
      diskMb: typeof requirements.diskMb === 'number' && Number.isFinite(requirements.diskMb) ? requirements.diskMb : null,
      network: requirements.network ? String(requirements.network).trim().toLowerCase() : 'outbound',
      persistence: requirements.persistence
        ? String(requirements.persistence).trim().toLowerCase()
        : kind === KARMA_WORKLOAD_KINDS.DEPLOYMENT
          ? 'persistent'
          : 'ephemeral',
      capabilities: Array.isArray(requirements.capabilities)
        ? requirements.capabilities.map((c) => String(c).trim().toLowerCase()).filter(Boolean)
        : [],
      target: normalizedTarget,
    },
    env: normalizedEnv,
    secretRefs: normalizedSecretRefs,
    policy: {
      profile: String(policy.profile || (kind === KARMA_WORKLOAD_KINDS.DEPLOYMENT ? 'terra.burrow.v1' : 'techne.workflow.v1')).trim(),
      domain: policy.domain ? String(policy.domain).trim().toLowerCase() : null,
      timeoutSeconds,
      maxRetries,
      idempotencyKey: policy.idempotencyKey ? String(policy.idempotencyKey).trim() : null,
      allowFallback: policy.allowFallback !== false,
      repositoryLifecycleScoped: Boolean(policy.repositoryLifecycleScoped),
      supabaseLightweightApproved: Boolean(policy.supabaseLightweightApproved),
      preferredProviders: Array.isArray(policy.preferredProviders)
        ? policy.preferredProviders.map(normalizeProviderName).filter(Boolean)
        : [],
    },
    correlation: {
      workflowId: correlation.workflowId ? String(correlation.workflowId).trim() : null,
      runId: correlation.runId ? String(correlation.runId).trim() : null,
      nodeId: correlation.nodeId ? String(correlation.nodeId).trim() : null,
      ownerId: correlation.ownerId ? String(correlation.ownerId).trim() : null,
      tenantId: correlation.tenantId ? String(correlation.tenantId).trim() : null,
      module: correlation.module ? String(correlation.module).trim().toLowerCase() : null,
    },
  };

  // Enforce hard policy boundaries upfront when an explicit target is specified
  const boundaryCheck = evaluateKarmaPolicyBoundaries({
    provider: normalizedTarget?.provider || null,
    request: normalized,
  });
  if (!boundaryCheck.allowed) {
    errors.push(`${boundaryCheck.code}: ${boundaryCheck.reason}`);
  }

  return {
    valid: errors.length === 0,
    errors,
    normalized: errors.length === 0 ? normalized : null,
  };
}

/**
 * Validate a Karma provider adapter registration.
 * Every adapter must declare its exact capabilities and supported operations;
 * adapters must never fabricate parity for operations they cannot perform.
 */
export function validateKarmaAdapter(adapter) {
  const errors = [];
  if (!isPlainObject(adapter)) {
    return { valid: false, errors: ['Adapter must be an object.'] };
  }
  if (!adapter.id || typeof adapter.id !== 'string') {
    errors.push('Adapter requires string id.');
  }
  if (!ADAPTER_FAMILY_SET.has(adapter.family)) {
    errors.push(`Adapter.family must be one of: ${KARMA_ADAPTER_FAMILY_LIST.join(', ')}.`);
  }
  if (!Array.isArray(adapter.providers) || adapter.providers.length === 0) {
    errors.push('Adapter.providers must be a non-empty array of provider identifiers.');
  } else {
    for (const p of adapter.providers) {
      if (isExcludedKarmaProvider(p)) {
        errors.push(`Adapter "${adapter.id}" cannot register excluded provider "${p}".`);
      }
      if (isFmrlProvider(p)) {
        errors.push(`Adapter "${adapter.id}" cannot register FMRL provider "${p}" as a default Karma adapter.`);
      }
    }
  }
  if (!isPlainObject(adapter.capabilities)) {
    errors.push('Adapter.capabilities descriptor is required.');
  } else {
    if (!Array.isArray(adapter.capabilities.workloadKinds) || adapter.capabilities.workloadKinds.length === 0) {
      errors.push('Adapter.capabilities.workloadKinds must be a non-empty array.');
    }
    if (!Array.isArray(adapter.capabilities.operations) || adapter.capabilities.operations.length === 0) {
      errors.push('Adapter.capabilities.operations must list advertised operations.');
    }
  }
  if (typeof adapter.submit !== 'function') {
    errors.push('Adapter must implement submit(context).');
  }
  if (typeof adapter.get !== 'function') {
    errors.push('Adapter must implement get(execution, context).');
  }
  const advertisedOps = Array.isArray(adapter.capabilities?.operations) ? adapter.capabilities.operations : [];
  for (const op of advertisedOps) {
    if (!KARMA_ADAPTER_OPERATIONS.includes(op)) {
      errors.push(`Adapter advertises unknown operation "${op}".`);
    } else if (typeof adapter[op] !== 'function') {
      errors.push(`Adapter advertises operation "${op}" in capabilities.operations but does not implement adapter.${op}().`);
    }
  }
  return { valid: errors.length === 0, errors };
}

/**
 * Verify an output artifact's ownership, size bounds, and SHA-256 checksum.
 */
export async function verifyKarmaArtifact(artifact, { expectedOwnerId = null, maxBytes = KARMA_LIMITS.maxArtifactBytes } = {}) {
  const issues = [];
  if (!isPlainObject(artifact)) {
    return { valid: false, issues: ['Artifact must be an object.'], verifiedSha256: null };
  }
  if (!artifact.id && !artifact.name && !artifact.uri) {
    issues.push('Artifact must include id, name, or uri.');
  }
  if (expectedOwnerId && artifact.ownerId && String(artifact.ownerId) !== String(expectedOwnerId)) {
    issues.push('Artifact ownership mismatch.');
  }
  const sizeBytes = typeof artifact.sizeBytes === 'number'
    ? artifact.sizeBytes
    : artifact.content !== undefined
      ? (artifact.content instanceof Uint8Array ? artifact.content.byteLength : byteLengthUtf8(String(artifact.content)))
      : null;
  if (sizeBytes !== null && sizeBytes > maxBytes) {
    issues.push(`Artifact size (${sizeBytes} bytes) exceeds limit (${maxBytes} bytes).`);
  }
  let verifiedSha256 = artifact.sha256 ? String(artifact.sha256).trim().toLowerCase() : null;
  if (artifact.content !== undefined) {
    const computed = await computeSha256Hex(artifact.content);
    if (verifiedSha256 && verifiedSha256 !== computed) {
      issues.push(`Artifact checksum mismatch: expected ${verifiedSha256}, got ${computed}.`);
    }
    verifiedSha256 = computed;
  }
  return {
    valid: issues.length === 0,
    issues,
    sizeBytes,
    verifiedSha256,
  };
}

/**
 * Build a canonical, secret-redacted KarmaExecutionReceipt.
 */
export function buildKarmaExecutionReceipt(record) {
  return redactKarmaSecrets({
    contractVersion: KARMA_CONTRACT_VERSION,
    executionId: record.executionId,
    status: record.status,
    workloadKind: record.request?.workload?.kind || record.workloadKind || null,
    idempotencyKey: record.idempotencyKey || null,
    correlation: record.correlation || {},
    placement: {
      provider: record.selectedProvider || null,
      adapterFamily: record.adapterFamily || null,
      adapterId: record.adapterId || null,
      adapterVersion: record.adapterVersion || '1.0.0',
      opaqueAccountRef: record.opaqueAccountRef || null,
      opaqueResourceId: record.opaqueResourceId || null,
      gravity: record.gravityProvenance || null,
    },
    providerExecutionId: record.providerExecutionId || null,
    persistentResource: record.persistentResource || null,
    attemptCount: Number(record.attemptCount || 1),
    fencingToken: Number(record.fencingToken || 1),
    exitCode: typeof record.exitCode === 'number' ? record.exitCode : null,
    stdoutPreview: typeof record.stdoutPreview === 'string' ? record.stdoutPreview.slice(0, KARMA_LIMITS.maxLogChunkChars) : null,
    stderrPreview: typeof record.stderrPreview === 'string' ? record.stderrPreview.slice(0, KARMA_LIMITS.maxLogChunkChars) : null,
    structuredOutput: record.structuredOutput ?? null,
    artifacts: Array.isArray(record.artifacts) ? record.artifacts : [],
    usage: record.usage || null,
    verification: record.verification || null,
    error: record.error || null,
    providerDiagnostics: record.providerDiagnostics || null,
    timestamps: {
      createdAt: record.createdAt || null,
      updatedAt: record.updatedAt || null,
      startedAt: record.startedAt || null,
      completedAt: record.completedAt || null,
    },
  });
}
