import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  COST_TIERS,
  EXCLUSION_CODES,
  FALLBACK_STRATEGIES,
  GRAVITY_CONTRACT_VERSION,
  GRAVITY_DOMAINS,
  GRAVITY_DOMAIN_LIST,
  HEALTH_STATES,
  ROUTING_STATUS,
  createGravityEngine,
  createHealthTracker,
  createProfileRegistry,
  createResourceDiscoveryRegistry,
  validateFallbackPolicy,
  validateResourceDescriptor,
  validateRouteRequest,
} from '../../shared/gravity/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GRAVITY_DIR = path.resolve(__dirname, '../../shared/gravity');

// ── 1. Stable Contract & Validation ──────────────────────────────────────────

test('contract: version and domain list are stable and frozen', () => {
  assert.equal(GRAVITY_CONTRACT_VERSION, 'gravity.v1');
  assert.deepEqual(
    [...GRAVITY_DOMAIN_LIST].sort(),
    ['ai_inference', 'compute', 'hosting', 'intelligence', 'storage'],
  );
  assert.throws(() => {
    GRAVITY_DOMAINS.COMPUTE = 'mutated';
  }, TypeError);
});

test('contract: rejects raw secret fields on resource descriptors', () => {
  const res = validateResourceDescriptor({
    id: 'res-secret',
    domain: GRAVITY_DOMAINS.COMPUTE,
    provider: 'alpha',
    apiKey: 'should-never-be-here',
  });
  assert.equal(res.valid, false);
  assert.match(res.errors.join(' '), /secret field "apiKey"/i);
});

test('contract: rejects fallback policy attempting to bypass hard exclusions', () => {
  const res = validateFallbackPolicy({
    strategy: FALLBACK_STRATEGIES.DEGRADED_ALLOWED,
    bypassHardExclusions: true,
  });
  assert.equal(res.valid, false);
  assert.match(res.errors.join(' '), /inviolable/i);
});

test('contract: returns invalid_request for malformed route requests and domain/profile mismatch', async () => {
  const engine = createGravityEngine();

  const badDomain = await engine.route({ domain: 'unknown_domain' });
  assert.equal(badDomain.status, ROUTING_STATUS.INVALID_REQUEST);
  assert.equal(badDomain.selected, null);
  assert.ok(badDomain.errors.length > 0);

  const badProfile = await engine.route({
    domain: GRAVITY_DOMAINS.COMPUTE,
    profileId: 'nonexistent.profile',
  });
  assert.equal(badProfile.status, ROUTING_STATUS.INVALID_REQUEST);
  assert.match(badProfile.errors[0], /Unknown routing profile/);

  const wrongDomainProfile = await engine.route({
    domain: GRAVITY_DOMAINS.COMPUTE,
    profileId: 'storage.default',
  });
  assert.equal(wrongDomainProfile.status, ROUTING_STATUS.INVALID_REQUEST);
  assert.match(wrongDomainProfile.errors[0], /belongs to domain "storage"/);

  const validCheck = validateRouteRequest({ domain: GRAVITY_DOMAINS.STORAGE });
  assert.equal(validCheck.valid, true);
});

// ── 2. Provider-Independent Resource Discovery ───────────────────────────────

test('discovery: parallel discovery, priority dedup, fault isolation, timeout, quarantine, and cache', async () => {
  let now = 1_700_000_000_000;
  let primaryCalls = 0;

  const registry = createResourceDiscoveryRegistry({
    clock: () => now,
    cacheTtlMs: 30_000,
    defaultTimeoutMs: 50,
  });

  registry.registerSource({
    id: 'src-low',
    domains: [GRAVITY_DOMAINS.COMPUTE],
    priority: 1,
    discover: async () => [
      {
        id: 'node-1',
        domain: GRAVITY_DOMAINS.COMPUTE,
        provider: 'alpha',
        name: 'stale-copy',
        specs: { cpuCores: 2 },
      },
      {
        id: 'node-bad',
        domain: 'invalid_domain',
        provider: 'alpha',
      },
    ],
  });

  registry.registerSource({
    id: 'src-high',
    domains: [GRAVITY_DOMAINS.COMPUTE],
    priority: 10,
    discover: async () => {
      primaryCalls += 1;
      return [
        {
          id: 'node-1',
          domain: GRAVITY_DOMAINS.COMPUTE,
          provider: 'alpha',
          name: 'authoritative-copy',
          specs: { cpuCores: 8 },
        },
        {
          id: 'node-2',
          domain: GRAVITY_DOMAINS.COMPUTE,
          provider: 'beta',
          specs: { cpuCores: 4 },
        },
      ];
    },
  });

  registry.registerSource({
    id: 'src-failing',
    domains: [GRAVITY_DOMAINS.COMPUTE],
    priority: 5,
    discover: async () => {
      throw new Error('upstream registry unreachable');
    },
  });

  registry.registerSource({
    id: 'src-timeout',
    domains: [GRAVITY_DOMAINS.COMPUTE],
    priority: 5,
    timeoutMs: 15,
    discover: () => new Promise((resolve) => setTimeout(() => resolve([]), 200)),
  });

  const report = await registry.discover({ domain: GRAVITY_DOMAINS.COMPUTE });
  assert.equal(report.totalDiscovered, 2);
  assert.equal(report.invalidResources.length, 1);
  assert.equal(report.invalidResources[0].id, 'node-bad');
  assert.equal(report.sourceErrors.length, 2);
  assert.ok(report.sourceErrors.some((e) => e.sourceId === 'src-failing'));
  assert.ok(report.sourceErrors.some((e) => e.sourceId === 'src-timeout' && e.code === 'DISCOVERY_TIMEOUT'));

  const node1 = report.resources.find((r) => r.id === 'node-1');
  assert.equal(node1.name, 'authoritative-copy');
  assert.equal(node1.specs.cpuCores, 8);

  // Remove failing sources and verify TTL cache behavior
  registry.unregisterSource('src-failing');
  registry.unregisterSource('src-timeout');
  const firstClean = await registry.discover({ domain: GRAVITY_DOMAINS.COMPUTE });
  assert.equal(firstClean.cacheHit, false);
  const callsAfterClean = primaryCalls;

  const secondClean = await registry.discover({ domain: GRAVITY_DOMAINS.COMPUTE });
  assert.equal(secondClean.cacheHit, true);
  assert.equal(primaryCalls, callsAfterClean);

  const bypassed = await registry.discover({ domain: GRAVITY_DOMAINS.COMPUTE, refresh: true });
  assert.equal(bypassed.cacheHit, false);
  assert.equal(primaryCalls, callsAfterClean + 1);

  now += 31_000;
  const expired = await registry.discover({ domain: GRAVITY_DOMAINS.COMPUTE });
  assert.equal(expired.cacheHit, false);
});

