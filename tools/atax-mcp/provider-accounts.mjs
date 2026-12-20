import {resolveAccountCapabilities,getProviderManifest} from './provider-manifests.mjs';

/** Named provider credentials for one ATAX Worker. Tokens never leave this module. */
const PREFIX = Object.freeze({
  github: ['GH_KEY_', 'GH_TOKEN_'],
  cloudflare: ['CF_KEY_', 'CLOUDFLARE_TOKEN_'],
  neon: ['NEON_KEY_', 'NEON_TOKEN_'],
  vercel: ['VERCEL_KEY_', 'VERCEL_TOKEN_'],
  supabase: ['SUPABASE_KEY_', 'SUPABASE_ACCESS_TOKEN_'],
});
const EXTRA_PREFIX = Object.freeze({
  gitlab: ['GITLAB_KEY_', 'GITLAB_TOKEN_'],
  circleci: ['CIRCLECI_KEY_', 'CIRCLECI_TOKEN_'],
  azure_devops: ['AZURE_DEVOPS_KEY_', 'AZURE_DEVOPS_TOKEN_'],
  bitbucket: ['BITBUCKET_KEY_', 'BITBUCKET_TOKEN_'],
  gitea: ['GITEA_KEY_', 'GITEA_TOKEN_'],
  buildkite: ['BUILDKITE_KEY_', 'BUILDKITE_TOKEN_'],
  semaphore: ['SEMAPHORE_KEY_', 'SEMAPHORE_TOKEN_'],
  appveyor: ['APPVEYOR_KEY_', 'APPVEYOR_TOKEN_'],
  google_cloud: ['GOOGLE_CLOUD_KEY_', 'GOOGLE_CLOUD_TOKEN_'],
  modal: ['MODAL_KEY_', 'MODAL_TOKEN_'],
  blaxel: ['BLAXEL_KEY_', 'BLAXEL_TOKEN_'],
  daytona: ['DAYTONA_KEY_', 'DAYTONA_TOKEN_'],
  e2b: ['E2B_KEY_', 'E2B_TOKEN_'],
  snapdeploy: ['SNAPDEPLOY_KEY_', 'SNAPDEPLOY_TOKEN_'],
  turso: ['TURSO_KEY_', 'TURSO_TOKEN_'],
  backblaze_b2: ['BACKBLAZE_B2_KEY_', 'BACKBLAZE_B2_TOKEN_', 'B2_KEY_'],
  tigris: ['TIGRIS_KEY_', 'TIGRIS_TOKEN_'],
  firebase: ['FIREBASE_KEY_', 'FIREBASE_TOKEN_'],
  oracle_cloud: ['ORACLE_CLOUD_KEY_', 'ORACLE_CLOUD_TOKEN_', 'OCI_KEY_', 'OCI_TOKEN_'],
  gmail: ['GMAIL_KEY_', 'GMAIL_TOKEN_'],
  meta: ['META_KEY_', 'META_TOKEN_'],
});
const COMPUTE_PREFIX='FRNES_KEY_';
const COMPUTE_JSON='FRNES_COMPUTE_ACCOUNTS_JSON';
const AI_PREFIX='AI_KEY_';
const AI_JSON='AI_INFERENCE_ACCOUNTS_JSON';
const UNIFIED_JSON='MCP_UNIFIED_ACCOUNTS_JSON';
const PROVIDER_ID=/^[a-z][a-z0-9_-]{1,63}$/;
const ALIAS = /^[A-Z][A-Z0-9_]{0,47}$/;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const SECRET_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const PAGES_NAME = /^[a-z0-9][a-z0-9-]{0,56}[a-z0-9]$/;
const REPO_FULL = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/;
const tool = (name,description,scope,inputSchema,invoke)=>({name,description,scope,inputSchema,invoke});
const schema = (properties={},required=[])=>({type:'object',properties,required,additionalProperties:false});
const accountArg = {type:'string',maxLength:48,description:'Optional named account alias (GH_KEY_<ALIAS> or CF_KEY_<ALIAS>); required when multiple accounts are configured'};
const accountSchema = (other={},required=[])=>schema({account:accountArg,...other},required);

