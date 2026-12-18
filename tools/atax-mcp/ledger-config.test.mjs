import test from 'node:test';
import assert from 'node:assert/strict';
import {loadMcpRuntimeConfig} from './ledger-config.mjs';
const config={settings:{
  MCP_SHARED_SUBJECT:'owner',MCP_SHARED_SCOPES:'atax:read',
  MCP_SHARED_TOKEN_SHA256:'a'.repeat(64)
},accounts:[
  {provider:'github',alias:'PERSONAL',token:'github-mock-token-longer-than-16',accountId:null},
  {provider:'cloudflare',alias:'WORK',token:'cf-mock-token-longer-than-16',accountId:'acct_100',metadata:{user_token:'cf-user-mock-token-longer-than-16'}},
  {provider:'vercel',alias:'FUTURE',token:'vercel-mock-token-longer-than-16',accountId:'team_200'},
  {provider:'neon',alias:'PRIMARY',token:'neon-mock-token-longer-than-16',accountId:'org-300'},
  {provider:'supabase',alias:'MAIN',token:'supabase-mock-token-longer-than-16',accountId:'org-supa-400'},
  {provider:'fly',alias:'TEAM_A',token:'fly-mock-token-longer-than-16',accountId:null},
  {provider:'groq',alias:'TEAM_A',token:'groq-mock-token-longer-than-16',accountId:null},
  {provider:'google',alias:'TEAM_A',token:'google-mock-token-longer-than-16',accountId:null},
]};
const open=async ()=>({rpc:async()=>config});
test('only DB-derived policy and Vault credentials enter the MCP process',async()=>{
  const r=await loadMcpRuntimeConfig({ATAX_SUPABASE_URL:'https://fake.supabase.co',
    ATAX_SUPABASE_SECRET_KEY:'fake-secret-key-0123456789',
    GH_KEY_EVIL:'ignored',MCP_SHARED_SUBJECT:'ignored'},open);
  assert.equal(r.MCP_SHARED_SUBJECT,'owner');
  assert.equal(r.GH_KEY_PERSONAL,config.accounts[0].token);
  assert.equal(r.CF_KEY_WORK,config.accounts[1].token);
  assert.equal(r.CLOUDFLARE_ACCOUNT_ID_WORK,'acct_100');
  assert.equal(r.CF_USER_TOKEN_WORK,'cf-user-mock-token-longer-than-16');
  assert.equal(r.VERCEL_KEY_FUTURE,config.accounts[2].token);
  assert.equal(r.VERCEL_TEAM_ID_FUTURE,'team_200');
  assert.equal(r.NEON_KEY_PRIMARY,config.accounts[3].token);
  assert.equal(r.NEON_ORG_ID_PRIMARY,'org-300');
  assert.equal(r.SUPABASE_KEY_MAIN,config.accounts[4].token);
  assert.equal(r.SUPABASE_ORG_SLUG_MAIN,'org-supa-400');
  assert.equal(r.FRNES_KEY_fly__TEAM_A,config.accounts[5].token);
  assert.equal(r.AI_KEY_groq__TEAM_A,config.accounts[6].token);
  assert.equal(r.AI_KEY_google__TEAM_A,config.accounts[7].token);
  assert.equal(r.GH_KEY_EVIL,undefined);
  assert.ok(r.__ledgerDb);
});
test('malformed or malicious canonical settings fail closed',async()=>{
  for(const fake of [
    {settings:{SUPABASE_SECRET_KEY:'bad'},accounts:[]},
    {settings:{},accounts:[{provider:'github',alias:'../BAD',token:'token_long-enough'}]},
    {settings:{},accounts:[config.accounts[0],config.accounts[0]]},
    {settings:{},accounts:[{...config.accounts[0],token:'short'}]}
  ])await assert.rejects(loadMcpRuntimeConfig({},async()=>({rpc:async()=>fake})));
});

test('restricted socket configuration cannot hydrate any maintainer provider credential',async()=>{
  const {loadSocketRuntimeConfig}=await import('./ledger-config.mjs');
  const settings={SOCKET_MODEL_ID:'unknown',SOCKET_AUTH_AUDIENCE:'task-only'};
  const open=async()=>({rpc:async name=>{
    assert.equal(name,'atax_mcp_socket_config_v1');
    return settings;
  }});
  const r=await loadSocketRuntimeConfig({},open);
  assert.deepEqual(Object.keys(r).sort(),['SOCKET_AUTH_AUDIENCE','SOCKET_MODEL_ID','__ledgerDb'].sort());
  assert.equal(r.GH_KEY_PERSONAL,undefined);
  assert.equal(r.NEON_KEY_PRIMARY,undefined);
  assert.equal(r.VERCEL_KEY_FUTURE,undefined);
  assert.equal(r.SUPABASE_KEY_MAIN,undefined);
  assert.equal(r.MCP_SHARED_TOKEN_SHA256,undefined);
});

test('Cloudflare account object projects R2 bucket credentials and auto-derived S3 endpoint', async () => {
  const r2Config = {
    settings: {
      MCP_SHARED_SUBJECT: 'owner',
      MCP_SHARED_SCOPES: 'atax:read',
      MCP_SHARED_TOKEN_SHA256: 'b'.repeat(64),
    },
    accounts: [
      {
        provider: 'cloudflare',
        alias: 'MIRROR',
        token: 'cf-api-token-longer-than-16-chars',
        accountId: 'abcdef0123456789abcdef0123456789',
        metadata: {
          r2_access_key_id: 'r2-access-key-001',
          r2_secret_access_key: 'r2-secret-key-longer-than-16-chars',
          r2_bucket_name: 'atax-hydrive-mirror',
          r2_jurisdiction: 'eu',
        },
      },
    ],
  };
  const r = await loadMcpRuntimeConfig({}, async () => ({ rpc: async () => r2Config }));
  assert.equal(r.CF_KEY_MIRROR, 'cf-api-token-longer-than-16-chars');
  assert.equal(r.CLOUDFLARE_ACCOUNT_ID_MIRROR, 'abcdef0123456789abcdef0123456789');
  assert.equal(r.CF_R2_ACCESS_KEY_ID_MIRROR, 'r2-access-key-001');
  assert.equal(r.CF_R2_SECRET_ACCESS_KEY_MIRROR, 'r2-secret-key-longer-than-16-chars');
  assert.equal(r.CF_R2_BUCKET_MIRROR, 'atax-hydrive-mirror');
  assert.equal(r.CF_R2_JURISDICTION_MIRROR, 'eu');
  assert.equal(r.CF_R2_ENDPOINT_MIRROR, 'https://abcdef0123456789abcdef0123456789.eu.r2.cloudflarestorage.com');
});
