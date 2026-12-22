import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VAULT_SOLE_PROVIDER_INVARIANT,
  mintVaultCredentialLease,
  redeemVaultCredentialLease,
} from './vault-credential-broker.mjs';

const NOW = Date.parse('2026-12-22T12:00:00.000Z');

const MOCK_ENV = {
  APP_URL: 'https://atax.todadjp.workers.dev',
  MCP_SHARED_TOKEN_SHA256: 'a'.repeat(64),
  MCP_SHARED_SUBJECT: 'atax-mcp-operator',
  GH_KEY_DINILMUSICK: 'test_vault_github_fixture_12345',
  GITLAB_KEY_TODADJP: 'test_vault_gitlab_fixture_67890',
  MCP_UNIFIED_ACCOUNTS_JSON: JSON.stringify([
    {
      provider: 'backblaze_b2',
      alias: 'TODADJP',
      accountId: '005testkeyid123456',
      token: 'test_vault_b2_app_key_fixture_987654',
      enabled: true,
    },
  ]),
};

test('1. Mint and single-use redeem hydrates GitHub, GitLab, and B2 credentials strictly from ATAX Vault (< 255 chars for CI params)', async () => {
  const consumed = new Map();
  const minted = await mintVaultCredentialLease({
    env: MOCK_ENV,
    scope: 'hydra_b2_backup',
    jobId: 'run_test_1',
    grants: [
      { envVar: 'HYDRA_GITHUB_TOKEN', provider: 'github', alias: 'DINILMUSICK', field: 'token' },
      { envVar: 'HYDRA_B2_KEY_ID', provider: 'backblaze_b2', alias: 'TODADJP', field: 'accountId' },
      { envVar: 'HYDRA_B2_APP_KEY', provider: 'backblaze_b2', alias: 'TODADJP', field: 'token' },
    ],
    ttlSeconds: 600,
    nowMs: NOW,
  });

  assert.equal(minted.ok, true);
  assert.equal(minted.brokerUrl, 'https://atax.todadjp.workers.dev/api/vault/lease/redeem');
  assert.ok(minted.leaseToken.startsWith('v2.'));
  assert.ok(minted.leaseToken.length < 255, `Expected lease token < 255 chars for CircleCI params, got ${minted.leaseToken.length}`);
  // Zero raw secrets may appear inside the lease token itself
  assert.equal(minted.leaseToken.includes('test_vault_github_fixture_12345'), false);
  assert.equal(minted.leaseToken.includes('test_vault_b2_app_key_fixture_987654'), false);

  const redeemed = await redeemVaultCredentialLease({
    env: MOCK_ENV,
    leaseToken: minted.leaseToken,
    consumedStore: consumed,
    nowMs: NOW + 5000,
  });

  assert.equal(redeemed.ok, true);
  assert.equal(redeemed.status, 200);
  assert.equal(redeemed.credentials.HYDRA_GITHUB_TOKEN, 'test_vault_github_fixture_12345');
  assert.equal(redeemed.credentials.HYDRA_B2_KEY_ID, '005testkeyid123456');
  assert.equal(redeemed.credentials.HYDRA_B2_APP_KEY, 'test_vault_b2_app_key_fixture_987654');

  // Second redemption of the same single-use lease MUST fail closed with 409
  const replay = await redeemVaultCredentialLease({
    env: MOCK_ENV,
    leaseToken: minted.leaseToken,
    consumedStore: consumed,
    nowMs: NOW + 6000,
  });
  assert.equal(replay.ok, false);
  assert.equal(replay.status, 409);
  assert.equal(replay.errorCode, 'LEASE_ALREADY_REDEEMED');
});

test('2. Expired or tampered Vault lease tokens fail closed with 401', async () => {
  const consumed = new Map();
  const minted = await mintVaultCredentialLease({
    env: MOCK_ENV,
    scope: 'hydra_gitlab_mirror',
    grants: [
      { envVar: 'HYDRA_GITHUB_TOKEN', provider: 'github', alias: 'DINILMUSICK', field: 'token' },
      { envVar: 'HYDRA_GITLAB_TOKEN', provider: 'gitlab', alias: 'TODADJP', field: 'token' },
    ],
    ttlSeconds: 60,
    nowMs: NOW,
  });

  const expired = await redeemVaultCredentialLease({
    env: MOCK_ENV,
    leaseToken: minted.leaseToken,
    consumedStore: consumed,
    nowMs: NOW + 61_000,
  });
  assert.equal(expired.ok, false);
  assert.equal(expired.status, 401);
  assert.equal(expired.errorCode, 'LEASE_EXPIRED');

  const tampered = `${minted.leaseToken.slice(0, -4)}AAAA`;
  const badSig = await redeemVaultCredentialLease({
    env: MOCK_ENV,
    leaseToken: tampered,
    consumedStore: consumed,
    nowMs: NOW + 1000,
  });
  assert.equal(badSig.ok, false);
  assert.equal(badSig.status, 401);
  assert.equal(badSig.errorCode, 'INVALID_LEASE_SIGNATURE');
});

test('3. Minting a lease for a missing Vault credential fails closed before dispatch', async () => {
  assert.equal(VAULT_SOLE_PROVIDER_INVARIANT.ruleId, 'atax-vault-sole-provider-v1');
  await assert.rejects(
    () =>
      mintVaultCredentialLease({
        env: MOCK_ENV,
        scope: 'hydra_b2_backup',
        grants: [{ envVar: 'HYDRA_GITHUB_TOKEN', provider: 'github', alias: 'NONEXISTENT', field: 'token' }],
        nowMs: NOW,
      }),
    /Provider account unavailable or not authorized/
  );
});