/** A single configured owner may use provider credentials; OAuth subjects are verified by the gateway. */
export function isOwnerPrincipal(env,principal) {
  if (!env || !principal) return false;
  if (principal.authMethod==='shared')
    return !!env.MCP_SHARED_TOKEN_SHA256 && principal.id===String(env.MCP_SHARED_SUBJECT||'atax-mcp-operator');
  if (principal.authMethod==='deployment_proxy')
    return typeof env.ATAX_PROXY_SHARED_TOKEN==='string' && env.ATAX_PROXY_SHARED_TOKEN.trim().length>=12 && principal.id===String(env.MCP_SHARED_SUBJECT||'atax-mcp-operator');
  const owner=String(env.MCP_ATAX_OWNER_JWT_SUBJECT||'').trim();
  return principal.authMethod==='jwt' && owner.length>=3 && principal.id===owner;
}
function configuredAccounts(env,provider) {
  const prefixes=PREFIX[provider];
  if (!prefixes) throw new Error('Unknown provider');
  const found=new Map();
  for(const prefix of prefixes) for(const key of Object.keys(env||{})) {
    if(!key.startsWith(prefix))continue;
    const alias=key.slice(prefix.length);
    if(!ALIAS.test(alias) || typeof env[key]!=='string' || !env[key].trim())continue;
    // Multiple credentials for one alias are ambiguous: never silently choose one.
    if(found.has(alias))throw new Error('Duplicate provider account alias: '+alias);
    found.set(alias,{alias,token:env[key]});
  }
  return found;
}
function parseJsonEntries(env,jsonKey,errLabel) {
  if(typeof env?.[jsonKey]!=='string'||!env[jsonKey].trim())return [];
  let parsed;
  try{parsed=JSON.parse(env[jsonKey]);}catch{throw new Error(errLabel);}
  if(!Array.isArray(parsed))throw new Error(errLabel);
  return parsed;
}
function configuredComputeAccounts(env,provider) {
  if(!PROVIDER_ID.test(provider))throw new Error('Invalid compute provider identifier');
  const prefix=COMPUTE_PREFIX+provider.replace(/-/g,'_')+'__';
  const accounts=new Map();
  for(const item of parseJsonEntries(env,COMPUTE_JSON,'Invalid FRNES compute account configuration')) {
    if(!item||typeof item!=='object'||item.providerId!==provider||typeof item.alias!=='string'||typeof item.token!=='string')continue;
    const alias=item.alias.toUpperCase();
    if(!ALIAS.test(alias)||!item.token.trim())continue;
    if(accounts.has(alias))throw new Error('Duplicate compute provider account alias: '+alias);
    accounts.set(alias,{
      alias,
      token:item.token,
      weight:typeof item.weight==='number'&&Number.isFinite(item.weight)&&item.weight>0?item.weight:1,
      remainingFraction:typeof item.remainingFraction==='number'?item.remainingFraction:null,
    });
  }
  for(const key of Object.keys(env||{})) if(key.startsWith(prefix)) {
    const alias=key.slice(prefix.length);
    if(ALIAS.test(alias)&&typeof env[key]==='string'&&env[key].trim()) {
      if(accounts.has(alias))throw new Error('Duplicate compute provider account alias: '+alias);
      accounts.set(alias,{alias,token:env[key],weight:1,remainingFraction:null});
    }
  }
  return accounts;
}
export function availableAccounts(env,principal,provider) {
  if(!PREFIX[provider])throw new Error('Unknown provider');
  if(!isOwnerPrincipal(env,principal))return [];
  return [...configuredAccounts(env,provider).keys()].sort();
}
export function availableComputeAccounts(env,principal,provider) {
  if(!PROVIDER_ID.test(provider)||!isOwnerPrincipal(env,principal))return [];
  return [...configuredComputeAccounts(env,provider).keys()].sort();
}
export function listAllComputeAccounts(env,principal,providerIds=null) {
  if(!isOwnerPrincipal(env,principal))return [];
  const filter=Array.isArray(providerIds)&&providerIds.length>0?new Set(providerIds):null;
  const providers=new Set();
  for(const item of parseJsonEntries(env,COMPUTE_JSON,'Invalid FRNES compute account configuration')) {
    if(item&&typeof item==='object'&&typeof item.providerId==='string'&&PROVIDER_ID.test(item.providerId)) {
      providers.add(item.providerId);
    }
  }
  for(const key of Object.keys(env||{})) if(key.startsWith(COMPUTE_PREFIX)) {
    const rest=key.slice(COMPUTE_PREFIX.length);
    const provider=rest.split('__')[0].replace(/_/g,'-');
    if(PROVIDER_ID.test(provider)) providers.add(provider);
  }
  const results=[];
  for(const providerId of [...providers].sort()) {
    if(filter&&!filter.has(providerId))continue;
    for(const acc of configuredComputeAccounts(env,providerId).values()) {
      results.push({providerId,alias:acc.alias,token:acc.token,weight:acc.weight,remainingFraction:acc.remainingFraction});
    }
  }
  return results;
}
export function resolveComputeAccount(env,principal,provider,requested) {
  if(!PROVIDER_ID.test(provider)||!isOwnerPrincipal(env,principal))throw new Error('Compute account unavailable or not authorized');
  if(requested!==undefined && (typeof requested!=='string'||!ALIAS.test(requested.toUpperCase())))
    throw new Error('Invalid compute account alias');
  const accounts=configuredComputeAccounts(env,provider);
  const names=[...accounts.keys()];
  const alias=requested===undefined?(names.length===1?names[0]:null):String(requested).toUpperCase();
  if(alias&&accounts.has(alias))return accounts.get(alias);
  if(!alias&&names.length>1)throw new Error('Specify a compute account alias when multiple accounts are configured');
  throw new Error('Compute account unavailable or not authorized');
}
export function resolveProviderAccount(env,principal,provider,requested) {
  if(!isOwnerPrincipal(env,principal))throw new Error('Provider account unavailable or not authorized');
  const accounts=configuredAccounts(env,provider);
  if(requested!==undefined && (typeof requested!=='string'||!ALIAS.test(requested.toUpperCase())))
    throw new Error('Invalid account alias');
  const names=[...accounts.keys()];
  const alias=requested===undefined?(names.length===1?names[0]:null):requested.toUpperCase();
  if(alias && accounts.has(alias))return accounts.get(alias);
  if(!alias && names.length>1)throw new Error('Specify an account alias when multiple accounts are configured');
  throw new Error('Provider account unavailable or not authorized');
}
function safeAccounts(env,principal){
  const standard=Object.keys(PREFIX).map(provider=>({provider,aliases:availableAccounts(env,principal,provider),kind:'provider'}));
  const computeProviders=new Set();
  const inferenceMap=new Map();
  if(isOwnerPrincipal(env,principal)) {
    for(const item of parseJsonEntries(env,COMPUTE_JSON,'Invalid FRNES compute account configuration')) {
      if(item&&typeof item==='object'&&typeof item.providerId==='string'&&PROVIDER_ID.test(item.providerId)&&typeof item.alias==='string'&&ALIAS.test(item.alias.toUpperCase())&&typeof item.token==='string'&&item.token.trim()) {
        computeProviders.add(item.providerId);
      }
    }
    for(const key of Object.keys(env||{})) if(key.startsWith(COMPUTE_PREFIX)) {
      const rest=key.slice(COMPUTE_PREFIX.length);
      const provider=rest.split('__')[0].replace(/_/g,'-');
      if(PROVIDER_ID.test(provider)) computeProviders.add(provider);
    }
    for(const item of parseJsonEntries(env,AI_JSON,'Invalid AI inference account configuration')) {
      if(item&&typeof item==='object'&&typeof item.providerId==='string'&&PROVIDER_ID.test(item.providerId)&&typeof item.alias==='string'&&ALIAS.test(item.alias.toUpperCase())&&typeof item.token==='string'&&item.token.trim()) {
        if(!inferenceMap.has(item.providerId)) inferenceMap.set(item.providerId,new Set());
        inferenceMap.get(item.providerId).add(item.alias.toUpperCase());
      }
    }
    for(const key of Object.keys(env||{})) if(key.startsWith(AI_PREFIX)) {
      const rest=key.slice(AI_PREFIX.length);
      const parts=rest.split('__');
      const provider=parts[0].replace(/_/g,'-');
      const alias=parts[1]||'';
      if(PROVIDER_ID.test(provider)&&ALIAS.test(alias)&&typeof env[key]==='string'&&env[key].trim()) {
        if(!inferenceMap.has(provider)) inferenceMap.set(provider,new Set());
        inferenceMap.get(provider).add(alias);
      }
    }
  }
  const inference=[...inferenceMap.entries()].sort((a,b)=>a[0].localeCompare(b[0])).map(([provider,set])=>({
    provider,
    aliases:[...set].sort(),
  }));
  return {
    accounts:[...standard,{provider:'compute',kind:'compute',providers:[...computeProviders].sort().map(provider=>({provider,aliases:availableComputeAccounts(env,principal,provider)}))}],
    inference,
  };
}

function collectAllUnifiedEntries(env) {
  const byKey=new Map();
  const upsert=(entry)=>{
    if(!entry||!PROVIDER_ID.test(entry.provider)||!ALIAS.test(entry.alias)||typeof entry.token!=='string'||!entry.token.trim())return;
    const k=`${entry.provider}:${entry.alias}`;
    const prev=byKey.get(k)||{};
    byKey.set(k,{
      id:entry.id??prev.id??null,
      provider:entry.provider,
      alias:entry.alias,
      token:entry.token,
      accountId:entry.accountId??prev.accountId??null,
      metadata:{...(prev.metadata||{}),...(entry.metadata||{})},
      policyConstraints:{...(prev.policyConstraints||{}),...(entry.policyConstraints||{})},
      verifiedIdentity:entry.verifiedIdentity??prev.verifiedIdentity??null,
      lastProbeOk:entry.lastProbeOk??prev.lastProbeOk??null,
      lastProbeAt:entry.lastProbeAt??prev.lastProbeAt??null,
      enabled:entry.enabled!==false,
    });
  };
  for(const [provider,prefixes] of Object.entries({...PREFIX,...EXTRA_PREFIX})) {
    for(const prefix of prefixes) for(const key of Object.keys(env||{})) {
      if(!key.startsWith(prefix))continue;
      if(provider==='backblaze_b2'&&(key.startsWith('BACKBLAZE_B2_KEY_ID_')||key.startsWith('B2_KEY_ID_')))continue;
      const alias=key.slice(prefix.length);
      if(!ALIAS.test(alias)||typeof env[key]!=='string'||!env[key].trim())continue;
      let accountId=null;
      if(provider==='cloudflare')accountId=env['CLOUDFLARE_ACCOUNT_ID_'+alias]||null;
      else if(provider==='neon')accountId=env['NEON_ORG_ID_'+alias]||null;
      else if(provider==='vercel')accountId=env['VERCEL_TEAM_ID_'+alias]||null;
      else if(provider==='supabase')accountId=env['SUPABASE_ORG_SLUG_'+alias]||null;
      else if(provider==='gmail')accountId=env['GMAIL_EMAIL_'+alias]||null;
      else if(provider==='turso')accountId=env['TURSO_ORG_'+alias]||null;
      else if(provider==='backblaze_b2')accountId=env['BACKBLAZE_B2_KEY_ID_'+alias]||env['B2_KEY_ID_'+alias]||null;
      let metadata=undefined;
      if(provider==='backblaze_b2'&&typeof env['BACKBLAZE_B2_METADATA_'+alias]==='string'){
        try{const parsed=JSON.parse(env['BACKBLAZE_B2_METADATA_'+alias]);if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))metadata=parsed;}catch{}
      }
      else if(provider==='tigris')accountId=env['TIGRIS_ACCESS_KEY_ID_'+alias]||null;
      else if(provider==='firebase')accountId=env['FIREBASE_PROJECT_ID_'+alias]||null;
      else if(provider==='modal')accountId=env['MODAL_WORKSPACE_'+alias]||null;
      else if(provider==='blaxel')accountId=env['BLAXEL_WORKSPACE_'+alias]||null;
      else if(provider==='oracle_cloud')accountId=env['OCI_TENANCY_ID_'+alias]||env['ORACLE_CLOUD_TENANCY_ID_'+alias]||null;
      else if(provider==='gitea')accountId=env['GITEA_OWNER_'+alias]||null;
      else if(provider==='buildkite')accountId=env['BUILDKITE_ORG_'+alias]||null;
      else if(provider==='semaphore')accountId=env['SEMAPHORE_ORG_'+alias]||null;
      else if(provider==='appveyor')accountId=env['APPVEYOR_ACCOUNT_'+alias]||null;
      upsert({provider,alias,token:env[key],accountId,metadata});
    }
  }
  for(const key of Object.keys(env||{})) {
    if(key.startsWith(COMPUTE_PREFIX)) {
      const rest=key.slice(COMPUTE_PREFIX.length);
      const parts=rest.split('__');
      const rawProv=parts[0];
      const provider=getProviderManifest(rawProv)?rawProv:rawProv.replace(/_/g,'-');
      const alias=parts[1]||'';
      if(PROVIDER_ID.test(provider)&&ALIAS.test(alias))upsert({provider,alias,token:env[key]});
    } else if(key.startsWith(AI_PREFIX)) {
      const rest=key.slice(AI_PREFIX.length);
      const parts=rest.split('__');
      const provider=parts[0].replace(/_/g,'-');
      const alias=parts[1]||'';
      if(PROVIDER_ID.test(provider)&&ALIAS.test(alias))upsert({provider,alias,token:env[key]});
    }
  }
  for(const item of parseJsonEntries(env,COMPUTE_JSON,'Invalid FRNES compute account configuration')) {
    if(item&&typeof item==='object'&&typeof item.providerId==='string'&&typeof item.alias==='string') {
      upsert({provider:item.providerId,alias:item.alias.toUpperCase(),token:item.token,metadata:item.metadata,policyConstraints:item.policyConstraints});
    }
  }
  for(const item of parseJsonEntries(env,AI_JSON,'Invalid AI inference account configuration')) {
    if(item&&typeof item==='object'&&typeof item.providerId==='string'&&typeof item.alias==='string') {
      upsert({provider:item.providerId,alias:item.alias.toUpperCase(),token:item.token});
    }
  }
  for(const item of parseJsonEntries(env,UNIFIED_JSON,'Invalid unified account configuration')) {
    if(item&&typeof item==='object'&&typeof item.provider==='string'&&typeof item.alias==='string') {
      upsert({...item,alias:item.alias.toUpperCase()});
    }
  }
  return byKey;
}

