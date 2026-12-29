/**
 * Karma Engine — ATAX Runtime Service & Module Facades
 *
 * Wires the canonical Karma Engine to:
 *   - Gravity (sole placement authority via gravity-remote-compute-pool.mjs + atax-runtime.mjs)
 *   - ATAX Vault / unified provider accounts (provider-accounts.mjs — zero duplicate registries)
 *   - ATAX Remote workers (local-worker-store.mjs)
 *   - Durable execution state store (karma-store.mjs)
 *   - All 6 capability-qualified provider adapter families (karma-adapters.mjs)
 *
 * Exposes unified module facades for Techne, Ferna, Terra, and Hydra so every
 * ATAX module consumes the exact same compute pool through Gravity -> Karma.
 */

import {
  KARMA_WORKLOAD_KINDS,
  KarmaError,
  createKarmaEngine,
  evaluateKarmaPolicyBoundaries,
  normalizeProviderName,
} from '../../shared/karma/index.mjs';
import { recordGlobalGravityOutcome } from '../../shared/gravity/atax-runtime.mjs';
import {
  resolveModuleGravityDomain,
  routeUnifiedComputeViaGravity,
} from './gravity-remote-compute-pool.mjs';
import {
  buildUnifiedAccounts,
  resolveUnifiedCredential,
} from './provider-accounts.mjs';
import { createLocalWorkerStore } from './local-worker-store.mjs';
import { createKarmaStore } from './karma-store.mjs';
import { createDefaultKarmaAdapters } from './karma-adapters.mjs';

function inferDomainForRequest(request) {
  if (request.policy?.domain) return request.policy.domain;
  if (request.correlation?.module) {
    return resolveModuleGravityDomain(request.correlation.module, request.workload?.kind);
  }
  if (request.workload?.kind === KARMA_WORKLOAD_KINDS.DEPLOYMENT) return 'terra_burrow';
  return 'techne_workflow';
}

function buildGravityPlacementAuthority({
  env = {},
  principal = null,
  fetcher = globalThis.fetch,
  localWorkerStore = null,
  routeFn = routeUnifiedComputeViaGravity,
  accountsBuilder = buildUnifiedAccounts,
} = {}) {
  return {
    async place(request, { attempt = 1, excludedProviders = [], excludedAccounts = [], context = {} } = {}) {
      const effectivePrincipal = context?.principal || principal || null;
      const domain = inferDomainForRequest(request);
      const explicitTarget = request.requirements?.target || null;

      // Enforce hard policy boundaries even before invoking Gravity
      if (explicitTarget?.provider) {
        const check = evaluateKarmaPolicyBoundaries({ provider: explicitTarget.provider, request });
        if (!check.allowed) {
          throw new KarmaError(check.code, check.reason, { status: 403, retryable: false });
        }
      }

      let accounts = [];
      try {
        if (typeof accountsBuilder === 'function') {
          accounts = await accountsBuilder(env, effectivePrincipal);
        }
      } catch {
        accounts = [];
      }

      const excludedProviderSet = new Set(excludedProviders.map(normalizeProviderName));
      const excludedAccountSet = new Set(excludedAccounts.map((a) => String(a)));

      const filteredAccounts = (Array.isArray(accounts) ? accounts : []).filter((acc) => {
        const p = normalizeProviderName(acc.provider || acc.providerId);
        const ref = String(acc.alias || acc.accountId || acc.id || '');
        if (excludedProviderSet.has(p)) return false;
        if (ref && excludedAccountSet.has(ref)) return false;
        return true;
      });

      const decision = await routeFn({
        env,
        principal: effectivePrincipal,
        domain,
        module: request.correlation?.module || 'techne',
        workloadKind: request.workload.kind,
        runtime: request.workload.runtime,
        requirements: request.requirements,
        preferredProviders: [
          ...(explicitTarget?.provider ? [explicitTarget.provider] : []),
          ...(request.policy?.preferredProviders || []),
        ],
        excludedProviders: Array.from(excludedProviderSet),
        excludedAccounts: Array.from(excludedAccountSet),
        accounts: filteredAccounts,
        localWorkerStore,
        fetcher,
        repositoryLifecycleScoped: Boolean(request.policy?.repositoryLifecycleScoped),
        repository: request.workload.source?.repository || null,
      });

      const provider = normalizeProviderName(
        decision?.selectedProvider || decision?.provider || decision?.selected?.provider || explicitTarget?.provider
      );
      if (!provider || excludedProviderSet.has(provider)) {
        throw new KarmaError(
          'KARMA_NO_ELIGIBLE_PLACEMENT',
          'Gravity could not find an eligible compute provider after applying exclusions and policy boundaries.',
          { status: 503, retryable: false }
        );
      }

      return {
        provider,
        accountAlias: decision?.selectedAccount || decision?.accountAlias || explicitTarget?.account || null,
        opaqueAccountRef: decision?.opaqueAccountRef || decision?.selectedAccount || explicitTarget?.account || null,
        opaqueResourceId: decision?.selectedResourceId || decision?.workerId || explicitTarget?.workerId || explicitTarget?.resourceId || null,
        workerId: decision?.workerId || explicitTarget?.workerId || null,
        region: decision?.region || explicitTarget?.region || null,
        decisionId: decision?.decisionId || null,
        reason: decision?.reason || 'gravity_selected',
        metadata: decision?.metadata || {},
        gravityProvenance: {
          authority: 'gravity',
          domain,
          profileId: request.policy?.profile || 'techne.workflow.v1',
          decisionId: decision?.decisionId || null,
          targetClass: decision?.targetClass || null,
          reason: decision?.reason || 'gravity_selected',
          attempt,
        },
      };
    },
  };
}

