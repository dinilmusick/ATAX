/**
 * Hydra Multi-Mirror Lane, Routing Policy & Automatic Provider Onboarding Contract.
 *
 * Pure, runtime-agnostic (Cloudflare Workers + Node + Browser) domain rules:
 *  - Named independent storage lanes: `primary`, `mirror_1`, `mirror_2`, `mirror_3`, ...
 *  - Durable owner-scoped routing policies (with editable defaults matching ATAX spec).
 *  - Explicit live-adapter capability registry (never advertises unsupported transports).
 *  - Cross-lane failure-domain diversity validation (different accounts on the same
 *    provider family do NOT provide provider-outage independence).
 *  - Multi-lane protection evaluation: an asset is `protected` ONLY when `primary` AND
 *    every required enabled mirror lane have an independently verified copy.
 */

export const HYDRA_LANE_KEY_PATTERN = /^(primary|mirror_[1-9][0-9]*)$/;

export const HYDRA_ONBOARDING_BLOCK_REASONS = Object.freeze([
  'missing_resource',
  'insufficient_permission',
  'invalid_credentials',
  'unsupported_adapter',
  'insufficient_capacity',
  'no_matching_lane_policy',
  'provider_unavailable',
  'failure_domain_conflict',
  'awaiting_resource_selection',
  'account_disabled',
  'account_revoked',
]);

export const HYDRA_LIVE_ADAPTER_CAPABILITIES = Object.freeze({
  backblaze_b2: Object.freeze({
    liveAdapterSupported: true,
    transportKind: 's3_compatible',
    supportsDiscovery: true,
    supportsMultipart: true,
    supportsChecksumVerify: true,
    supportsDeleteRestore: true,
  }),
  cloudflare_r2: Object.freeze({
    liveAdapterSupported: true,
    transportKind: 's3_compatible',
    supportsDiscovery: true,
    supportsMultipart: true,
    supportsChecksumVerify: true,
    supportsDeleteRestore: true,
  }),
  tigris: Object.freeze({
    liveAdapterSupported: true,
    transportKind: 's3_compatible',
    supportsDiscovery: true,
    supportsMultipart: true,
    supportsChecksumVerify: true,
    supportsDeleteRestore: true,
  }),
  s3_compatible: Object.freeze({
    liveAdapterSupported: true,
    transportKind: 's3_compatible',
    supportsDiscovery: true,
    supportsMultipart: true,
    supportsChecksumVerify: true,
    supportsDeleteRestore: true,
  }),
  aws_s3: Object.freeze({
    liveAdapterSupported: true,
    transportKind: 's3_compatible',
    supportsDiscovery: true,
    supportsMultipart: true,
    supportsChecksumVerify: true,
    supportsDeleteRestore: true,
  }),
  supabase_db: Object.freeze({
    liveAdapterSupported: true,
    transportKind: 'postgres_backup',
    supportsDiscovery: true,
    supportsMultipart: false,
    supportsChecksumVerify: true,
    supportsDeleteRestore: true,
  }),
  neon: Object.freeze({
    liveAdapterSupported: true,
    transportKind: 'postgres_backup',
    supportsDiscovery: true,
    supportsMultipart: false,
    supportsChecksumVerify: true,
    supportsDeleteRestore: true,
  }),
  postgres: Object.freeze({
    liveAdapterSupported: true,
    transportKind: 'postgres_backup',
    supportsDiscovery: true,
    supportsMultipart: false,
    supportsChecksumVerify: true,
    supportsDeleteRestore: true,
  }),
  github: Object.freeze({
    liveAdapterSupported: true,
    transportKind: 'git_api',
    supportsDiscovery: true,
    supportsMultipart: false,
    supportsChecksumVerify: true,
    supportsDeleteRestore: true,
  }),
  gitlab: Object.freeze({
    liveAdapterSupported: true,
    transportKind: 'git_api',
    supportsDiscovery: true,
    supportsMultipart: false,
    supportsChecksumVerify: true,
    supportsDeleteRestore: true,
  }),
  atax_remote: Object.freeze({
    liveAdapterSupported: true,
    transportKind: 'atax_remote_volume',
    supportsDiscovery: true,
    supportsMultipart: false,
    supportsChecksumVerify: true,
    supportsDeleteRestore: true,
  }),
});