export function buildUnifiedAccounts(env,principal,usageRows=[]) {
  if(!isOwnerPrincipal(env,principal))return [];
  const entries=collectAllUnifiedEntries(env);
  const usageByAcct=new Map();
  for(const row of (Array.isArray(usageRows)?usageRows:[])) {
    if(!row||!row.provider||!row.alias||!row.capability)continue;
    const k=`${row.provider}:${String(row.alias).toUpperCase()}`;
    if(!usageByAcct.has(k))usageByAcct.set(k,{});
    usageByAcct.get(k)[row.capability]=row;
  }
  return [...entries.values()]
    .sort((a,b)=>a.provider.localeCompare(b.provider)||a.alias.localeCompare(b.alias))
    .map(entry=>{
      const usageMap=usageByAcct.get(`${entry.provider}:${entry.alias}`)||{};
      const capabilities=resolveAccountCapabilities(entry.provider,entry);
      return {
        id:entry.id,
        provider:entry.provider,
        alias:entry.alias,
        accountId:entry.accountId,
        enabled:entry.enabled!==false,
        metadata:entry.metadata||{},
        policyConstraints:entry.policyConstraints||{},
        verifiedIdentity:entry.verifiedIdentity||null,
        lastProbeOk:entry.lastProbeOk??null,
        lastProbeAt:entry.lastProbeAt??null,
        capabilities,
        usageSnapshots:usageMap,
        hasCredential:true,
      };
    });
}

/**
 * Server-internal Vault credential lookup for enrolled ATAX Remote credential brokering.
 * Callers MUST enforce enrolled-worker authentication and owner-declared app vaultBindings
 * before invoking this helper; never expose raw tokens to unauthenticated or unbound callers.
 */
export function resolveVaultAccountForBroker(env, providerRaw, requestedAlias = null) {
  const provider = String(providerRaw || '').trim().toLowerCase();
  if (!PROVIDER_ID.test(provider)) {
    return { found: false, reason: 'invalid_provider' };
  }
  const entries = [...collectAllUnifiedEntries(env).values()].filter(
    (e) => e.provider === provider && e.enabled !== false && typeof e.token === 'string' && e.token.trim().length > 0
  );
  if (entries.length === 0) {
    return { found: false, reason: 'not_configured' };
  }
  if (requestedAlias) {
    const alias = String(requestedAlias).trim().toUpperCase();
    const match = entries.find((e) => e.alias === alias);
    if (!match) return { found: false, reason: 'alias_not_found' };
    return {
      found: true,
      account: {
        provider: match.provider,
        alias: match.alias,
        token: match.token,
        accountId: match.accountId || null,
        metadata: match.metadata && typeof match.metadata === 'object' ? { ...match.metadata } : {},
      },
    };
  }
  if (entries.length > 1) {
    return { found: false, reason: 'ambiguous_multiple_accounts' };
  }
  const sole = entries[0];
  return {
    found: true,
    account: {
      provider: sole.provider,
      alias: sole.alias,
      token: sole.token,
      accountId: sole.accountId || null,
      metadata: sole.metadata && typeof sole.metadata === 'object' ? { ...sole.metadata } : {},
    },
  };
}

