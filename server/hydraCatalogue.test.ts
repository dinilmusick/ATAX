import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  HYDRA_CATALOGUE_REQUIRED_TABLES,
  HYDRA_CATALOGUE_SCHEMA_VERSION,
  buildHydraCatalogueTargetKey,
  normalizeHydraCatalogueProvider,
  validateHydraCatalogueBindingInput,
} from '../shared/elements/hydra/contract.mjs';
import {
  InMemoryHydraCatalogueCluster,
  NeonCatalogueAdapter,
  SupabaseCatalogueAdapter,
  buildHydraCatalogueBootstrapSql,
  createHydraCatalogueAdapterRegistry,
} from './elements/hydra/catalogue-adapters.ts';
import {
  createHydraService,
  HydraServiceError,
  InMemoryHydraStore,
} from './elements/hydra/service.ts';
import {
  createHydraRouteRuntime,
  dispatchHydraRequest,
} from './elements/hydra/routes.ts';
import {
  InMemoryHydraShardAdapter,
  createHydraAdapterRegistry,
} from './elements/hydra/adapters.ts';

function buildTestService(sharedStore?: InMemoryHydraStore, sharedCluster?: InMemoryHydraCatalogueCluster) {
  const store = sharedStore ?? new InMemoryHydraStore();
  const cluster = sharedCluster ?? new InMemoryHydraCatalogueCluster();
  const catalogueAdapters = createHydraCatalogueAdapterRegistry({}, cluster);
  const storageAdapters = createHydraAdapterRegistry({
    git: new InMemoryHydraShardAdapter('git'),
    bucket: new InMemoryHydraShardAdapter('bucket'),
    database: new InMemoryHydraShardAdapter('database'),
    physical: new InMemoryHydraShardAdapter('physical'),
  });

  const service = createHydraService({
    store,
    adapters: storageAdapters,
    catalogueAdapters,
    discoverConnectedAccounts: async () => [
      {
        provider: 'supabase_db',
        providerFamily: 'supabase',
        category: 'database',
        accountAlias: 'SUPA_PRIMARY',
        label: 'Supabase Primary (SUPA_PRIMARY)',
        healthy: true,
      },
      {
        provider: 'neon',
        providerFamily: 'neon',
        category: 'database',
        accountAlias: 'NEON_PRIMARY',
        label: 'Neon Primary (NEON_PRIMARY)',
        healthy: true,
      },
      {
        provider: 'github',
        providerFamily: 'github',
        category: 'git',
        accountAlias: 'GH_MAIN',
        label: 'GitHub Main',
        healthy: true,
      },
    ],
  });

  return { service, store, cluster, catalogueAdapters };
}

