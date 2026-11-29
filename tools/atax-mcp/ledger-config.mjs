import {openLedger} from './data-api-ledger.mjs';

/** Database-held server policy and Vault secrets, never deployment env vars. */
const ALIAS=/^[A-Z][A-Z0-9_]{0,47}$/;
const INFERENCE_PROVIDERS=new Set([
  'google','groq','cerebras','together','nvidia','openrouter','huggingface','anthropic','openai'
]);
const SETTINGS=new Set([
  'MCP_OWNER_SUBJECT','MCP_GITHUB_OWNER','MCP_FMRL_ALLOWED_TARGETS',
  'MCP_SHARED_TOKEN_SHA256','MCP_SHARED_SUBJECT','MCP_SHARED_SCOPES',
  'MCP_ATAX_OWNER_JWT_SUBJECT','MCP_AUTH_OWNER_SCOPES',
  'MCP_AUTH_AUTHORIZATION_SERVER','MCP_AUTH_ISSUER','MCP_AUTH_JWKS_URL',
  'MCP_AUTH_AUDIENCE','MCP_ALLOWED_ORIGINS',
  'FRNES_URL','FRNES_SERVICE_TOKEN',
  'SOCKET_AUTH_ISSUER','SOCKET_AUTH_JWKS_URL','SOCKET_AUTH_AUDIENCE',
  'SOCKET_AUTH_CLIENT_ID','SOCKET_WORKFLOW_CATALOG_JSON','SOCKET_MODEL_ID'
]);
const UNIFIED_PREFIXES=Object.freeze({
  github:'GH_KEY_',
  cloudflare:'CF_KEY_',
  neon:'NEON_KEY_',
  vercel:'VERCEL_KEY_',
  supabase:'SUPABASE_KEY_',
  gitlab:'GITLAB_KEY_',
  circleci:'CIRCLECI_KEY_',
  azure_devops:'AZURE_DEVOPS_KEY_',
  bitbucket:'BITBUCKET_KEY_',
  google_cloud:'GOOGLE_CLOUD_KEY_',
});
const obj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);

/** Use openLedger() by default, inject a fake for isolated tests only. */
export async function loadMcpRuntimeConfig(bootstrapEnv,open=openLedger) {
  const db=await open(bootstrapEnv);
  const config=await db.rpc('atax_mcp_runtime_config_v1',{});
  if(!obj(config)||!obj(config.settings)||!Array.isArray(config.accounts))
    throw Error('Canonical MCP policy unavailable');
  const resolved={__ledgerDb:db};
  for(const [key,value] of Object.entries(config.settings)){
    if(!SETTINGS.has(key)||typeof value!=='string'||value.length>16384)
      throw Error('Invalid canonical MCP settings');
    resolved[key]=value;
  }
  const used=new Set();
  const unifiedAccounts=[];
  for(const account of config.accounts){
    if(!obj(account)||typeof account.provider!=='string'||
       !/^[a-z][a-z0-9_-]{1,63}$/.test(account.provider)||
       typeof account.alias!=='string'||!ALIAS.test(account.alias)||
       typeof account.token!=='string'||account.token.length<16||account.token.length>8192)
      throw Error('Invalid canonical provider credential');
    if(account.metadata!==undefined&&account.metadata!==null&&!obj(account.metadata))
      throw Error('Invalid canonical provider metadata');
    if(account.policyConstraints!==undefined&&account.policyConstraints!==null&&!obj(account.policyConstraints))
      throw Error('Invalid canonical provider policy constraints');
    const name=account.provider+':'+account.alias;
    if(used.has(name))throw Error('Duplicate canonical provider account');
    used.add(name);
    const prefix=UNIFIED_PREFIXES[account.provider]||
      (INFERENCE_PROVIDERS.has(account.provider)?'AI_KEY_'+account.provider.replace(/-/g,'_')+'__':
      'FRNES_KEY_'+account.provider.replace(/-/g,'_')+'__');
    resolved[prefix+account.alias]=account.token;
    if(account.accountId!==null&&account.accountId!==undefined){
      if(typeof account.accountId!=='string'||
         !/^[A-Za-z0-9_-]{1,128}$/.test(account.accountId))
        throw Error('Invalid canonical provider account ID');
      if(account.provider==='cloudflare'){
        resolved['CLOUDFLARE_ACCOUNT_ID_'+account.alias]=account.accountId;
      }else if(account.provider==='neon'){
        resolved['NEON_ORG_ID_'+account.alias]=account.accountId;
      }else if(account.provider==='vercel'){
        resolved['VERCEL_TEAM_ID_'+account.alias]=account.accountId;
      }else if(account.provider==='supabase'){
        resolved['SUPABASE_ORG_SLUG_'+account.alias]=account.accountId;
      }
    }
    unifiedAccounts.push({
      id:typeof account.id==='string'?account.id:null,
      provider:account.provider,
      alias:account.alias,
      token:account.token,
      accountId:account.accountId??null,
      metadata:obj(account.metadata)?account.metadata:{},
      policyConstraints:obj(account.policyConstraints)?account.policyConstraints:{},
      verifiedIdentity:typeof account.verifiedIdentity==='string'?account.verifiedIdentity:null,
      lastProbeOk:typeof account.lastProbeOk==='boolean'?account.lastProbeOk:null,
      lastProbeAt:typeof account.lastProbeAt==='string'?account.lastProbeAt:null,
    });
  }
  resolved.MCP_UNIFIED_ACCOUNTS_JSON=JSON.stringify(unifiedAccounts);
  return resolved;
}

/** Restricted sockets receive ONLY socket policy and a narrowly granted DB RPC adapter.
 * No GitHub, Cloudflare, Neon, Vercel, Supabase, maintainer bearer hashes, or privileged Vault reads.
 */
export async function loadSocketRuntimeConfig(bootstrapEnv,open=openLedger) {
  const db=await open(bootstrapEnv);
  const settings=await db.rpc('atax_mcp_socket_config_v1',{});
  if(!obj(settings))throw Error('Restricted socket policy unavailable');
  const resolved={__ledgerDb:db};
  for(const [key,value] of Object.entries(settings)){
    if(!key.startsWith('SOCKET_')||!SETTINGS.has(key)||
       typeof value!=='string'||value.length>16384)
      throw Error('Invalid restricted socket policy');
    resolved[key]=value;
  }
  return resolved;
}