export function resolveUnifiedCredential(env,principal,providerRaw,requestedAlias) {
  if(!isOwnerPrincipal(env,principal))throw new Error('Provider account unavailable or not authorized');
  const provider=String(providerRaw||'').trim().toLowerCase();
  if(!PROVIDER_ID.test(provider))throw new Error('Invalid provider identifier');
  if(requestedAlias!==undefined&&requestedAlias!==null&&(typeof requestedAlias!=='string'||!ALIAS.test(requestedAlias.toUpperCase()))) {
    throw new Error('Invalid account alias');
  }
  const entries=[...collectAllUnifiedEntries(env).values()].filter(e=>e.provider===provider);
  const alias=requestedAlias===undefined||requestedAlias===null?(entries.length===1?entries[0].alias:null):requestedAlias.toUpperCase();
  const found=alias?entries.find(e=>e.alias===alias):null;
  if(found)return found;
  if(!alias&&entries.length>1)throw new Error('Specify an account alias when multiple accounts are configured');
  throw new Error('Provider account unavailable or not authorized');
}
async function providerGet(fetcher,url,token) {
  const res=await fetcher(url,{method:'GET',redirect:'manual',headers:{
    authorization:'Bearer '+token,accept:'application/json','user-agent':'atax-mcp-control-plane'
  }});
  if(!res.ok)throw new Error('Provider request failed (HTTP '+res.status+')');
  let body;
  try{body=await res.json();}catch{throw new Error('Provider returned invalid JSON');}
  return body;
}
async function providerRequest(fetcher,url,token,{method='GET',body}={}) {
  const res=await fetcher(url,{method,redirect:'manual',headers:{
    authorization:'Bearer '+token,accept:'application/json','user-agent':'atax-mcp-control-plane',
    ...(body===undefined?{}:{'content-type':'application/json'}),
  },...(body===undefined?{}:{body:JSON.stringify(body)})});
  let parsed=null;
  try{parsed=await res.json();}catch{}
  return {status:res.status,ok:res.ok,data:parsed};
}
async function providerGetTextOrJson(fetcher,url,token) {
  const res=await fetcher(url,{method:'GET',redirect:'manual',headers:{
    authorization:'Bearer '+token,accept:'application/json, text/plain;q=0.9','user-agent':'atax-mcp-control-plane'
  }});
  if(!res.ok)throw new Error('Provider request failed (HTTP '+res.status+')');
  const raw=await res.text();
  try{return {kind:'json',data:JSON.parse(raw)};}catch{return {kind:'text',data:raw};}
}
const limited = (items,count=50)=>Array.isArray(items)?items.slice(0,count):[];
function resolveCloudflareAccountId(ctx,selected,requestedAccountId) {
  const configured=ctx.env['CLOUDFLARE_ACCOUNT_ID_'+selected.alias];
  const id=requestedAccountId||configured;
  if(!id||!ID.test(id))throw new Error('Cloudflare account ID required; use atax_cloudflare_accounts_list to discover it');
  if(configured && id!==configured)throw new Error('Cloudflare account ID differs from configured account binding');
  return id;
}
async function resolveOrDiscoverCloudflareAccountId(ctx,selected,requestedAccountId) {
  const configured=ctx.env['CLOUDFLARE_ACCOUNT_ID_'+selected.alias];
  if(requestedAccountId||configured) return resolveCloudflareAccountId(ctx,selected,requestedAccountId);
  const payload=await providerGet(ctx.fetcher,'https://api.cloudflare.com/client/v4/accounts?page=1&per_page=5',selected.token);
  if(payload.success!==true||!Array.isArray(payload.result)||payload.result.length===0)
    throw new Error('Cloudflare account ID required; use atax_cloudflare_accounts_list to discover it');
  return payload.result[0].id;
}
async function cloudflareAccounts(a,_db,p,ctx) {
  const selected=resolveProviderAccount(ctx.env,p,'cloudflare',a.account);
  const payload=await providerGet(ctx.fetcher,'https://api.cloudflare.com/client/v4/accounts?page=1&per_page=50',selected.token);
  if(payload.success!==true)throw new Error('Cloudflare accounts query failed');
  return {account:selected.alias,accounts:limited(payload.result).map(x=>({id:x.id,name:x.name})),truncated:!!payload.result_info && payload.result_info.total_count>50};
}
async function cloudflareWorkers(a,_db,p,ctx) {
  const selected=resolveProviderAccount(ctx.env,p,'cloudflare',a.account);
  const id=resolveCloudflareAccountId(ctx,selected,a.account_id);
  const payload=await providerGet(ctx.fetcher,'https://api.cloudflare.com/client/v4/accounts/'+encodeURIComponent(id)+'/workers/scripts',selected.token);
  if(payload.success!==true)throw new Error('Cloudflare Workers query failed');
  return {account:selected.alias,cloudflare_account_id:id,scripts:limited(payload.result).map(x=>({id:x.id,tag:x.tag??null,modified_on:x.modified_on}))};
}
async function cloudflareWorkerInspect(a,_db,p,ctx) {
  const selected=resolveProviderAccount(ctx.env,p,'cloudflare',a.account);
  const id=resolveCloudflareAccountId(ctx,selected,a.account_id);
  if(!a.script_id||!ID.test(a.script_id))throw new Error('Valid script_id is required');
  const versionLimit=a.version_limit??5;
  const base='https://api.cloudflare.com/client/v4/accounts/'+encodeURIComponent(id)+'/workers';
  const [acctSubRes,scriptSubRes,depRes,verRes]=await Promise.all([
    providerRequest(ctx.fetcher,base+'/subdomain',selected.token),
    providerRequest(ctx.fetcher,base+'/scripts/'+encodeURIComponent(a.script_id)+'/subdomain',selected.token),
    providerRequest(ctx.fetcher,base+'/scripts/'+encodeURIComponent(a.script_id)+'/deployments',selected.token),
    providerRequest(ctx.fetcher,base+'/scripts/'+encodeURIComponent(a.script_id)+'/versions?page=1&per_page='+encodeURIComponent(String(versionLimit)),selected.token),
  ]);
  const warnings=[];
  const acctSub=acctSubRes.ok&&acctSubRes.data?.success?acctSubRes.data.result?.subdomain??null:null;
  if(!acctSubRes.ok&&acctSubRes.status!==404)warnings.push('subdomain: HTTP '+acctSubRes.status);
  const scriptSubEnabled=scriptSubRes.ok&&scriptSubRes.data?.success?Boolean(scriptSubRes.data.result?.enabled):null;
  if(!scriptSubRes.ok&&scriptSubRes.status!==404)warnings.push('script_subdomain: HTTP '+scriptSubRes.status);
  const deploymentsRaw=depRes.ok&&depRes.data?.success?(depRes.data.result?.deployments??depRes.data.result):null;
  if(!depRes.ok&&depRes.status!==404)warnings.push('deployments: HTTP '+depRes.status);
  const versionsRaw=verRes.ok&&verRes.data?.success?(verRes.data.result?.items??verRes.data.result):null;
  if(!verRes.ok&&verRes.status!==404)warnings.push('versions: HTTP '+verRes.status);
  if(!depRes.ok&&!verRes.ok&&!scriptSubRes.ok) {
    throw new Error('Cloudflare Worker inspect failed (deployments HTTP '+depRes.status+', versions HTTP '+verRes.status+')');
  }
  const deployments=limited(deploymentsRaw,10).map(d=>({
    id:d.id??null,
    source:d.source??null,
    strategy:d.strategy??null,
    created_on:d.created_on??null,
    versions:Array.isArray(d.versions)?d.versions.map(v=>({version_id:v.version_id,percentage:v.percentage})):[],
  }));
  const versions=limited(versionsRaw,versionLimit).map(v=>({
    id:v.id??null,
    number:v.number??null,
    created_on:v.metadata?.created_on??v.created_on??null,
    source:v.metadata?.source??null,
  }));
  return {
    operation:'cloudflare_worker_inspect',
    account:selected.alias,
    cloudflare_account_id:id,
    script_id:a.script_id,
    workers_dev_url:acctSub&&scriptSubEnabled?'https://'+a.script_id+'.'+acctSub+'.workers.dev':null,
    workers_dev_enabled:scriptSubEnabled,
    deployments,
    versions,
    warnings,
  };
}
async function cloudflareWorkerSecretsList(a,_db,p,ctx) {
  const selected=resolveProviderAccount(ctx.env,p,'cloudflare',a.account);
  const id=resolveCloudflareAccountId(ctx,selected,a.account_id);
  if(!a.script_id||!ID.test(a.script_id))throw new Error('Valid script_id is required');
  const url='https://api.cloudflare.com/client/v4/accounts/'+encodeURIComponent(id)+'/workers/scripts/'+encodeURIComponent(a.script_id)+'/secrets';
  const payload=await providerGet(ctx.fetcher,url,selected.token);
  if(payload.success!==true)throw new Error('Cloudflare Worker secrets query failed');
  return {
    operation:'cloudflare_worker_secrets_list',
    account:selected.alias,
    cloudflare_account_id:id,
    script_id:a.script_id,
    secrets:limited(payload.result,100).map(x=>({name:x.name,type:x.type??null})),
  };
}
async function cloudflareWorkerSecretDelete(a,_db,p,ctx) {
  const selected=resolveProviderAccount(ctx.env,p,'cloudflare',a.account);
  const id=resolveCloudflareAccountId(ctx,selected,a.account_id);
  if(!a.script_id||!ID.test(a.script_id))throw new Error('Valid script_id is required');
  if(!a.secret_name||!SECRET_NAME.test(a.secret_name))throw new Error('Valid secret_name is required');
  const url='https://api.cloudflare.com/client/v4/accounts/'+encodeURIComponent(id)+'/workers/scripts/'+encodeURIComponent(a.script_id)+'/secrets/'+encodeURIComponent(a.secret_name);
  const res=await providerRequest(ctx.fetcher,url,selected.token,{method:'DELETE'});
  if(!res.ok||res.data?.success===false) {
    const msg=res.data?.errors?.[0]?.message||'Cloudflare Worker secret delete failed';
    throw new Error('Cloudflare Worker secret delete failed (HTTP '+res.status+': '+msg+')');
  }
  return {
    operation:'cloudflare_worker_secret_delete',
    account:selected.alias,
    cloudflare_account_id:id,
    script_id:a.script_id,
    secret_name:a.secret_name,
    deleted:true,
  };
}
function resolveCloudflareBuildsToken(ctx,selected) {
  const userToken=ctx.env['CF_USER_TOKEN_'+selected.alias];
  if(typeof userToken==='string'&&userToken.trim())return {token:userToken.trim(),source:'user_token'};
  return {token:selected.token,source:'account_token'};
}
function cloudflareBuildsError(alias,action,status,msg) {
  if(status===401||status===403) {
    return new Error(
      'Cloudflare '+action+' failed (HTTP '+status+': '+msg+'). Workers Builds API requires a Cloudflare User API Token '+
      '(configure CF_USER_TOKEN_'+alias+' / metadata.user_token or CF_KEY_'+alias+') with Workers Scripts: Edit and '+
      'Workers Builds Configuration: Edit permissions, and the Cloudflare Workers & Pages GitHub App installed on the target repo owner.'
    );
  }
  return new Error('Cloudflare '+action+' failed (HTTP '+status+': '+msg+')');
}
async function resolveGitHubRepoMetadata(ctx,p,owner,repoName,githubAccount,overrideOwnerId,overrideRepoId) {
  if(overrideOwnerId!==undefined&&overrideOwnerId!==null&&String(overrideOwnerId).trim()&&
     overrideRepoId!==undefined&&overrideRepoId!==null&&String(overrideRepoId).trim()) {
    return {
      providerAccountId:String(overrideOwnerId).trim(),
      repoId:String(overrideRepoId).trim(),
      defaultBranch:null,
    };
  }
  let ghToken=null;
  if(githubAccount) {
    ghToken=resolveProviderAccount(ctx.env,p,'github',githubAccount).token;
  } else {
    const ghAliases=availableAccounts(ctx.env,p,'github');
    if(ghAliases.length===1)ghToken=resolveProviderAccount(ctx.env,p,'github',ghAliases[0]).token;
  }
  const headers={accept:'application/vnd.github+json','user-agent':'atax-mcp-control-plane'};
  if(ghToken)headers.authorization='Bearer '+ghToken;
  const res=await ctx.fetcher('https://api.github.com/repos/'+encodeURIComponent(owner)+'/'+encodeURIComponent(repoName),{
    method:'GET',redirect:'manual',headers,
  });
  let data=null;
  try{data=await res.json();}catch{}
  if(!res.ok||!data||!data.id||!data.owner?.id) {
    const msg=data?.message||('HTTP '+res.status);
    throw new Error('GitHub repository lookup failed for '+owner+'/'+repoName+' ('+msg+'). Pass github_account or explicit provider_account_id and repo_id.');
  }
  return {
    providerAccountId:String(overrideOwnerId??data.owner.id),
    repoId:String(overrideRepoId??data.id),
    defaultBranch:typeof data.default_branch==='string'&&data.default_branch.trim()?data.default_branch.trim():'main',
  };
}
async function cloudflareWorkerDelete(a,_db,p,ctx) {
  const selected=resolveProviderAccount(ctx.env,p,'cloudflare',a.account);
  const id=await resolveOrDiscoverCloudflareAccountId(ctx,selected,a.account_id);
  const scriptId=String(a.script_id||'').trim();
  if(!scriptId||!ID.test(scriptId))throw new Error('Valid script_id is required');
  if(scriptId.toLowerCase()==='atax'&&a.allow_atax_self_delete!==true) {
    throw new Error('Refusing to delete the "atax" control-plane Worker unless allow_atax_self_delete is explicitly set to true');
  }
  const force=a.force!==false;
  const url='https://api.cloudflare.com/client/v4/accounts/'+encodeURIComponent(id)+'/workers/scripts/'+encodeURIComponent(scriptId)+(force?'?force=true':'');
  const res=await providerRequest(ctx.fetcher,url,selected.token,{method:'DELETE'});
  if(!res.ok||res.data?.success===false) {
    const msg=res.data?.errors?.[0]?.message||'Cloudflare Worker delete failed';
    throw new Error('Cloudflare Worker delete failed (HTTP '+res.status+': '+msg+')');
  }
  let verifiedDeleted=null;
  if(a.verify_deletion!==false) {
    const listRes=await providerRequest(ctx.fetcher,'https://api.cloudflare.com/client/v4/accounts/'+encodeURIComponent(id)+'/workers/scripts',selected.token);
    if(listRes.ok&&listRes.data?.success===true&&Array.isArray(listRes.data.result)) {
      verifiedDeleted=!listRes.data.result.some(x=>x&&x.id===scriptId);
    } else {
      verifiedDeleted=false;
    }
  }
  return {
    operation:'cloudflare_worker_delete',
    account:selected.alias,
    cloudflare_account_id:id,
    script_id:scriptId,
    force,
    deleted:true,
    verified_deleted:verifiedDeleted,
  };
}
async function resolveWorkerTag(ctx,selected,id,a) {
  let workerTag=a.worker_tag;
  if(!workerTag) {
    if(!a.script_id||!ID.test(a.script_id))throw new Error('Provide worker_tag or script_id');
    const scriptsPayload=await providerGet(ctx.fetcher,'https://api.cloudflare.com/client/v4/accounts/'+encodeURIComponent(id)+'/workers/scripts',selected.token);
    if(scriptsPayload.success!==true||!Array.isArray(scriptsPayload.result))throw new Error('Cloudflare Workers query failed');
    const found=scriptsPayload.result.find(x=>x&&x.id===a.script_id);
    if(!found||!found.tag||!ID.test(found.tag))throw new Error('Cloudflare Worker script tag not found');
    workerTag=found.tag;
  } else if(!ID.test(workerTag)) {
    throw new Error('Invalid worker_tag');
  }
  return workerTag;
}
async function cloudflareWorkerTriggersList(a,_db,p,ctx) {
  const selected=resolveProviderAccount(ctx.env,p,'cloudflare',a.account);
  const id=await resolveOrDiscoverCloudflareAccountId(ctx,selected,a.account_id);
  const workerTag=await resolveWorkerTag(ctx,selected,id,a);
  const buildsAuth=resolveCloudflareBuildsToken(ctx,selected);
  const res=await providerRequest(ctx.fetcher,'https://api.cloudflare.com/client/v4/accounts/'+encodeURIComponent(id)+'/builds/workers/'+encodeURIComponent(workerTag)+'/triggers',buildsAuth.token);
  if(!res.ok||res.data?.success!==true) {
    const msg=res.data?.errors?.[0]?.message||('HTTP '+res.status);
    throw cloudflareBuildsError(selected.alias,'Workers Build triggers query',res.status,msg);
  }
  return {
    operation:'cloudflare_worker_triggers_list',
    account:selected.alias,
    cloudflare_account_id:id,
    worker_tag:workerTag,
    token_source:buildsAuth.source,
    triggers:limited(res.data.result,50).map(t=>({
      trigger_uuid:t.trigger_uuid??null,
      trigger_name:t.trigger_name??null,
      branch_includes:Array.isArray(t.branch_includes)?t.branch_includes:[],
      branch_excludes:Array.isArray(t.branch_excludes)?t.branch_excludes:[],
      build_command:t.build_command??null,
      deploy_command:t.deploy_command??null,
      root_directory:t.root_directory??null,
      repo_connection:t.repo_connection?{
        repo_connection_uuid:t.repo_connection.repo_connection_uuid??null,
        provider_type:t.repo_connection.provider_type??null,
        provider_account_name:t.repo_connection.provider_account_name??null,
        repo_name:t.repo_connection.repo_name??null,
      }:null,
    })),
  };
}
async function cloudflareWorkerGitDeploy(a,_db,p,ctx) {
  const selected=resolveProviderAccount(ctx.env,p,'cloudflare',a.account);
  const id=await resolveOrDiscoverCloudflareAccountId(ctx,selected,a.account_id);
  const repoMatch=String(a.repository||'').trim().match(REPO_FULL);
  if(!repoMatch)throw new Error('Valid GitHub owner/name repository is required');
  const owner=repoMatch[1];
  const repoName=repoMatch[2];
  const derivedScriptId=repoName.toLowerCase().replace(/[^a-z0-9-]+/g,'-').replace(/^-+|-+$/g,'');
  const scriptId=String(a.script_id||derivedScriptId).trim().toLowerCase();
  if(!scriptId||!ID.test(scriptId))throw new Error('Valid script_id is required');
  const buildsAuth=resolveCloudflareBuildsToken(ctx,selected);
  const ghMeta=await resolveGitHubRepoMetadata(ctx,p,owner,repoName,a.github_account,a.provider_account_id,a.repo_id);
  const branch=String(a.branch||ghMeta.defaultBranch||'main').trim();
  const base='https://api.cloudflare.com/client/v4/accounts/'+encodeURIComponent(id);

  // 1. Upsert GitHub repo connection in Cloudflare Workers Builds
  const connRes=await providerRequest(ctx.fetcher,base+'/builds/repos/connections',buildsAuth.token,{
    method:'PUT',
    body:{
      provider_account_id:ghMeta.providerAccountId,
      provider_account_name:owner,
      provider_type:'github',
      repo_id:ghMeta.repoId,
      repo_name:repoName,
    },
  });
  if(!connRes.ok||connRes.data?.success!==true||!connRes.data?.result?.repo_connection_uuid) {
    const msg=connRes.data?.errors?.[0]?.message||('HTTP '+connRes.status);
    throw cloudflareBuildsError(selected.alias,'Workers Builds repo connection',connRes.status,msg);
  }
  const repoConnectionUuid=connRes.data.result.repo_connection_uuid;

  // 2. Ensure Worker exists and obtain its external_script_id (tag / worker resource ID)
  let workerCreated=false;
  let externalScriptId=null;
  const scriptsRes=await providerRequest(ctx.fetcher,base+'/workers/scripts',selected.token);
  if(scriptsRes.ok&&scriptsRes.data?.success===true&&Array.isArray(scriptsRes.data.result)) {
    const existing=scriptsRes.data.result.find(x=>x&&x.id===scriptId);
    if(existing&&existing.tag)externalScriptId=existing.tag;
  }
  if(!externalScriptId) {
    const createWorkerRes=await providerRequest(ctx.fetcher,base+'/workers/workers',selected.token,{
      method:'POST',
      body:{name:scriptId},
    });
    if(!createWorkerRes.ok||createWorkerRes.data?.success!==true) {
      const msg=createWorkerRes.data?.errors?.[0]?.message||('HTTP '+createWorkerRes.status);
      throw new Error('Cloudflare Worker resource creation failed (HTTP '+createWorkerRes.status+': '+msg+')');
    }
    workerCreated=true;
    externalScriptId=createWorkerRes.data.result?.tag||createWorkerRes.data.result?.id||null;
    if(!externalScriptId) {
      const recheck=await providerRequest(ctx.fetcher,base+'/workers/scripts',selected.token);
      const found=recheck.ok&&Array.isArray(recheck.data?.result)?recheck.data.result.find(x=>x&&x.id===scriptId):null;
      externalScriptId=found?.tag||null;
    }
  }
  if(!externalScriptId)throw new Error('Unable to resolve Cloudflare Worker external_script_id/tag for '+scriptId);

  // 3. Resolve build_token_uuid (auto-discover if omitted)
  let buildTokenUuid=a.build_token_uuid?String(a.build_token_uuid).trim():null;
  if(!buildTokenUuid) {
    const tokensRes=await providerRequest(ctx.fetcher,base+'/builds/tokens',buildsAuth.token);
    if(!tokensRes.ok||tokensRes.data?.success!==true) {
      const msg=tokensRes.data?.errors?.[0]?.message||('HTTP '+tokensRes.status);
      throw cloudflareBuildsError(selected.alias,'Workers Builds token lookup',tokensRes.status,msg);
    }
    const tokens=Array.isArray(tokensRes.data.result)?tokensRes.data.result:[];
    buildTokenUuid=tokens[0]?.build_token_uuid||null;
    if(!buildTokenUuid) {
      throw new Error('No Cloudflare Workers Builds token found on account '+selected.alias+'. Create a Workers Builds token in Cloudflare Dashboard or pass build_token_uuid.');
    }
  }

  // 4. Reuse existing matching trigger or create a new Git-connected build trigger
  const existingTriggersRes=await providerRequest(ctx.fetcher,base+'/builds/workers/'+encodeURIComponent(externalScriptId)+'/triggers',buildsAuth.token);
  const existingTriggers=existingTriggersRes.ok&&existingTriggersRes.data?.success===true&&Array.isArray(existingTriggersRes.data.result)?existingTriggersRes.data.result:[];
  const matchedTrigger=existingTriggers.find(t=>{
    const connUuid=t?.repo_connection?.repo_connection_uuid;
    const sameRepo=connUuid===repoConnectionUuid||(
      String(t?.repo_connection?.provider_account_name||'').toLowerCase()===owner.toLowerCase()&&
      String(t?.repo_connection?.repo_name||'').toLowerCase()===repoName.toLowerCase()
    );
    const sameBranch=!Array.isArray(t?.branch_includes)||t.branch_includes.length===0||t.branch_includes.includes(branch);
    return sameRepo&&sameBranch;
  });

  let triggerUuid=matchedTrigger?.trigger_uuid||null;
  let triggerCreated=false;
  const branchIncludes=Array.isArray(a.branch_includes)&&a.branch_includes.length>0?a.branch_includes:[branch];
  const branchExcludes=Array.isArray(a.branch_excludes)?a.branch_excludes:[];
  if(!triggerUuid) {
    const createTrigRes=await providerRequest(ctx.fetcher,base+'/builds/triggers',buildsAuth.token,{
      method:'POST',
      body:{
        external_script_id:externalScriptId,
        trigger_name:a.trigger_name?String(a.trigger_name).trim():`${scriptId} (${branch})`,
        build_token_uuid:buildTokenUuid,
        build_command:a.build_command!==undefined?String(a.build_command):'',
        deploy_command:a.deploy_command!==undefined?String(a.deploy_command):'npx wrangler deploy',
        non_production_deploy_command:a.non_production_deploy_command!==undefined?String(a.non_production_deploy_command):'npx wrangler versions upload',
        root_directory:a.root_directory!==undefined?String(a.root_directory):'/',
        branch_includes:branchIncludes,
        branch_excludes:branchExcludes,
        repo_connection_uuid:repoConnectionUuid,
      },
    });
    if(!createTrigRes.ok||createTrigRes.data?.success!==true||!createTrigRes.data?.result?.trigger_uuid) {
      const msg=createTrigRes.data?.errors?.[0]?.message||('HTTP '+createTrigRes.status);
      throw cloudflareBuildsError(selected.alias,'Workers Builds trigger creation',createTrigRes.status,msg);
    }
    triggerUuid=createTrigRes.data.result.trigger_uuid;
    triggerCreated=true;
  }

  // 5. Trigger initial Git-connected build (unless trigger_build is false)
  let build=null;
  if(a.trigger_build!==false) {
    const buildRes=await providerRequest(ctx.fetcher,base+'/builds/triggers/'+encodeURIComponent(triggerUuid)+'/builds',buildsAuth.token,{
      method:'POST',
      body:{branch},
    });
    if(!buildRes.ok||buildRes.data?.success!==true) {
      const msg=buildRes.data?.errors?.[0]?.message||('HTTP '+buildRes.status);
      throw cloudflareBuildsError(selected.alias,'Workers Builds initial build trigger',buildRes.status,msg);
    }
    const b=buildRes.data.result||{};
    build={
      build_uuid:b.build_uuid??null,
      status:b.status??null,
      created_on:b.created_on??null,
    };
  }

  return {
    operation:'cloudflare_worker_git_deploy',
    account:selected.alias,
    cloudflare_account_id:id,
    token_source:buildsAuth.source,
    script_id:scriptId,
    worker_created:workerCreated,
    external_script_id:externalScriptId,
    repository:`${owner}/${repoName}`,
    branch,
    repo_connection_uuid:repoConnectionUuid,
    trigger_uuid:triggerUuid,
    trigger_created:triggerCreated,
    build,
  };
}
async function cloudflareWorkerBuilds(a,_db,p,ctx) {
  const selected=resolveProviderAccount(ctx.env,p,'cloudflare',a.account);
  const id=resolveCloudflareAccountId(ctx,selected,a.account_id);
  const workerTag=await resolveWorkerTag(ctx,selected,id,a);
  const buildsAuth=resolveCloudflareBuildsToken(ctx,selected);
  const limit=a.limit??20;
  const res=await providerRequest(ctx.fetcher,'https://api.cloudflare.com/client/v4/accounts/'+encodeURIComponent(id)+'/builds/workers/'+encodeURIComponent(workerTag)+'/builds',buildsAuth.token);
  if(!res.ok||res.data?.success!==true) {
    const msg=res.data?.errors?.[0]?.message||('HTTP '+res.status);
    throw cloudflareBuildsError(selected.alias,'Workers Builds query',res.status,msg);
  }
  const payload=res.data;
  return {
    account:selected.alias,
    cloudflare_account_id:id,
    worker_tag:workerTag,
    builds:limited(payload.result,limit).map(b=>({
      build_uuid:b.build_uuid,
      status:b.status,
      build_outcome:b.build_outcome??null,
      branch:b.build_trigger_metadata?.branch??null,
      commit_hash:b.build_trigger_metadata?.commit_hash??null,
      created_on:b.created_on??null,
      stopped_on:b.stopped_on??null,
    })),
  };
}
async function cloudflareWorkerBuildTrigger(a,_db,p,ctx) {
  const selected=resolveProviderAccount(ctx.env,p,'cloudflare',a.account);
  const id=resolveCloudflareAccountId(ctx,selected,a.account_id);
  const buildsAuth=resolveCloudflareBuildsToken(ctx,selected);
  let triggerUuid=a.trigger_uuid;
  const branch=a.branch?String(a.branch).trim():'main';
  if(!triggerUuid) {
    const workerTag=await resolveWorkerTag(ctx,selected,id,a);
    const trigRes=await providerRequest(ctx.fetcher,'https://api.cloudflare.com/client/v4/accounts/'+encodeURIComponent(id)+'/builds/workers/'+encodeURIComponent(workerTag)+'/triggers',buildsAuth.token);
    if(!trigRes.ok||trigRes.data?.success!==true) {
      const msg=trigRes.data?.errors?.[0]?.message||('HTTP '+trigRes.status);
      throw cloudflareBuildsError(selected.alias,'Workers Build triggers query',trigRes.status,msg);
    }
    const trigPayload=trigRes.data;
    if(!Array.isArray(trigPayload.result)||trigPayload.result.length===0)
      throw new Error('No Cloudflare Workers Build triggers found for worker');
    const match=trigPayload.result.find(t=>Array.isArray(t.branch_includes)?t.branch_includes.includes(branch):true)||trigPayload.result[0];
    triggerUuid=match?.trigger_uuid;
  }
  if(!triggerUuid||!ID.test(triggerUuid))throw new Error('Valid trigger_uuid required');
  const res=await providerRequest(ctx.fetcher,'https://api.cloudflare.com/client/v4/accounts/'+encodeURIComponent(id)+'/builds/triggers/'+encodeURIComponent(triggerUuid)+'/builds',buildsAuth.token,{
    method:'POST',
    body:{branch},
  });
  if(!res.ok||res.data?.success!==true) {
    const msg=res.data?.errors?.[0]?.message||'Cloudflare Workers Build trigger failed';
    throw cloudflareBuildsError(selected.alias,'Workers Build trigger',res.status,msg);
  }
  const b=res.data.result||{};
  return {
    operation:'cloudflare_worker_build_trigger',
    account:selected.alias,
    cloudflare_account_id:id,
    trigger_uuid:triggerUuid,
    branch,
    build_uuid:b.build_uuid??null,
    status:b.status??null,
    created_on:b.created_on??null,
  };
}
async function cloudflareBuildLogs(a,_db,p,ctx) {
  const selected=resolveProviderAccount(ctx.env,p,'cloudflare',a.account);
  const id=resolveCloudflareAccountId(ctx,selected,a.account_id);
  const buildsAuth=resolveCloudflareBuildsToken(ctx,selected);
  if(!a.build_uuid||!ID.test(a.build_uuid))throw new Error('Valid build_uuid required');
  const tailLines=a.tail_lines??200;
  const raw=await providerGetTextOrJson(ctx.fetcher,'https://api.cloudflare.com/client/v4/accounts/'+encodeURIComponent(id)+'/builds/builds/'+encodeURIComponent(a.build_uuid)+'/logs',buildsAuth.token);
  let lines=[];
  if(raw.kind==='json') {
    const payload=raw.data;
    if(payload.success===false)throw new Error('Cloudflare build logs query failed');
    const candidate=payload.result?.lines??payload.result?.logs??payload.result;
    if(Array.isArray(candidate)) {
      lines=candidate.map(entry=>typeof entry==='string'?entry:Array.isArray(entry)?entry.join(' '):JSON.stringify(entry));
    } else if(typeof candidate==='string') {
      lines=candidate.split(/\r?\n/);
    }
  } else {
    lines=String(raw.data).split(/\r?\n/);
  }
  const nonEmpty=lines.filter(l=>l!==undefined&&l!==null&&l!=='');
  const truncated=nonEmpty.length>tailLines;
  const sliced=nonEmpty.slice(-tailLines);
  const bounded=[];
  let totalBytes=0;
  for(let i=sliced.length-1;i>=0;i--) {
    const line=String(sliced[i]).slice(0,2000);
    if(totalBytes+line.length>32768)break;
    bounded.unshift(line);
    totalBytes+=line.length+1;
  }
  return {
    account:selected.alias,
    cloudflare_account_id:id,
    build_uuid:a.build_uuid,
    truncated:truncated||bounded.length<sliced.length,
    line_count:bounded.length,
    lines:bounded,
  };
}
async function cloudflarePagesDeploy(a,_db,p,ctx) {
  const selected=resolveProviderAccount(ctx.env,p,'cloudflare',a.account);
  const id=await resolveOrDiscoverCloudflareAccountId(ctx,selected,a.account_id);
  const projectName=String(a.project_name||'').trim().toLowerCase();
  if(!PAGES_NAME.test(projectName))throw new Error('Invalid Cloudflare Pages project_name (lowercase alphanumeric and hyphens, 2-58 chars)');
  const repoMatch=String(a.repository||'').match(REPO_FULL);
  if(!repoMatch)throw new Error('Valid GitHub owner/name repository is required');
  const productionBranch=String(a.production_branch||'main').trim();
  const buildCommand=String(a.build_command??'npm run build');
  const destinationDir=String(a.destination_dir??'dist');
  const baseUrl='https://api.cloudflare.com/client/v4/accounts/'+encodeURIComponent(id)+'/pages/projects';
  const existing=await providerRequest(ctx.fetcher,baseUrl+'/'+encodeURIComponent(projectName),selected.token);
  let project=existing.ok&&existing.data?.success?existing.data.result:null;
  let created=false;
  if(!project) {
    if(existing.status!==404) {
      const msg=existing.data?.errors?.[0]?.message||'Cloudflare Pages lookup failed';
      throw new Error('Cloudflare Pages lookup failed (HTTP '+existing.status+': '+msg+')');
    }
    const createRes=await providerRequest(ctx.fetcher,baseUrl,selected.token,{
      method:'POST',
      body:{
        name:projectName,
        production_branch:productionBranch,
        source:{
          type:'github',
          config:{
            owner:repoMatch[1],
            repo_name:repoMatch[2],
            production_branch:productionBranch,
            deployments_enabled:true,
          },
        },
        build_config:{
          build_command:buildCommand,
          destination_dir:destinationDir,
        },
      },
    });
    if(!createRes.ok||createRes.data?.success!==true) {
      const msg=createRes.data?.errors?.[0]?.message||'Cloudflare Pages project creation failed';
      throw new Error('Cloudflare Pages project creation failed (HTTP '+createRes.status+': '+msg+')');
    }
    project=createRes.data.result;
    created=true;
  }
  const deployRes=await providerRequest(ctx.fetcher,baseUrl+'/'+encodeURIComponent(projectName)+'/deployments',selected.token,{method:'POST'});
  if(!deployRes.ok||deployRes.data?.success!==true) {
    const msg=deployRes.data?.errors?.[0]?.message||'Cloudflare Pages deployment trigger failed';
    throw new Error('Cloudflare Pages deployment failed (HTTP '+deployRes.status+': '+msg+')');
  }
  const dep=deployRes.data.result||{};
  return {
    operation:'cloudflare_pages_deploy',
    account:selected.alias,
    cloudflare_account_id:id,
    project_name:projectName,
    created,
    url:dep.url||(project.subdomain?'https://'+project.subdomain:null),
    production_url:project.subdomain?'https://'+project.subdomain:null,
    deployment_id:dep.id??null,
    latest_stage:dep.latest_stage??null,
  };
}
async function cloudflarePagesGet(a,_db,p,ctx) {
  const selected=resolveProviderAccount(ctx.env,p,'cloudflare',a.account);
  const id=await resolveOrDiscoverCloudflareAccountId(ctx,selected,a.account_id);
  const projectName=String(a.project_name||'').trim().toLowerCase();
  if(!PAGES_NAME.test(projectName))throw new Error('Invalid Cloudflare Pages project_name');
  const baseUrl='https://api.cloudflare.com/client/v4/accounts/'+encodeURIComponent(id)+'/pages/projects/'+encodeURIComponent(projectName);
  const projRes=await providerRequest(ctx.fetcher,baseUrl,selected.token);
  if(!projRes.ok||projRes.data?.success!==true) {
    const msg=projRes.data?.errors?.[0]?.message||'Cloudflare Pages project lookup failed';
    throw new Error('Cloudflare Pages project lookup failed (HTTP '+projRes.status+': '+msg+')');
  }
  const project=projRes.data.result||{};
  const depUrl=a.deployment_id?baseUrl+'/deployments/'+encodeURIComponent(a.deployment_id):baseUrl+'/deployments?per_page=3';
  const depRes=await providerRequest(ctx.fetcher,depUrl,selected.token);
  const depData=depRes.ok&&depRes.data?.success?depRes.data.result:null;
  const latest=Array.isArray(depData)?depData[0]:depData;
  let logs=null;
  if(latest?.id) {
    const logsRes=await providerRequest(ctx.fetcher,baseUrl+'/deployments/'+encodeURIComponent(latest.id)+'/history/logs',selected.token);
    if(logsRes.ok&&logsRes.data?.success&&Array.isArray(logsRes.data.result?.data)) {
      logs=logsRes.data.result.data.slice(-80).map(entry=>`${entry.ts||''} ${entry.line||''}`.trim());
    }
  }
  return {
    operation:'cloudflare_pages_get',
    account:selected.alias,
    cloudflare_account_id:id,
    project_name:projectName,
    production_url:project.subdomain?'https://'+project.subdomain:null,
    latest_deployment:latest?{
      id:latest.id,
      url:latest.url,
      environment:latest.environment,
      latest_stage:latest.latest_stage,
      stages:latest.stages,
      created_on:latest.created_on,
      logs,
    }:null,
  };
}
export const providerTools=[
  tool('atax_provider_accounts_list','List configured owner-only GitHub, Cloudflare, Neon, Vercel, Supabase, compute, and AI inference aliases, never credentials.','atax:read',schema(),(_a,_db,p,ctx)=>safeAccounts(ctx.env,p)),
  tool('atax_cloudflare_accounts_list','Read Cloudflare accounts accessible to a selected owner secret.','atax:cloudflare:read',accountSchema(),cloudflareAccounts),
  tool('atax_cloudflare_workers_list','List Cloudflare Worker scripts with selected owner secret and account ID.','atax:cloudflare:read',accountSchema({account_id:{type:'string',maxLength:128}}),cloudflareWorkers),
  tool('atax_cloudflare_worker_inspect','Inspect a Cloudflare Worker active deployments, recent versions, and workers.dev subdomain status.','atax:cloudflare:read',accountSchema({account_id:{type:'string',maxLength:128},script_id:{type:'string',maxLength:128},version_limit:{type:'integer',minimum:1,maximum:20}},['script_id']),cloudflareWorkerInspect),
  tool('atax_cloudflare_worker_secrets_list','List secret names and types on a Cloudflare Worker script without exposing secret values.','atax:cloudflare:read',accountSchema({account_id:{type:'string',maxLength:128},script_id:{type:'string',maxLength:128}},['script_id']),cloudflareWorkerSecretsList),
  tool('atax_cloudflare_worker_secret_delete','Delete a named secret from a Cloudflare Worker script.','atax:write',accountSchema({account_id:{type:'string',maxLength:128},script_id:{type:'string',maxLength:128},secret_name:{type:'string',maxLength:128}},['script_id','secret_name']),cloudflareWorkerSecretDelete),
  tool('atax_cloudflare_worker_delete','Delete a Cloudflare Worker script (refuses deleting "atax" unless allow_atax_self_delete is true) and optionally verify deletion.','atax:write',accountSchema({account_id:{type:'string',maxLength:128},script_id:{type:'string',maxLength:128},force:{type:'boolean'},verify_deletion:{type:'boolean'},allow_atax_self_delete:{type:'boolean'}},['script_id']),cloudflareWorkerDelete),
  tool('atax_cloudflare_worker_triggers_list','List Cloudflare Workers Builds Git triggers configured for a Worker tag or script_id.','atax:cloudflare:read',accountSchema({account_id:{type:'string',maxLength:128},worker_tag:{type:'string',maxLength:128},script_id:{type:'string',maxLength:128}}),cloudflareWorkerTriggersList),
  tool('atax_cloudflare_worker_git_deploy','Create (if missing) a Cloudflare Worker connected to a GitHub repository via Workers Builds (not manual upload), attach its Git build trigger, and launch the initial repo-backed build/deployment.','atax:write',accountSchema({account_id:{type:'string',maxLength:128},script_id:{type:'string',maxLength:128},repository:{type:'string',minLength:3,maxLength:205},branch:{type:'string',minLength:1,maxLength:120},github_account:{type:'string',maxLength:48},provider_account_id:{type:'string',maxLength:64},repo_id:{type:'string',maxLength:64},trigger_name:{type:'string',maxLength:120},build_command:{type:'string',maxLength:512},deploy_command:{type:'string',maxLength:512},non_production_deploy_command:{type:'string',maxLength:512},root_directory:{type:'string',maxLength:256},branch_includes:{type:'array',maxItems:20,items:{type:'string',minLength:1,maxLength:120}},branch_excludes:{type:'array',maxItems:20,items:{type:'string',minLength:1,maxLength:120}},build_token_uuid:{type:'string',maxLength:128},trigger_build:{type:'boolean'}},['repository']),cloudflareWorkerGitDeploy),
  tool('atax_cloudflare_worker_builds_list','List Cloudflare Workers Builds for a Worker tag or script_id.','atax:cloudflare:read',accountSchema({account_id:{type:'string',maxLength:128},worker_tag:{type:'string',maxLength:128},script_id:{type:'string',maxLength:128},limit:{type:'integer',minimum:1,maximum:50}}),cloudflareWorkerBuilds),
  tool('atax_cloudflare_worker_build_trigger','Trigger a new Cloudflare Workers Build for a trigger_uuid, worker_tag, or script_id.','atax:github:create',accountSchema({account_id:{type:'string',maxLength:128},trigger_uuid:{type:'string',maxLength:128},worker_tag:{type:'string',maxLength:128},script_id:{type:'string',maxLength:128},branch:{type:'string',maxLength:120}}),cloudflareWorkerBuildTrigger),
  tool('atax_cloudflare_build_logs_get','Read bounded Cloudflare Workers Build logs for a build_uuid.','atax:cloudflare:read',accountSchema({account_id:{type:'string',maxLength:128},build_uuid:{type:'string',maxLength:128},tail_lines:{type:'integer',minimum:1,maximum:500}},['build_uuid']),cloudflareBuildLogs),
  tool('atax_cloudflare_pages_deploy','Create (if missing) a GitHub-connected Cloudflare Pages project and trigger a production deployment.','atax:github:create',accountSchema({account_id:{type:'string',maxLength:128},project_name:{type:'string',minLength:2,maxLength:58},repository:{type:'string',minLength:3,maxLength:205},production_branch:{type:'string',minLength:1,maxLength:120},build_command:{type:'string',maxLength:256},destination_dir:{type:'string',maxLength:256}},['project_name','repository']),cloudflarePagesDeploy),
  tool('atax_cloudflare_pages_get','Inspect a Cloudflare Pages project and its latest deployment status and URL.','atax:cloudflare:read',accountSchema({account_id:{type:'string',maxLength:128},project_name:{type:'string',minLength:2,maxLength:58},deployment_id:{type:'string',maxLength:128}},['project_name']),cloudflarePagesGet)
];