export function getHydraLiveAdapterCapability(provider) {
  const key = String(provider || '').trim().toLowerCase();
  return (
    HYDRA_LIVE_ADAPTER_CAPABILITIES[key] ||
    Object.freeze({
      liveAdapterSupported: false,
      transportKind: 'unsupported',
      supportsDiscovery: false,
      supportsMultipart: false,
      supportsChecksumVerify: false,
      supportsDeleteRestore: false,
    })
  );
}

export function isHydraLiveAdapterSupported(provider) {
  return getHydraLiveAdapterCapability(provider).liveAdapterSupported === true;
}

export const HYDRA_DEFAULT_LANES = Object.freeze([
  Object.freeze({
    laneKey: 'primary',
    laneRole: 'primary',
    laneIndex: 0,
    label: 'Primary Hydrive',
    required: true,
    enabled: true,
    minVerifiedCopies: 1,
    failureDomainPolicy: Object.freeze({
      requireProviderIndependence: true,
      requireDistinctWorker: true,
    }),
  }),
  Object.freeze({
    laneKey: 'mirror_1',
    laneRole: 'mirror',
    laneIndex: 1,
    label: 'Mirror 1',
    required: true,
    enabled: true,
    minVerifiedCopies: 1,
    failureDomainPolicy: Object.freeze({
      requireProviderIndependence: true,
      requireDistinctWorker: true,
    }),
  }),
  Object.freeze({
    laneKey: 'mirror_2',
    laneRole: 'mirror',
    laneIndex: 2,
    label: 'Mirror 2',
    required: false,
    enabled: true,
    minVerifiedCopies: 1,
    failureDomainPolicy: Object.freeze({
      requireProviderIndependence: true,
      requireDistinctWorker: true,
    }),
  }),
]);

/**
 * Initial owner-editable routing policy defaults.
 * These are defaults seeded into durable owner-scoped `hydra_routing_policies`,
 * NEVER hardcoded rules — owners can update them without code changes.
 */