// ── 3. Profile-Specific Routing Across All 5 Domains ─────────────────────────

test('compute profile: routes by platform, arch, GPU, CPU/RAM specs, and scarcity tier', async () => {
  const engine = createGravityEngine();
  const decision = await engine.route({
    domain: GRAVITY_DOMAINS.COMPUTE,
    requirements: {
      platform: 'linux',
      arch: 'arm64',
      minCpuCores: 4,
      minMemoryGb: 8,
      gpuRequired: true,
      capabilities: ['docker'],
    },
    candidates: [
      {
        id: 'cmp-no-gpu',
        domain: GRAVITY_DOMAINS.COMPUTE,
        provider: 'alpha',
        capabilities: ['docker'],
        specs: { platform: 'linux', arch: 'arm64', cpuCores: 8, memoryGb: 16, gpu: false },
        health: { state: HEALTH_STATES.HEALTHY },
        tier: COST_TIERS.FREE,
      },
      {
        id: 'cmp-wrong-arch',
        domain: GRAVITY_DOMAINS.COMPUTE,
        provider: 'beta',
        capabilities: ['docker'],
        specs: { platform: 'linux', arch: 'x64', cpuCores: 8, memoryGb: 16, gpu: true },
        health: { state: HEALTH_STATES.HEALTHY },
      },
      {
        id: 'cmp-scarce-gpu',
        domain: GRAVITY_DOMAINS.COMPUTE,
        provider: 'gamma',
        capabilities: ['docker'],
        specs: { platform: 'linux', arch: 'arm64', cpuCores: 8, memoryGb: 16, gpu: true },
        health: { state: HEALTH_STATES.HEALTHY },
        tier: COST_TIERS.SCARCE,
        cost: { perHour: 2.5 },
      },
      {
        id: 'cmp-abundant-gpu',
        domain: GRAVITY_DOMAINS.COMPUTE,
        provider: 'delta',
        capabilities: ['docker'],
        specs: { platform: 'linux', arch: 'arm64', cpuCores: 8, memoryGb: 16, gpu: true },
        health: { state: HEALTH_STATES.HEALTHY },
        tier: COST_TIERS.LOW,
        cost: { perHour: 0.4 },
      },
    ],
    workload: { durationHours: 1 },
  });

  assert.equal(decision.status, ROUTING_STATUS.ROUTED);
  assert.equal(decision.profileId, 'compute.default');
  assert.equal(decision.selected.resource.id, 'cmp-abundant-gpu');
  assert.equal(decision.rankedCandidates.length, 2);
  assert.equal(decision.excludedCandidates.length, 2);
});

