import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VERIFIED_ACCOUNTS,
  resolveAccountIdentity,
  classifyRepository,
  enforceTransferAllowlist,
  validateManifest,
  inspectDependenciesAndOwnerRefs,
  transferRepositoryWithReceipt,
  runMigrationOrchestration,
} from './ultrst-armada-migration.mjs';

test('resolveAccountIdentity maps AUDIOSAMPLES_DINILMUSICK to @dinilmeditates without assuming alias == username', () => {
  const byAlias = resolveAccountIdentity(VERIFIED_ACCOUNTS, 'AUDIOSAMPLES_DINILMUSICK');
  assert.equal(byAlias.alias, 'AUDIOSAMPLES_DINILMUSICK');
  assert.equal(byAlias.verifiedLogin, 'dinilmeditates');

  const byLogin = resolveAccountIdentity(VERIFIED_ACCOUNTS, '@dinilmeditates');
  assert.equal(byLogin.alias, 'AUDIOSAMPLES_DINILMUSICK');
  assert.equal(byLogin.verifiedLogin, 'dinilmeditates');

  const consumer = resolveAccountIdentity(VERIFIED_ACCOUNTS, 'dextro1n1laevo');
  assert.equal(consumer.alias, 'DEXTRO1N1LAEVO');
  assert.equal(consumer.verifiedLogin, 'dextro1n1laevo');

  assert.throws(
    () => resolveAccountIdentity(VERIFIED_ACCOUNTS, 'unknown-account'),
    /No verified GitHub account/,
  );
  assert.throws(
    () => resolveAccountIdentity([{ alias: 'DINILMEDITATES', verifiedLogin: null }], 'DINILMEDITATES'),
    /no verified GitHub identity/,
  );
});

test('classifyRepository keeps exact-spelled core libraries, Skippo, Skiplet, and TMPO in dinilmusick', () => {
  for (const name of ['GutTS', 'GutCPP', 'GutRS', 'KrnlTS', 'FrnlTS', 'Kloks', 'Floks', 'Skipo', 'Skiplet', 'TMPO-SaaS-Starter']) {
    const res = classifyRepository({
      source_repository: `dinilmusick/${name}`,
      visibility: 'public',
      default_branch: 'main',
    });
    assert.equal(res.intended_destination, 'dinilmusick', `${name} must stay in dinilmusick`);
    assert.equal(res.action, 'keep');
    assert.equal(res.migration_readiness, 'excluded');
  }

  // Exact spelling enforcement: Kernel / Fernal are NOT treated as KRNL / FRNL
  for (const misspelled of ['Kernel', 'Fernal']) {
    const res = classifyRepository({
      source_repository: `dinilmusick/${misspelled}`,
      visibility: 'private',
      default_branch: 'main',
    });
    assert.equal(res.intended_destination, 'hold_ambiguous');
    assert.equal(res.action, 'hold');
    assert.equal(res.migration_readiness, 'ambiguous');
  }
});

test('classifyRepository routes approved private consumer apps to dextro1n1laevo and MDT-* to dinilmeditates', () => {
  const aiko = classifyRepository({
    source_repository: 'dinilmusick/Aiko',
    repository_id: 101,
    visibility: 'private',
    default_branch: 'main',
  }, { hasTransferCapability: true });
  assert.equal(aiko.intended_destination, 'dextro1n1laevo');
  assert.equal(aiko.action, 'transfer');
  assert.equal(aiko.migration_readiness, 'ready');

  const mdt = classifyRepository({
    source_repository: 'dinilmusick/MDT-Compression-is-Intelligence',
    repository_id: 202,
    visibility: 'private',
    default_branch: 'main',
  }, { hasTransferCapability: true });
  assert.equal(mdt.intended_destination, 'dinilmeditates');
  assert.equal(mdt.action, 'transfer');
  assert.equal(mdt.migration_readiness, 'ready');

  // Public consumer app must be held as ambiguous rather than moved
  const publicAiko = classifyRepository({
    source_repository: 'dinilmusick/Aiko',
    visibility: 'public',
    default_branch: 'main',
  });
  assert.equal(publicAiko.action, 'hold');
  assert.equal(publicAiko.migration_readiness, 'ambiguous');
});

test('classifyRepository marks unlisted repositories as ambiguous instead of guessing', () => {
  const res = classifyRepository({
    source_repository: 'dinilmusick/Kone',
    visibility: 'private',
    default_branch: 'main',
  });
  assert.equal(res.intended_destination, 'hold_ambiguous');
  assert.equal(res.action, 'hold');
  assert.equal(res.migration_readiness, 'ambiguous');
});