export const HYDRA_DEFAULT_ROUTING_POLICIES = Object.freeze([
  // Object storage (bucket): Primary = Backblaze B2, Mirror 1 = Cloudflare R2, Mirror 2 = Tigris
  Object.freeze({
    category: 'bucket',
    laneKey: 'primary',
    preferredProviders: Object.freeze(['backblaze_b2']),
    allowedProviders: Object.freeze(['backblaze_b2', 'cloudflare_r2', 'tigris', 's3_compatible', 'aws_s3']),
    requiredReplicaCoverage: 1,
    requireProviderIndependence: true,
    requireDistinctFailureDomain: true,
    autoOnboard: true,
    autoBackfill: true,
    priority: 10,
  }),
  Object.freeze({
    category: 'bucket',
    laneKey: 'mirror_1',
    preferredProviders: Object.freeze(['cloudflare_r2']),
    allowedProviders: Object.freeze(['cloudflare_r2', 'tigris', 'backblaze_b2', 's3_compatible', 'aws_s3']),
    requiredReplicaCoverage: 1,
    requireProviderIndependence: true,
    requireDistinctFailureDomain: true,
    autoOnboard: true,
    autoBackfill: true,
    priority: 20,
  }),
  Object.freeze({
    category: 'bucket',
    laneKey: 'mirror_2',
    preferredProviders: Object.freeze(['tigris']),
    allowedProviders: Object.freeze(['tigris', 'cloudflare_r2', 'backblaze_b2', 's3_compatible', 'aws_s3']),
    requiredReplicaCoverage: 1,
    requireProviderIndependence: true,
    requireDistinctFailureDomain: true,
    autoOnboard: true,
    autoBackfill: true,
    priority: 30,
  }),
  // Database: Primary = Supabase, Mirror 1 = Neon, Mirror 2 = independently configured provider
  Object.freeze({
    category: 'database',
    laneKey: 'primary',
    preferredProviders: Object.freeze(['supabase_db']),
    allowedProviders: Object.freeze(['supabase_db', 'neon', 'postgres']),
    requiredReplicaCoverage: 1,
    requireProviderIndependence: true,
    requireDistinctFailureDomain: true,
    autoOnboard: true,
    autoBackfill: true,
    priority: 10,
  }),
  Object.freeze({
    category: 'database',
    laneKey: 'mirror_1',
    preferredProviders: Object.freeze(['neon']),
    allowedProviders: Object.freeze(['neon', 'postgres', 'supabase_db']),
    requiredReplicaCoverage: 1,
    requireProviderIndependence: true,
    requireDistinctFailureDomain: true,
    autoOnboard: true,
    autoBackfill: true,
    priority: 20,
  }),
  Object.freeze({
    category: 'database',
    laneKey: 'mirror_2',
    preferredProviders: Object.freeze(['postgres']),
    allowedProviders: Object.freeze(['postgres', 'neon', 'supabase_db']),
    requiredReplicaCoverage: 1,
    requireProviderIndependence: true,
    requireDistinctFailureDomain: true,
    autoOnboard: true,
    autoBackfill: true,
    priority: 30,
  }),
  // Git: Primary = GitHub, Mirror 1 = GitLab, Mirror 2 = additional Git provider
  Object.freeze({
    category: 'git',
    laneKey: 'primary',
    preferredProviders: Object.freeze(['github']),
    allowedProviders: Object.freeze(['github', 'gitlab']),
    requiredReplicaCoverage: 1,
    requireProviderIndependence: true,
    requireDistinctFailureDomain: true,
    autoOnboard: true,
    autoBackfill: true,
    priority: 10,
  }),
  Object.freeze({
    category: 'git',
    laneKey: 'mirror_1',
    preferredProviders: Object.freeze(['gitlab']),
    allowedProviders: Object.freeze(['gitlab', 'github']),
    requiredReplicaCoverage: 1,
    requireProviderIndependence: true,
    requireDistinctFailureDomain: true,
    autoOnboard: true,
    autoBackfill: true,
    priority: 20,
  }),
  Object.freeze({
    category: 'git',
    laneKey: 'mirror_2',
    preferredProviders: Object.freeze(['bitbucket', 'gitea']),
    allowedProviders: Object.freeze(['bitbucket', 'gitea', 'gitlab', 'github']),
    requiredReplicaCoverage: 1,
    requireProviderIndependence: true,
    requireDistinctFailureDomain: true,
    autoOnboard: true,
    autoBackfill: true,
    priority: 30,
  }),
  // Physical: Primary worker, Mirror 1 independent worker, Mirror 2 additional worker
  Object.freeze({
    category: 'physical',
    laneKey: 'primary',
    preferredProviders: Object.freeze(['atax_remote']),
    allowedProviders: Object.freeze(['atax_remote']),
    requiredReplicaCoverage: 1,
    requireProviderIndependence: true,
    requireDistinctFailureDomain: true,
    autoOnboard: true,
    autoBackfill: true,
    priority: 10,
  }),
  Object.freeze({
    category: 'physical',
    laneKey: 'mirror_1',
    preferredProviders: Object.freeze(['atax_remote']),
    allowedProviders: Object.freeze(['atax_remote']),
    requiredReplicaCoverage: 1,
    requireProviderIndependence: true,
    requireDistinctFailureDomain: true,
    autoOnboard: true,
    autoBackfill: true,
    priority: 20,
  }),
  Object.freeze({
    category: 'physical',
    laneKey: 'mirror_2',
    preferredProviders: Object.freeze(['atax_remote']),
    allowedProviders: Object.freeze(['atax_remote']),
    requiredReplicaCoverage: 1,
    requireProviderIndependence: true,
    requireDistinctFailureDomain: true,
    autoOnboard: true,
    autoBackfill: true,
    priority: 30,
  }),
]);

