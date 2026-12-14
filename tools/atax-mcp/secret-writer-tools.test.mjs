import test from 'node:test';
import assert from 'node:assert/strict';
import nacl from './vendor/tweetnacl-sealed-box.cjs';
import blake from './vendor/blake2b.cjs';
import { secretWriterTools } from './secret-writer-tools.mjs';

const findTool = (name) => {
  const found = secretWriterTools.find((t) => t.name === name);
  assert.ok(found, `Missing tool ${name}`);
  return found;
};

const ownerPrincipal = { authMethod: 'jwt', id: 'owner-sub-123', scopes: ['atax:read', 'atax:write'] };
const nonOwnerPrincipal = { authMethod: 'jwt', id: 'someone-else', scopes: ['atax:read', 'atax:write'] };

const baseEnv = {
  MCP_ATAX_OWNER_JWT_SUBJECT: 'owner-sub-123',
  GH_KEY_RICHARDNALLASOPARA: 'ghp_super_secret_vault_token_value_1234567890',
  CF_KEY_TODADJP: 'cf_super_secret_token_value_abcdef1234567890',
  CLOUDFLARE_ACCOUNT_ID_TODADJP: '66d0445d1a4373ff430e092c2ffb8f87',
};

function openSealedBox(sealedBytes, recipientKeyPair) {
  const epk = sealedBytes.subarray(0, nacl.box.publicKeyLength);
  const cipher = sealedBytes.subarray(nacl.box.publicKeyLength);
  const nonceInput = new Uint8Array(epk.length + recipientKeyPair.publicKey.length);
  nonceInput.set(epk, 0);
  nonceInput.set(recipientKeyPair.publicKey, epk.length);
  const nonce = blake.blake2b(nonceInput, null, nacl.box.nonceLength);
  return nacl.box.open(cipher, nonce, epk, recipientKeyPair.secretKey);
}

test('secret-writer: rejects non-owner principals', async () => {
  const writeTool = findTool('atax_secret_write');
  await assert.rejects(
    writeTool.invoke(
      {
        target: 'github_actions_repo',
        account: 'RICHARDNALLASOPARA',
        repository: 'dinilsmobileapps/atax-remote-android',
        secret_name: 'PUBLIC_RELEASES_TOKEN',
        source: { kind: 'provider_account', provider: 'github', alias: 'RICHARDNALLASOPARA' },
      },
      null,
      nonOwnerPrincipal,
      { env: baseEnv, fetcher: async () => new Response('{}', { status: 200 }) }
    ),
    /restricted to the authenticated ATAX owner/
  );
});

test('secret-writer: syncs vault provider_account token to GitHub Actions repo with real libsodium sealed box and zero secret leakage', async () => {
  const writeTool = findTool('atax_secret_write');
  const repoKeyPair = nacl.box.keyPair();
  const repoPublicKeyB64 = Buffer.from(repoKeyPair.publicKey).toString('base64');
  let capturedPutBody = null;

  const fetcher = async (url, init = {}) => {
    const method = init.method || 'GET';
    if (url.endsWith('/repos/dinilsmobileapps/atax-remote-android/actions/secrets/public-key') && method === 'GET') {
      return new Response(JSON.stringify({ key_id: 'key-999', key: repoPublicKeyB64 }), { status: 200 });
    }
    if (url.endsWith('/repos/dinilsmobileapps/atax-remote-android/actions/secrets/PUBLIC_RELEASES_TOKEN') && method === 'PUT') {
      capturedPutBody = JSON.parse(init.body);
      return new Response(null, { status: 204 });
    }
    if (url.endsWith('/repos/dinilsmobileapps/atax-remote-android/actions/secrets/PUBLIC_RELEASES_TOKEN') && method === 'GET') {
      return new Response(JSON.stringify({ name: 'PUBLIC_RELEASES_TOKEN', updated_at: '2026-12-14T00:00:00Z' }), { status: 200 });
    }
    return new Response(JSON.stringify({ message: `Unexpected ${method} ${url}` }), { status: 404 });
  };

  const result = await writeTool.invoke(
    {
      target: 'github_actions_repo',
      account: 'RICHARDNALLASOPARA',
      repository: 'dinilsmobileapps/atax-remote-android',
      secret_name: 'PUBLIC_RELEASES_TOKEN',
      source: { kind: 'provider_account', provider: 'github', alias: 'RICHARDNALLASOPARA' },
    },
    null,
    ownerPrincipal,
    { env: baseEnv, fetcher }
  );

  assert.equal(result.written, true);
  assert.equal(result.verified, true);
  assert.equal(result.key_id, 'key-999');
  assert.equal(result.source_kind, 'provider_account');
  assert.equal(result.source_summary, 'github:RICHARDNALLASOPARA');
  assert.equal(typeof result.sha256_prefix, 'string');
  assert.equal(result.sha256_prefix.length, 12);
  // Ensure raw secret never leaks in serialized response
  assert.equal(JSON.stringify(result).includes(baseEnv.GH_KEY_RICHARDNALLASOPARA), false);

  // Decrypt the sealed box to prove GitHub Actions can decrypt the exact vault token
  assert.ok(capturedPutBody && capturedPutBody.encrypted_value);
  const sealedBytes = new Uint8Array(Buffer.from(capturedPutBody.encrypted_value, 'base64'));
  const decrypted = openSealedBox(sealedBytes, repoKeyPair);
  assert.ok(decrypted, 'Sealed box failed to decrypt with recipient keypair');
  assert.equal(Buffer.from(decrypted).toString('utf8'), baseEnv.GH_KEY_RICHARDNALLASOPARA);
});