test('ai_inference profile: filters by context window, modalities, tool calling, and optimizes cost/latency', async () => {
  const engine = createGravityEngine();
  const decision = await engine.route({
    domain: GRAVITY_DOMAINS.AI_INFERENCE,
    requirements: {
      minContextWindow: 64000,
      modalities: ['text', 'vision'],
      requiresToolCalling: true,
      requiresStreaming: true,
    },
    workload: {
      inputUnits: 10, // e.g., 10k tokens
      outputUnits: 2,
      quotaDemand: { rpm: 1, tpm: 12000 },
    },
    budget: { maxEstimatedCost: 0.05 },
    candidates: [
      {
        id: 'inf-small-ctx',
        domain: GRAVITY_DOMAINS.AI_INFERENCE,
        provider: 'p1',
        specs: { contextWindow: 16000, modalities: ['text', 'vision'], toolCalling: true, streaming: true },
        health: { state: HEALTH_STATES.HEALTHY, latencyMs: 120 },
        cost: { perInputUnit: 0.0005, perOutputUnit: 0.001 },
      },
      {
        id: 'inf-over-budget',
        domain: GRAVITY_DOMAINS.AI_INFERENCE,
        provider: 'p2',
        specs: { contextWindow: 128000, modalities: ['text', 'vision'], toolCalling: true, streaming: true, tokensPerSecond: 120 },
        health: { state: HEALTH_STATES.HEALTHY, latencyMs: 100 },
        cost: { perInputUnit: 0.01, perOutputUnit: 0.02 },
      },
      {
        id: 'inf-winner',
        domain: GRAVITY_DOMAINS.AI_INFERENCE,
        provider: 'p3',
        specs: { contextWindow: 128000, modalities: ['text', 'vision'], toolCalling: true, streaming: true, tokensPerSecond: 90 },
        health: { state: HEALTH_STATES.HEALTHY, latencyMs: 220 },
        quotas: { rpm: { limit: 100, remaining: 90 }, tpm: { limit: 200000, remaining: 180000 } },
        cost: { perInputUnit: 0.001, perOutputUnit: 0.002 },
      },
    ],
  });

  assert.equal(decision.status, ROUTING_STATUS.ROUTED);
  assert.equal(decision.selected.resource.id, 'inf-winner');
  const overBudget = decision.excludedCandidates.find((c) => c.resource.id === 'inf-over-budget');
  assert.ok(overBudget.reasons.some((r) => r.code === EXCLUSION_CODES.COST_BUDGET_EXCEEDED));
  const smallCtx = decision.excludedCandidates.find((c) => c.resource.id === 'inf-small-ctx');
  assert.ok(smallCtx.reasons.some((r) => r.code === EXCLUSION_CODES.CONTEXT_WINDOW_INSUFFICIENT));
});

test('intelligence profile: enforces minimumIntelligence with tolerance and dimensional floors', async () => {
  const engine = createGravityEngine();
  const decision = await engine.route({
    domain: GRAVITY_DOMAINS.INTELLIGENCE,
    requirements: {
      minimumIntelligence: 85,
      tolerance: 5,
      minDimensions: { reasoning: 85, coding: 80 },
      domainTags: ['architecture', 'distributed-systems'],
    },
    candidates: [
      {
        id: 'intel-too-weak',
        domain: GRAVITY_DOMAINS.INTELLIGENCE,
        provider: 'p1',
        tags: ['architecture'],
        specs: { intelligenceScore: 70, dimensions: { reasoning: 72, coding: 75 } },
        health: { state: HEALTH_STATES.HEALTHY },
      },
      {
        id: 'intel-dim-fail',
        domain: GRAVITY_DOMAINS.INTELLIGENCE,
        provider: 'p2',
        tags: ['architecture', 'distributed-systems'],
        specs: { intelligenceScore: 88, dimensions: { reasoning: 90, coding: 60 } },
        health: { state: HEALTH_STATES.HEALTHY },
      },
      {
        id: 'intel-within-tolerance',
        domain: GRAVITY_DOMAINS.INTELLIGENCE,
        provider: 'p3',
        tags: ['architecture'],
        specs: { intelligenceScore: 81, dimensions: { reasoning: 81, coding: 78 } },
        health: { state: HEALTH_STATES.HEALTHY },
      },
      {
        id: 'intel-strong-match',
        domain: GRAVITY_DOMAINS.INTELLIGENCE,
        provider: 'p4',
        tags: ['architecture', 'distributed-systems'],
        specs: { intelligenceScore: 95, dimensions: { reasoning: 96, coding: 94 } },
        health: { state: HEALTH_STATES.HEALTHY },
      },
    ],
  });

  assert.equal(decision.status, ROUTING_STATUS.ROUTED);
  assert.equal(decision.selected.resource.id, 'intel-strong-match');
  assert.equal(decision.rankedCandidates.length, 2);
  assert.ok(
    decision.excludedCandidates
      .find((c) => c.resource.id === 'intel-too-weak')
      .reasons.some((r) => r.code === EXCLUSION_CODES.INTELLIGENCE_BELOW_MINIMUM),
  );
  assert.ok(
    decision.excludedCandidates
      .find((c) => c.resource.id === 'intel-dim-fail')
      .reasons.some((r) => r.code === EXCLUSION_CODES.INTELLIGENCE_DIMENSION_FAILED),
  );
});

test('hosting profile: enforces runtime, TLS, custom domain, SLA, and favors low latency', async () => {
  const engine = createGravityEngine();
  const decision = await engine.route({
    domain: GRAVITY_DOMAINS.HOSTING,
    requirements: {
      runtime: 'edge',
      requiresCustomDomain: true,
      requiresTls: true,
      minUptimeSla: 99.9,
    },
    candidates: [
      {
        id: 'host-no-domain',
        domain: GRAVITY_DOMAINS.HOSTING,
        provider: 'h1',
        specs: { runtime: 'edge', customDomain: false, tls: true, uptimeSla: 99.99, coldStartMs: 5 },
        health: { state: HEALTH_STATES.HEALTHY, latencyMs: 20 },
      },
      {
        id: 'host-slow-edge',
        domain: GRAVITY_DOMAINS.HOSTING,
        provider: 'h2',
        specs: { runtime: 'edge', customDomain: true, tls: true, uptimeSla: 99.9, coldStartMs: 400 },
        health: { state: HEALTH_STATES.HEALTHY, latencyMs: 320 },
      },
      {
        id: 'host-fast-edge',
        domain: GRAVITY_DOMAINS.HOSTING,
        provider: 'h3',
        specs: { runtime: 'edge', customDomain: true, tls: true, uptimeSla: 99.99, coldStartMs: 10 },
        health: { state: HEALTH_STATES.HEALTHY, latencyMs: 25 },
      },
    ],
  });

  assert.equal(decision.status, ROUTING_STATUS.ROUTED);
  assert.equal(decision.selected.resource.id, 'host-fast-edge');
  assert.equal(decision.excludedCandidates.length, 1);
});

