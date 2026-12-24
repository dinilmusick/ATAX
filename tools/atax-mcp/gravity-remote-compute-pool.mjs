/**
 * Unified Gravity Compute Pool Adapter for ATAX Remote Workers (macOS, Linux, Android, iOS).
 *
 * Exposes connected ATAX Remote devices as first-class `gravity.v1` ResourceDescriptors
 * alongside external CI and cloud compute providers inside ONE canonical
 * `createAtaxGravityRuntime()`, differing only by domain profile:
 *   - Techne workflows  -> `techne_workflow` (`techne.workflow.v1`)
 *   - Ferna Furnaces    -> `ferna_furnace`   (`ferna.furnace.v1`)
 *   - Terra Burrows     -> `terra_burrow`    (`terra.burrow.v1`) / `terra_transient` (`terra.transient.v1`)
 *   - Hydra Hydrive     -> `hydra_sync`      (`hydra.sync.v1`)
 */

import {
  ATAX_GRAVITY_DOMAIN_BINDINGS,
  GRAVITY_CONTRACT_VERSION,
  GRAVITY_DOMAINS,
  createAtaxGravityRuntime,
  getGlobalAtaxGravityRuntime,
} from '../../shared/gravity/atax-runtime.mjs';
import {
  COST_TIERS,
  HEALTH_STATES,
} from '../../shared/gravity/contract.mjs';
import {
  assertNoSecretsInDescriptor,
  createAccountPoolResourceSource,
} from './gravity-resource-sources.mjs';
import {
  applyGravityFailoverState,
  classifyGravityFailure,
  defaultGravityFailoverState,
  recordGravityAccountOutcome,
} from './gravity-router.mjs';

const DEFAULT_REMOTE_HEARTBEAT_TTL_MS = 120_000;