function buildVaultBroker({ env = {}, principal = null, credentialResolver = resolveUnifiedCredential } = {}) {
  return {
    async resolveSecretRef(ref, context = {}) {
      const effectivePrincipal = context?.principal || principal || null;
      const entry = await credentialResolver(env, effectivePrincipal, ref.provider, ref.alias);
      if (!entry) return null;
      const value = entry[ref.field || 'token'] || entry.token || entry.apiKey || entry.secret || null;
      if (!value) return null;
      return { value: String(value), leaseId: entry.leaseId || null };
    },
  };
}

/**
 * Create a fully wired ATAX Karma Engine service instance.
 */
export function createAtaxKarmaService({
  env = {},
  principal = null,
  fetcher = globalThis.fetch,
  store = null,
  localWorkerStore = null,
  placementAuthority = null,
  adapters = null,
  credentialResolver = resolveUnifiedCredential,
  routeFn = routeUnifiedComputeViaGravity,
  accountsBuilder = buildUnifiedAccounts,
  outcomeRecorder = recordGlobalGravityOutcome,
  sandboxExecutor = null,
  edgeExecutor = null,
  hostingExecutor = null,
  dispatchCi = undefined,
  inspectCi = undefined,
} = {}) {
  const effectiveStore = store || createKarmaStore(env, fetcher);
  const effectiveWorkerStore = localWorkerStore || createLocalWorkerStore(env, fetcher);

  const resolveCredential = async (provider, alias, context = {}) => {
    const effectivePrincipal = context?.principal || principal || null;
    return credentialResolver(env, effectivePrincipal, provider, alias);
  };

  const effectiveAdapters = adapters || createDefaultKarmaAdapters({
    localWorkerStore: effectiveWorkerStore,
    resolveCredential,
    fetcher,
    sandboxExecutor,
    edgeExecutor,
    hostingExecutor,
    ...(dispatchCi ? { dispatchCi } : {}),
    ...(inspectCi ? { inspectCi } : {}),
  });

  const effectivePlacement = placementAuthority || buildGravityPlacementAuthority({
    env,
    principal,
    fetcher,
    localWorkerStore: effectiveWorkerStore,
    routeFn,
    accountsBuilder,
  });

  const engine = createKarmaEngine({
    placementAuthority: effectivePlacement,
    store: effectiveStore,
    adapters: effectiveAdapters,
    vaultBroker: buildVaultBroker({ env, principal, credentialResolver }),
    recordOutcome: async (outcome) => {
      if (typeof outcomeRecorder === 'function') {
        await outcomeRecorder({
          domain: outcome.gravityProvenance?.domain || 'techne_workflow',
          provider: outcome.provider,
          resourceId: outcome.opaqueResourceId,
          success: outcome.success,
          latencyMs: outcome.latencyMs,
          errorMessage: outcome.errorMessage,
        });
      }
    },
  });

  function createModuleFacade(moduleName, defaultProfile, defaultDomain) {
    return {
      module: moduleName,
      execute(request, context = {}) {
        return engine.execute({
          ...request,
          policy: {
            profile: defaultProfile,
            domain: defaultDomain,
            ...(request?.policy || {}),
          },
          correlation: {
            ...(request?.correlation || {}),
            module: moduleName,
          },
        }, context);
      },
      get: (executionId, context = {}) => engine.get(executionId, context),
      logs: (executionId, options = {}, context = {}) => engine.logs(executionId, options, context),
      cancel: (executionId, reason, context = {}) => engine.cancel(executionId, reason, context),
      collect: (executionId, context = {}) => engine.collect(executionId, context),
      listCapabilities: () => engine.listCapabilities(),
    };
  }

  return {
    engine,
    store: effectiveStore,
    execute: engine.execute,
    get: engine.get,
    logs: engine.logs,
    cancel: engine.cancel,
    collect: engine.collect,
    listCapabilities: engine.listCapabilities,
    // Module facades sharing the exact same unified Gravity -> Karma compute pool
    forTechne: () => createModuleFacade('techne', 'techne.workflow.v1', 'techne_workflow'),
    forFerna: () => createModuleFacade('ferna', 'ferna.furnace.v1', 'ferna_furnace'),
    forTerra: () => createModuleFacade('terra', 'terra.burrow.v1', 'terra_burrow'),
    forHydra: () => createModuleFacade('hydra', 'hydra.sync.v1', 'hydra_sync'),
  };
}