test('storage profile: enforces storageKind, capacity, durability, encryption, and replication', async () => {
  const engine = createGravityEngine();
  const decision = await engine.route({
    domain: GRAVITY_DOMAINS.STORAGE,
    requirements: {
      storageKind: 'object',
      minCapacityGb: 100,
      minDurabilityNines: 9,
      requiresEncryptionAtRest: true,
      requiresReplication: true,
    },
    workload: { storageGb: 100 },
    candidates: [
      {
        id: 'store-unencrypted',
        domain: GRAVITY_DOMAINS.STORAGE,
        provider: 's1',
        specs: { storageKind: 'object', availableCapacityGb: 500, durabilityNines: 11, encryptionAtRest: false, replicationFactor: 3 },
        health: { state: HEALTH_STATES.HEALTHY },
      },
      {
        id: 'store-too-small',
        domain: GRAVITY_DOMAINS.STORAGE,
        provider: 's2',
        specs: { storageKind: 'object', availableCapacityGb: 50, durabilityNines: 11, encryptionAtRest: true, replicationFactor: 3 },
        health: { state: HEALTH_STATES.HEALTHY },
      },
      {
        id: 'store-primary',
        domain: GRAVITY_DOMAINS.STORAGE,
        provider: 's3',
        specs: { storageKind: 'object', availableCapacityGb: 1000, durabilityNines: 11, encryptionAtRest: true, replicationFactor: 3 },
        health: { state: HEALTH_STATES.HEALTHY },
        cost: { perGbMonth: 0.015 },
      },
    ],
  });

  assert.equal(decision.status, ROUTING_STATUS.ROUTED);
  assert.equal(decision.selected.resource.id, 'store-primary');
  assert.equal(decision.excludedCandidates.length, 2);
});

test('profiles: custom derived profile overrides weights and hard exclusions without mutating defaults', async () => {
  const profiles = createProfileRegistry();
  profiles.extend('ai_inference.default', {
    id: 'ai_inference.cost_first',
    weights: { cost: 0.7, health: 0.2, quota: 0.1, quality: 0, latency: 0, tier: 0, preference: 0, spread: 0 },
    hardExclusions: { excludedTiers: [COST_TIERS.PREMIUM] },
  });

  const engine = createGravityEngine({ profiles });
  const candidates = [
    {
      id: 'model-premium',
      domain: GRAVITY_DOMAINS.AI_INFERENCE,
      provider: 'p1',
      tier: COST_TIERS.PREMIUM,
      specs: { tokensPerSecond: 150, contextWindow: 200000 },
      health: { state: HEALTH_STATES.HEALTHY, latencyMs: 100 },
      cost: { perInputUnit: 0.02, perOutputUnit: 0.04 },
    },
    {
      id: 'model-cheap',
      domain: GRAVITY_DOMAINS.AI_INFERENCE,
      provider: 'p2',
      tier: COST_TIERS.LOW,
      specs: { tokensPerSecond: 40, contextWindow: 32000 },
      health: { state: HEALTH_STATES.HEALTHY, latencyMs: 600 },
      cost: { perInputUnit: 0.0002, perOutputUnit: 0.0004 },
    },
  ];

  const costFirst = await engine.route({
    domain: GRAVITY_DOMAINS.AI_INFERENCE,
    profileId: 'ai_inference.cost_first',
    workload: { inputUnits: 10, outputUnits: 5 },
    candidates,
  });
  assert.equal(costFirst.selected.resource.id, 'model-cheap');
  assert.equal(costFirst.excludedCandidates[0].resource.id, 'model-premium');

  // Default profile remains untouched and still sees model-premium as eligible
  const defaultRun = await engine.route({
    domain: GRAVITY_DOMAINS.AI_INFERENCE,
    workload: { inputUnits: 10, outputUnits: 5 },
    candidates,
  });
  assert.equal(defaultRun.rankedCandidates.length, 2);
});

// ── 4. Hard Exclusions Inviolability & Pinning ───────────────────────────────

