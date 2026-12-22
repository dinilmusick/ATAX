import {
  CANONICAL_CAPABILITIES,
  CAPABILITY_LABELS,
  getProviderManifest,
  listProviderManifests,
} from './provider-manifests.mjs';
import {
  evaluateCapabilityEligibility,
  computeCapabilityWeight,
  normalizeUsageSnapshot,
} from './gravity-router.mjs';
import { routeFernaComputeViaGravity, routeCapabilityViaGravity } from './gravity-resource-sources.mjs';
import {
  validateBackupPolicy,
  executeBackupSync,
} from './backup-service.mjs';
import {
  probeProviderAccount,
  fetchProviderUsageSnapshot,
  dispatchRemoteCi,
  inspectRemoteCi,
} from './provider-adapters.mjs';
import {
  buildUnifiedAccounts,
  resolveUnifiedCredential,
} from './provider-accounts.mjs';
import {
  resolveCiAccountIdentities,
  buildCiAccountInventory,
  allocateCiExecution,
  executeCiWithFailover,
} from './ci-allocator.mjs';
import { normalizeProviderManifestToServices } from './service-environment-adapter.mjs';
import { buildFmrlCloudWorkspacePlan, executeFmrlClosedLoop } from './fmrl-orchestrator.mjs';
import { createLocalWorkerStore } from './local-worker-store.mjs';
import { getBrainState, mergeCapabilitiesWithStore } from './brain-store.mjs';
import { extractTagsFromText, tagSimilarity } from './domain-space-tools.mjs';

const tool = (name, description, scope, inputSchema, invoke) => ({
  name,
  description,
  scope,
  inputSchema,
  invoke,
});