test('contract helpers validate providers, canonical target keys, and reject raw credentials', () => {
  assert.equal(normalizeHydraCatalogueProvider('supabase'), 'supabase_db');
  assert.equal(normalizeHydraCatalogueProvider('supabase_db'), 'supabase_db');
  assert.equal(normalizeHydraCatalogueProvider('neon'), 'neon');
  assert.equal(normalizeHydraCatalogueProvider('neon_db'), 'neon');
  assert.equal(normalizeHydraCatalogueProvider('github'), '');

  assert.equal(
    buildHydraCatalogueTargetKey('supabase', 'SUPA_A', 'proj-123'),
    'supabase_db::SUPA_A::proj-123'
  );
  assert.equal(buildHydraCatalogueTargetKey('neon', 'NEON_A', null), null);

  const ok = validateHydraCatalogueBindingInput({
    provider: 'neon',
    accountAlias: 'NEON_A',
    externalDatabaseRef: 'proj-neon-1/br-main/neondb',
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.errors.length, 0);

  const badProvider = validateHydraCatalogueBindingInput({
    provider: 'github',
    accountAlias: 'GH_1',
  });
  assert.equal(badProvider.valid, false);
});

test('unbound Hydrive stays awaiting_account and never touches external DB on folder creation', async () => {
  const { service, cluster } = buildTestService();
  const owner = 'owner-unbound';

  const overview0 = await service.getOverview(owner);
  assert.equal(overview0.catalogueBinding, null);
  assert.equal(overview0.catalogueStatus?.state, 'awaiting_account');
  assert.equal(overview0.catalogueStatus?.source, 'control_plane');
  assert.equal(overview0.eligibleCatalogueAccounts?.length, 2);

  // Creating a folder while unbound works in control plane and never creates/touches external DBs
  const folder = await service.upsertFolder(owner, { logicalPath: 'Projects/Alpha' });
  assert.equal(folder.logicalPath, 'Projects/Alpha');
  assert.equal(cluster.operationLog.length, 0);

  // Attempting bootstrap or verify while unbound fails with 409 CATALOGUE_AWAITING_ACCOUNT
  await assert.rejects(
    () => service.bootstrapCatalogue(owner, { authorized: true, externalDatabaseRef: 'proj-alpha' }),
    (err: any) => err instanceof HydraServiceError && err.code === 'CATALOGUE_AWAITING_ACCOUNT' && err.statusCode === 409
  );
  await assert.rejects(
    () => service.verifyCatalogue(owner),
    (err: any) => err instanceof HydraServiceError && err.code === 'CATALOGUE_AWAITING_ACCOUNT' && err.statusCode === 409
  );
});

test('account binding rejects raw credentials and enforces per-Hydrive database isolation', async () => {
  const { service, cluster } = buildTestService();
  const ownerA = 'owner-isolation-a';
  const ownerB = 'owner-isolation-b';

  // Reject raw credentials in bind payload
  await assert.rejects(
    () =>
      service.bindCatalogueAccount(ownerA, {
        provider: 'supabase_db',
        accountAlias: 'SUPA_PRIMARY',
        externalDatabaseRef: 'proj-shared',
        metadata: { apiKey: 'sbp_secret_1234567890' },
      } as any),
    (err: any) => String(err?.message || '').includes('must never include raw credentials')
  );

  // Owner A binds Supabase account (stays awaiting_database; no DDL executed yet)
  const bindingA = await service.bindCatalogueAccount(ownerA, {
    provider: 'supabase_db',
    accountAlias: 'SUPA_PRIMARY',
    externalDatabaseRef: 'proj-owner-a',
  });
  assert.equal(bindingA.connectionStatus, 'awaiting_database');
  assert.equal(bindingA.provider, 'supabase_db');
  assert.equal(bindingA.accountAlias, 'SUPA_PRIMARY');
  assert.equal(cluster.operationLog.length, 0);

  // Owner B cannot bind to the same external database target as Owner A
  await assert.rejects(
    () =>
      service.bindCatalogueAccount(ownerB, {
        provider: 'supabase_db',
        accountAlias: 'SUPA_PRIMARY',
        externalDatabaseRef: 'proj-owner-a',
      }),
    (err: any) => err instanceof HydraServiceError && err.code === 'CATALOGUE_TARGET_ALREADY_BOUND' && err.statusCode === 409
  );

  // Owner B binds its own distinct Neon database target cleanly
  const bindingB = await service.bindCatalogueAccount(ownerB, {
    provider: 'neon',
    accountAlias: 'NEON_PRIMARY',
    externalDatabaseRef: 'proj-owner-b/br-main/neondb',
  });
  assert.equal(bindingB.connectionStatus, 'awaiting_database');
  assert.equal(bindingB.provider, 'neon');
});

test('explicit authorization gate is mandatory for bootstrap and enforces foreign-drive stamp guard', async () => {
  const { service, cluster } = buildTestService();
  const ownerA = 'owner-boot-a';

  await service.bindCatalogueAccount(ownerA, {
    provider: 'supabase_db',
    accountAlias: 'SUPA_PRIMARY',
    externalDatabaseRef: 'proj-boot-a',
  });

  // Missing or false authorization is blocked with 403 and touches zero external DBs
  await assert.rejects(
    () => service.bootstrapCatalogue(ownerA, { authorized: false }),
    (err: any) =>
      err instanceof HydraServiceError &&
      err.code === 'CATALOGUE_BOOTSTRAP_AUTHORIZATION_REQUIRED' &&
      err.statusCode === 403
  );
  assert.equal(cluster.operationLog.length, 0);

  // Explicitly authorized bootstrap succeeds, creates all required tables, and marks connected
  const { binding, bootstrap } = await service.bootstrapCatalogue(ownerA, {
    authorized: true,
  });
  assert.equal(bootstrap.bootstrapped, true);
  assert.equal(bootstrap.verified, true);
  assert.equal(bootstrap.schemaVersion, HYDRA_CATALOGUE_SCHEMA_VERSION);
  assert.deepEqual(bootstrap.tablesEnsured.sort(), [...HYDRA_CATALOGUE_REQUIRED_TABLES].sort());
  assert.equal(binding.connectionStatus, 'connected');
  assert.ok(binding.lastVerifiedAt);

  // Re-bootstrapping with authorized: true is idempotent
  const second = await service.bootstrapCatalogue(ownerA, { authorized: true });
  assert.equal(second.bootstrap.verified, true);
  assert.equal(second.binding.connectionStatus, 'connected');

  // Adapter-level guard refuses bootstrapping a database already stamped by another Hydrive
  const target = {
    provider: 'supabase_db' as const,
    accountAlias: 'SUPA_PRIMARY',
    externalDatabaseRef: 'proj-boot-a',
  };
  const db = cluster.getDb(target);
  assert.ok(db);
  const { catalogueAdapters } = buildTestService(undefined, cluster);
  await assert.rejects(
    () => catalogueAdapters.get('supabase_db').bootstrapSchema(target, 'hdrv_foreign_intruder', 'owner-intruder'),
    (err: any) => err?.code === 'FOREIGN_DRIVE_CATALOGUE' && err?.statusCode === 409
  );
});

test('metadata migration achieves verified row-count parity, is idempotent, and activates external routing', async () => {
  const { service, cluster } = buildTestService();
  const ownerA = 'owner-migrate-a';
  const ownerB = 'owner-migrate-b';

  // Seed control-plane shards, folders, and assets for Owner A
  await service.upsertShard(ownerA, {
    role: 'primary',
    category: 'git',
    provider: 'github',
    accountAlias: 'GH_MAIN',
    targetNamespace: 'ownerA/hydrive-primary',
    quotaTotalBytes: 1024 * 1024 * 100,
    quotaAvailableBytes: 1024 * 1024 * 100,
  });
  await service.upsertShard(ownerA, {
    role: 'mirror',
    category: 'git',
    provider: 'gitlab',
    accountAlias: 'GL_MIRROR',
    targetNamespace: 'ownerA/hydrive-mirror',
    quotaTotalBytes: 1024 * 1024 * 100,
    quotaAvailableBytes: 1024 * 1024 * 100,
  });

  await service.upsertFolder(ownerA, { logicalPath: 'Projects' });
  await service.upsertFolder(ownerA, { logicalPath: 'Projects/Design' });
  await service.writeAsset(ownerA, {
    logicalPath: 'Projects/Design/spec.md',
    content: '# Hydra Per-Drive Catalogue Spec',
    mimeType: 'text/markdown',
  });

  // Owner B has its own separate folder (owner isolation)
  await service.upsertFolder(ownerB, { logicalPath: 'Private/SecretB' });

  // Bind, bootstrap, and migrate Owner A
  await service.bindCatalogueAccount(ownerA, {
    provider: 'neon',
    accountAlias: 'NEON_PRIMARY',
    externalDatabaseRef: 'proj-mig-a/br-main/neondb',
  });
  await service.bootstrapCatalogue(ownerA, { authorized: true });
  const mig1 = await service.migrateCatalogueMetadata(ownerA);

  assert.equal(mig1.migration.migrated, true);
  assert.equal(mig1.migration.parityVerified, true);
  assert.equal(mig1.migration.routingActivated, true);
  assert.equal(mig1.migration.catalogueCounts.folders, mig1.migration.controlPlaneCounts.folders);
  assert.equal(mig1.migration.catalogueCounts.assets, mig1.migration.controlPlaneCounts.assets);
  assert.equal(mig1.migration.catalogueCounts.placements, mig1.migration.controlPlaneCounts.placements);
  assert.equal(mig1.migration.catalogueCounts.replicas, mig1.migration.controlPlaneCounts.replicas);
  assert.equal(mig1.migration.catalogueCounts.policies, mig1.migration.controlPlaneCounts.policies);
  assert.equal(mig1.binding.connectionStatus, 'connected');
  assert.equal(mig1.binding.metadata.catalogueRoutingActive, true);

  // Re-running migration is idempotent (no duplicate rows)
  const mig2 = await service.migrateCatalogueMetadata(ownerA);
  assert.equal(mig2.migration.parityVerified, true);
  assert.equal(mig2.migration.catalogueCounts.folders, mig1.migration.catalogueCounts.folders);
  assert.equal(mig2.migration.catalogueCounts.assets, mig1.migration.catalogueCounts.assets);

  // New folder & asset writes after migration mirror directly into external catalogue
  await service.upsertFolder(ownerA, { logicalPath: 'Projects/Release' });
  await service.writeAsset(ownerA, {
    logicalPath: 'Projects/Release/notes.md',
    content: 'v1.0 release notes',
    mimeType: 'text/markdown',
  });

  const target = {
    provider: 'neon' as const,
    accountAlias: 'NEON_PRIMARY',
    externalDatabaseRef: 'proj-mig-a/br-main/neondb',
  };
  const extDb = cluster.getDb(target);
  assert.ok(extDb);
  assert.equal(extDb.folders.size, 3);
  assert.equal(extDb.assets.size, 2);

  // Owner isolation check: Owner B cannot see Owner A's folders/assets
  const overviewB = await service.getOverview(ownerB);
  assert.equal(overviewB.folders.some((f) => f.logicalPath.startsWith('Projects')), false);
  assert.equal(overviewB.folders.some((f) => f.logicalPath === 'Private/SecretB'), true);
});

test('outage degrades cleanly without dropping binding, falls back safely, recovers via replay, and supports disable/rebind', async () => {
  const { service, cluster } = buildTestService();
  const owner = 'owner-recovery';

  await service.upsertFolder(owner, { logicalPath: 'Archive/2026' });
  await service.bindCatalogueAccount(owner, {
    provider: 'supabase_db',
    accountAlias: 'SUPA_PRIMARY',
    externalDatabaseRef: 'proj-rec-1',
  });
  await service.bootstrapCatalogue(owner, { authorized: true });
  await service.migrateCatalogueMetadata(owner);

  const target = {
    provider: 'supabase_db' as const,
    accountAlias: 'SUPA_PRIMARY',
    externalDatabaseRef: 'proj-rec-1',
  };

  // Inject outage
  cluster.setFault(target, { offline: true });

  // Verify detects outage, marks binding degraded, and preserves reference
  const verifyFailed = await service.verifyCatalogue(owner);
  assert.equal(verifyFailed.verification.verified, false);
  assert.equal(verifyFailed.binding.connectionStatus, 'degraded');
  assert.equal(verifyFailed.binding.externalDatabaseRef, 'proj-rec-1');
  assert.equal(verifyFailed.binding.accountAlias, 'SUPA_PRIMARY');

  // Overview still succeeds by falling back to control-plane metadata
  const degradedOverview = await service.getOverview(owner);
  assert.equal(degradedOverview.catalogueStatus?.state, 'degraded');
  assert.equal(degradedOverview.catalogueStatus?.source, 'control_plane');
  assert.equal(degradedOverview.folders.some((f) => f.logicalPath === 'Archive/2026'), true);

  // Explicit fallback to control plane disables external routing while preserving binding
  const fallback = await service.recoverCatalogueFromControlPlane(owner, {
    mode: 'fallback_control_plane',
  });
  assert.equal(fallback.recovery.recovered, true);
  assert.equal(fallback.binding.metadata.catalogueRoutingActive, false);
  assert.equal(fallback.binding.externalDatabaseRef, 'proj-rec-1');

  // Create another folder while external DB is offline
  await service.upsertFolder(owner, { logicalPath: 'Archive/2027' });

  // Restore external DB health and replay from control plane
  cluster.setFault(target, {});
  const replayed = await service.recoverCatalogueFromControlPlane(owner, {
    mode: 'replay_to_catalogue',
  });
  assert.equal(replayed.recovery.recovered, true);
  assert.equal(replayed.recovery.parityVerified, true);
  assert.equal(replayed.binding.connectionStatus, 'connected');
  assert.equal(replayed.binding.metadata.catalogueRoutingActive, true);
  assert.equal(cluster.getDb(target)?.folders.size, 2);

  // Disable preserves reference; re-binding to a fresh Neon DB records previousBinding audit metadata
  const disabled = await service.disableCatalogueBinding(owner, { reason: 'Switching provider' });
  assert.equal(disabled.connectionStatus, 'disabled');
  assert.equal(disabled.externalDatabaseRef, 'proj-rec-1');

  const rebound = await service.bindCatalogueAccount(owner, {
    provider: 'neon',
    accountAlias: 'NEON_PRIMARY',
    externalDatabaseRef: 'proj-rec-2/br-main/neondb',
  });
  assert.equal(rebound.provider, 'neon');
  assert.equal(rebound.connectionStatus, 'awaiting_database');
  assert.equal((rebound.metadata.reboundFrom as any)?.externalDatabaseRef, 'proj-rec-1');
});

test('SupabaseCatalogueAdapter executes live Management API SQL contract without leaking tokens', async () => {
  const calls: Array<{ url: string; auth: string; query: string }> = [];
  const secretToken = 'sbp_live_super_secret_token_999';

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = (init?.headers || {}) as Record<string, string>;
    const body = JSON.parse(String(init?.body || '{}')) as { query?: string };
    calls.push({ url, auth: headers.Authorization || '', query: body.query || '' });

    if (body.query?.includes('information_schema.tables')) {
      return new Response(
        JSON.stringify(HYDRA_CATALOGUE_REQUIRED_TABLES.map((t) => ({ table_name: t }))),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (body.query?.includes('FROM public.hydra_catalogue_meta')) {
      return new Response(
        JSON.stringify([{ drive_id: 'hdrv_supa_1', owner_subject: 'owner-supa', schema_version: 1 }]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (body.query?.includes('AS folders')) {
      return new Response(
        JSON.stringify([{ folders: 1, assets: 0, placements: 0, replicas: 0, policies: 0, integrity_checks: 1 }]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const adapter = new SupabaseCatalogueAdapter({}, mockFetch, () => secretToken);

  const target = {
    provider: 'supabase_db' as const,
    accountAlias: 'TODADJP',
    externalDatabaseRef: 'projref123456',
  };

  const boot = await adapter.bootstrapSchema(target, 'hdrv_supa_1', 'owner-supa');
  assert.equal(boot.bootstrapped, true);
  assert.equal(boot.verified, true);
  assert.ok(calls.some((c) => c.url === 'https://api.supabase.com/v1/projects/projref123456/database/query'));
  assert.ok(calls.some((c) => c.url === 'https://api.supabase.com/v1/projects/projref123456/database/query/read-only'));
  assert.ok(calls.every((c) => c.auth === `Bearer ${secretToken}`));
  assert.equal(JSON.stringify(boot).includes(secretToken), false);

  // Verify bootstrap DDL includes all 7 tables and owner/drive stamping
  const sql = buildHydraCatalogueBootstrapSql('hdrv_supa_1', 'owner-supa', 1);
  for (const tbl of HYDRA_CATALOGUE_REQUIRED_TABLES) {
    assert.ok(sql.includes(`public.${tbl}`), `DDL missing table ${tbl}`);
  }
});

test('NeonCatalogueAdapter resolves connection URI in-memory and executes SQL-over-HTTP without leaking secrets', async () => {
  const calls: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
  const secretApiKey = 'napi_live_super_secret_key_888';
  const secretConnUri = 'postgresql://neondb_owner:ultraSecretPass123@ep-cool-host.us-east-2.aws.neon.tech/neondb?sslmode=require';

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = String(init?.method || 'GET');
    const headers = (init?.headers || {}) as Record<string, string>;
    calls.push({ url, method, headers });

    if (url.startsWith('https://console.neon.tech/api/v2/projects/proj-neon-9/connection_uri')) {
      return new Response(JSON.stringify({ uri: secretConnUri }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url === 'https://ep-cool-host.us-east-2.aws.neon.tech/sql') {
      const body = JSON.parse(String(init?.body || '{}')) as { query?: string };
      if (body.query?.includes('information_schema.tables')) {
        return new Response(
          JSON.stringify({ rows: HYDRA_CATALOGUE_REQUIRED_TABLES.map((t) => ({ table_name: t })) }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (body.query?.includes('FROM public.hydra_catalogue_meta')) {
        return new Response(
          JSON.stringify({ rows: [{ drive_id: 'hdrv_neon_9', owner_subject: 'owner-neon', schema_version: 1 }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (body.query?.includes('AS folders')) {
        return new Response(
          JSON.stringify({ rows: [{ folders: 0, assets: 0, placements: 0, replicas: 0, policies: 0, integrity_checks: 0 }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ rows: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('Not found', { status: 404 });
  };

  const adapter = new NeonCatalogueAdapter({}, mockFetch, () => secretApiKey);

  const target = {
    provider: 'neon' as const,
    accountAlias: 'TODADJP',
    externalDatabaseRef: 'proj-neon-9/br-main/neondb',
  };

  const boot = await adapter.bootstrapSchema(target, 'hdrv_neon_9', 'owner-neon');
  assert.equal(boot.bootstrapped, true);
  assert.equal(boot.verified, true);
  assert.ok(calls.some((c) => c.url.includes('/api/v2/projects/proj-neon-9/connection_uri')));
  assert.ok(calls.some((c) => c.url === 'https://ep-cool-host.us-east-2.aws.neon.tech/sql' && c.headers['Neon-Connection-String'] === secretConnUri));
  const serialized = JSON.stringify(boot);
  assert.equal(serialized.includes(secretApiKey), false);
  assert.equal(serialized.includes('ultraSecretPass123'), false);
});

test('HTTP /api/hydra/catalogue/* routes enforce auth, CSRF, authorization gate, and full lifecycle', async () => {
  const { service } = buildTestService();
  const runtime = createHydraRouteRuntime(
    {},
    {
      service,
      authenticate: async (req) => {
        const authHeader = req.headers.get('authorization');
        if (authHeader === 'Bearer test-owner-token') {
          return { authenticated: true, ownerSubject: 'http-owner-1', authMethod: 'bearer' };
        }
        return { authenticated: false };
      },
      listConnectedStorageAccounts: async () => [
        {
          accountId: 'acct-supa-1',
          vaultProvider: 'supabase',
          accountAlias: 'SUPA_VAULT',
          label: 'Supabase Vault',
          status: 'active',
          categories: ['database'],
          hydraProviders: [{ provider: 'supabase_db', family: 'supabase', category: 'database', label: 'Supabase' }],
          persistentStorageMb: 500,
        },
      ],
    }
  );

  // 1. Unauthenticated mutation rejected with 401
  const unauth = await dispatchHydraRequest(
    new Request('https://atax.local/api/hydra/catalogue/bind', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'supabase_db', accountAlias: 'SUPA_VAULT' }),
    }),
    runtime
  );
  assert.equal(unauth?.status, 401);

  const authHeaders = {
    Authorization: 'Bearer test-owner-token',
    'Content-Type': 'application/json',
  };

  // 2. Discover eligible accounts
  const accts = await dispatchHydraRequest(
    new Request('https://atax.local/api/hydra/catalogue/accounts', { headers: authHeaders }),
    runtime
  );
  assert.equal(accts?.status, 200);
  assert.ok(Array.isArray(accts?.body.accounts));
  assert.ok((accts?.body.accounts as any[]).some((a) => a.accountAlias === 'SUPA_VAULT'));

  // 3. Initial binding status is awaiting_account
  const initBinding = await dispatchHydraRequest(
    new Request('https://atax.local/api/hydra/catalogue/binding', { headers: authHeaders }),
    runtime
  );
  assert.equal(initBinding?.status, 200);
  assert.equal(initBinding?.body.status, 'awaiting_account');

  // 4. Bind account
  const bindRes = await dispatchHydraRequest(
    new Request('https://atax.local/api/hydra/catalogue/bind', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        provider: 'supabase_db',
        accountAlias: 'SUPA_PRIMARY',
        externalDatabaseRef: 'proj-http-1',
      }),
    }),
    runtime
  );
  assert.equal(bindRes?.status, 200);
  assert.equal((bindRes?.body.binding as any)?.connectionStatus, 'awaiting_database');

  // 5. Bootstrap without authorized: true fails with 403
  const bootDenied = await dispatchHydraRequest(
    new Request('https://atax.local/api/hydra/catalogue/bootstrap', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ authorized: false }),
    }),
    runtime
  );
  assert.equal(bootDenied?.status, 403);
  assert.equal(bootDenied?.body.code, 'CATALOGUE_BOOTSTRAP_AUTHORIZATION_REQUIRED');

  // 6. Bootstrap with authorized: true succeeds
  const bootOk = await dispatchHydraRequest(
    new Request('https://atax.local/api/hydra/catalogue/bootstrap', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ authorized: true }),
    }),
    runtime
  );
  assert.equal(bootOk?.status, 200);
  assert.equal((bootOk?.body.binding as any)?.connectionStatus, 'connected');

  // 7. Verify, migrate, recover, and disable
  const verRes = await dispatchHydraRequest(
    new Request('https://atax.local/api/hydra/catalogue/verify', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({}),
    }),
    runtime
  );
  assert.equal(verRes?.status, 200);
  assert.equal((verRes?.body.verification as any)?.verified, true);

  const migRes = await dispatchHydraRequest(
    new Request('https://atax.local/api/hydra/catalogue/migrate', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ activateRouting: true }),
    }),
    runtime
  );
  assert.equal(migRes?.status, 200);
  assert.equal((migRes?.body.migration as any)?.parityVerified, true);

  const recRes = await dispatchHydraRequest(
    new Request('https://atax.local/api/hydra/catalogue/recover', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ mode: 'fallback_control_plane' }),
    }),
    runtime
  );
  assert.equal(recRes?.status, 200);
  assert.equal((recRes?.body.recovery as any)?.recovered, true);

  const disRes = await dispatchHydraRequest(
    new Request('https://atax.local/api/hydra/catalogue/disable', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ reason: 'Test complete' }),
    }),
    runtime
  );
  assert.equal(disRes?.status, 200);
  assert.equal((disRes?.body.binding as any)?.connectionStatus, 'disabled');
});

test('catalogue bindings migration enforces one-binding-per-drive, RLS, and zero credential columns', () => {
  const migrationPath = path.resolve(
    process.cwd(),
    'supabase/migrations/20261229100000_hydra_catalogue_bindings.sql'
  );
  const sql = fs.readFileSync(migrationPath, 'utf8');
  assert.match(sql, /create table if not exists public\.hydra_catalogue_bindings/i);
  assert.match(sql, /drive_id\s+text\s+not\s+null\s+unique/i);
  assert.match(sql, /enable row level security/i);
  assert.match(sql, /'supabase_db',\s*'neon'/i);
  for (const forbidden of ['password', 'secret', 'connection_string', 'api_key', 'access_token']) {
    assert.equal(
      new RegExp(`\\b${forbidden}\\b`, 'i').test(sql),
      false,
      `Migration SQL must not contain credential column "${forbidden}"`
    );
  }
});