test('hard exclusions: global, profile, request, declarative, and predicate rules are NEVER bypassed by fallback', async () => {
  const engine = createGravityEngine({
    globalHardExclusions: {
      excludedProviders: ['banned-vendor'],
      forbiddenPrivacyBoundaries: ['public_bridge'],
    },
  });

  const decision = await engine.route({
    domain: GRAVITY_DOMAINS.COMPUTE,
    exclusions: {
      excludedRegions: ['us-legacy'],
      requiredDataResidency: ['eu'],
      rules: [
        {
          id: 'no-spot',
          field: 'metadata.preemptible',
          op: 'eq',
          value: true,
          reason: 'Preemptible nodes forbidden for stateful job.',
        },
        {
          id: 'custom-predicate',
          predicate: (res) => res.tags.includes('deprecated'),
          reason: 'Deprecated node.',
        },
      ],
    },
    fallback: {
      strategies: [
        FALLBACK_STRATEGIES.RELAX_SOFT_CONSTRAINTS,
        FALLBACK_STRATEGIES.DEGRADED_ALLOWED,
        FALLBACK_STRATEGIES.CROSS_TIER,
        FALLBACK_STRATEGIES.ORDERED_RANKED,
      ],
    },
    candidates: [
      {
        id: 'c-banned-provider',
        domain: GRAVITY_DOMAINS.COMPUTE,
        provider: 'banned-vendor',
        dataResidency: ['eu'],
        health: { state: HEALTH_STATES.HEALTHY },
      },
      {
        id: 'c-public-bridge',
        domain: GRAVITY_DOMAINS.COMPUTE,
        provider: 'alpha',
        privacyBoundary: 'public_bridge',
        dataResidency: ['eu'],
        health: { state: HEALTH_STATES.HEALTHY },
      },
      {
        id: 'c-wrong-residency',
        domain: GRAVITY_DOMAINS.COMPUTE,
        provider: 'alpha',
        dataResidency: ['us'],
        health: { state: HEALTH_STATES.HEALTHY },
      },
      {
        id: 'c-spot',
        domain: GRAVITY_DOMAINS.COMPUTE,
        provider: 'alpha',
        dataResidency: ['eu'],
        metadata: { preemptible: true },
        health: { state: HEALTH_STATES.HEALTHY },
      },
      {
        id: 'c-deprecated',
        domain: GRAVITY_DOMAINS.COMPUTE,
        provider: 'alpha',
        dataResidency: ['eu'],
        tags: ['deprecated'],
        health: { state: HEALTH_STATES.HEALTHY },
      },
    ],
  });

  assert.equal(decision.status, ROUTING_STATUS.NO_ELIGIBLE_RESOURCE);
  assert.equal(decision.selected, null);
  assert.equal(decision.fallback.applied, false);
  assert.equal(decision.excludedCandidates.length, 5);
  for (const c of decision.excludedCandidates) {
    assert.equal(c.hardExcluded, true);
  }
});

test('pinning: pinned target is strictly enforced and never silently switched on fallback', async () => {
  const engine = createGravityEngine();
  const decision = await engine.route({
    domain: GRAVITY_DOMAINS.HOSTING,
    pin: { resourceId: 'host-pinned' },
    fallback: { strategies: [FALLBACK_STRATEGIES.ORDERED_RANKED, FALLBACK_STRATEGIES.DEGRADED_ALLOWED] },
    candidates: [
      {
        id: 'host-pinned',
        domain: GRAVITY_DOMAINS.HOSTING,
        provider: 'alpha',
        health: { state: HEALTH_STATES.UNHEALTHY },
      },
      {
        id: 'host-other-healthy',
        domain: GRAVITY_DOMAINS.HOSTING,
        provider: 'beta',
        health: { state: HEALTH_STATES.HEALTHY },
      },
    ],
  });

  assert.equal(decision.status, ROUTING_STATUS.NO_ELIGIBLE_RESOURCE);
  assert.equal(decision.selected, null);
  const other = decision.excludedCandidates.find((c) => c.resource.id === 'host-other-healthy');
  assert.ok(other.reasons.some((r) => r.code === EXCLUSION_CODES.PINNED_TARGET_MISMATCH));
});

// ── 5. Quotas, Health, Cooldowns & Fallback Policies ─────────────────────────

test('quotas: exhausted quota is hard-blocked; reserve-headroom violation relaxes under relax_soft_constraints', async () => {
  let now = 1_700_000_000_000;
  const engine = createGravityEngine({ clock: () => now });

  const candidates = [
    {
      id: 'q-exhausted',
      domain: GRAVITY_DOMAINS.AI_INFERENCE,
      provider: 'p1',
      health: { state: HEALTH_STATES.HEALTHY },
      quotas: { rpm: { limit: 100, remaining: 0 } },
    },
    {
      id: 'q-tight-headroom',
      domain: GRAVITY_DOMAINS.AI_INFERENCE,
      provider: 'p2',
      health: { state: HEALTH_STATES.HEALTHY },
      quotas: { rpm: { limit: 100, remaining: 4 } }, // 3% remaining after 1 call < 5% reserve
    },
  ];

  // With fail_closed, tight headroom fails closed
  const strict = await engine.route({
    domain: GRAVITY_DOMAINS.AI_INFERENCE,
    workload: { quotaDemand: { rpm: 1 } },
    quotaPolicy: { reserveRatio: 0.05 },
    fallback: { strategy: FALLBACK_STRATEGIES.FAIL_CLOSED },
    candidates,
  });
  assert.equal(strict.status, ROUTING_STATUS.NO_ELIGIBLE_RESOURCE);

  // With relax_soft_constraints, q-tight-headroom succeeds while q-exhausted stays hard-blocked
  const relaxed = await engine.route({
    domain: GRAVITY_DOMAINS.AI_INFERENCE,
    workload: { quotaDemand: { rpm: 1 } },
    quotaPolicy: { reserveRatio: 0.05 },
    fallback: { strategy: FALLBACK_STRATEGIES.RELAX_SOFT_CONSTRAINTS },
    candidates,
  });
  assert.equal(relaxed.status, ROUTING_STATUS.FALLBACK_ROUTED);
  assert.equal(relaxed.selected.resource.id, 'q-tight-headroom');
  assert.equal(relaxed.fallback.stage, FALLBACK_STRATEGIES.RELAX_SOFT_CONSTRAINTS);
  assert.equal(relaxed.excludedCandidates[0].resource.id, 'q-exhausted');
});