test('enforceTransferAllowlist blocks core libraries, TMPO, Skippo, Skiplet, ambiguous, and non-private consumer repos', () => {
  assert.throws(() => enforceTransferAllowlist({
    source_repository: 'dinilmusick/KrnlTS',
    classification_category: 'core_library',
    action: 'transfer',
    intended_destination: 'dextro1n1laevo',
    visibility: 'public',
  }), /excluded from transfer/);

  assert.throws(() => enforceTransferAllowlist({
    source_repository: 'dinilmusick/Skiplet',
    classification_category: 'skiplet',
    action: 'transfer',
    intended_destination: 'dinilmeditates',
    visibility: 'public',
  }), /excluded from transfer/);

  assert.throws(() => enforceTransferAllowlist({
    source_repository: 'dinilmusick/Aiko',
    classification_category: 'consumer_application',
    action: 'transfer',
    intended_destination: 'dextro1n1laevo',
    visibility: 'public',
  }), /requires private visibility/);

  assert.equal(enforceTransferAllowlist({
    source_repository: 'dinilmusick/Aiko',
    classification_category: 'consumer_application',
    action: 'transfer',
    intended_destination: 'dextro1n1laevo',
    visibility: 'private',
  }), true);
});

test('validateManifest enforces required fields and rejects duplicate or invalid entries', () => {
  const valid = validateManifest({
    repositories: [
      {
        source_repository: 'dinilmusick/Aiko',
        repository_id: null,
        visibility: 'private',
        default_branch: 'main',
        intended_destination: 'dextro1n1laevo',
        classification_category: 'consumer_application',
        action: 'transfer',
        classification_reason: 'Approved consumer app',
        migration_readiness: 'blocked_dependency',
        known_blockers: ['missing_agent5_atax_transfer_capability'],
      },
    ],
  });
  assert.equal(valid.valid, true);

  const invalid = validateManifest({
    repositories: [
      {
        source_repository: 'bad-format',
        visibility: 'internal',
      },
    ],
  });
  assert.equal(invalid.valid, false);
  assert.ok(invalid.errors.length >= 3);
});

test('inspectDependenciesAndOwnerRefs detects git+https://github.com/dinilmusick and worker URLs', () => {
  const report = inspectDependenciesAndOwnerRefs({
    repository: 'dinilmusick/Brwlr',
    packageJson: {
      dependencies: {
        krnlts: 'git+https://github.com/dinilmusick/KrnlTS.git',
        '@dinilmusick/gutts': '2.1.1',
        '@ultrst-armada/kloks': '2.0.5',
      },
    },
    workflows: [
      {
        path: '.github/workflows/live-cloudflare-oidc-smoke.yml',
        content: 'run: bash scripts/smoke.sh https://srkl-engine.todadjp.workers.dev',
      },
    ],
  });
  assert.equal(report.warning_count, 4);
  assert.equal(report.warnings[0].type, 'git_owner_dependency');
  assert.equal(report.warnings[3].type, 'cloudflare_worker_endpoint');
});

test('transferRepositoryWithReceipt returns blocked when Agent 5 capability is unavailable', async () => {
  const receipt = await transferRepositoryWithReceipt({
    entry: {
      source_repository: 'dinilmusick/Aiko',
      repository_id: null,
      visibility: 'private',
      default_branch: 'main',
      intended_destination: 'dextro1n1laevo',
      classification_category: 'consumer_application',
      action: 'transfer',
    },
    ataxClient: {
      inspectRepository: async () => ({}),
      // transferRepository intentionally absent (Agent 5 not yet merged)
    },
  });
  assert.equal(receipt.status, 'blocked');
  assert.equal(receipt.error_code, 'AGENT5_CAPABILITY_UNAVAILABLE');
  assert.equal(receipt.attempts, 0);
});

