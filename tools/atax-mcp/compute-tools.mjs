// FRNES compute adapter gateway contract.
/** ATAX compute control-plane adapter. FRNES owns provider accounts and execution; ATAX owns policy and routing. */
import {listAllComputeAccounts,resolveComputeAccount} from './provider-accounts.mjs';
import {getAccountUsage,recordAccountUsage} from './resource-telemetry.mjs';
import {createAtaxGravityRuntime,GRAVITY_DOMAINS} from '../../shared/gravity/atax-runtime.mjs';
import {createAccountPoolResourceSource} from './gravity-resource-sources.mjs';
import {routeUnifiedComputeViaGravity} from './gravity-remote-compute-pool.mjs';

const schema=(properties,required=[])=>({type:'object',properties,required,additionalProperties:false});
const tool=(name,description,scope,inputSchema,invoke)=>({name,description,scope,inputSchema,invoke});

function frnesConfig(env){
  const rawUrl=String(env?.FRNES_URL||'').trim().replace(/\/+$/,'');
  const token=String(env?.FRNES_SERVICE_TOKEN||'').trim();
  if(!rawUrl.startsWith('https://')||token.length<16||/[\r\n]/.test(token)){
    throw new Error('FRNES compute gateway is not configured');
  }
  let parsed;
  try{parsed=new URL(rawUrl);}catch{throw new Error('FRNES compute gateway is not configured');}
  if(parsed.protocol!=='https:'||!parsed.hostname||parsed.username||parsed.password||parsed.search||parsed.hash){
    throw new Error('FRNES compute gateway is not configured');
  }
  return {url:rawUrl,token};
}

function assertEnvironmentMatchesAccount(environmentId,providerId,alias){
  const parts=String(environmentId||'').split('/');
  if(parts.length<3)throw new Error('Invalid compute environmentId');
  if(parts[0]!==providerId||parts[1].toUpperCase()!==alias.toUpperCase()){
    throw new Error('Compute environmentId does not belong to selected provider account');
  }
}

async function callFrnes(path,body,env,fetcher){
  const c=frnesConfig(env);
  const response=await fetcher(c.url+path,{
    method:'POST',
    redirect:'manual',
    signal:AbortSignal.timeout(30000),
    headers:{
      authorization:'Bearer '+c.token,
      'content-type':'application/json',
      accept:'application/json',
      'x-atax-compute':'1',
    },
    body:JSON.stringify(body),
  });
  if(response.status>=300&&response.status<400){
    throw new Error('FRNES compute redirect rejected');
  }
  let payload=null;
  try{payload=await response.json();}catch{}
  if(!response.ok)throw Object.assign(new Error('FRNES compute request rejected'),{status:response.status});
  return payload;
}

async function orderComputeAccountsViaGravity(candidates,nowMs=Date.now(),remoteWorkers=[]){
  if(!Array.isArray(candidates)||candidates.length===0)return [];
  const decision=await routeUnifiedComputeViaGravity({
    domain:'ferna_furnace',
    accounts:candidates,
    remoteWorkers:Array.isArray(remoteWorkers)?remoteWorkers:[],
    capability:'compute',
    request:{requirements:{furnaceContext:true,capability:'compute'}},
    nowMs,
  });
  const byKey=new Map(candidates.map(c=>[`${String(c.providerId).toLowerCase()}:${String(c.alias).toUpperCase()}`,c]));
  const ordered=[];
  for(const rc of decision.rankedCandidates||[]){
    if(rc?.resource?.provider==='atax_remote')continue;
    const key=`${String(rc.resource.provider).toLowerCase()}:${String(rc.resource.account).toUpperCase()}`;
    const match=byKey.get(key);
    if(match){
      ordered.push(match);
      byKey.delete(key);
    }
  }
  return ordered;
}

