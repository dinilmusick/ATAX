/**
 * Canonical Code Execution Router:
 *   Capability -> Code (Script | Repository) -> Target Environment -> Service -> Account -> gravity -> execution
 *
 * Enforces:
 * - Target-environment compatibility BEFORE Account gravity.
 * - Ordered fallback through declared target environments.
 * - Account eligibility BEFORE weight; incompatible environments/services yield weight = 0.
 * - Native quota units and freshness-aware gravity weighting.
 *
 * Pure ES module (zero external npm dependencies).
 */
import { computeCapabilityWeight, evaluateCapabilityEligibility } from './gravity-router.mjs';
import { getProviderManifest } from './provider-manifests.mjs';
import { buildCanonicalEnvironmentCatalog } from './service-environment-adapter.mjs';

function parseSemverTuple(raw) {
  const match = String(raw || '').match(/(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!match) return null;
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
}

function compareSemver(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

export function satisfiesVersionConstraint(actualVersion, constraint) {
  if (!constraint) return true;
  if (!actualVersion) return false;
  const trimmed = String(constraint).trim();
  const opMatch = trimmed.match(/^(>=|<=|>|<|=|==)?\s*(.+)$/);
  const op = opMatch?.[1] || '>=';
  const target = parseSemverTuple(opMatch?.[2] || trimmed);
  const actual = parseSemverTuple(actualVersion);
  if (!target || !actual) {
    return String(actualVersion).toLowerCase().includes(trimmed.toLowerCase());
  }
  const cmp = compareSemver(actual, target);
  if (op === '>=' || op === '') return cmp >= 0;
  if (op === '>') return cmp > 0;
  if (op === '<=') return cmp <= 0;
  if (op === '<') return cmp < 0;
  return cmp === 0;
}

/**
 * Step 3: Evaluate whether a TargetEnvironment satisfies a Code/Script/Repository's
 * runtime, OS, architecture, resource, persistence, timeout, and requirement constraints.
 * MUST be evaluated before Account gravity.
 */
export function evaluateCodeEnvironmentCompatibility(codeOrRequest = {}, environment = {}) {
  const reasons = [];
  if (!environment || !environment.id) {
    return { environmentId: 'unknown', eligible: false, reasons: ['invalid_target_environment'], serviceIds: [] };
  }

  const reqLang = codeOrRequest.language ? String(codeOrRequest.language).toLowerCase() : null;
  const reqRuntime = codeOrRequest.runtime ? String(codeOrRequest.runtime).toLowerCase() : null;
  const reqRuntimeVer = codeOrRequest.runtimeVersion || null;
  const envSupportedRuntimes = Array.isArray(environment.supportedRuntimes)
    ? environment.supportedRuntimes.map((r) => String(r).toLowerCase())
    : environment.runtime
      ? [String(environment.runtime).toLowerCase()]
      : [];

  if (reqLang && envSupportedRuntimes.length > 0) {
    const langMatch = envSupportedRuntimes.some(
      (r) => r === reqLang || r.includes(reqLang) || reqLang.includes(r) || r === 'docker'
    );
    if (!langMatch) {
      reasons.push(`language_incompatible:${reqLang}`);
    }
  }

  if (reqRuntime && envSupportedRuntimes.length > 0) {
    const rtMatch = envSupportedRuntimes.some(
      (r) => r === reqRuntime || r.includes(reqRuntime) || reqRuntime.includes(r) || r === 'docker'
    );
    if (!rtMatch) {
      reasons.push(`runtime_incompatible:${reqRuntime}`);
    }
  }

  if (reqRuntimeVer) {
    const envVer = environment.runtimeVersion || environment.runtime_version || null;
    if (!satisfiesVersionConstraint(envVer, reqRuntimeVer)) {
      reasons.push(`runtime_version_incompatible:${envVer || 'unspecified'}!=${reqRuntimeVer}`);
    }
  }

  const reqs = codeOrRequest.environmentRequirements || codeOrRequest.constraints || {};
  if (reqs.operatingSystem && reqs.operatingSystem !== 'any' && environment.operatingSystem) {
    if (String(reqs.operatingSystem).toLowerCase() !== String(environment.operatingSystem).toLowerCase()) {
      reasons.push(`os_incompatible:${environment.operatingSystem}!=${reqs.operatingSystem}`);
    }
  }
  if (reqs.architecture && reqs.architecture !== 'any' && environment.architecture) {
    if (String(reqs.architecture).toLowerCase() !== String(environment.architecture).toLowerCase()) {
      reasons.push(`architecture_incompatible:${environment.architecture}!=${reqs.architecture}`);
    }
  }
  if (typeof reqs.memoryMb === 'number' && typeof environment.memoryMb === 'number' && environment.memoryMb < reqs.memoryMb) {
    reasons.push(`memory_insufficient:${environment.memoryMb}<${reqs.memoryMb}`);
  }
  if (typeof reqs.cpu === 'number' && typeof environment.cpu === 'number' && environment.cpu < reqs.cpu) {
    reasons.push(`cpu_insufficient:${environment.cpu}<${reqs.cpu}`);
  }
  if (typeof reqs.diskMb === 'number' && typeof environment.diskMb === 'number' && environment.diskMb < reqs.diskMb) {
    reasons.push(`disk_insufficient:${environment.diskMb}<${reqs.diskMb}`);
  }
  if (reqs.persistenceRequired && environment.persistenceSupported === false) {
    reasons.push('persistence_unsupported');
  }
  if (typeof reqs.timeoutSeconds === 'number' && typeof environment.timeoutSeconds === 'number' && environment.timeoutSeconds < reqs.timeoutSeconds) {
    reasons.push(`timeout_insufficient:${environment.timeoutSeconds}<${reqs.timeoutSeconds}`);
  }

  const requiredCaps = Array.isArray(codeOrRequest.requirements) ? codeOrRequest.requirements : [];
  const envCaps = new Set(Array.isArray(environment.requirements) ? environment.requirements : []);
  for (const req of requiredCaps) {
    if (req && !envCaps.has(req)) {
      reasons.push(`missing_environment_requirement:${req}`);
    }
  }

  return {
    environmentId: environment.id,
    eligible: reasons.length === 0,
    reasons,
    serviceIds: Array.isArray(environment.serviceIds) ? environment.serviceIds : [],
  };
}

function mapEnvironmentKindToFeature(env) {
  const kind = String(env?.environmentKind || '').toLowerCase();
  if (kind === 'cloud_shell') return 'cloud_shell';
  if (kind === 'ci_cd' || kind === 'fmrl') return 'ci_cd';
  if (kind === 'functions') return 'functions';
  if (kind === 'containers') return 'containers';
  if (kind === 'vm') return 'vm';
  if (kind === 'inference') return 'inference';
  return 'compute';
}

/**
 * Full Capability -> Code -> Target Environment -> Service -> Account -> gravity router.
 */
export function routeCodeExecution({
  capability = null,
  code,
  operationSlug = null,
  environments = null,
  services = null,
  accounts = [],
  request = {},
  nowMs = Date.now(),
} = {}) {
  if (!code || !code.id) {
    throw new Error('Code object (Script or Repository) with id is required for routing');
  }

  const catalog = buildCanonicalEnvironmentCatalog();
  const envMap = new Map((environments || catalog.environments).map((e) => [e.id, e]));
  const serviceMap = new Map((services || catalog.services).map((s) => [s.id, s]));

  // Resolve operation-level overrides for Repository operations
  let effectiveCode = code;
  if (operationSlug && Array.isArray(code.operations)) {
    const op = code.operations.find((o) => o.slug === operationSlug || o.id === operationSlug);
    if (!op) {
      throw new Error(`Repository operation not found: ${operationSlug}`);
    }
    effectiveCode = {
      ...code,
      language: op.language || code.language,
      runtime: op.runtime || code.runtime,
      runtimeVersion: op.runtimeVersion || code.runtimeVersion,
      targetEnvironments:
        Array.isArray(op.targetEnvironments) && op.targetEnvironments.length > 0
          ? op.targetEnvironments
          : code.targetEnvironments,
    };
  }

  const declaredEnvs = Array.isArray(effectiveCode.targetEnvironments)
    ? effectiveCode.targetEnvironments
    : [];

  const unavailableIds = new Set(
    Array.isArray(request.unavailableEnvironmentIds) ? request.unavailableEnvironmentIds : []
  );
  const ownerFilter = request.ownerSubject ? String(request.ownerSubject) : null;
  const allCandidates = [];
  const fallbackChain = [];
  let selected = null;
  let selectedIndex = -1;

  for (let idx = 0; idx < declaredEnvs.length; idx++) {
    const rawEnv = declaredEnvs[idx];
    const resolvedEnv = typeof rawEnv === 'string'
      ? envMap.get(rawEnv) || { id: rawEnv, name: rawEnv, serviceIds: [] }
      : { ...(envMap.get(rawEnv.id) || {}), ...rawEnv };

    if (unavailableIds.has(resolvedEnv.id)) {
      fallbackChain.push({
        order: idx + 1,
        environmentId: resolvedEnv.id,
        compatible: false,
        reasons: ['environment_marked_unavailable'],
        selected: null,
      });
      continue;
    }

    // Step 3: Environment compatibility MUST precede Account gravity
    const envCompat = evaluateCodeEnvironmentCompatibility(effectiveCode, resolvedEnv);
    if (!envCompat.eligible) {
      fallbackChain.push({
        order: idx + 1,
        environmentId: resolvedEnv.id,
        compatible: false,
        reasons: envCompat.reasons,
        selected: null,
      });
      continue;
    }

    // Step 4: Resolve compatible Services for this TargetEnvironment
    const candidateServiceIds = new Set(envCompat.serviceIds);
    for (const svc of serviceMap.values()) {
      if (Array.isArray(svc.environmentIds) && svc.environmentIds.includes(resolvedEnv.id)) {
        candidateServiceIds.add(svc.id);
      }
    }

    const envCandidates = [];

    // Handle local_runtime service when authorized
    if (resolvedEnv.environmentKind === 'local' || candidateServiceIds.has('local_runtime:execution')) {
      const localEligible = Boolean(request.localRuntimeAvailable && request.localRuntimeAuthorized);
      const localCand = {
        environmentId: resolvedEnv.id,
        serviceId: 'local_runtime:execution',
        serviceType: 'api',
        account: {
          serviceId: 'local_runtime:execution',
          providerId: 'local_runtime',
          alias: 'LOCAL',
        },
        eligible: localEligible,
        weight: localEligible ? 1000 : 0,
        remainingQuota: null,
        quotaUnit: 'local',
        resetAt: null,
        confidence: localEligible ? 'fresh' : 'unavailable',
        reasons: localEligible ? [] : ['local_runtime_unavailable_or_unauthorized'],
        reason: localEligible
          ? 'Selected authorized local container runtime.'
          : 'Local runtime unavailable or not authorized.',
      };
      envCandidates.push(localCand);
      allCandidates.push(localCand);
    }

    // Step 5-8: Resolve configured Accounts for compatible Services and compute gravity weight
    const featureKey = mapEnvironmentKindToFeature(resolvedEnv);
    for (const svcId of candidateServiceIds) {
      if (svcId === 'local_runtime:execution') continue;
      const svc = serviceMap.get(svcId);
      const providerId = svc?.providerId || resolvedEnv.providerId || svcId.split(':')[0];
      const serviceFeature = svc?.serviceFeature || featureKey;

      for (const account of Array.isArray(accounts) ? accounts : []) {
        if (ownerFilter && account.ownerSubject && account.ownerSubject !== ownerFilter) {
          continue;
        }
        if (account.provider !== providerId) continue;

        const isFmrl = resolvedEnv.environmentKind === 'fmrl' || svcId === 'github:fmrl_bridge';
        const eligRequest = {
          ...request,
          runtime: effectiveCode.runtime || effectiveCode.language,
          os: resolvedEnv.operatingSystem,
          architecture: resolvedEnv.architecture,
          memoryMb: effectiveCode.environmentRequirements?.memoryMb ?? resolvedEnv.memoryMb,
          timeoutSeconds: effectiveCode.environmentRequirements?.timeoutSeconds ?? resolvedEnv.timeoutSeconds,
          persistenceRequired: effectiveCode.environmentRequirements?.persistenceRequired,
          ...(isFmrl ? { allowFmrl: true, mode: 'fmrl' } : {}),
        };

        const elig = evaluateCapabilityEligibility(account, serviceFeature, eligRequest, nowMs);
        // Never allow incompatible service/account to get non-zero weight
        const weight = elig.eligible
          ? computeCapabilityWeight(account, serviceFeature, elig, eligRequest)
          : 0;

        const manifest = getProviderManifest(account.provider);
        const cand = {
          environmentId: resolvedEnv.id,
          serviceId: svcId,
          serviceType: svc?.type || 'api',
          account: {
            serviceId: svcId,
            providerId: account.provider,
            accountId: account.accountId ?? null,
            alias: account.alias,
          },
          eligible: elig.eligible && weight > 0,
          weight,
          remainingQuota: elig.usage?.quota_remaining ?? null,
          quotaTotal: elig.usage?.quota_total ?? null,
          quotaUsed: elig.usage?.quota_used ?? null,
          quotaUnit: elig.usage?.unit ?? manifest?.quota_unit ?? 'units',
          resetAt: elig.usage?.reset_at ?? null,
          confidence: elig.usage?.confidence ?? 'unavailable',
          healthState: elig.usage?.health_state ?? 'healthy',
          reasons: elig.reasons,
          reason: elig.eligible
            ? `Eligible ${svcId} via ${account.provider}:${account.alias} (weight=${weight})`
            : elig.reasons.join('; '),
        };
        envCandidates.push(cand);
        allCandidates.push(cand);
      }
    }

    // Deterministic tie-breaking: weight desc, fresh > estimated > stale > unavailable, provider/alias asc
    const confRank = { fresh: 3, estimated_from_observed: 2, stale: 1, unavailable: 0, error: 0 };
    envCandidates.sort((a, b) => {
      if (b.weight !== a.weight) return b.weight - a.weight;
      const cd = (confRank[b.confidence] || 0) - (confRank[a.confidence] || 0);
      if (cd !== 0) return cd;
      const pd = String(a.account.providerId || '').localeCompare(String(b.account.providerId || ''));
      if (pd !== 0) return pd;
      return String(a.account.alias || '').localeCompare(String(b.account.alias || ''));
    });

    const envBest = envCandidates.find((c) => c.eligible && c.weight > 0) || null;
    fallbackChain.push({
      order: idx + 1,
      environmentId: resolvedEnv.id,
      compatible: true,
      reasons: envBest ? [] : ['no_eligible_service_account_candidate'],
      selected: envBest,
    });

    if (!selected && envBest) {
      selected = envBest;
      selectedIndex = idx;
      break;
    }
  }

  return {
    capabilityId: capability?.id || null,
    codeId: effectiveCode.id,
    kind: effectiveCode.originUrl ? 'repository' : 'script',
    operationSlug,
    candidates: allCandidates,
    selected: selected || undefined,
    fallbackUsed: selectedIndex > 0,
    fallbackChain,
    evaluatedAt: new Date(nowMs).toISOString(),
  };
}