test('transferRepositoryWithReceipt retries transient errors and verifies destination ownership & metadata', async () => {
  let calls = 0;
  const mockClient = {
    transferRepository: async ({ account, repository, new_owner, preserve_visibility, preserve_history }) => {
      calls += 1;
      assert.equal(account, 'DINILMUSICK');
      assert.equal(repository, 'dinilmusick/MDT-Compression-is-Intelligence');
      assert.equal(new_owner, 'dinilmeditates');
      assert.equal(preserve_visibility, true);
      assert.equal(preserve_history, true);
      if (calls === 1) {
        const err = new Error('Upstream HTTP 503');
        err.statusCode = 503;
        throw err;
      }
      return { transfer_id: 'tx-mdt-1' };
    },
    inspectRepository: async ({ account, repository }) => {
      assert.equal(account, 'AUDIOSAMPLES_DINILMUSICK');
      assert.equal(repository, 'dinilmeditates/MDT-Compression-is-Intelligence');
      return {
        repository: 'dinilmeditates/MDT-Compression-is-Intelligence',
        visibility: 'private',
        default_branch: 'main',
      };
    },
    listBranches: async () => ['main', 'dev'],
    listWorkflows: async () => ['ci.yml'],
  };

  const receipt = await transferRepositoryWithReceipt({
    entry: {
      source_repository: 'dinilmusick/MDT-Compression-is-Intelligence',
      repository_id: 202,
      visibility: 'private',
      default_branch: 'main',
      intended_destination: 'dinilmeditates',
      classification_category: 'meditation_series',
      action: 'transfer',
    },
    ataxClient: mockClient,
    retryDelayMs: 1,
  });

  assert.equal(receipt.status, 'verified');
  assert.equal(receipt.attempts, 2);
  assert.equal(receipt.verified_destination_owner, 'dinilmeditates');
  assert.equal(receipt.owner_verified, true);
  assert.equal(receipt.visibility_preserved, true);
  assert.equal(receipt.default_branch_preserved, true);
  assert.equal(receipt.branches_validated, true);
  assert.equal(receipt.workflows_count, 1);
  assert.equal(receipt.transfer_id, 'tx-mdt-1');
});

test('runMigrationOrchestration skips keep/hold entries and only executes approved transfers', async () => {
  const transferred = [];
  const manifest = {
    repositories: [
      {
        source_repository: 'dinilmusick/GutTS',
        repository_id: null,
        visibility: 'public',
        default_branch: 'main',
        intended_destination: 'dinilmusick',
        classification_category: 'core_library',
        action: 'keep',
        classification_reason: 'Core library',
        migration_readiness: 'excluded',
        known_blockers: [],
      },
      {
        source_repository: 'dinilmusick/Aiko',
        repository_id: 101,
        visibility: 'private',
        default_branch: 'main',
        intended_destination: 'dextro1n1laevo',
        classification_category: 'consumer_application',
        action: 'transfer',
        classification_reason: 'Approved consumer app',
        migration_readiness: 'ready',
        known_blockers: [],
      },
    ],
  };

  const summary = await runMigrationOrchestration({
    manifest,
    ataxClient: {
      transferRepository: async (args) => {
        transferred.push(args.repository);
        return { transfer_id: 'tx-1' };
      },
      inspectRepository: async ({ repository }) => ({
        repository,
        visibility: 'private',
        default_branch: 'main',
      }),
    },
  });

  assert.equal(summary.total_repositories, 2);
  assert.equal(summary.transfer_attempted, 1);
  assert.equal(summary.skipped_count, 1);
  assert.deepEqual(transferred, ['dinilmusick/Aiko']);
  assert.equal(summary.receipts[0].status, 'verified');
});

import { createAtaxMcpClient } from './ultrst-armada-migration.mjs';

test('createAtaxMcpClient maps to Agent 5 PR #1887 M-series tool names and parameters', async () => {
  const calls = [];
  const client = createAtaxMcpClient(async (tool, args) => {
    calls.push({ tool, args });
    if (tool === 'atax_github_repository_transfer') {
      return { transfer_id: 'tx-agent5-1' };
    }
    if (tool === 'atax_github_repository_inspect') {
      return {
        repository: 'dextro1n1laevo/Aiko',
        visibility: 'private',
        default_branch: 'main',
      };
    }
    if (tool === 'atax_github_repository_branches_list') {
      return { branches: [{ name: 'main' }] };
    }
    if (tool === 'atax_github_migration_readiness_report') {
      return { workflows: ['validate.yml', 'skipo-pages.yml'] };
    }
    return {};
  });

  const receipt = await transferRepositoryWithReceipt({
    entry: {
      source_repository: 'dinilmusick/Aiko',
      repository_id: 999,
      visibility: 'private',
      default_branch: 'main',
      intended_destination: 'dextro1n1laevo',
      classification_category: 'consumer_application',
      action: 'transfer',
    },
    ataxClient: client,
  });

  assert.equal(receipt.status, 'verified');
  assert.equal(receipt.branches_validated, true);
  assert.equal(receipt.workflows_count, 2);
  assert.deepEqual(
    calls.map((c) => c.tool),
    [
      'atax_github_repository_transfer',
      'atax_github_repository_inspect',
      'atax_github_repository_branches_list',
      'atax_github_migration_readiness_report',
    ],
  );
  assert.equal(calls[0].args.source_account, 'DINILMUSICK');
  assert.equal(calls[0].args.destination_account, 'DEXTRO1N1LAEVO');
  assert.deepEqual(calls[0].args.allowlist, ['dinilmusick/Aiko']);
});