test('health & cooldowns: rate_limited recovers to degraded after cooldown expires, selectable via degraded_allowed', async () => {
  let now = 1_700_000_000_000;
  const tracker = createHealthTracker({ clock: () => now, circuitFailureThreshold: 2 });
  const engine = createGravityEngine({ clock: () => now, healthTracker: tracker });

  tracker.recordFailure('res-a', { statusCode: 429, retryAfterSeconds: 30 });
  assert.equal(tracker.getState('res-a').state, HEALTH_STATES.RATE_LIMITED);

  // During cooldown: hard-blocked even with degraded_allowed
  const duringCooldown = await engine.route({
    domain: GRAVITY_DOMAINS.COMPUTE,
    fallback: { strategy: FALLBACK_STRATEGIES.DEGRADED_ALLOWED },
    candidates: [{ id: 'res-a', domain: GRAVITY_DOMAINS.COMPUTE, provider: 'alpha' }],
  });
  assert.equal(duringCooldown.status, ROUTING_STATUS.NO_ELIGIBLE_RESOURCE);

  // Advance clock past 30s cooldown -> half-open degraded
  now += 31_000;
  const afterCooldown = await engine.route({
    domain: GRAVITY_DOMAINS.COMPUTE,
    fallback: { strategy: FALLBACK_STRATEGIES.DEGRADED_ALLOWED },
    candidates: [{ id: 'res-a', domain: GRAVITY_DOMAINS.COMPUTE, provider: 'alpha' }],
  });
  assert.equal(afterCooldown.status, ROUTING_STATUS.FALLBACK_ROUTED);
  assert.equal(afterCooldown.selected.resource.id, 'res-a');
  assert.equal(afterCooldown.selected.health.effectiveState, HEALTH_STATES.DEGRADED);
});

// ── 6. Determinism & Permutation Invariance ──────────────────────────────────

test('determinism: identical ranking regardless of candidate input order', async () => {
  const engine = createGravityEngine({ clock: () => 1_700_000_000_000 });
  const baseCandidates = [
    { id: 'r-gamma', domain: GRAVITY_DOMAINS.STORAGE, provider: 'p3', health: { state: HEALTH_STATES.HEALTHY }, cost: { perGbMonth: 0.02 } },
    { id: 'r-alpha', domain: GRAVITY_DOMAINS.STORAGE, provider: 'p1', health: { state: HEALTH_STATES.HEALTHY }, cost: { perGbMonth: 0.02 } },
    { id: 'r-beta', domain: GRAVITY_DOMAINS.STORAGE, provider: 'p2', health: { state: HEALTH_STATES.HEALTHY }, cost: { perGbMonth: 0.02 } },
  ];

  const run1 = await engine.route({ domain: GRAVITY_DOMAINS.STORAGE, candidates: baseCandidates });
  const run2 = await engine.route({ domain: GRAVITY_DOMAINS.STORAGE, candidates: [...baseCandidates].reverse() });

  assert.deepEqual(
    run1.rankedCandidates.map((c) => c.resource.id),
    ['r-alpha', 'r-beta', 'r-gamma'],
  );
  assert.deepEqual(
    run2.rankedCandidates.map((c) => c.resource.id),
    run1.rankedCandidates.map((c) => c.resource.id),
  );
});

// ── 7. Runtime Failover Execution (executeWithFallback) ──────────────────────

test('executeWithFallback: fails over on retryable 429/503, updates health tracker, and stops on non-retryable 401', async () => {
  let now = 1_700_000_000_000;
  const engine = createGravityEngine({ clock: () => now });

  const candidates = [
    { id: 'ep-1', domain: GRAVITY_DOMAINS.AI_INFERENCE, provider: 'p1', priority: 10, health: { state: HEALTH_STATES.HEALTHY } },
    { id: 'ep-2', domain: GRAVITY_DOMAINS.AI_INFERENCE, provider: 'p2', priority: 5, health: { state: HEALTH_STATES.HEALTHY } },
    { id: 'ep-3', domain: GRAVITY_DOMAINS.AI_INFERENCE, provider: 'p3', priority: 1, health: { state: HEALTH_STATES.HEALTHY } },
  ];

  const execRes = await engine.executeWithFallback(
    { domain: GRAVITY_DOMAINS.AI_INFERENCE, candidates },
    async (resource) => {
      if (resource.id === 'ep-1') {
        const err = new Error('Too Many Requests');
        err.statusCode = 429;
        err.retryAfterSeconds = 60;
        throw err;
      }
      return { answeredBy: resource.id };
    },
  );

  assert.equal(execRes.ok, true);
  assert.equal(execRes.status, ROUTING_STATUS.FALLBACK_ROUTED);
  assert.equal(execRes.selected.resource.id, 'ep-2');
  assert.deepEqual(execRes.result, { answeredBy: 'ep-2' });
  assert.equal(execRes.attempts.length, 2);
  assert.equal(engine.healthTracker.getState('ep-1').state, HEALTH_STATES.RATE_LIMITED);
  assert.equal(engine.healthTracker.getState('ep-2').state, HEALTH_STATES.HEALTHY);

  // Subsequent route immediately skips ep-1 while in cooldown
  const nextRoute = await engine.route({ domain: GRAVITY_DOMAINS.AI_INFERENCE, candidates });
  assert.equal(nextRoute.selected.resource.id, 'ep-2');

  // Non-retryable 401 stops immediately without failing over
  const authFail = await engine.executeWithFallback(
    { domain: GRAVITY_DOMAINS.AI_INFERENCE, candidates: [candidates[2], candidates[1]] },
    async () => {
      const err = new Error('Unauthorized');
      err.statusCode = 401;
      throw err;
    },
  );
  assert.equal(authFail.ok, false);
  assert.equal(authFail.attempts.length, 1);
  assert.equal(authFail.attempts[0].retryable, false);
});