export function normalizeHydraLaneKey(rawLaneKey, fallbackRole = 'primary') {
  const cleaned = typeof rawLaneKey === 'string' ? rawLaneKey.trim().toLowerCase() : '';
  if (HYDRA_LANE_KEY_PATTERN.test(cleaned)) return cleaned;
  if (cleaned === 'mirror') return 'mirror_1';
  if (cleaned === 'physical_mirror') return 'mirror_2';
  if (fallbackRole === 'mirror') return 'mirror_1';
  if (fallbackRole === 'physical_mirror') return 'mirror_2';
  return 'primary';
}

export function isHydraMirrorLaneKey(laneKey) {
  return typeof laneKey === 'string' && /^mirror_[1-9][0-9]*$/.test(laneKey.trim().toLowerCase());
}

export function parseHydraLaneIndex(laneKey) {
  const normalized = normalizeHydraLaneKey(laneKey);
  if (normalized === 'primary') return 0;
  const m = normalized.match(/^mirror_([1-9][0-9]*)$/);
  return m ? Number(m[1]) : 1;
}

export function laneKeyToLegacyRole(laneKey, category = 'bucket') {
  const normalized = normalizeHydraLaneKey(laneKey);
  if (normalized === 'primary') return 'primary';
  if (category === 'physical' && normalized === 'mirror_2') return 'physical_mirror';
  return 'mirror';
}

export function resolveShardFailureDomainKey(shard) {
  if (!shard || typeof shard !== 'object') return 'unknown';
  if (typeof shard.failureDomainKey === 'string' && shard.failureDomainKey.trim()) {
    return shard.failureDomainKey.trim();
  }
  if (shard.category === 'physical') {
    return `worker:${String(shard.workerId || shard.shardId || 'unknown').trim()}`;
  }
  const family = String(shard.providerFamily || shard.provider || 'unknown').trim().toLowerCase();
  return `provider:${family}`;
}

/**
 * Evaluates cross-lane failure-domain diversity across Primary + all Mirror lanes.
 * Note: two different accounts on the same provider family (e.g. two Backblaze B2 accounts)
 * share the SAME failure domain (`provider:backblaze`) and do NOT satisfy cross-lane
 * provider-outage independence!
 */
export function evaluateMultiLaneFailureDomainDiversity(lanes = [], shards = []) {
  const enabledLanes = (lanes || []).filter((l) => l && l.enabled !== false);
  const activeShards = (shards || []).filter((s) => s && s.enabled !== false);

  const byLane = {};
  const domainToLanes = new Map();
  const violations = [];

  for (const lane of enabledLanes) {
    const laneKey = normalizeHydraLaneKey(lane.laneKey);
    const laneShards = activeShards.filter((s) => normalizeHydraLaneKey(s.laneKey, s.role) === laneKey);
    const domains = new Set();
    const providers = new Set();
    for (const s of laneShards) {
      const fd = resolveShardFailureDomainKey(s);
      domains.add(fd);
      providers.add(String(s.providerFamily || s.provider || '').toLowerCase());
      if (!domainToLanes.has(fd)) domainToLanes.set(fd, new Set());
      domainToLanes.get(fd).add(laneKey);
    }
    byLane[laneKey] = {
      laneKey,
      label: lane.label || laneKey,
      shardCount: laneShards.length,
      failureDomains: Array.from(domains).sort(),
      providerFamilies: Array.from(providers).sort(),
      distinctFailureDomains: domains.size,
    };
  }

  for (const [domain, laneSet] of domainToLanes.entries()) {
    if (laneSet.size > 1) {
      const overlappingLanes = Array.from(laneSet).sort();
      violations.push({
        code: domain.startsWith('worker:') ? 'CROSS_LANE_WORKER_OVERLAP' : 'CROSS_LANE_PROVIDER_OVERLAP',
        failureDomain: domain,
        lanes: overlappingLanes,
        message: `Failure domain "${domain}" is shared across lanes [${overlappingLanes.join(', ')}]. Separate accounts on the same provider do not provide provider-outage independence.`,
      });
    }
  }

  const distinctDomains = domainToLanes.size;
  return {
    diverse: violations.length === 0 && distinctDomains >= Math.min(2, enabledLanes.filter((l) => (byLane[normalizeHydraLaneKey(l.laneKey)]?.shardCount || 0) > 0).length),
    distinctFailureDomains: distinctDomains,
    byLane,
    violations,
  };
}