export const computeTools=[
  tool(
    'atax_compute_account_usage',
    'Read safe usage and routing statistics for configured cloud-compute accounts without exposing credentials. Provider billing totals are reported only when the provider API exposes them.',
    'atax:read',
    schema({
      providerId:{type:'string',minLength:1,maxLength:64},
      alias:{type:'string',minLength:1,maxLength:48},
    },[]),
    async(a,_db,p,ctx)=>{
      if(a.providerId){
        const selected=resolveComputeAccount(ctx.env,p,a.providerId,a.alias);
        const stats=getAccountUsage(a.providerId,selected.alias);
        return {
          providerId:a.providerId,
          alias:selected.alias,
          configuredWeight:selected.weight??1,
          configuredRemainingFraction:selected.remainingFraction??null,
          routingUsage:stats,
          providerBillingUsage:null,
          providerBillingUsageNote:a.providerId==='fly'
            ?'Fly purchased-credit balance is available through the current Fly MCP account tool; ATAX token access does not rely on an unstable billing field.'
            :'Render exposes billing usage in its dashboard; the public Render API does not expose workspace billing totals.',
          fetchedAt:new Date().toISOString(),
        };
      }
      let configured=[];
      try{
        configured=listAllComputeAccounts(ctx.env,p);
      }catch{
        configured=[];
      }
      return {
        mode:'overview',
        configuredAccountCount:configured.length,
        accounts:configured.map((acct)=>({
          providerId:acct.providerId,
          alias:acct.alias,
          configuredWeight:acct.weight??1,
          configuredRemainingFraction:acct.remainingFraction??null,
          routingUsage:getAccountUsage(acct.providerId,acct.alias),
        })),
        fetchedAt:new Date().toISOString(),
      };
    }
  ),
  tool(
    'atax_compute_capabilities',
    'Discover FRNES compute providers and currently executable environment capabilities without exposing credentials.',
    'atax:read',
    schema({workspaceId:{type:'string',minLength:1,maxLength:120}},['workspaceId']),
    async(a,_db,p,ctx)=>callFrnes('/api/frnes/compute/capabilities',{workspaceId:a.workspaceId,ownerUserId:p.id},ctx.env,ctx.fetcher)
  ),
  tool(
    'atax_compute_execute',
    'Execute a bounded repository command in a FRNES-selected provider environment using usage-based weighted account rotation.',
    'atax:write',
    schema({
      workspaceId:{type:'string',minLength:1,maxLength:120},
      repository:{type:'string',minLength:1,maxLength:205},
      ref:{type:'string',minLength:1,maxLength:256},
      command:{type:'string',minLength:1,maxLength:8192},
      requirement:{type:'object'},
      providerIds:{type:'array',items:{type:'string',minLength:1,maxLength:128},maxItems:20},
      accountIds:{type:'array',items:{type:'string',minLength:1,maxLength:128},maxItems:50},
      accounts:{
        type:'array',
        items:{
          type:'object',
          properties:{
            providerId:{type:'string',minLength:1,maxLength:64},
            alias:{type:'string',minLength:1,maxLength:48},
          },
          required:['providerId','alias'],
          additionalProperties:false,
        },
        maxItems:50,
      },
      environmentId:{type:'string',minLength:1,maxLength:128},
      timeoutSeconds:{type:'integer',minimum:1,maximum:7200},
    },['workspaceId','repository','ref','command','requirement']),
    async(a,_db,p,ctx)=>{
      const resolved=Array.isArray(a.accounts)&&a.accounts.length>0
        ?a.accounts.map(item=>{
          const selected=resolveComputeAccount(ctx.env,p,item.providerId,item.alias);
          return {
            providerId:item.providerId,
            alias:selected.alias,
            token:selected.token,
            weight:selected.weight,
            remainingFraction:selected.remainingFraction,
          };
        })
        :listAllComputeAccounts(ctx.env,p,a.providerIds);
      const ordered=await orderComputeAccountsViaGravity(resolved,Date.now(),ctx?.remoteWorkers||[]);
      const wireAccounts=ordered.map(({providerId,alias,token})=>({providerId,alias,token}));
      try{
        const result=await callFrnes('/api/frnes/compute/execute',{...a,accounts:wireAccounts,ownerUserId:p.id},ctx.env,ctx.fetcher);
        const parts=String(result?.environmentId||'').split('/');
        const chosenProvider=result?.provider||parts[0]||ordered[0]?.providerId;
        const chosenAlias=parts[1]||ordered[0]?.alias;
        if(chosenProvider&&chosenAlias){
          recordAccountUsage(chosenProvider,chosenAlias,{ok:true});
        }
        return result;
      }catch(err){
        if(ordered[0]){
          recordAccountUsage(ordered[0].providerId,ordered[0].alias,{ok:false,rateLimited:err?.status===429});
        }
        throw err;
      }
    }
  ),
  tool(
    'atax_compute_status',
    'Poll a FRNES compute environment without exposing provider credentials.',
    'atax:read',
    schema({
      workspaceId:{type:'string',minLength:1,maxLength:120},
      environmentId:{type:'string',minLength:1,maxLength:256},
      account:{
        type:'object',
        properties:{
          providerId:{type:'string',minLength:1,maxLength:64},
          alias:{type:'string',minLength:1,maxLength:48},
        },
        required:['providerId','alias'],
        additionalProperties:false,
      },
    },[]),
    async(a,_db,p,ctx)=>{
      if(!a.workspaceId&&!a.environmentId&&!a.account){
        let configured=[];
        try{
          configured=listAllComputeAccounts(ctx.env,p);
        }catch{
          configured=[];
        }
        return {
          mode:'overview',
          status:'ready',
          frnesConfigured:Boolean(ctx?.env?.FRNES_BASE_URL||ctx?.env?.ATAX_FRNES_URL),
          configuredComputeAccounts:configured.map(({providerId,alias,weight})=>({providerId,alias,weight:weight??1})),
          activeEnvironments:[],
          fetchedAt:new Date().toISOString(),
        };
      }
      if(!a.workspaceId||!a.environmentId||!a.account){
        throw new Error('workspaceId, environmentId, and account are all required when polling a specific compute environment.');
      }
      const selected=resolveComputeAccount(ctx.env,p,a.account.providerId,a.account.alias);
      assertEnvironmentMatchesAccount(a.environmentId,a.account.providerId,selected.alias);
      return callFrnes('/api/frnes/compute/status',{
        workspaceId:a.workspaceId,
        environmentId:a.environmentId,
        ownerUserId:p.id,
        accounts:[{providerId:a.account.providerId,alias:selected.alias,token:selected.token}],
      },ctx.env,ctx.fetcher);
    }
  ),
  tool(
    'atax_compute_destroy',
    'Destroy a FRNES compute environment after execution. Destruction is explicit and idempotent.',
    'atax:write',
    schema({
      workspaceId:{type:'string',minLength:1,maxLength:120},
      environmentId:{type:'string',minLength:1,maxLength:128},
      account:{
        type:'object',
        properties:{
          providerId:{type:'string',minLength:1,maxLength:64},
          alias:{type:'string',minLength:1,maxLength:48},
        },
        required:['providerId','alias'],
        additionalProperties:false,
      },
    },['workspaceId','environmentId','account']),
    async(a,_db,p,ctx)=>{
      const selected=resolveComputeAccount(ctx.env,p,a.account.providerId,a.account.alias);
      assertEnvironmentMatchesAccount(a.environmentId,a.account.providerId,selected.alias);
      return callFrnes('/api/frnes/compute/destroy',{
        workspaceId:a.workspaceId,
        environmentId:a.environmentId,
        ownerUserId:p.id,
        accounts:[{providerId:a.account.providerId,alias:selected.alias,token:selected.token}],
      },ctx.env,ctx.fetcher);
    }
  ),
];