// ── 8. Standalone / Provider-Independence Architectural Audit ────────────────

test('architecture: shared/gravity has zero imports or hardcoded coupling to Ferna, Terra, Hydra, or cloud SDKs', () => {
  const files = fs.readdirSync(GRAVITY_DIR).filter((f) => f.endsWith('.mjs') && f !== 'atax-runtime.mjs');
  assert.ok(files.length >= 5);
  const forbiddenPatterns = [
    /\bferna\b/i,
    /\bterra\b/i,
    /\bhydra\b/i,
    /\bcloudflare\b/i,
    /\bsupabase\b/i,
    /\bgithub\b/i,
    /\bopenai\b/i,
    /\banthropic\b/i,
    /\bvercel\b/i,
  ];
  for (const file of files) {
    const content = fs.readFileSync(path.join(GRAVITY_DIR, file), 'utf8');
    for (const pattern of forbiddenPatterns) {
      assert.doesNotMatch(
        content,
        pattern,
        `shared/gravity/${file} must remain provider- and module-independent (matched ${pattern})`,
      );
    }
  }
});

// ── 9. Edge Cases: Quota Resets, Staleness, Concurrency, Free Tier & Circuit Breaker ──

test('quotas: resetAt in the past restores capacity; stale quota fails closed when configured', async () => {
  const now = 1_700_000_100_000;
  const engine = createGravityEngine({ clock: () => now });

  const decision = await engine.route({
    domain: GRAVITY_DOMAINS.COMPUTE,
    workload: { quotaDemand: { jobs: 5 } },
    quotaPolicy: { maxStalenessMs: 60_000, failClosedOnStale: true },
    candidates: [
      {
        id: 'q-reset-ok',
        domain: GRAVITY_DOMAINS.COMPUTE,
        provider: 'alpha',
        health: { state: HEALTH_STATES.HEALTHY },
        quotas: {
          jobs: { limit: 50, remaining: 0, resetAt: now - 1000, updatedAt: now - 5000 },
        },
      },
      {
        id: 'q-stale',
        domain: GRAVITY_DOMAINS.COMPUTE,
        provider: 'beta',
        health: { state: HEALTH_STATES.HEALTHY },
        quotas: {
          jobs: { limit: 50, remaining: 40, updatedAt: now - 120_000 },
        },
      },
    ],
  });

  assert.equal(decision.status, ROUTING_STATUS.ROUTED);
  assert.equal(decision.selected.resource.id, 'q-reset-ok');
  const stale = decision.excludedCandidates.find((c) => c.resource.id === 'q-stale');
  assert.ok(stale.reasons.some((r) => r.code === EXCLUSION_CODES.QUOTA_STALE_BLOCKED));
});

test('quotas & spreading: concurrency exhaustion blocks; lower active load wins tie-break via spread score', async () => {
  const engine = createGravityEngine();
  const decision = await engine.route({
    domain: GRAVITY_DOMAINS.COMPUTE,
    workload: { concurrency: 2 },
    candidates: [
      {
        id: 'w-full',
        domain: GRAVITY_DOMAINS.COMPUTE,
        provider: 'alpha',
        health: { state: HEALTH_STATES.HEALTHY },
        quotas: { concurrency: { limit: 2, active: 1 } }, // only 1 slot left, needs 2
      },
      {
        id: 'w-busy',
        domain: GRAVITY_DOMAINS.COMPUTE,
        provider: 'alpha',
        health: { state: HEALTH_STATES.HEALTHY },
        quotas: { concurrency: { limit: 10, active: 2 } },
        load: { active: 2, recentDispatches: 5 },
      },
      {
        id: 'w-idle',
        domain: GRAVITY_DOMAINS.COMPUTE,
        provider: 'alpha',
        health: { state: HEALTH_STATES.HEALTHY },
        quotas: { concurrency: { limit: 10, active: 0 } },
        load: { active: 0, recentDispatches: 0 },
      },
    ],
  });

  assert.equal(decision.status, ROUTING_STATUS.ROUTED);
  assert.equal(decision.selected.resource.id, 'w-idle');
  const full = decision.excludedCandidates.find((c) => c.resource.id === 'w-full');
  assert.ok(full.reasons.some((r) => r.code === EXCLUSION_CODES.CONCURRENCY_EXHAUSTED));
});