/**
 * Resolves the target lane for a newly discovered provider account using the owner's
 * persisted routing policies, while enforcing cross-lane failure-domain independence.
 */
export function resolveRoutingPolicyLaneForProvider({
  policies = [],
  lanes = [],
  category,
  provider,
  providerFamily,
  workerId = null,
  existingShards = [],
}) {
  const normProvider = String(provider || '').trim().toLowerCase();
  const normFamily = String(providerFamily || normProvider).trim().toLowerCase();
  const candidateDomain = category === 'physical' ? `worker:${workerId || 'unknown'}` : `provider:${normFamily}`;

  const enabledLaneKeys = new Set(
    (lanes || [])
      .filter((l) => l && l.enabled !== false)
      .map((l) => normalizeHydraLaneKey(l.laneKey))
  );

  const catPolicies = (policies || [])
    .filter((p) => p && p.category === category && p.autoOnboard !== false)
    .filter((p) => enabledLaneKeys.size === 0 || enabledLaneKeys.has(normalizeHydraLaneKey(p.laneKey)))
    .sort((a, b) => Number(a.priority ?? 100) - Number(b.priority ?? 100));

  const activeShards = (existingShards || []).filter((s) => s && s.enabled !== false && s.category === category);

  const hasConflictInOtherLanes = (targetLaneKey) => {
    for (const s of activeShards) {
      const shardLane = normalizeHydraLaneKey(s.laneKey, s.role);
      if (shardLane === targetLaneKey) continue;
      if (resolveShardFailureDomainKey(s) === candidateDomain) {
        return {
          conflict: true,
          conflictingLaneKey: shardLane,
          conflictingShardId: s.shardId,
        };
      }
    }
    return { conflict: false, conflictingLaneKey: null, conflictingShardId: null };
  };

  // Pass 1: exact preferred provider match
  for (const pol of catPolicies) {
    const laneKey = normalizeHydraLaneKey(pol.laneKey);
    const preferred = Array.isArray(pol.preferredProviders)
      ? pol.preferredProviders.map((x) => String(x).toLowerCase())
      : [];
    if (!preferred.includes(normProvider)) continue;
    if (pol.requireDistinctFailureDomain !== false) {
      const c = hasConflictInOtherLanes(laneKey);
      if (c.conflict) {
        return {
          matched: false,
          laneKey: null,
          policyId: pol.policyId || null,
          reasonCode: 'failure_domain_conflict',
          reasonDetail: `Provider "${normProvider}" (${candidateDomain}) already occupies lane "${c.conflictingLaneKey}" and cannot also be assigned to "${laneKey}" without violating failure-domain independence.`,
        };
      }
    }
    return {
      matched: true,
      laneKey,
      policyId: pol.policyId || null,
      matchType: 'preferred',
      reasonCode: null,
      reasonDetail: `Matched preferred routing policy for ${category}/${laneKey}.`,
    };
  }

  // Pass 2: allowed provider fallback (preferring lanes with no shards yet, then lowest priority)
  const allowedMatches = catPolicies.filter((pol) => {
    const allowed = Array.isArray(pol.allowedProviders)
      ? pol.allowedProviders.map((x) => String(x).toLowerCase())
      : [];
    return allowed.includes(normProvider);
  });

  // Sort empty lanes first so new independent providers populate unassigned mirror lanes
  allowedMatches.sort((a, b) => {
    const aCount = activeShards.filter((s) => normalizeHydraLaneKey(s.laneKey, s.role) === normalizeHydraLaneKey(a.laneKey)).length;
    const bCount = activeShards.filter((s) => normalizeHydraLaneKey(s.laneKey, s.role) === normalizeHydraLaneKey(b.laneKey)).length;
    if ((aCount === 0) !== (bCount === 0)) return aCount === 0 ? -1 : 1;
    return Number(a.priority ?? 100) - Number(b.priority ?? 100);
  });

  for (const pol of allowedMatches) {
    const laneKey = normalizeHydraLaneKey(pol.laneKey);
    if (pol.requireDistinctFailureDomain !== false) {
      const c = hasConflictInOtherLanes(laneKey);
      if (c.conflict) continue;
    }
    return {
      matched: true,
      laneKey,
      policyId: pol.policyId || null,
      matchType: 'allowed',
      reasonCode: null,
      reasonDetail: `Matched allowed routing policy for ${category}/${laneKey}.`,
    };
  }

  if (allowedMatches.length > 0) {
    return {
      matched: false,
      laneKey: null,
      policyId: null,
      reasonCode: 'failure_domain_conflict',
      reasonDetail: `All matching lanes for "${normProvider}" (${category}) conflict with an existing lane sharing failure domain "${candidateDomain}".`,
    };
  }

  return {
    matched: false,
    laneKey: null,
    policyId: null,
    reasonCode: 'no_matching_lane_policy',
    reasonDetail: `No active routing policy matches provider "${normProvider}" for category "${category}".`,
  };
}

