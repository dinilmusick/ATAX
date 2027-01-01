#!/usr/bin/env node
/**
 * Copy provider tokens returned by the read-only ATAX runtime-config RPC into
 * Cloudflare Worker Secrets. Plaintext credentials never touch disk or D1.
 *
 * Required:
 *   ATAX_SUPABASE_URL
 *   ATAX_SUPABASE_SECRET_KEY
 *   CLOUDFLARE_ACCOUNT_ID
 *   CLOUDFLARE_API_TOKEN
 *   ATAX_WORKER_SCRIPT_NAME (default: atax)
 */
const DEFAULT_ACCOUNT = '66d0445d1a4373ff430e092c2ffb8f87';

function env(name, fallback = '') {
  return String(process.env[name] ?? fallback).trim();
}

const supabaseUrl = env('ATAX_SUPABASE_URL').replace(/\/+$/, '');
const supabaseKey = env('ATAX_SUPABASE_SECRET_KEY');
const accountId = env('CLOUDFLARE_ACCOUNT_ID', env('CF_ACCOUNT_ID', DEFAULT_ACCOUNT));
const apiToken = env('CLOUDFLARE_API_TOKEN', env('CF_API_TOKEN'));
const scriptName = env('ATAX_WORKER_SCRIPT_NAME', 'atax');

if (!supabaseUrl || !supabaseKey || !accountId || !apiToken) {
  console.error('Supabase and Cloudflare credentials are required');
  process.exit(2);
}

function secretName(account) {
  const provider = String(account?.provider || '').replace(/[^A-Za-z0-9]/g, '_').toUpperCase();
  const alias = String(account?.alias || '').replace(/[^A-Za-z0-9_]/g, '_').toUpperCase();
  if (!provider || !alias) throw new Error('Provider account is missing provider or alias');
  return 'ATAX_PROVIDER_SECRET_' + provider + '_' + alias;
}

async function readRuntimeConfig() {
  const response = await fetch(supabaseUrl + '/rest/v1/rpc/atax_mcp_runtime_config_v1', {
    method: 'POST',
    headers: {
      apikey: supabaseKey,
      Authorization: 'Bearer ' + supabaseKey,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: '{}',
  });
  const text = await response.text();
  if (!response.ok) throw new Error('Supabase runtime-config read failed (HTTP ' + response.status + '): ' + text.slice(0, 500));
  return text ? JSON.parse(text) : {};
}

async function patchSecrets(secrets) {
  const url =
    'https://api.cloudflare.com/client/v4/accounts/' +
    encodeURIComponent(accountId) +
    '/workers/scripts/' +
    encodeURIComponent(scriptName) +
    '/secrets-bulk';
  const response = await fetch(url, {
    method: 'PATCH',
    headers: {
      Authorization: 'Bearer ' + apiToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ secrets }),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error('Cloudflare Worker secret migration failed (HTTP ' + response.status + '): ' + text.slice(0, 1000));
  }
  return text ? JSON.parse(text) : null;
}

async function main() {
  const config = await readRuntimeConfig();
  const accounts = Array.isArray(config.accounts) ? config.accounts : [];
  const secrets = {};
  const names = [];
  for (const account of accounts) {
    if (!account || typeof account.token !== 'string' || account.token.length < 1) continue;
    const name = secretName(account);
    names.push(name);
    secrets[name] = {
      name,
      type: 'secret_text',
      text: account.token,
    };
  }
  if (Object.keys(secrets).length === 0) {
    throw new Error('No provider tokens were returned by the read-only runtime-config RPC');
  }
  await patchSecrets(secrets);
  console.log(JSON.stringify({ scriptName, migratedSecretCount: names.length, secretNames: names }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