test('cost: freeTierRemaining offsets billable units and satisfies requireFreeTier', async () => {
  const engine = createGravityEngine();
  const decision = await engine.route({
    domain: GRAVITY_DOMAINS.STORAGE,
    workload: { units: 50 },
    budget: { requireFreeTier: true },
    candidates: [
      {
        id: 's-paid-only',
        domain: GRAVITY_DOMAINS.STORAGE,
        provider: 'p1',
        tier: COST_TIERS.STANDARD,
        health: { state: HEALTH_STATES.HEALTHY },
        cost: { perUnit: 0.01, freeTierRemaining: 0 },
      },
      {
        id: 's-free-allowance',
        domain: GRAVITY_DOMAINS.STORAGE,
        provider: 'p2',
        tier: COST_TIERS.LOW,
        health: { state: HEALTH_STATES.HEALTHY },
        cost: { perUnit: 0.01, freeTierRemaining: 100 },
      },
    ],
  });

  assert.equal(decision.status, ROUTING_STATUS.ROUTED);
  assert.equal(decision.selected.resource.id, 's-free-allowance');
  assert.equal(decision.selected.cost.estimatedCost, 0);
  const paid = decision.excludedCandidates.find((c) => c.resource.id === 's-paid-only');
  assert.ok(paid.reasons.some((r) => r.code === EXCLUSION_CODES.FREE_TIER_REQUIRED));
});

test('health: circuit breaker opens after threshold 5xx failures and stale heartbeat fails closed', async () => {
  const now = 1_700_000_000_000;
  const tracker = createHealthTracker({ clock: () => now, circuitFailureThreshold: 2 });
  const engine = createGravityEngine({ clock: () => now, healthTracker: tracker });

  tracker.recordFailure('ep-flaky', { statusCode: 503, message: 'Service Unavailable' });
  assert.equal(tracker.getState('ep-flaky').state, HEALTH_STATES.DEGRADED);
  tracker.recordFailure('ep-flaky', { statusCode: 503, message: 'Service Unavailable' });
  assert.equal(tracker.getState('ep-flaky').state, HEALTH_STATES.CIRCUIT_OPEN);

  const decision = await engine.route({
    domain: GRAVITY_DOMAINS.HOSTING,
    healthPolicy: { maxStalenessMs: 30_000, failClosedOnStaleHealth: true },
    candidates: [
      { id: 'ep-flaky', domain: GRAVITY_DOMAINS.HOSTING, provider: 'h1', health: { state: HEALTH_STATES.HEALTHY, updatedAt: now } },
      { id: 'ep-stale', domain: GRAVITY_DOMAINS.HOSTING, provider: 'h2', health: { state: HEALTH_STATES.HEALTHY, updatedAt: now - 60_000 } },
    ],
  });

  assert.equal(decision.status, ROUTING_STATUS.NO_ELIGIBLE_RESOURCE);
  assert.ok(
    decision.excludedCandidates
      .find((c) => c.resource.id === 'ep-flaky')
      .reasons.some((r) => r.code === EXCLUSION_CODES.HEALTH_CIRCUIT_OPEN),
  );
  assert.ok(
    decision.excludedCandidates
      .find((c) => c.resource.id === 'ep-stale')
      .reasons.some((r) => r.code === EXCLUSION_CODES.HEALTH_STALE),
  );

  // Recovery via recordSuccess
  tracker.recordSuccess('ep-flaky', { latencyMs: 40 });
  assert.equal(tracker.getState('ep-flaky').state, HEALTH_STATES.HEALTHY);
});

test('executeWithFallback: honors pinned target (never fails over) and respects maxAttempts cap', async () => {
  const engine = createGravityEngine();
  const candidates = [
    { id: 'n-1', domain: GRAVITY_DOMAINS.COMPUTE, provider: 'p1', priority: 3, health: { state: HEALTH_STATES.HEALTHY } },
    { id: 'n-2', domain: GRAVITY_DOMAINS.COMPUTE, provider: 'p2', priority: 2, health: { state: HEALTH_STATES.HEALTHY } },
    { id: 'n-3', domain: GRAVITY_DOMAINS.COMPUTE, provider: 'p3', priority: 1, health: { state: HEALTH_STATES.HEALTHY } },
  ];

  // Pinned resource fails with 503 -> must NOT fail over to n-2
  const pinnedRes = await engine.executeWithFallback(
    { domain: GRAVITY_DOMAINS.COMPUTE, pin: { resourceId: 'n-1' }, candidates },
    async () => {
      const err = new Error('Transient 503');
      err.statusCode = 503;
      throw err;
    },
  );
  assert.equal(pinnedRes.ok, false);
  assert.equal(pinnedRes.attempts.length, 1);
  assert.equal(pinnedRes.attempts[0].resourceId, 'n-1');

  // Unpinned with maxAttempts=2 -> stops after 2 attempts even though 3 candidates exist
  const engine2 = createGravityEngine();
  const capped = await engine2.executeWithFallback(
    {
      domain: GRAVITY_DOMAINS.COMPUTE,
      fallback: { strategy: FALLBACK_STRATEGIES.ORDERED_RANKED, maxAttempts: 2 },
      candidates,
    },
    async () => {
      const err = new Error('Transient 503');
      err.statusCode = 503;
      throw err;
    },
  );
  assert.equal(capped.ok, false);
  assert.equal(capped.attempts.length, 2);
});