/**
 * Evaluates aggregate asset protection status across Primary + all enabled Mirror lanes.
 * Never reports `protected` if Primary or any mandatory mirror lane is missing or unverified.
 */
export function evaluateMultiLaneProtectionStatus({
  lanes = [],
  placements = [],
  expectedSha256 = null,
}) {
  const enabledLanes = (lanes || []).filter((l) => l && l.enabled !== false);
  const byLane = new Map(
    (placements || [])
      .filter(Boolean)
      .map((p) => [normalizeHydraLaneKey(p.laneKey), p])
  );

  const primaryPlacement = byLane.get('primary') || null;
  const primaryVerified = Boolean(
    primaryPlacement &&
      primaryPlacement.placementState === 'aligned' &&
      primaryPlacement.verifiedAt &&
      (!expectedSha256 || primaryPlacement.observedSha256 === expectedSha256)
  );

  const requiredMirrorLanes = enabledLanes.filter(
    (l) => isHydraMirrorLaneKey(l.laneKey) && l.required !== false
  );
  const optionalMirrorLanes = enabledLanes.filter(
    (l) => isHydraMirrorLaneKey(l.laneKey) && l.required === false
  );

  const verifiedMirrorLanes = [];
  const missingRequiredMirrorLanes = [];
  const pendingOptionalMirrorLanes = [];

  for (const lane of requiredMirrorLanes) {
    const key = normalizeHydraLaneKey(lane.laneKey);
    const p = byLane.get(key);
    const ok = Boolean(
      p &&
        p.placementState === 'aligned' &&
        p.verifiedAt &&
        (!expectedSha256 || p.observedSha256 === expectedSha256)
    );
    if (ok) verifiedMirrorLanes.push(key);
    else missingRequiredMirrorLanes.push(key);
  }

  for (const lane of optionalMirrorLanes) {
    const key = normalizeHydraLaneKey(lane.laneKey);
    const p = byLane.get(key);
    const ok = Boolean(
      p &&
        p.placementState === 'aligned' &&
        p.verifiedAt &&
        (!expectedSha256 || p.observedSha256 === expectedSha256)
    );
    if (ok) verifiedMirrorLanes.push(key);
    else if (p) pendingOptionalMirrorLanes.push(key);
  }

  let protectionStatus = 'unverified';
  if (!primaryVerified) {
    protectionStatus = 'unverified';
  } else if (missingRequiredMirrorLanes.length === 0) {
    protectionStatus = 'protected';
  } else if (verifiedMirrorLanes.length > 0) {
    protectionStatus = 'degraded_mirror_pending';
  } else {
    protectionStatus = 'degraded_primary_only';
  }

  return {
    protectionStatus,
    primaryVerified,
    verifiedMirrorLanes,
    missingRequiredMirrorLanes,
    pendingOptionalMirrorLanes,
    totalVerifiedCopies: (primaryVerified ? 1 : 0) + verifiedMirrorLanes.length,
  };
}
