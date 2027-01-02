import {openLedger} from './data-api-ledger.mjs';
import {isD1TransportEnabled, openD1Ledger} from './d1-ledger.mjs';

/** Database-held server policy and Vault secrets, never deployment env vars. */
const ALIAS=/^[A-Z][A-Z0-9_]{0,47}$/;
const INFERENCE_PROVIDERS=new Set([
  'google','groq','cerebras','together','nvidia','vercel_ai','zai','openrouter','huggingface','anthropic','openai'
]);
const SETTINGS=new Set([
  'MCP_OWNER_SUBJECT','MCP_GITHUB_OWNER','MCP_FMRL_ALLOWED_TARGETS',
  'MCP_SHARED_TOKEN_SHA256','MCP_SHARED_SUBJECT','MCP_SHARED_SCOPES',
  'ATAX_LOCAL_WORKER_TOKEN_SHA256',
  'CODESPACES_EXEC_BRIDGE_URL','CODESPACES_EXEC_BRIDGE_TOKEN',
  'MCP_ATAX_OWNER_JWT_SUBJECT','MCP_AUTH_OWNER_SCOPES',
  'MCP_AUTH_AUTHORIZATION_SERVER','MCP_AUTH_ISSUER','MCP_AUTH_JWKS_URL',
  'MCP_AUTH_AUDIENCE','MCP_ALLOWED_ORIGINS',
  'FRNES_URL','FRNES_SERVICE_TOKEN',
  'SOCKET_AUTH_ISSUER','SOCKET_AUTH_JWKS_URL','SOCKET_AUTH_AUDIENCE',
  'SOCKET_AUTH_CLIENT_ID','SOCKET_WORKFLOW_CATALOG_JSON','SOCKET_MODEL_ID',
  'ATAX_PROXY_SHARED_TOKEN','ATAX_DEPLOYMENT_TOKENS'
]);
const obj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);

const RUNTIME_CONFIG_CACHE_TTL_MS = 60_000;
const RUNTIME_CONFIG_STALE_FALLBACK_TTL_MS = 10 * 60_000;
const RUNTIME_CONFIG_RETRY_DELAYS_MS = [120, 300];
let _runtimeConfigCache = null;
let _runtimeConfigInFlight = null;