function isPlainObject(v) {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function normalizeStrList(values) {
  if (!Array.isArray(values)) return [];
  const seen = new Set();
  const out = [];
  for (const item of values) {
    if (typeof item !== 'string') continue;
    const norm = item.trim().toLowerCase();
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  }
  return out;
}

/**
 * Determine whether an ATAX Remote worker record is currently online and eligible
 * to accept work in the unified Gravity compute pool.
 */
export function isRemoteWorkerOnline(worker, nowMs = Date.now(), staleAfterMs = DEFAULT_REMOTE_HEARTBEAT_TTL_MS) {
  if (!isPlainObject(worker)) return false;
  if (worker.revoked === true || worker.draining === true || worker.enabled === false) return false;
  if (worker.online === false) return false;

  const connState = String(
    worker.connectionState || worker.connection_state || worker.metadata?.connectionState || ''
  ).trim().toLowerCase();
  if (connState === 'stale' || connState === 'offline' || connState === 'disconnected') return false;

  const execState = String(
    worker.executionState || worker.execution_state || worker.metadata?.executionState || ''
  ).trim().toLowerCase();
  if (execState === 'offline' || execState === 'draining' || execState === 'disabled' || execState === 'suspended') return false;

  const availState = String(
    worker.availabilityState || worker.availability_state || worker.metadata?.availabilityState || ''
  ).trim().toLowerCase();
  if (
    availState === 'offline' ||
    availState === 'disabled' ||
    availState === 'suspended' ||
    availState === 'misconfigured' ||
    availState === 'restricted'
  ) {
    return false;
  }

  const hbAgeSec = Number(worker.heartbeat_age_seconds ?? worker.heartbeatAgeSeconds);
  if (Number.isFinite(hbAgeSec) && hbAgeSec >= 0) {
    return hbAgeSec * 1000 <= staleAfterMs;
  }

  const lastHb = worker.last_heartbeat_at || worker.lastHeartbeatAt || worker.updated_at;
  if (typeof lastHb === 'string' && lastHb.trim()) {
    const parsed = Date.parse(lastHb);
    if (Number.isFinite(parsed)) {
      return nowMs - parsed <= staleAfterMs;
    }
  }

  if (worker.online === true) return true;

  return false;
}

/**
 * Convert an ATAX Remote worker (macOS, Linux, Android, iOS) into a normalized,
 * secret-free `gravity.v1` ResourceDescriptor.
 */
export function normalizeRemoteWorkerToGravityDescriptor(
  worker,
  {
    domain = GRAVITY_DOMAINS.COMPUTE,
    nowMs = Date.now(),
    staleAfterMs = DEFAULT_REMOTE_HEARTBEAT_TTL_MS,
  } = {}
) {
  const workerId = String(worker?.worker_id || worker?.workerId || worker?.id || '').trim();
  if (!workerId) return null;

  const meta = isPlainObject(worker?.metadata) ? worker.metadata : {};
  const platform = String(worker?.platform || meta.platform || 'unknown').trim().toLowerCase();
  const arch = String(worker?.arch || meta.arch || 'unknown').trim().toLowerCase();
  const hostname = String(worker?.hostname || meta.hostname || workerId).trim();
  const status = String(worker?.status || 'idle').trim().toLowerCase();
  const online = isRemoteWorkerOnline(worker, nowMs, staleAfterMs);

  const maxConcurrency = Math.max(
    1,
    Number(worker?.maxConcurrency ?? worker?.max_concurrency ?? meta.maxConcurrency ?? 4) || 4
  );
  const activeInvocations = Math.max(
    0,
    Number(worker?.activeInvocations ?? worker?.active_invocations ?? meta.activeInvocations ?? (status === 'busy' ? 1 : 0)) || 0
  );
  const protocolVersions = normalizeStrList(worker?.protocolVersions || meta.protocolVersions || []);
  const rawCaps = normalizeStrList(worker?.capabilities || []);
  const isMobilePlatform = platform === 'android' || platform === 'ios';
  const supportsGeneralCi = !isMobilePlatform;

  const capabilities = [...new Set([
    ...rawCaps,
    'atax_remote',
    'remote_device',
    ...(supportsGeneralCi ? ['compute', 'ci_cd', 'non_repo_ci'] : []),
    ...(platform && platform !== 'unknown' ? [platform] : []),
    ...(arch && arch !== 'unknown' ? [arch] : []),
    ...(protocolVersions.includes('atax-workflow-execution-v1') ? ['workflow_chunk'] : []),
    ...(meta.fernaWorkerEnabled ? ['ferna_worker'] : []),
    ...(meta.terraWorkerEnabled ? ['terra_worker', 'hosting'] : []),
    ...(meta.hydraVolumeEnabled ? ['hydra_volume', 'hydra_sync'] : []),
  ])];

  const isOverloaded = activeInvocations >= maxConcurrency;
  const healthState = !online
    ? HEALTH_STATES.UNHEALTHY
    : isOverloaded
      ? HEALTH_STATES.DEGRADED
      : HEALTH_STATES.HEALTHY;

  const targetDomain = domain === GRAVITY_DOMAINS.HOSTING
    ? GRAVITY_DOMAINS.HOSTING
    : GRAVITY_DOMAINS.COMPUTE;

  const descriptor = {
    id: `atax_remote:${workerId}`,
    domain: targetDomain,
    provider: 'atax_remote',
    account: workerId,
    name: hostname,
    enabled: online,
    region: 'local',
    regions: ['local'],
    capabilities,
    tags: [...new Set([
      'atax_remote',
      'remote_device',
      'unified_compute_pool',
      ...(platform && platform !== 'unknown' ? [platform, `platform:${platform}`] : []),
      ...(arch && arch !== 'unknown' ? [arch, `arch:${arch}`] : []),
      ...(protocolVersions.includes('atax-workflow-execution-v1') ? ['workflow_chunk'] : []),
    ])],
    tier: COST_TIERS.FREE,
    priority: online ? (status === 'idle' && activeInvocations === 0 ? 90 : 60) : 0,
    specs: {
      platform,
      arch,
      cpus: Number(worker?.cpus) || 1,
      maxConcurrency,
      activeInvocations,
      protocolVersions,
      targetClass: 'remote_device',
    },
    health: {
      state: healthState,
      lastCheckedAt: worker?.last_heartbeat_at || worker?.lastHeartbeatAt || new Date(nowMs).toISOString(),
    },
    quotas: {
      concurrency: {
        limit: maxConcurrency,
        active: activeInvocations,
      },
    },
    cost: {
      tier: COST_TIERS.FREE,
      estimatedCost: 0,
      currency: 'USD',
    },
    load: {
      active: activeInvocations,
      limit: maxConcurrency,
      utilization: Number(Math.min(1, activeInvocations / maxConcurrency).toFixed(4)),
    },
    metadata: {
      workerId,
      hostname,
      platform,
      arch,
      status,
      online,
      targetClass: 'remote_device',
      availabilityState: String(
        worker?.availabilityState || worker?.availability_state || meta.availabilityState || (online ? 'ready' : 'offline')
      ),
      backgroundRestricted: Boolean(worker?.backgroundRestricted ?? worker?.background_restricted ?? meta.backgroundRestricted ?? false),
      executionState: online
        ? String(worker?.executionState || worker?.execution_state || meta.executionState || 'available')
        : 'offline',
      connectionState: String(worker?.connectionState || worker?.connection_state || meta.connectionState || (online ? 'connected' : 'stale')),
    },
    discoveredAt: nowMs,
  };

  return assertNoSecretsInDescriptor(descriptor);
}

/**
 * Gravity ResourceSource exposing connected ATAX Remote workers (macOS, Linux,
 * Android, iOS) to `createAtaxGravityRuntime()`.
 */
export function createRemoteWorkerResourceSource({
  id = 'atax-remote-workers-source',
  domain = GRAVITY_DOMAINS.COMPUTE,
  workers = [],
  nowMs = Date.now(),
  staleAfterMs = DEFAULT_REMOTE_HEARTBEAT_TTL_MS,
} = {}) {
  const targetDomain = domain === GRAVITY_DOMAINS.HOSTING
    ? GRAVITY_DOMAINS.HOSTING
    : GRAVITY_DOMAINS.COMPUTE;

  return {
    id,
    domains: [targetDomain],
    discover() {
      if (!Array.isArray(workers) || workers.length === 0) return [];
      const out = [];
      for (const worker of workers) {
        const desc = normalizeRemoteWorkerToGravityDescriptor(worker, {
          domain: targetDomain,
          nowMs,
          staleAfterMs,
        });
        if (desc) out.push(desc);
      }
      return out;
    },
  };
}

/**
 * Map an ATAX module or capability slug to its canonical Gravity domain key.
 */
export function resolveModuleGravityDomain(moduleOrCapability = '', workloadType = '') {
  const cap = String(moduleOrCapability || '').trim().toLowerCase();
  const wl = String(workloadType || '').trim().toLowerCase();

  if (cap === 'hydra_sync' || cap === 'module-hydra' || cap === 'hydra' || wl.startsWith('hydra')) {
    return 'hydra_sync';
  }
  if (cap === 'terra_burrow' || wl === 'burrow_hosting' || wl === 'persistent_hosting') {
    return 'terra_burrow';
  }
  if (cap === 'terra_transient' || cap === 'module-terra' || cap === 'terra' || wl === 'burrow_deploy') {
    return 'terra_transient';
  }
  if (cap === 'ferna_furnace' || cap === 'module-ferna' || cap === 'ferna' || wl.startsWith('ferna')) {
    return 'ferna_furnace';
  }
  if (cap === 'techne_workflow' || cap === 'module-techne' || cap === 'techne') {
    return 'techne_workflow';
  }
  if (cap in ATAX_GRAVITY_DOMAIN_BINDINGS) {
    return cap;
  }
  return 'techne_workflow';
}

function buildUnifiedComputeRuntime({
  domain = 'techne_workflow',
  accounts = [],
  remoteWorkers = [],
  capability = 'compute',
  request = {},
  nowMs = Date.now(),
  staleAfterMs = DEFAULT_REMOTE_HEARTBEAT_TTL_MS,
  healthTracker = null,
  failoverState = defaultGravityFailoverState,
  useGlobalHealth = true,
} = {}) {
  const gravityDomain = resolveModuleGravityDomain(domain);
  const binding = ATAX_GRAVITY_DOMAIN_BINDINGS[gravityDomain];
  const resolvedHealthTracker = healthTracker || (useGlobalHealth ? getGlobalAtaxGravityRuntime().healthTracker : undefined);
  const runtime = createAtaxGravityRuntime({
    clock: () => nowMs,
    ...(resolvedHealthTracker ? { healthTracker: resolvedHealthTracker } : {}),
  });

  const rawAccounts = Array.isArray(accounts) ? accounts : [];
  const normalizedAccounts = failoverState
    ? applyGravityFailoverState(rawAccounts, failoverState, nowMs)
    : rawAccounts;
  const normalizedWorkers = Array.isArray(remoteWorkers) ? remoteWorkers : [];

  runtime.discovery.registerSource(
    createAccountPoolResourceSource({
      id: `atax-${gravityDomain}-accounts-source`,
      domain: binding.domain,
      accounts: normalizedAccounts,
      capability,
      nowMs,
    })
  );

  if (binding.domain === GRAVITY_DOMAINS.COMPUTE || binding.domain === GRAVITY_DOMAINS.HOSTING) {
    runtime.discovery.registerSource(
      createRemoteWorkerResourceSource({
        id: `atax-${gravityDomain}-remote-workers-source`,
        domain: binding.domain,
        workers: normalizedWorkers,
        nowMs,
        staleAfterMs,
      })
    );
  }

  const routeRequest = {
    ...(isPlainObject(request) ? request : {}),
    requirements: {
      ...(isPlainObject(request?.requirements) ? request.requirements : {}),
      ...(gravityDomain === 'ferna_furnace' ? { furnaceContext: true } : {}),
    },
  };

  return {
    gravityDomain,
    binding,
    runtime,
    normalizedAccounts,
    normalizedWorkers,
    routeRequest,
  };
}

/**
 * Route any ATAX module workload (Techne, Ferna, Terra, Hydra) through ONE
 * unified Gravity runtime (`createAtaxGravityRuntime()`) backed by the global
 * shared HealthTracker and failover state, with BOTH cloud/CI provider accounts
 * AND connected ATAX Remote workers (macOS, Linux, Android, iOS) evaluated
 * together under the module's specific Gravity profile.
 */
export async function routeUnifiedComputeViaGravity({
  domain = 'techne_workflow',
  accounts = [],
  remoteWorkers = [],
  capability = 'compute',
  request = {},
  nowMs = Date.now(),
  staleAfterMs = DEFAULT_REMOTE_HEARTBEAT_TTL_MS,
  healthTracker = null,
  failoverState = defaultGravityFailoverState,
  useGlobalHealth = true,
} = {}) {
  const {
    gravityDomain,
    binding,
    runtime,
    normalizedAccounts,
    normalizedWorkers,
    routeRequest,
  } = buildUnifiedComputeRuntime({
    domain,
    accounts,
    remoteWorkers,
    capability,
    request,
    nowMs,
    staleAfterMs,
    healthTracker,
    failoverState,
    useGlobalHealth,
  });

  const decision = await runtime.route(gravityDomain, routeRequest, { nowMs });
  const selectedResource = decision.selected?.resource || null;
  const selectedProvider = selectedResource?.provider || null;
  const selectedIsRemoteWorker = selectedProvider === 'atax_remote';
  const onlineRemoteWorkersCount = normalizedWorkers.filter((w) => isRemoteWorkerOnline(w, nowMs, staleAfterMs)).length;

  return {
    engine: 'gravity',
    contractVersion: runtime.contractVersion || GRAVITY_CONTRACT_VERSION,
    domain: gravityDomain,
    gravityDomainType: binding.domain,
    profileId: decision.profileId || binding.profileId,
    status: decision.status,
    selected: decision.selected || null,
    selectedProvider,
    selectedResourceId: selectedResource?.id || null,
    selectedIsRemoteWorker,
    selectedWorkerId: selectedIsRemoteWorker
      ? (selectedResource?.metadata?.workerId || selectedResource?.account || null)
      : null,
    rankedCandidates: Array.isArray(decision.rankedCandidates) ? decision.rankedCandidates : [],
    excludedCandidates: Array.isArray(decision.excludedCandidates) ? decision.excludedCandidates : [],
    remoteWorkersConsidered: normalizedWorkers.length,
    onlineRemoteWorkersCount,
    accountsConsidered: normalizedAccounts.length,
    fallback: decision.fallback || null,
    decision,
  };
}

/**
 * Route AND execute any ATAX module workload with automatic multi-candidate
 * Gravity failover across cloud/CI accounts and ATAX Remote workers, syncing
 * every outcome into both the global Gravity HealthTracker and failover state.
 */
export async function executeUnifiedComputeWithFallback({
  domain = 'techne_workflow',
  accounts = [],
  remoteWorkers = [],
  capability = 'compute',
  request = {},
  executor,
  nowMs = Date.now(),
  staleAfterMs = DEFAULT_REMOTE_HEARTBEAT_TTL_MS,
  healthTracker = null,
  failoverState = defaultGravityFailoverState,
  useGlobalHealth = true,
} = {}) {
  if (typeof executor !== 'function') {
    throw new TypeError('executeUnifiedComputeWithFallback requires an executor(resource, context) function.');
  }
  const {
    gravityDomain,
    binding,
    runtime,
    normalizedAccounts,
    normalizedWorkers,
    routeRequest,
  } = buildUnifiedComputeRuntime({
    domain,
    accounts,
    remoteWorkers,
    capability,
    request,
    nowMs,
    staleAfterMs,
    healthTracker,
    failoverState,
    useGlobalHealth,
  });

  const wrappedExecutor = async (resource, execCtx) => {
    try {
      const value = await executor(resource, execCtx);
      if (failoverState && resource?.provider && resource.provider !== 'atax_remote' && resource?.account) {
        recordGravityAccountOutcome(
          failoverState,
          resource.provider,
          resource.account,
          { ok: true },
          nowMs
        );
      }
      return value;
    } catch (err) {
      if (failoverState && resource?.provider && resource.provider !== 'atax_remote' && resource?.account) {
        const classified = classifyGravityFailure(err, { nowMs });
        recordGravityAccountOutcome(
          failoverState,
          resource.provider,
          resource.account,
          classified,
          nowMs
        );
      }
      throw err;
    }
  };

  const execResult = await runtime.executeWithFallback(gravityDomain, routeRequest, wrappedExecutor, { nowMs });
  const selectedResource = execResult.selected?.resource || null;
  const selectedProvider = selectedResource?.provider || null;
  const selectedIsRemoteWorker = selectedProvider === 'atax_remote';
  const onlineRemoteWorkersCount = normalizedWorkers.filter((w) => isRemoteWorkerOnline(w, nowMs, staleAfterMs)).length;

  return {
    ok: execResult.ok === true,
    engine: 'gravity',
    contractVersion: runtime.contractVersion || GRAVITY_CONTRACT_VERSION,
    domain: gravityDomain,
    gravityDomainType: binding.domain,
    profileId: execResult.decision?.profileId || binding.profileId,
    status: execResult.status,
    selected: execResult.selected || null,
    selectedProvider,
    selectedResourceId: selectedResource?.id || null,
    selectedIsRemoteWorker,
    selectedWorkerId: selectedIsRemoteWorker
      ? (selectedResource?.metadata?.workerId || selectedResource?.account || null)
      : null,
    result: execResult.result ?? null,
    attempts: Array.isArray(execResult.attempts) ? execResult.attempts : [],
    failoverUsed: execResult.ok === true && Array.isArray(execResult.attempts) && execResult.attempts.length > 1,
    rankedCandidates: Array.isArray(execResult.decision?.rankedCandidates) ? execResult.decision.rankedCandidates : [],
    excludedCandidates: Array.isArray(execResult.decision?.excludedCandidates) ? execResult.decision.excludedCandidates : [],
    remoteWorkersConsidered: normalizedWorkers.length,
    onlineRemoteWorkersCount,
    accountsConsidered: normalizedAccounts.length,
    fallback: execResult.decision?.fallback || null,
    decision: execResult.decision || null,
    error: execResult.error || null,
  };
}