test('secret-writer: generates random secret server-side for GitHub Actions environment', async () => {
  const writeTool = findTool('atax_secret_write');
  const envKeyPair = nacl.box.keyPair();
  const envPublicKeyB64 = Buffer.from(envKeyPair.publicKey).toString('base64');
  let capturedPutBody = null;

  const fetcher = async (url, init = {}) => {
    const method = init.method || 'GET';
    if (url.endsWith('/repos/dinilmusick/ATAX/environments/production/secrets/public-key') && method === 'GET') {
      return new Response(JSON.stringify({ key_id: 'env-key-1', key: envPublicKeyB64 }), { status: 200 });
    }
    if (url.endsWith('/repos/dinilmusick/ATAX/environments/production/secrets/SIGNING_SECRET') && method === 'PUT') {
      capturedPutBody = JSON.parse(init.body);
      return new Response(null, { status: 201 });
    }
    return new Response(null, { status: 404 });
  };

  const result = await writeTool.invoke(
    {
      target: 'github_actions_env',
      account: 'RICHARDNALLASOPARA',
      repository: 'dinilmusick/ATAX',
      environment_name: 'production',
      secret_name: 'SIGNING_SECRET',
      source: { kind: 'generated', bytes: 32, encoding: 'hex' },
      verify: false,
    },
    null,
    ownerPrincipal,
    { env: baseEnv, fetcher }
  );

  assert.equal(result.written, true);
  assert.equal(result.source_kind, 'generated');
  const decrypted = openSealedBox(new Uint8Array(Buffer.from(capturedPutBody.encrypted_value, 'base64')), envKeyPair);
  assert.ok(decrypted);
  const plain = Buffer.from(decrypted).toString('utf8');
  assert.match(plain, /^[0-9a-f]{64}$/);
  assert.equal(JSON.stringify(result).includes(plain), false);
});

test('secret-writer: scrubs secret value from upstream error messages on Cloudflare Worker write', async () => {
  const writeTool = findTool('atax_secret_write');
  const secretVal = 'super_secret_value_should_never_echo';

  const fetcher = async () => new Response(
    JSON.stringify({ success: false, errors: [{ message: `Rejected value ${secretVal}` }] }),
    { status: 400 }
  );

  await assert.rejects(
    writeTool.invoke(
      {
        target: 'cloudflare_worker',
        account: 'TODADJP',
        script_id: 'atax',
        secret_name: 'MY_TEST_SECRET',
        source: { kind: 'literal', value: secretVal },
      },
      null,
      ownerPrincipal,
      { env: baseEnv, fetcher }
    ),
    (err) => {
      assert.equal(err.message.includes(secretVal), false);
      assert.equal(err.message.includes('[REDACTED]'), true);
      return true;
    }
  );
});

test('secret-writer: lists and deletes GitHub Actions secrets', async () => {
  const listTool = findTool('atax_secret_list');
  const deleteTool = findTool('atax_secret_delete');

  const fetcher = async (url, init = {}) => {
    const method = init.method || 'GET';
    if (url.includes('/actions/secrets?per_page=100') && method === 'GET') {
      return new Response(
        JSON.stringify({ total_count: 1, secrets: [{ name: 'PUBLIC_RELEASES_TOKEN', updated_at: '2026-12-14T00:00:00Z' }] }),
        { status: 200 }
      );
    }
    if (url.endsWith('/actions/secrets/PUBLIC_RELEASES_TOKEN') && method === 'DELETE') {
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 404 });
  };

  const listed = await listTool.invoke(
    { target: 'github_actions_repo', account: 'RICHARDNALLASOPARA', repository: 'dinilsmobileapps/atax-remote-android' },
    null,
    ownerPrincipal,
    { env: baseEnv, fetcher }
  );
  assert.equal(listed.total_count, 1);
  assert.equal(listed.secrets[0].name, 'PUBLIC_RELEASES_TOKEN');

  const deleted = await deleteTool.invoke(
    { target: 'github_actions_repo', account: 'RICHARDNALLASOPARA', repository: 'dinilsmobileapps/atax-remote-android', secret_name: 'PUBLIC_RELEASES_TOKEN' },
    null,
    ownerPrincipal,
    { env: baseEnv, fetcher }
  );
  assert.equal(deleted.deleted, true);
});