function isTransientConfigTransportError(err) {
  const msg = String(err?.message || err || '').toLowerCase();
  return (
    msg.includes('network') ||
    msg.includes('transport') ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('fetch failed') ||
    msg.includes('econnreset') ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('504')
  );
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function invalidateMcpRuntimeConfigCache() {
  _runtimeConfigCache = null;
  _runtimeConfigInFlight = null;
}

function runtimeConfigCacheKey(bootstrapEnv) {
  if (isD1TransportEnabled(bootstrapEnv)) return 'cloudflare-d1:ATAX_DB';
  const url = String(bootstrapEnv?.ATAX_SUPABASE_URL || bootstrapEnv?.SUPABASE_URL || '').trim();
  const key = String(
    bootstrapEnv?.ATAX_SUPABASE_SECRET_KEY ||
    bootstrapEnv?.SUPABASE_SECRET_KEY ||
    bootstrapEnv?.SUPABASE_SERVICE_ROLE_KEY ||
    ''
  ).trim();
  if (!url || !key) return null;
  return `${url}|${key.slice(0, 8)}:${key.length}`;
}

/** Use openLedger() by default, inject a fake for isolated tests only. */
export async function loadMcpRuntimeConfig(bootstrapEnv,open=openLedger) {
  const canUseCache = open === openLedger && bootstrapEnv?.__bypassConfigCache !== true;
  const cacheKey = canUseCache ? runtimeConfigCacheKey(bootstrapEnv) : null;
  const now = Date.now();
  if (cacheKey && _runtimeConfigCache && _runtimeConfigCache.key === cacheKey && (now - _runtimeConfigCache.ts) < RUNTIME_CONFIG_CACHE_TTL_MS) {
    return { ..._runtimeConfigCache.resolved };
  }
  if (cacheKey && _runtimeConfigInFlight && _runtimeConfigInFlight.key === cacheKey) {
    const resolved = await _runtimeConfigInFlight.promise;
    return { ...resolved };
  }
  const loader = (async () => {
  const maxAttempts = canUseCache ? RUNTIME_CONFIG_RETRY_DELAYS_MS.length + 1 : 1;
  let db = null;
  let config = null;
  let lastErr = null;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      db = (open === openLedger && isD1TransportEnabled(bootstrapEnv))
        ? await openD1Ledger(bootstrapEnv)
        : await open(bootstrapEnv);
      config = await db.rpc('atax_mcp_runtime_config_v1', {});
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      if (attempt + 1 < maxAttempts && isTransientConfigTransportError(err)) {
        await sleepMs(RUNTIME_CONFIG_RETRY_DELAYS_MS[attempt]);
        continue;
      }
      break;
    }
  }
  if (lastErr) {
    if (
      cacheKey &&
      _runtimeConfigCache &&
      _runtimeConfigCache.key === cacheKey &&
      (Date.now() - _runtimeConfigCache.ts) < RUNTIME_CONFIG_STALE_FALLBACK_TTL_MS
    ) {
      console.warn('[ledger-config] Serving stale cached MCP runtime config after transient refresh failure:', lastErr instanceof Error ? lastErr.message : String(lastErr));
      return { ..._runtimeConfigCache.resolved };
    }
    throw lastErr;
  }
  if(!obj(config)||!obj(config.settings)||!Array.isArray(config.accounts))
    throw Error('Canonical MCP policy unavailable');
  const resolved={__ledgerDb:db};
  for(const [key,value] of Object.entries(config.settings)){
    if(!SETTINGS.has(key)||typeof value!=='string'||value.length>16384)
      throw Error('Invalid canonical MCP settings');
    resolved[key]=value;
  }
  const used=new Set();
  for(const account of config.accounts){
    if(!obj(account)||typeof account.provider!=='string'||
       !/^[a-z][a-z0-9_-]{1,63}$/.test(account.provider)||
       typeof account.alias!=='string'||!ALIAS.test(account.alias)||
       typeof account.token!=='string'||account.token.length<16||account.token.length>8192)
      throw Error('Invalid canonical provider credential');
    const name=account.provider+':'+account.alias;
    if(used.has(name))throw Error('Duplicate canonical provider account');
    used.add(name);
    const prefix=account.provider==='github'?'GH_KEY_':
      account.provider==='cloudflare'?'CF_KEY_':
      account.provider==='neon'?'NEON_KEY_':
      account.provider==='vercel'?'VERCEL_KEY_':
      account.provider==='supabase'?'SUPABASE_KEY_':
      account.provider==='backblaze_b2'?'BACKBLAZE_B2_TOKEN_':
      INFERENCE_PROVIDERS.has(account.provider)?'AI_KEY_'+account.provider.replace(/-/g,'_')+'__':
      'FRNES_KEY_'+account.provider.replace(/-/g,'_')+'__';
    resolved[prefix+account.alias]=account.token;
    if(account.provider==='gitlab'){
      resolved['GITLAB_TOKEN_'+account.alias]=account.token;
    }else if(account.provider==='buildkite'){
      resolved['BUILDKITE_TOKEN_'+account.alias]=account.token;
    }else if(account.provider==='backblaze_b2'){
      resolved['BACKBLAZE_B2_KEY_'+account.alias]=account.token;
    }
    if(account.provider==='buildkite'&&obj(account.metadata)){
      const bkAgentToken=typeof account.metadata.agent_token==='string'?account.metadata.agent_token.trim():'';
      if(bkAgentToken.length>0&&bkAgentToken.length<=4096){
        resolved['BUILDKITE_AGENT_TOKEN_'+account.alias]=bkAgentToken;
      }
      const bkQueue=typeof account.metadata.queue==='string'?account.metadata.queue.trim():'';
      if(bkQueue.length>0&&bkQueue.length<=128){
        resolved['BUILDKITE_QUEUE_'+account.alias]=bkQueue;
      }
    }
    if(account.provider==='cloudflare'&&obj(account.metadata)){
      if(typeof account.metadata.user_token==='string'){
        const cfUserToken=account.metadata.user_token.trim();
        if(cfUserToken.length>0&&cfUserToken.length<=8192){
          resolved['CF_USER_TOKEN_'+account.alias]=cfUserToken;
        }
      }
      const cfR2AccessKeyId=typeof account.metadata.r2_access_key_id==='string'?account.metadata.r2_access_key_id.trim():'';
      if(cfR2AccessKeyId.length>0&&cfR2AccessKeyId.length<=512){
        resolved['CF_R2_ACCESS_KEY_ID_'+account.alias]=cfR2AccessKeyId;
      }
      const cfR2SecretAccessKey=typeof account.metadata.r2_secret_access_key==='string'?account.metadata.r2_secret_access_key.trim():'';
      if(cfR2SecretAccessKey.length>0&&cfR2SecretAccessKey.length<=4096){
        resolved['CF_R2_SECRET_ACCESS_KEY_'+account.alias]=cfR2SecretAccessKey;
      }
      const cfR2Bucket=typeof account.metadata.r2_bucket_name==='string'?account.metadata.r2_bucket_name.trim():'';
      if(cfR2Bucket.length>0&&cfR2Bucket.length<=256){
        resolved['CF_R2_BUCKET_'+account.alias]=cfR2Bucket;
      }
      const cfR2Jurisdiction=typeof account.metadata.r2_jurisdiction==='string'?account.metadata.r2_jurisdiction.trim().toLowerCase():'';
      if(cfR2Jurisdiction==='default'||cfR2Jurisdiction==='eu'||cfR2Jurisdiction==='fedramp'){
        resolved['CF_R2_JURISDICTION_'+account.alias]=cfR2Jurisdiction;
      }
      const cfR2Endpoint=typeof account.metadata.r2_s3_endpoint==='string'?account.metadata.r2_s3_endpoint.trim():'';
      if(cfR2Endpoint.length>0&&cfR2Endpoint.length<=512){
        resolved['CF_R2_ENDPOINT_'+account.alias]=cfR2Endpoint;
      }else if(typeof account.accountId==='string'&&account.accountId.trim()&&(cfR2AccessKeyId||cfR2SecretAccessKey||cfR2Bucket)){
        const jurPrefix=cfR2Jurisdiction&&cfR2Jurisdiction!=='default'?'.'+cfR2Jurisdiction:'';
        resolved['CF_R2_ENDPOINT_'+account.alias]=`https://${account.accountId.trim()}${jurPrefix}.r2.cloudflarestorage.com`;
      }
    }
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
      }else if(account.provider==='backblaze_b2'){
        resolved['BACKBLAZE_B2_KEY_ID_'+account.alias]=account.accountId;
      }else if(account.provider==='buildkite'){
        resolved['BUILDKITE_ORG_SLUG_'+account.alias]=account.accountId;
      }
    }
    if(account.provider==='backblaze_b2'&&obj(account.metadata)){
      try{resolved['BACKBLAZE_B2_METADATA_'+account.alias]=JSON.stringify(account.metadata);}catch{}
    }
  }
  if (cacheKey) {
    _runtimeConfigCache = { key: cacheKey, ts: Date.now(), resolved };
  }
  return resolved;
  })();
  if (cacheKey) {
    _runtimeConfigInFlight = { key: cacheKey, promise: loader };
    try {
      const resolved = await loader;
      return { ...resolved };
    } finally {
      if (_runtimeConfigInFlight?.promise === loader) _runtimeConfigInFlight = null;
    }
  }
  return loader;
}

/** Restricted sockets receive ONLY socket policy and a narrowly granted DB RPC adapter.
 * No GitHub, Cloudflare, Neon, Vercel, Supabase, maintainer bearer hashes, or privileged Vault reads.
 */
export async function loadSocketRuntimeConfig(bootstrapEnv,open=openLedger) {
  const db=(open===openLedger&&isD1TransportEnabled(bootstrapEnv))?await openD1Ledger(bootstrapEnv):await open(bootstrapEnv);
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
