import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProviderAccountSummary } from '../types/substrate';
import {
  accountKeyOf,
  assignAccountToGroup,
  createCustomGroupRecord,
  deleteCustomGroupRecord,
  groupAccountsByProviderInternal,
  moveAccountToGroup,
  removeAccountFromGroup,
  resolveCustomAccountGroups,
  updateCustomGroupRecord,
} from './customAccountGroups';

function makeAccount(
  provider: string,
  alias: string,
  overrides: Partial<ProviderAccountSummary> = {},
): ProviderAccountSummary {
  return {
    provider,
    alias,
    accountId: null,
    enabled: true,
    metadata: {},
    lastProbeOk: true,
    lastProbeAt: null,
    ...overrides,
  } as ProviderAccountSummary;
}

test('email-based custom group auto-collects accounts across multiple providers', () => {
  const accounts = [
    makeAccount('github', 'PERSONAL', { metadata: { email: 'Dev@Example.com' } }),
    makeAccount('google', 'WORKSPACE', { accountId: 'dev@example.com' }),
    makeAccount('cloudflare', 'MAIN', { metadata: { ownerEmail: 'other@example.com' } }),
  ];

  const emailGroup = createCustomGroupRecord('dev@example.com');
  assert.equal(emailGroup.emailMatch, 'dev@example.com');

  const resolved = resolveCustomAccountGroups(accounts, [emailGroup]);
  assert.equal(resolved.groups.length, 1);
  assert.deepEqual(
    resolved.groups[0].accounts.map(accountKeyOf).sort(),
    ['github:PERSONAL', 'google:WORKSPACE'],
  );
  assert.equal(resolved.groups[0].matchSources['github:PERSONAL'], 'email');
  assert.equal(resolved.groups[0].matchSources['google:WORKSPACE'], 'email');

  // Internal provider indexing remains intact
  assert.deepEqual(Object.keys(resolved.groups[0].accountsByProvider).sort(), ['github', 'google']);
  assert.deepEqual(Object.keys(resolved.internalByProvider).sort(), ['cloudflare', 'github', 'google']);

  // Non-matching account lands in ungrouped
  assert.deepEqual(resolved.ungrouped.map(accountKeyOf), ['cloudflare:MAIN']);
});

test('non-email custom group supports manual assign, move, remove, rename, and delete', () => {
  const accounts = [
    makeAccount('github', 'WORK_GH', { metadata: { email: 'alice@corp.io' } }),
    makeAccount('openai', 'PROD_AI', { metadata: { email: 'ops@corp.io' } }),
    makeAccount('supabase', 'CORE_DB', { metadata: { email: 'alice@corp.io' } }),
  ];

  const aliceEmail = createCustomGroupRecord('Alice Personal', { emailMatch: 'alice@corp.io' });
  const prodGroup = createCustomGroupRecord('Production Infra');
  assert.equal(prodGroup.emailMatch, null);

  let groups = [aliceEmail, prodGroup];
  groups = assignAccountToGroup(groups, prodGroup.groupId, 'openai:PROD_AI');

  let resolved = resolveCustomAccountGroups(accounts, groups);
  assert.deepEqual(
    resolved.groups.find((g) => g.groupId === prodGroup.groupId)?.accounts.map(accountKeyOf),
    ['openai:PROD_AI'],
  );
  assert.equal(resolved.ungrouped.length, 0);

  // Move email-matched account out of Alice into Production Infra (exclusions prevent snap-back)
  groups = moveAccountToGroup(groups, prodGroup.groupId, accounts[0]);
  resolved = resolveCustomAccountGroups(accounts, groups);
  assert.deepEqual(
    resolved.groups.find((g) => g.groupId === aliceEmail.groupId)?.accounts.map(accountKeyOf),
    ['supabase:CORE_DB'],
  );
  assert.deepEqual(
    resolved.groups.find((g) => g.groupId === prodGroup.groupId)?.accounts.map(accountKeyOf).sort(),
    ['github:WORK_GH', 'openai:PROD_AI'],
  );

  // Remove email-matched account from Alice explicitly
  groups = removeAccountFromGroup(groups, aliceEmail.groupId, 'supabase:CORE_DB', accounts[2]);
  resolved = resolveCustomAccountGroups(accounts, groups);
  assert.deepEqual(
    resolved.groups.find((g) => g.groupId === aliceEmail.groupId)?.accounts,
    [],
  );
  assert.deepEqual(resolved.ungrouped.map(accountKeyOf), ['supabase:CORE_DB']);

  // Rename and delete
  groups = updateCustomGroupRecord(groups, prodGroup.groupId, { displayName: 'Client Prod' });
  assert.equal(groups.find((g) => g.groupId === prodGroup.groupId)?.displayName, 'Client Prod');

  groups = deleteCustomGroupRecord(groups, aliceEmail.groupId);
  assert.equal(groups.length, 1);
  assert.equal(groupAccountsByProviderInternal(accounts).github.length, 1);
});