const schema = (properties = {}, required = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

function toRouterRequest(a = {}) {
  return {
    capability: a.capability,
    runtime: a.runtime,
    os: a.os,
    architecture: a.architecture,
    cpu: a.cpu,
    memoryMb: a.memory_mb,
    diskMb: a.disk_mb,
    persistentStorageMb: a.persistent_storage_mb,
    network: a.network,
    timeoutSeconds: a.timeout_seconds,
    persistenceRequired: a.persistence_required,
    secretsRequired: a.secrets_required,
    repositorySourceRequired: a.repository_source_required,
    requireNativeRepositoryHost: a.require_native_repository_host,
    artifactsRequired: a.artifacts_required,
    concurrency: a.concurrency,
    region: a.region,
    visibility: a.visibility,
    sourceProvider: a.source_provider,
    requiresExternalRepoIntegration: a.requires_external_repo_integration,
    preferredProviders: a.preferred_providers,
    explicitAccount: a.explicit_account,
    fmrlAccount: a.fmrl_account,
    securityConstraints: a.security_constraints,
    localRuntimeAvailable: a.local_runtime_available,
    localRuntimeAuthorized: a.local_runtime_authorized,
    localRuntimeSufficient: a.local_runtime_sufficient,
    requireRemoteEvidence: a.require_remote_evidence,
    allowDirectPrivateGithubActions: a.allow_direct_private_github_actions,
    forceFmrl: a.force_fmrl,
    fmrlAuthorization: a.fmrl_authorization,
    interactiveClient: a.interactive_client,
    sourceAccount: a.source_account,
    repository: a.repository,
    ref: a.ref,
    branch: a.branch,
    workflow: a.workflow,
    event: a.event,
    command: a.command,
    runner_os: a.runner_os,
    mode: a.mode,
  };
}

const MAX_LIVE_REFRESHES_PER_CALL = 3;
const LIVE_REFRESH_CONCURRENCY = 2;

function pickAccountsForLiveRefresh(accounts, { includeStale = false, limit = MAX_LIVE_REFRESHES_PER_CALL } = {}) {
  return accounts
    .filter((acc) => acc.enabled !== false)
    .map((acc) => {
      const snaps = Object.values(acc.usageSnapshots || {});
      const observedAt = snaps
        .map((s) => (s && typeof s.observed_at === 'string' ? Date.parse(s.observed_at) : Number.NaN))
        .filter((t) => Number.isFinite(t))
        .sort((x, y) => x - y)[0] ?? Number.NaN;
      const hasSnapshot = snaps.length > 0;
      const stale = hasSnapshot && snaps.every((s) => s?.confidence === 'unavailable' || s?.confidence === 'stale');
      const priority = !hasSnapshot ? 0 : stale ? 1 : 2;
      return { acc, priority, observedAt: Number.isNaN(observedAt) ? Number.MAX_SAFE_INTEGER : observedAt };
    })
    .filter((item) => item.priority === 0 || (includeStale && item.priority === 1))
    .sort((a, b) => a.priority - b.priority || a.observedAt - b.observedAt)
    .slice(0, Math.max(0, limit))
    .map((item) => item.acc);
}

async function runBounded(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

async function safeLoadUsageRows(db, principal) {
  if (!db || typeof db.rpc !== 'function') return [];
  try {
    const rows = await db.rpc('atax_mcp_capability_usage_list_v1', {
      owner_subject_in: principal.id,
    });
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

async function safePersistUsage(db, principal, provider, alias, capability, snapshot) {
  if (!db || typeof db.rpc !== 'function') return;
  try {
    await db.rpc('atax_mcp_upsert_capability_usage_v1', {
      owner_subject_in: principal.id,
      provider_in: provider,
      alias_in: alias,
      capability_in: capability,
      snapshot_in: snapshot,
    });
  } catch {
    // Non-fatal if migration not yet applied or read-only test fixture
  }
}

async function safeRecordExecution(db, principal, record) {
  if (!db || typeof db.rpc !== 'function') return null;
  try {
    return await db.rpc('atax_mcp_routing_execution_record_v1', {
      owner_subject_in: principal.id,
      execution_in: record,
    });
  } catch {
    return null;
  }
}

function summarizeCandidate(c) {
  if (!c) return null;
  return {
    provider: c.provider,
    provider_label: c.providerLabel,
    account: c.alias,
    identity: c.identity ?? null,
    capability: c.capability,
    eligibility: c.eligible ? 'eligible' : 'ineligible',
    eligible: Boolean(c.eligible),
    remaining_native_quota: c.remaining_native_quota ?? null,
    quota_total: c.quota_total ?? null,
    quota_used: c.quota_used ?? null,
    unit: c.unit ?? 'units',
    reset: c.reset_at ?? null,
    confidence: c.confidence ?? 'unavailable',
    health_state: c.health_state ?? 'healthy',
    weight: c.weight ?? 0,
    reason: c.reason,
  };
}

export const unifiedTools = [
  tool(
    'atax_providers_list',
    'List canonical infrastructure, VCS, CI/CD, compute, cloud shell, storage, and AI inference provider manifests with native quota units, normalized Services, and Target Environments. Filterable by capability.',
    'atax:read',
    schema({
      capability: {
        type: 'string',
        maxLength: 64,
        description: 'Optional canonical capability filter (e.g. repository, backup_mirror, ci_cd, compute, deploy, cloud_shell, inference)',
      },
    }),
    async (a) => {
      const manifests = listProviderManifests(a.capability || null);
      return {
        capabilities: CANONICAL_CAPABILITIES,
        capability_labels: CAPABILITY_LABELS,
        filter_capability: a.capability || null,
        count: manifests.length,
        providers: manifests.map((m) => {
          const normalized = normalizeProviderManifestToServices(m);
          return {
            provider_id: m.provider_id,
            label: m.label,
            capabilities: m.capabilities,
            services: normalized.services,
            target_environments: normalized.environments,
            quota_unit: m.quota_unit,
            quota_scope: m.quota_scope,
            quota_reset_semantics: m.quota_reset_semantics,
            repository_model: m.repository_model,
            ci_cd_execution_model: m.ci_cd_execution_model,
            compute_runtime_environments: m.compute_runtime_environments,
            routing_policy_constraints: m.routing_policy_constraints,
            unsupported_operations: m.unsupported_operations,
          };
        }),
      };
    }
  ),

  tool(
    'atax_accounts_list',
    'List configured owner accounts across all providers with resolved capabilities, verified identity, health state, and cached native-unit quota snapshots. Never returns credentials.',
    'atax:read',
    schema({
      provider: { type: 'string', maxLength: 64 },
      capability: { type: 'string', maxLength: 64 },
      refresh_stale: { type: 'boolean', description: 'When true, also refreshes stale cached usage snapshots in parallel.' },
    }),
    async (a, db, p, ctx) => {
      const usageRows = await safeLoadUsageRows(db, p);
      let accounts = buildUnifiedAccounts(ctx.env, p, usageRows);
      // Reads never fan out to every provider: at most a small bounded set of
      // stale/unavailable accounts is probed live per invocation so the Worker
      // stays far below its subrequest limit; everything else is served from
      // the cached Supabase usage snapshots.
      const refreshTargets = pickAccountsForLiveRefresh(accounts, {
        includeStale: a.refresh_stale === true,
        limit: MAX_LIVE_REFRESHES_PER_CALL,
      });
      let refreshedCount = 0;
      if (refreshTargets.length > 0 && ctx.fetcher) {
        await runBounded(refreshTargets, LIVE_REFRESH_CONCURRENCY, async (acc) => {
          try {
            const entry = resolveUnifiedCredential(ctx.env, p, acc.provider, acc.alias);
            const cap = getProviderManifest(acc.provider)?.capabilities?.[0] || 'usage';
            const live = await fetchProviderUsageSnapshot({ ...entry, capability: cap }, ctx.fetcher);
            acc.usageSnapshots[cap] = live;
            await safePersistUsage(db, p, acc.provider, acc.alias, live.capability || cap, live);
            refreshedCount += 1;
          } catch {
            // Keep unavailable snapshot when live probe cannot run
          }
        });
      }
      if (a.provider) {
        const prov = String(a.provider).trim().toLowerCase();
        accounts = accounts.filter((acc) => acc.provider === prov);
      }
      if (a.capability) {
        const cap = String(a.capability).trim().toLowerCase();
        accounts = accounts.filter((acc) => Boolean(acc.capabilities?.[cap]));
      }
      return {
        count: accounts.length,
        live_refreshed_count: refreshedCount,
        live_refresh_budget: MAX_LIVE_REFRESHES_PER_CALL,
        accounts: accounts.map((acc) => {
          const manifest = getProviderManifest(acc.provider);
          const capSummary = {};
          for (const [cap, contract] of Object.entries(acc.capabilities || {})) {
            const elig = evaluateCapabilityEligibility(acc, cap, {});
            const weight = computeCapabilityWeight(acc, cap, elig, {});
            capSummary[cap] = {
              available: true,
              eligible: elig.eligible,
              weight,
              reasons: elig.reasons,
              quota_unit: contract.quota_unit || manifest?.quota_unit || 'units',
              usage: elig.usage,
            };
          }
          return {
            provider: acc.provider,
            provider_label: manifest?.label || acc.provider,
            alias: acc.alias,
            account_id: acc.accountId,
            enabled: acc.enabled,
            verified_identity: acc.verifiedIdentity,
            last_probe_ok: acc.lastProbeOk,
            last_probe_at: acc.lastProbeAt,
            metadata: Object.fromEntries(
              Object.entries(acc.metadata || {}).flatMap(([k, v]) => {
                if (/(token|secret|password)/i.test(k)) {
                  return typeof v === 'string' && v.trim() ? [[`${k}_configured`, true]] : [];
                }
                return [[k, v]];
              })
            ),
            capabilities: Object.keys(acc.capabilities || {}),
            capability_summary: capSummary,
          };
        }),
      };
    }
  ),

  tool(
    'atax_capabilities_list',
    'List all canonical routing capabilities and which providers support each capability.',
    'atax:read',
    schema(),
    async () => ({
      capabilities: CANONICAL_CAPABILITIES.map((id) => ({
        id,
        label: CAPABILITY_LABELS[id] || id,
        providers: listProviderManifests(id).map((m) => m.provider_id),
      })),
    })
  ),

  tool(
    'atax_capability_spec',
    'Inspect full canonical provider and capability specifications including runtimes, limits, native quota semantics, source integrations, and unsupported operations.',
    'atax:read',
    schema(
      {
        provider: { type: 'string', minLength: 2, maxLength: 64 },
        capability: { type: 'string', maxLength: 64 },
      },
      ['provider']
    ),
    async (a) => {
      const manifest = getProviderManifest(a.provider);
      if (!manifest) throw new Error(`Unknown provider: ${a.provider}`);
      const normalized = normalizeProviderManifestToServices(manifest);
      const cap = a.capability ? String(a.capability).trim().toLowerCase() : null;
      if (cap && !manifest.capability_contracts?.[cap]) {
        return {
          provider: manifest.provider_id,
          label: manifest.label,
          capability: cap,
          supported: false,
          supported_capabilities: manifest.capabilities,
          unsupported_operations: manifest.unsupported_operations,
        };
      }
      return {
        provider: manifest.provider_id,
        label: manifest.label,
        supported: true,
        services: normalized.services,
        target_environments: normalized.environments,
        manifest: cap
          ? {
              provider_id: manifest.provider_id,
              label: manifest.label,
              capability: cap,
              contract: manifest.capability_contracts[cap],
              quota_unit: manifest.quota_unit,
              quota_scope: manifest.quota_scope,
              quota_reset_semantics: manifest.quota_reset_semantics,
              routing_policy_constraints: manifest.routing_policy_constraints,
              unsupported_operations: manifest.unsupported_operations,
            }
          : manifest,
      };
    }
  ),

  tool(
    'atax_account_probe',
    'Probe a configured provider account against its official health/identity API without exposing credentials, and record identity and probe health.',
    'atax:read',
    schema(
      {
        provider: { type: 'string', minLength: 2, maxLength: 64 },
        account: { type: 'string', maxLength: 48 },
      },
      ['provider']
    ),
    async (a, db, p, ctx) => {
      const entry = resolveUnifiedCredential(ctx.env, p, a.provider, a.alias ?? a.account);
      const result = await probeProviderAccount(entry, ctx.fetcher);
      if (db && typeof db.rpc === 'function') {
        try {
          await db.rpc('atax_mcp_audit_provider_test_v2', {
            provider_in: entry.provider,
            alias_in: entry.alias,
            ok_in: result.ok,
            status_code_in: result.statusCode,
            actor_subject_in: p.id,
            verified_identity_in: result.verifiedIdentity,
            summary_in: result.summary,
          });
        } catch {
          try {
            await db.rpc('atax_mcp_audit_provider_test_v1', {
              provider_in: entry.provider,
              alias_in: entry.alias,
              ok_in: result.ok,
              status_code_in: result.statusCode,
              actor_subject_in: p.id,
            });
          } catch {}
        }
      }
      return result;
    }
  ),

  tool(
    'atax_capacity_usage',
    'Query live or cached native-unit quota and capacity usage without fabricating unknown totals or converting units artificially. Supports parallel stale-only batch refresh.',
    'atax:read',
    schema({
      provider: { type: 'string', maxLength: 64 },
      account: { type: 'string', maxLength: 48 },
      capability: { type: 'string', maxLength: 64 },
      refresh: { type: 'boolean' },
      stale_only: { type: 'boolean', description: 'When refresh=true, only probe accounts whose snapshots are stale or unavailable.' },
      max_age_seconds: { type: 'integer', minimum: 60, maximum: 86400, description: 'Optional staleness threshold in seconds (default 900).' },
    }),
    async (a, db, p, ctx) => {
      if (a.provider) {
        const entry = resolveUnifiedCredential(ctx.env, p, a.provider, a.account);
        const cap = a.capability || getProviderManifest(entry.provider)?.capabilities?.[0] || 'compute';
        const snapshot = await fetchProviderUsageSnapshot(
          { ...entry, capability: cap },
          ctx.fetcher
        );
        await safePersistUsage(db, p, entry.provider, entry.alias, snapshot.capability || cap, snapshot);
        return {
          provider: entry.provider,
          alias: entry.alias,
          account_id: entry.accountId,
          snapshot,
        };
      }
      const usageRows = await safeLoadUsageRows(db, p);
      const accounts = buildUnifiedAccounts(ctx.env, p, usageRows);
      const maxAgeSec = typeof a.max_age_seconds === 'number' ? a.max_age_seconds : 900;
      const nowMs = Date.now();
      const targets = accounts.filter((acc) => {
        const manifest = getProviderManifest(acc.provider);
        const cap = a.capability || manifest?.capabilities?.[0] || 'compute';
        return !a.capability || Boolean(acc.capabilities?.[cap]);
      });

      let refreshedCount = 0;
      const liveRefreshBudget = MAX_LIVE_REFRESHES_PER_CALL * 2;
      const snapshots = await runBounded(targets, LIVE_REFRESH_CONCURRENCY, async (acc) => {
          const manifest = getProviderManifest(acc.provider);
          const cap = a.capability || manifest?.capabilities?.[0] || 'compute';
          const existing = acc.usageSnapshots?.[cap] || Object.values(acc.usageSnapshots || {})[0];
          const normalizedExisting = normalizeUsageSnapshot(
            existing ? { ...existing, capability: cap, max_age_seconds: maxAgeSec } : { capability: cap, max_age_seconds: maxAgeSec },
            manifest,
            nowMs
          );
          const shouldRefresh =
            Boolean(a.refresh) &&
            refreshedCount < liveRefreshBudget &&
            acc.enabled !== false &&
            (!a.stale_only || normalizedExisting.confidence === 'unavailable' || normalizedExisting.confidence === 'stale');

          if (shouldRefresh && ctx.fetcher) {
            try {
              const entry = resolveUnifiedCredential(ctx.env, p, acc.provider, acc.alias);
              const live = await fetchProviderUsageSnapshot({ ...entry, capability: cap }, ctx.fetcher);
              await safePersistUsage(db, p, acc.provider, acc.alias, live.capability || cap, live);
              refreshedCount += 1;
              return { provider: acc.provider, alias: acc.alias, refreshed: true, snapshot: live };
            } catch {
              // Fall through to cached/normalized snapshot
            }
          }
          return {
            provider: acc.provider,
            alias: acc.alias,
            refreshed: false,
            snapshot: normalizedExisting,
          };
        }
      );
      return { count: snapshots.length, refreshed_count: refreshedCount, snapshots };
    }
  ),

  tool(
    'atax_ci_inventory',
    'Build the canonical inventory of configured CI execution accounts, resolved identities, capabilities, quotas, health, and unavailable provider readiness.',
    'atax:read',
    schema({
      visibility: { type: 'string', enum: ['public', 'private'] },
      source_provider: { type: 'string', maxLength: 64 },
      resolve_identities: { type: 'boolean' },
    }),
    async (a, db, p, ctx) => {
      const usageRows = await safeLoadUsageRows(db, p);
      let accounts = buildUnifiedAccounts(ctx.env, p, usageRows);
      if (a.resolve_identities && ctx.fetcher) {
        accounts = await resolveCiAccountIdentities(accounts, {
          fetcher: ctx.fetcher,
          resolveCredentialFn: (prov, alias) => resolveUnifiedCredential(ctx.env, p, prov, alias),
        });
      }
      return buildCiAccountInventory(accounts, toRouterRequest({ ...a, capability: 'ci_cd' }));
    }
  ),

  tool(
    'atax_routing_evaluate',
    'Evaluate capacity gravity routing for CI/CD (strict order: local runtime -> external CI -> GitHub Actions -> FMRL last resort) or Compute without executing.',
    'atax:read',
    schema({
      kind: { type: 'string', enum: ['ci_cd', 'compute'] },
      capability: { type: 'string', maxLength: 64 },
      visibility: { type: 'string', enum: ['public', 'private'] },
      source_provider: { type: 'string', maxLength: 64 },
      runtime: { type: 'string', maxLength: 64 },
      os: { type: 'string', maxLength: 64 },
      architecture: { type: 'string', maxLength: 32 },
      cpu: { type: 'number', minimum: 0.1, maximum: 256 },
      memory_mb: { type: 'integer', minimum: 64, maximum: 1048576 },
      disk_mb: { type: 'integer', minimum: 64, maximum: 10485760 },
      persistent_storage_mb: { type: 'integer', minimum: 0, maximum: 10485760 },
      timeout_seconds: { type: 'integer', minimum: 1, maximum: 86400 },
      persistence_required: { type: 'boolean' },
      artifacts_required: { type: 'boolean' },
      concurrency: { type: 'integer', minimum: 1, maximum: 200 },
      local_runtime_available: { type: 'boolean' },
      local_runtime_authorized: { type: 'boolean' },
      local_runtime_sufficient: { type: 'boolean' },
      require_remote_evidence: { type: 'boolean' },
      allow_direct_private_github_actions: { type: 'boolean' },
      force_fmrl: { type: 'boolean' },
      preferred_providers: { type: 'array', items: { type: 'string', maxLength: 64 }, maxItems: 20 },
      explicit_account: {
        type: 'object',
        properties: {
          provider: { type: 'string', maxLength: 64 },
          alias: { type: 'string', maxLength: 48 },
        },
        required: ['provider', 'alias'],
        additionalProperties: false,
      },
    }),
    async (a, db, p, ctx) => {
      const usageRows = await safeLoadUsageRows(db, p);
      const accounts = buildUnifiedAccounts(ctx.env, p, usageRows);
      const req = toRouterRequest(a);
      const isCicd = a.kind === 'ci_cd' || (!a.kind && (!a.capability || a.capability === 'ci_cd'));
      if (isCicd) {
        const decision = allocateCiExecution(accounts, req);
        return {
          router: 'ci_cd',
          tier: decision.tier,
          execution_mode: decision.execution_mode,
          ci_execution_provider: decision.ci_execution_provider,
          fmrl_workspace_account: decision.fmrl_workspace_account,
          fmrl_used: decision.fmrl_used,
          reason: decision.reason,
          selected: summarizeCandidate(decision.selected),
          candidates: decision.candidates.map(summarizeCandidate),
          evaluated_at: decision.evaluatedAt,
        };
      }
      const decision = await routeFernaComputeViaGravity(accounts, req);
      return {
        router: 'compute',
        capability: decision.capability,
        selected: summarizeCandidate(decision.selected),
        candidates: decision.candidates.map(summarizeCandidate),
        evaluated_at: decision.evaluatedAt,
      };
    }
  ),

  tool(
    'atax_backup_policy_list',
    'List independent 1->N repository backup / mirroring policies (strictly separate from CI/CD execution).',
    'atax:read',
    schema(),
    async (_a, db, p, ctx) => {
      const configuredOwner = String(ctx?.env?.MCP_OWNER_SUBJECT || '').trim();
      const ownerSubject =
        configuredOwner &&
        (p?.isOwner === true ||
          p?.role === 'owner' ||
          p?.scopes?.includes?.('atax:admin') ||
          p?.scopes?.includes?.('atax:write'))
          ? configuredOwner
          : String(p?.ownerSubject || p?.id || configuredOwner).trim();
      const policies = await db.rpc('atax_mcp_backup_policies_list_v1', {
        owner_subject_in: ownerSubject,
      });
      return {
        policies: Array.isArray(policies) ? policies : [],
      };
    }
  ),

  tool(
    'atax_backup_policy_upsert',
    'Create or update an independent 1->N repository backup / mirroring policy. Rejects non-repo targets, self-mirrors, FMRL/*, and ATAX.',
    'atax:write',
    schema(
      {
        policy: { type: 'object' },
      },
      ['policy']
    ),
    async (a, db, p, ctx) => {
      const validation = validateBackupPolicy(a.policy);
      if (!validation.valid) {
        throw new Error(`Invalid backup policy: ${validation.errors.join('; ')}`);
      }
      const configuredOwner = String(ctx?.env?.MCP_OWNER_SUBJECT || '').trim();
      const ownerSubject =
        configuredOwner &&
        (p?.isOwner === true ||
          p?.role === 'owner' ||
          p?.scopes?.includes?.('atax:admin') ||
          p?.scopes?.includes?.('atax:write'))
          ? configuredOwner
          : String(p?.ownerSubject || p?.id || configuredOwner).trim();
      const saved = await db.rpc('atax_mcp_backup_policy_upsert_v1', {
        owner_subject_in: ownerSubject,
        policy_in: validation.policy,
      });
      return {
        canonical_source_locked: true,
        independent_from_ci_routing: true,
        policy: saved,
      };
    }
  ),

  tool(
    'atax_backup_policy_delete',
    'Delete a configured repository backup / mirroring policy.',
    'atax:write',
    schema(
      {
        policy_id: { type: 'string', minLength: 36, maxLength: 36 },
      },
      ['policy_id']
    ),
    async (a, db, p, ctx) => {
      const configuredOwner = String(ctx?.env?.MCP_OWNER_SUBJECT || '').trim();
      const ownerSubject =
        configuredOwner &&
        (p?.isOwner === true ||
          p?.role === 'owner' ||
          p?.scopes?.includes?.('atax:admin') ||
          p?.scopes?.includes?.('atax:write'))
          ? configuredOwner
          : String(p?.ownerSubject || p?.id || configuredOwner).trim();
      await db.rpc('atax_mcp_backup_policy_delete_v1', {
        owner_subject_in: ownerSubject,
        policy_id_in: a.policy_id,
      });
      return { ok: true, deleted_policy_id: a.policy_id };
    }
  ),

  tool(
    'atax_backup_sync',
    'Execute an independent repository backup sync check/trigger (1 canonical source -> 0..N destinations) and verify destination SHAs and visibility policies without exposing credentials.',
    'atax:write',
    schema({
      policy_id: { type: 'string', minLength: 36, maxLength: 36 },
      policy: { type: 'object' },
    }),
    async (a, db, p, ctx) => {
      const configuredOwner = String(ctx?.env?.MCP_OWNER_SUBJECT || '').trim();
      const ownerSubject =
        configuredOwner &&
        (p?.isOwner === true ||
          p?.role === 'owner' ||
          p?.scopes?.includes?.('atax:admin') ||
          p?.scopes?.includes?.('atax:write'))
          ? configuredOwner
          : String(p?.ownerSubject || p?.id || configuredOwner).trim();
      let targetPolicy = a.policy;
      if (a.policy_id) {
        const list = await db.rpc('atax_mcp_backup_policies_list_v1', { owner_subject_in: ownerSubject });
        targetPolicy = (Array.isArray(list) ? list : []).find((x) => x.id === a.policy_id);
        if (!targetPolicy) throw new Error('Backup policy not found');
      }
      if (!targetPolicy) throw new Error('Provide policy_id or inline policy');
      const validation = validateBackupPolicy(targetPolicy);
      if (!validation.valid) throw new Error(`Invalid backup policy: ${validation.errors.join('; ')}`);

      const creds = new Map();
      const endpoints = [validation.policy.source, ...validation.policy.destinations];
      for (const ep of endpoints) {
        const key = `${ep.provider}:${ep.alias}`;
        if (!creds.has(key)) {
          const entry = resolveUnifiedCredential(ctx.env, p, ep.provider, ep.alias);
          creds.set(key, entry);
        }
      }
      const result = await executeBackupSync(validation.policy, creds, ctx.fetcher);
      if (validation.policy.id && db && typeof db.rpc === 'function') {
        try {
          await db.rpc('atax_mcp_backup_run_record_v1', {
            owner_subject_in: ownerSubject,
            policy_id_in: validation.policy.id,
            run_in: result,
          });
        } catch {}
      }
      return result;
    }
  ),

  tool(
    'atax_ci_run',
    'Route and dispatch CI/CD strictly in order: A. local runtime -> B. eligible external CI (CircleCI/Azure/GitLab/Bitbucket) -> C. GitHub Actions where permitted -> D. disposable FMRL-* bridge as LAST RESORT.',
    'atax:write',
    schema({
      repository: { type: 'string', maxLength: 256 },
      ref: { type: 'string', maxLength: 120 },
      branch: { type: 'string', maxLength: 120 },
      visibility: { type: 'string', enum: ['public', 'private'] },
      source_provider: { type: 'string', maxLength: 64 },
      workflow: { type: 'string', maxLength: 160 },
      project: { type: 'string', maxLength: 160 },
      definition_id: { type: 'integer', minimum: 1, maximum: 10000000 },
      event: { type: 'string', enum: ['push', 'pull_request', 'workflow_dispatch'] },
      mode: { type: 'string', enum: ['direct', 'workflow', 'repair', 'artifact'] },
      runner_os: { type: 'string', enum: ['ubuntu-latest', 'macos-15', 'macos-15-intel', 'macos-14'] },
      pipeline_parameters: { type: 'object' },
      local_runtime_available: { type: 'boolean' },
      local_runtime_authorized: { type: 'boolean' },
      local_runtime_sufficient: { type: 'boolean' },
      require_remote_evidence: { type: 'boolean' },
      allow_direct_private_github_actions: { type: 'boolean' },
      force_fmrl: { type: 'boolean', description: 'Requests FMRL consideration only after non-FMRL evaluation; NEVER bypasses user approval or account selection.' },
      interactive_client: { type: 'boolean', description: 'Set false for non-interactive clients (fails closed if only FMRL remains).' },
      fmrl_authorization: { type: 'object', description: 'Workload-bound two-stage FMRL user authorization envelope (decision, approval_id, workload_fingerprint, expires_at, selected_host_account, optional source_account_authorization).' },
      preferred_providers: { type: 'array', items: { type: 'string', maxLength: 64 }, maxItems: 20 },
      fmrl_account: { type: 'string', maxLength: 48 },
      source_account: { type: 'string', maxLength: 48 },
      command: { type: 'string', maxLength: 4000 },
      resolve_identities: { type: 'boolean' },
      explicit_account: {
        type: 'object',
        properties: {
          provider: { type: 'string', maxLength: 64 },
          alias: { type: 'string', maxLength: 48 },
        },
        required: ['provider', 'alias'],
        additionalProperties: false,
      },
    }),
    async (a, db, p, ctx) => {
      const usageRows = await safeLoadUsageRows(db, p);
      let accounts = buildUnifiedAccounts(ctx.env, p, usageRows);
      if (a.resolve_identities && ctx.fetcher) {
        accounts = await resolveCiAccountIdentities(accounts, {
          fetcher: ctx.fetcher,
          resolveCredentialFn: (prov, alias) => resolveUnifiedCredential(ctx.env, p, prov, alias),
          resolveMissing: true,
        });
      }
      const req = toRouterRequest({ ...a, capability: 'ci_cd' });
      const preDecision = allocateCiExecution(accounts, req);

      if (preDecision.tier === 'D_FMRL_LAST_RESORT' && preDecision.selected) {
        if (!p.scopes?.has('atax:fmrl:execute') && !p.scopes?.has('atax:admin')) {
          throw new Error('atax:fmrl:execute scope required for disposable FMRL last-resort fallback');
        }
        const repo = String(a.repository || '').trim();
        if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) || /\/ATAX$/i.test(repo)) {
          throw new Error('FMRL requires a valid non-ATAX owner/name repository');
        }
        if (!/^[0-9a-f]{40}$/.test(String(a.ref || ''))) {
          throw new Error('FMRL requires exact 40-character lowercase target commit SHA');
        }
      }

      const result = await executeCiWithFailover({
        accounts,
        request: {
          ...req,
          repository: a.repository,
          ref: a.ref,
          branch: a.branch,
          workflow: a.workflow,
          project: a.project,
          definitionId: a.definition_id,
          event: a.event,
          mode: a.mode,
          runner_os: a.runner_os,
          sourceAccount: a.source_account,
          command: a.command,
          parameters: a.pipeline_parameters,
          owner: ctx.env.MCP_GITHUB_OWNER,
          db,
        },
        resolveCredential: (prov, alias) => resolveUnifiedCredential(ctx.env, p, prov, alias),
        fetcher: ctx.fetcher,
      });

      if (result.tier === 'A_LOCAL_RUNTIME') {
        return {
          tier: result.tier,
          execution_mode: result.execution_mode,
          ci_execution_provider: result.ci_execution_provider,
          fmrl_workspace_account: null,
          fmrl_used: false,
          provider: 'local_runtime',
          account: null,
          capability: 'ci_cd',
          weight: 100,
          reason: result.reason,
          candidates: (result.candidates || []).map(summarizeCandidate),
          attempts: result.attempts || [],
          failover_used: false,
          next: 'Execute build/lint/test commands in your authorized local container runtime and record evidence directly.',
        };
      }

      if (!result.ok || !result.selected) {
        return {
          tier: result.tier,
          execution_mode: result.execution_mode,
          ci_execution_provider: result.ci_execution_provider,
          fmrl_status: result.fmrl_status || null,
          requires_user_decision: Boolean(result.requires_user_decision),
          fmrl_prompt: result.fmrl_prompt || null,
          eligible_fmrl_host_accounts: result.eligible_fmrl_host_accounts || [],
          fmrl_authorization: result.fmrl_authorization || null,
          fmrl_workspace_account: result.fmrl_workspace_account,
          fmrl_used: Boolean(result.fmrl_used),
          provider: null,
          account: null,
          capability: 'ci_cd',
          weight: 0,
          reason: result.reason,
          candidates: (result.candidates || []).map(summarizeCandidate),
          attempts: result.attempts || [],
          failover_used: Boolean(result.failover_used),
          error: result.error || 'NO_ELIGIBLE_CI_PROVIDER',
        };
      }

      const dispatch = result.execution;
      await safeRecordExecution(db, p, {
        router_kind: 'ci_cd',
        capability: 'ci_cd',
        tier: result.tier,
        execution_mode: result.execution_mode,
        provider: result.selected.provider,
        alias: result.selected.alias,
        execution_id: dispatch.execution_id || dispatch.request_id || dispatch.external_run_id || null,
        external_run_id: dispatch.external_run_id ? String(dispatch.external_run_id) : null,
        status: dispatch.status || dispatch.state || 'dispatched',
        weight: result.selected.weight ?? null,
        reason: result.reason,
        estimated_usage: {
          unit: result.selected.unit || 'units',
          remaining_before: result.selected.remaining_native_quota ?? null,
        },
        evidence: dispatch,
      });

      return {
        tier: result.tier,
        execution_mode: result.execution_mode,
        ci_execution_provider: result.ci_execution_provider,
        fmrl_status: result.fmrl_status || 'normal_provider_execution',
        requires_user_decision: false,
        fmrl_workspace_account: result.fmrl_workspace_account,
        fmrl_used: result.fmrl_used,
        provider: result.selected.provider,
        account: result.selected.alias,
        capability: 'ci_cd',
        weight: result.selected.weight,
        remaining_native_quota: result.selected.remaining_native_quota,
        unit: result.selected.unit,
        reset: result.selected.reset_at,
        reason: result.reason,
        execution: dispatch,
        attempts: result.attempts,
        failover_used: result.failover_used,
        candidates: (result.candidates || []).map(summarizeCandidate),
      };
    }
  ),

  tool(
    'atax_ci_inspect',
    'Inspect remote CI execution status and cleanup/verification state without exposing credentials.',
    'atax:read',
    schema(
      {
        provider: { type: 'string', minLength: 2, maxLength: 64 },
        account: { type: 'string', maxLength: 48 },
        execution_id: { type: 'string', maxLength: 160 },
        external_run_id: { type: 'string', maxLength: 160 },
        repository: { type: 'string', maxLength: 256 },
        project: { type: 'string', maxLength: 160 },
        pool_repository: { type: 'string', maxLength: 256 },
        tier: { type: 'string', maxLength: 64 },
      },
      ['provider']
    ),
    async (a, db, p, ctx) => {
      const cred = resolveUnifiedCredential(ctx.env, p, a.provider, a.account);
      return inspectRemoteCi(
        {
          provider: a.provider,
          alias: cred.alias,
          execution_id: a.execution_id || a.external_run_id,
          external_run_id: a.external_run_id || a.execution_id,
          repository: a.repository,
          project: a.project,
          pool_repository: a.pool_repository,
          tier: a.tier,
          db,
        },
        cred,
        ctx.fetcher
      );
    }
  ),

  tool(
    'atax_compute_request',
    'Validate a normalized ComputeRequestContract and select the highest-weight eligible account across compute, containers, functions, VM, cloud shell, and inference providers.',
    'atax:write',
    schema({
      capability: { type: 'string', maxLength: 64 },
      runtime: { type: 'string', maxLength: 64 },
      os: { type: 'string', maxLength: 64 },
      architecture: { type: 'string', maxLength: 32 },
      cpu: { type: 'number', minimum: 0.1, maximum: 256 },
      memory_mb: { type: 'integer', minimum: 64, maximum: 1048576 },
      disk_mb: { type: 'integer', minimum: 64, maximum: 10485760 },
      persistent_storage_mb: { type: 'integer', minimum: 0, maximum: 10485760 },
      network: { type: 'string', maxLength: 64 },
      timeout_seconds: { type: 'integer', minimum: 1, maximum: 86400 },
      persistence_required: { type: 'boolean' },
      secrets_required: { type: 'boolean' },
      repository_source_required: { type: 'boolean' },
      artifacts_required: { type: 'boolean' },
      concurrency: { type: 'integer', minimum: 1, maximum: 200 },
      region: { type: 'string', maxLength: 64 },
      preferred_providers: { type: 'array', items: { type: 'string', maxLength: 64 }, maxItems: 20 },
      explicit_account: {
        type: 'object',
        properties: {
          provider: { type: 'string', maxLength: 64 },
          alias: { type: 'string', maxLength: 48 },
        },
        required: ['provider', 'alias'],
        additionalProperties: false,
      },
    }),
    async (a, db, p, ctx) => {
      const usageRows = await safeLoadUsageRows(db, p);
      const accounts = buildUnifiedAccounts(ctx.env, p, usageRows);
      const decision = await routeFernaComputeViaGravity(accounts, toRouterRequest(a));
      if (decision.selected) {
        await safeRecordExecution(db, p, {
          router_kind: 'compute',
          capability: decision.capability,
          tier: 'COMPUTE_GRAVITY',
          execution_mode: decision.selected.provider === 'google_cloud' ? 'cloud_shell_or_gcp' : 'provider_compute',
          provider: decision.selected.provider,
          alias: decision.selected.alias,
          status: 'selected',
          weight: decision.selected.weight,
          reason: decision.selected.reason,
          estimated_usage: {
            unit: decision.selected.unit,
            remaining_before: decision.selected.remaining_native_quota,
          },
          evidence: { contract: decision.contractValidated },
        });
      }
      return {
        capability: decision.capability,
        contract: decision.contractValidated,
        selected: summarizeCandidate(decision.selected),
        candidates: decision.candidates.map(summarizeCandidate),
        evaluated_at: decision.evaluatedAt,
      };
    }
  ),

  tool(
    'atax_account_rotate_select',
    'Select the optimal quota-rotated provider account and ordered failover chain for a capability (inference, ci_cd, compute, deploy, cloud_shell, storage, repository) with operate/provision eligibility and resource-to-account affinity.',
    'atax:read',
    schema(
      {
        capability: { type: 'string', minLength: 2, maxLength: 64, description: 'Canonical capability (e.g. inference, ci_cd, compute, deploy, cloud_shell, storage, repository)' },
        provider: { type: 'string', maxLength: 64, description: 'Optional single provider filter (e.g. google, cloudflare, github, groq)' },
        allowed_providers: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 64 }, description: 'Optional provider pool allowlist' },
        preferred_providers: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 64 }, description: 'Optional provider preference order' },
        operation_class: { type: 'string', enum: ['operate', 'provision'], description: 'Use operate for normal API/SQL/read/invoke calls; provision for creating new projects/instances (default operate)' },
        resource_key: { type: 'string', maxLength: 240, description: 'Optional owned resource identifier (e.g. dinilmusick/ATAX or worker:atax) for affinity pinning' },
      },
      ['capability'],
    ),
    async (a, db, p, ctx) => {
      const usageRows = await safeLoadUsageRows(db, p);
      const accounts = buildUnifiedAccounts(ctx.env, p, usageRows);
      const plan = await routeCapabilityViaGravity(accounts, String(a.capability).trim().toLowerCase(), {
        provider: a.provider || null,
        allowedProviders: a.allowed_providers || null,
        preferredProviders: a.preferred_providers || null,
        operationClass: a.operation_class || 'operate',
        resourceKey: a.resource_key || null,
      });
      return {
        capability: plan.capability,
        operation_class: plan.operationClass,
        affinity_hit: plan.affinityHit,
        selected: summarizeCandidate(plan.selected),
        failover_chain: plan.failoverChain.slice(0, 8).map(summarizeCandidate),
        ineligible_accounts: plan.ineligibleAccounts,
        evaluated_at: plan.evaluatedAt,
      };
    }
  ),

  tool(
    'atax_capability_intent_resolve',
    'One-shot semantic capability resolver across Supabase ledger capabilities (standardized capability endpoints) and canvas attached capabilities. Ranks matches in high-D semantic space and attaches the quota-rotated best provider account and failover chain.',
    'atax:read',
    schema(
      {
        intent: { type: 'string', minLength: 2, maxLength: 500, description: 'Natural-language task intent or capability query' },
        domain_tags: { type: 'array', maxItems: 16, items: { type: 'string', maxLength: 80 }, description: 'Optional explicit domain tags' },
        operation_class: { type: 'string', enum: ['operate', 'provision'], description: 'Operation class for account rotation (default operate)' },
        limit: { type: 'integer', minimum: 1, maximum: 15, description: 'Max capability matches (default 5)' },
      },
      ['intent'],
    ),
    async (a, db, p, ctx) => {
      const usageRows = await safeLoadUsageRows(db, p);
      const accounts = buildUnifiedAccounts(ctx.env, p, usageRows);
      const queryTags = Array.from(
        new Set([...(a.domain_tags || []), ...extractTagsFromText(a.intent, 8)].filter(Boolean)),
      );
      const limit = Number.isFinite(Number(a.limit)) ? Number(a.limit) : 5;
      const opClass = a.operation_class || 'operate';

      // Load all capabilities exclusively from the Supabase ledger (zero hardcoded capabilities)
      const catalog = [];
      let dbCaps = [];
      let dbEndpoints = [];
      if (db && typeof db.request === 'function') {
        try {
          const rows = await db.request('capabilities?select=id,slug,name,description,status,metadata&limit=500');
          if (Array.isArray(rows)) dbCaps = rows;
        } catch {}
        try {
          const epRows = await db.request(
            'capability_endpoints?select=id,capability_id,slug,name,endpoint_role,skill_md,rules_md,execution_kind,execution_target&limit=2000'
          );
          if (Array.isArray(epRows)) dbEndpoints = epRows;
        } catch {}
      }
      const endpointsByCapId = new Map();
      for (const ep of dbEndpoints) {
        const cid = String(ep.capability_id || '');
        if (!cid) continue;
        const list = endpointsByCapId.get(cid) || [];
        list.push(ep);
        endpointsByCapId.set(cid, list);
      }
      const seen = new Set();
      for (const cap of mergeCapabilitiesWithStore(dbCaps)) {
        const slug = String(cap.slug || cap.id);
        if (!slug || seen.has(slug)) continue;
        seen.add(slug);
        const capMeta = cap.metadata && typeof cap.metadata === 'object' ? cap.metadata : {};
        const capEps = endpointsByCapId.get(String(cap.id || '')) || cap.endpoints || [];
        const defEp = capEps.find((e) => e.endpoint_role === 'definition' || e.endpointRole === 'definition' || e.slug === 'definition');
        const skillText = String(defEp?.skill_md || defEp?.skillMd || cap.description || '');
        const providers = Array.isArray(capMeta.providers) ? capMeta.providers.map(String) : [];
        const routingCap =
          typeof capMeta.routing_capability === 'string' && capMeta.routing_capability.trim()
            ? capMeta.routing_capability.trim()
            : slug === 'ci' || slug === 'ci-cd' || slug === 'fmrl-cloud-dev'
              ? 'ci_cd'
              : CANONICAL_CAPABILITIES.includes(slug.replace(/-/g, '_'))
                ? slug.replace(/-/g, '_')
                : 'compute';
        catalog.push({
          source: 'supabase_ledger',
          id: String(cap.id || slug),
          slug,
          name: String(cap.name || slug),
          description: skillText,
          routingCapability: routingCap,
          providers,
          endpointCount: capEps.length,
          domainTags: Array.from(
            new Set([
              slug,
              routingCap.replace(/_/g, '-'),
              ...extractTagsFromText(`${cap.name || ''} ${slug} ${skillText} ${providers.join(' ')}`, 10),
            ])
          ),
        });
      }
      for (const ac of getBrainState().attachedCapabilities || []) {
        if (!ac || ac.kind !== 'capability') continue;
        const slug = String(ac.targetSlug || ac.targetId || '');
        if (!slug || seen.has(slug)) continue;
        seen.add(slug);
        catalog.push({
          source: 'attached_capability',
          id: String(ac.targetId || ac.id),
          slug,
          name: String(ac.title || slug),
          description: String(ac.description || ''),
          routingCapability: 'compute',
          providers: [],
          domainTags: extractTagsFromText(`${ac.title || ''} ${slug} ${ac.description || ''}`, 8),
        });
      }

      const intentLower = String(a.intent || '').toLowerCase();
      const intentTokens = intentLower.replace(/[^a-z0-9]+/g, ' ').split(/\s+/).filter((t) => t.length >= 2);
      const scored = catalog
        .map((item) => {
          const cmp = tagSimilarity(queryTags, item.domainTags);
          const hay = `${item.name} ${item.slug} ${item.description} ${item.domainTags.join(' ')}`.toLowerCase();
          const lexical = intentTokens.length > 0
            ? intentTokens.filter((t) => hay.includes(t)).length / intentTokens.length
            : 0;
          const score = Number(Math.min(1, cmp.similarity * 0.65 + lexical * 0.35).toFixed(4));
          return { item, cmp, score };
        })
        .filter((x) => x.score >= 0.12)
        .sort((x, y) => y.score - x.score || x.item.name.localeCompare(y.item.name))
        .slice(0, limit);

      const ranked = await Promise.all(
        scored.map(async ({ item, cmp, score }) => {
          const rotation = await routeCapabilityViaGravity(accounts, item.routingCapability, { operationClass: opClass });
          return {
            source: item.source,
            id: item.id,
            slug: item.slug,
            name: item.name,
            description: item.description,
            score,
            domainSimilarity: cmp.similarity,
            sharedTags: cmp.sharedTags,
            routingCapability: item.routingCapability,
            routedAccount: summarizeCandidate(rotation.selected),
            failoverCount: Math.max(0, rotation.failoverChain.length - 1),
          };
        }),
      );

      return {
        operation: 'atax_capability_intent_resolve',
        intent: a.intent,
        queryTags,
        totalCatalogEvaluated: catalog.length,
        matches: ranked,
      };
    }
  ),

  tool(
    'atax_capability_fmrl_plan',
    'Build a deterministic cloud-first, scarcity-tiered FMRL development workspace plan: Tier 1 abundant CI/serverless for standard CI & previews, Tier 2 cloud sandboxes (Daytona/Modal/E2B/Blaxel/Fly/Northflank/Railway) for interactive CLI/sandbox tasks, Tier 3 scarce interactive cloud (Codespaces/Cloud Shell/Oracle VM) sparingly, and Tier 4 local compute minimized to fallback or explicit requires_local_only tasks.',
    'atax:read',
    schema({
      repository: { type: 'string', maxLength: 256, description: 'Target repository owner/name (e.g. dinilmusick/ATAX)' },
      branch: { type: 'string', maxLength: 120, description: 'Target branch name (default main)' },
      ref: { type: 'string', maxLength: 64, description: 'Optional exact commit SHA' },
      visibility: { type: 'string', enum: ['public', 'private'], description: 'Repository visibility (default private)' },
      source_provider: { type: 'string', maxLength: 64, description: 'VCS source provider (default github)' },
      workload_type: { type: 'string', enum: ['auto', 'ci_standard', 'local_machine_cli'], description: 'Workload class: ci_standard (CI providers only), local_machine_cli (online local workers first, Codespaces fallback), or auto (default)' },
      requires_local_machine: { type: 'boolean', description: 'Set true when the task requires an interactive CLI/coding workspace (cloud-first: Tier 2 sandboxes -> Tier 3 scarce cloud -> Tier 4 local fallback)' },
      requires_local_only: { type: 'boolean', description: 'Set true ONLY when the task strictly requires local machine access (native macOS/hardware/local disk); pins Tier 4 local_daemon' },
      required_capabilities: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 64 }, description: 'Optional required local worker capabilities (e.g. git, node, docker)' },
      required_platform: { type: 'string', maxLength: 32, description: 'Optional required OS platform (e.g. darwin, macos, linux)' },
      required_arch: { type: 'string', maxLength: 32, description: 'Optional required CPU architecture (e.g. x64, arm64)' },
      allow_busy_local_worker_queue: { type: 'boolean', description: 'Allow queueing behind a busy online local worker before falling back to Codespaces (default true)' },
      force_codespaces: { type: 'boolean', description: 'Explicit override to force GitHub Codespaces even when an online local worker is available (default false)' },
      preview_url: { type: 'string', maxLength: 2048, description: 'Optional deployed preview URL for headless browser debugging' },
      required_secret_keys: { type: 'array', maxItems: 50, items: { type: 'string', maxLength: 120 }, description: 'Optional non-secret env var keys to include in account-agnostic failover sync contract' },
      preferred_ci_providers: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 64 } },
      preferred_preview_providers: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 64 } },
      preferred_db_providers: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 64 } },
      preferred_workspace_providers: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 64 } },
      preferred_debug_providers: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 64 } },
      preferred_inference_providers: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 64 } },
    }),
    async (a, db, p, ctx) => {
      const [usageRows, localWorkers] = await Promise.all([
        safeLoadUsageRows(db, p),
        createLocalWorkerStore(ctx.env, ctx.fetcher).listWorkers().catch(() => []),
      ]);
      const accounts = buildUnifiedAccounts(ctx.env, p, usageRows);
      return buildFmrlCloudWorkspacePlan(accounts, {
        repository: a.repository || null,
        branch: a.branch || 'main',
        ref: a.ref || null,
        visibility: a.visibility || 'private',
        sourceProvider: a.source_provider || 'github',
        previewUrl: a.preview_url || null,
        localWorkers,
        workloadType: a.workload_type || 'auto',
        requiresLocalMachine: Boolean(a.requires_local_machine),
        requiresLocalOnly: Boolean(a.requires_local_only),
        ...(Array.isArray(a.required_capabilities) ? { requiredCapabilities: a.required_capabilities } : {}),
        ...(a.required_platform ? { requiredPlatform: a.required_platform } : {}),
        ...(a.required_arch ? { requiredArch: a.required_arch } : {}),
        ...(typeof a.allow_busy_local_worker_queue === 'boolean' ? { allowBusyLocalWorkerQueue: a.allow_busy_local_worker_queue } : {}),
        forceCodespaces: Boolean(a.force_codespaces),
        ...(Array.isArray(a.required_secret_keys) ? { requiredSecretKeys: a.required_secret_keys } : {}),
        ...(Array.isArray(a.preferred_ci_providers) ? { preferredCiProviders: a.preferred_ci_providers } : {}),
        ...(Array.isArray(a.preferred_preview_providers) ? { preferredPreviewProviders: a.preferred_preview_providers } : {}),
        ...(Array.isArray(a.preferred_db_providers) ? { preferredDbProviders: a.preferred_db_providers } : {}),
        ...(Array.isArray(a.preferred_workspace_providers) ? { preferredWorkspaceProviders: a.preferred_workspace_providers } : {}),
        ...(Array.isArray(a.preferred_debug_providers) ? { preferredDebugProviders: a.preferred_debug_providers } : {}),
        ...(Array.isArray(a.preferred_inference_providers) ? { preferredInferenceProviders: a.preferred_inference_providers } : {}),
      });
    }
  ),

  tool(
    'atax_capability_fmrl_orchestrate',
    'Execute a closed-loop cloud-first, scarcity-tiered FMRL development cycle: builds the 5-plane plan (minimizing local compute unless requires_local_only is true), optionally refreshes stale/unavailable provider quotas in parallel, and optionally dispatches CI with automatic failover.',
    'atax:write',
    schema({
      mode: { type: 'string', enum: ['plan', 'preflight_refresh', 'dispatch_ci'], description: 'Orchestration mode (default plan)' },
      repository: { type: 'string', maxLength: 256, description: 'Target repository owner/name (e.g. dinilmusick/ATAX)' },
      branch: { type: 'string', maxLength: 120, description: 'Target branch name (default main)' },
      ref: { type: 'string', maxLength: 64, description: 'Optional exact commit SHA' },
      visibility: { type: 'string', enum: ['public', 'private'], description: 'Repository visibility (default private)' },
      source_provider: { type: 'string', maxLength: 64, description: 'VCS source provider (default github)' },
      workload_type: { type: 'string', enum: ['auto', 'ci_standard', 'local_machine_cli'], description: 'Workload class (default auto)' },
      requires_local_machine: { type: 'boolean', description: 'Set true when the task requires an interactive CLI/coding workspace (cloud-first)' },
      requires_local_only: { type: 'boolean', description: 'Set true ONLY when the task strictly requires local machine hardware/disk access' },
      required_capabilities: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 64 } },
      required_platform: { type: 'string', maxLength: 32 },
      required_arch: { type: 'string', maxLength: 32 },
      allow_busy_local_worker_queue: { type: 'boolean' },
      force_codespaces: { type: 'boolean' },
      workflow: { type: 'string', maxLength: 160, description: 'Optional CI workflow filename' },
      fmrl_account: { type: 'string', maxLength: 48, description: 'Optional healthy GitHub host account alias for FMRL pool execution' },
      source_account: { type: 'string', maxLength: 48, description: 'Optional GitHub source account alias with clone access to the private repository' },
      runner_os: { type: 'string', enum: ['ubuntu-latest', 'macos-15', 'macos-15-intel', 'macos-14'], description: 'Optional FMRL runner OS' },
      force_fmrl: { type: 'boolean', description: 'Requests FMRL consideration only after non-FMRL evaluation; NEVER bypasses user approval or account selection.' },
      interactive_client: { type: 'boolean', description: 'Set false for non-interactive clients (fails closed if only FMRL remains).' },
      fmrl_authorization: { type: 'object', description: 'Workload-bound two-stage FMRL user authorization envelope.' },
      ci_mode: { type: 'string', enum: ['direct', 'workflow'], description: 'Optional FMRL CI mode (direct or workflow)' },
      command: { type: 'string', maxLength: 4000, description: 'Optional secret-bound command for FMRL direct mode' },
      preview_url: { type: 'string', maxLength: 2048, description: 'Optional preview URL for headless browser verification' },
      required_secret_keys: { type: 'array', maxItems: 50, items: { type: 'string', maxLength: 120 } },
      refresh_stale_quotas: { type: 'boolean', description: 'Refresh stale/unavailable quota snapshots before routing' },
    }),
    async (a, db, p, ctx) => {
      const [usageRows, localWorkers] = await Promise.all([
        safeLoadUsageRows(db, p),
        createLocalWorkerStore(ctx.env, ctx.fetcher).listWorkers().catch(() => []),
      ]);
      const accounts = buildUnifiedAccounts(ctx.env, p, usageRows);
      const mode = a.mode || 'plan';
      return executeFmrlClosedLoop({
        accounts,
        mode,
        repository: a.repository || null,
        branch: a.branch || 'main',
        ref: a.ref || null,
        visibility: a.visibility || 'private',
        sourceProvider: a.source_provider || 'github',
        workloadType: a.workload_type || 'auto',
        requiresLocalMachine: Boolean(a.requires_local_machine),
        requiresLocalOnly: Boolean(a.requires_local_only),
        ...(Array.isArray(a.required_capabilities) ? { requiredCapabilities: a.required_capabilities } : {}),
        ...(a.required_platform ? { requiredPlatform: a.required_platform } : {}),
        ...(a.required_arch ? { requiredArch: a.required_arch } : {}),
        ...(typeof a.allow_busy_local_worker_queue === 'boolean' ? { allowBusyLocalWorkerQueue: a.allow_busy_local_worker_queue } : {}),
        forceCodespaces: Boolean(a.force_codespaces),
        localWorkers,
        workflow: a.workflow || null,
        fmrlAccount: a.fmrl_account || null,
        sourceAccount: a.source_account || null,
        runnerOs: a.runner_os || null,
        forceFmrl: Boolean(a.force_fmrl),
        fmrlAuthorization: a.fmrl_authorization || null,
        interactiveClient: a.interactive_client !== false,
        ciMode: a.ci_mode || null,
        command: a.command || null,
        previewUrl: a.preview_url || null,
        requiredSecretKeys: Array.isArray(a.required_secret_keys) ? a.required_secret_keys : [],
        refreshStaleQuotas: a.refresh_stale_quotas ?? mode === 'preflight_refresh',
        refreshUsageFn: ctx.fetcher
          ? async (acc) => {
              const entry = resolveUnifiedCredential(ctx.env, p, acc.provider, acc.alias);
              const cap = getProviderManifest(acc.provider)?.capabilities?.[0] || 'usage';
              const live = await fetchProviderUsageSnapshot({ ...entry, capability: cap }, ctx.fetcher);
              await safePersistUsage(db, p, acc.provider, acc.alias, live.capability || cap, live);
              return live;
            }
          : null,
        resolveCredential: (prov, alias) => resolveUnifiedCredential(ctx.env, p, prov, alias),
        fetcher: ctx.fetcher,
        db,
        owner: ctx.env?.MCP_GITHUB_OWNER || null,
      });
    }
  ),
];
