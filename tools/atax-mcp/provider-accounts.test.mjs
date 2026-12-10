import test from 'node:test';
import assert from 'node:assert/strict';
import {availableAccounts,availableComputeAccounts,resolveProviderAccount,resolveComputeAccount,isOwnerPrincipal,providerTools} from './provider-accounts.mjs';
import {fetchProviderUsageSnapshot} from './provider-adapters.mjs';

const owner={id:'owner',authMethod:'shared'};
const oauthOwner={id:'oauth-owner',authMethod:'jwt'};
const outsider={id:'outsider',authMethod:'jwt'};
const env={
  MCP_SHARED_SUBJECT:'owner',MCP_SHARED_TOKEN_SHA256:'test-digest',
  MCP_ATAX_OWNER_JWT_SUBJECT:'oauth-owner',
  GH_KEY_PERSONAL:'github-personal-test', GH_KEY_WORK:'github-work-test', FRNES_KEY_fly__DEV:'fly-dev-test',
  CF_KEY_PERSONAL:'cloudflare-personal-test', CF_KEY_WORK:'cloudflare-work-test',
  NEON_KEY_PERSONAL:'neon-personal-test', NEON_KEY_WORK:'neon-work-test',
  VERCEL_KEY_PERSONAL:'vercel-personal-test', VERCEL_KEY_WORK:'vercel-work-test',
  SUPABASE_KEY_PERSONAL:'supabase-personal-test', SUPABASE_KEY_WORK:'supabase-work-test',
  CLOUDFLARE_ACCOUNT_ID_WORK:'abc12345',
};
const find=name=>providerTools.find(x=>x.name===name);
const invoke=(name,args,principal=owner,config=env,fetcher=async()=>Response.json({}))=>
  find(name).invoke(args,null,principal,{env:config,fetcher});

test('single shared or pinned OAuth owner discovers named accounts; outsiders never do',async()=>{
  for(const user of [owner,oauthOwner]){
    assert.equal(isOwnerPrincipal(env,user),true);
    assert.deepEqual(availableAccounts(env,user,'github'),['PERSONAL','WORK']);
    assert.deepEqual(availableAccounts(env,user,'cloudflare'),['PERSONAL','WORK']);
    assert.deepEqual(availableAccounts(env,user,'neon'),['PERSONAL','WORK']);
    assert.deepEqual(availableAccounts(env,user,'vercel'),['PERSONAL','WORK']);
    assert.deepEqual(availableAccounts(env,user,'supabase'),['PERSONAL','WORK']);
  }
  assert.equal(isOwnerPrincipal(env,outsider),false);
  assert.deepEqual(availableAccounts(env,outsider,'github'),[]);
  assert.deepEqual(availableAccounts(env,outsider,'cloudflare'),[]);
  assert.deepEqual(availableAccounts(env,outsider,'neon'),[]);
  assert.deepEqual(availableAccounts(env,outsider,'vercel'),[]);
  assert.deepEqual(availableAccounts(env,outsider,'supabase'),[]);
  assert.deepEqual((await invoke('atax_provider_accounts_list',{},outsider)).accounts.map(x=>x.aliases),[[],[],[],[],[],undefined]);
  const listed=await invoke('atax_provider_accounts_list',{},oauthOwner);
  assert.deepEqual(listed.accounts.map(x=>x.provider),['github','cloudflare','neon','vercel','supabase','compute']);
  assert.deepEqual(listed.accounts[5].providers,[{provider:'fly',aliases:['DEV']}]);
  assert.ok(!JSON.stringify(listed).includes('github-personal-test'));
  assert.ok(!JSON.stringify(listed).includes('cloudflare-work-test'));
  assert.ok(!JSON.stringify(listed).includes('neon-personal-test'));
  assert.ok(!JSON.stringify(listed).includes('vercel-work-test'));
  assert.ok(!JSON.stringify(listed).includes('supabase-work-test'));
});

test('select exact named secret; no automatic choice with multiple accounts',()=>{
  assert.equal(resolveProviderAccount(env,owner,'github','work').token,'github-work-test');
  assert.equal(resolveProviderAccount(env,oauthOwner,'github','PERSONAL').token,'github-personal-test');
  assert.equal(resolveProviderAccount(env,owner,'neon','work').token,'neon-work-test');
  assert.equal(resolveProviderAccount(env,oauthOwner,'vercel','PERSONAL').token,'vercel-personal-test');
  assert.equal(resolveProviderAccount(env,owner,'supabase','work').token,'supabase-work-test');
  assert.throws(()=>resolveProviderAccount(env,owner,'github'),/Specify an account alias/);
  assert.throws(()=>resolveProviderAccount(env,owner,'neon'),/Specify an account alias/);
  assert.throws(()=>resolveProviderAccount(env,owner,'vercel'),/Specify an account alias/);
  assert.throws(()=>resolveProviderAccount(env,owner,'supabase'),/Specify an account alias/);
  assert.throws(()=>resolveProviderAccount(env,owner,'github','../WORK'),/Invalid account/);
  assert.throws(()=>resolveProviderAccount(env,outsider,'github','WORK'),/not authorized/);
  assert.throws(()=>resolveProviderAccount(env,{id:'owner',authMethod:'jwt'},'github','PERSONAL'),/not authorized/);
  assert.throws(()=>resolveProviderAccount(env,owner,'github','MISSING'),/not authorized/);
});

test('one secret works without account; old named prefixes migrate safely',()=>{
  const single={...env,GH_KEY_WORK:undefined,CF_KEY_WORK:undefined,NEON_KEY_WORK:undefined,VERCEL_KEY_WORK:undefined,SUPABASE_KEY_WORK:undefined};
  assert.equal(resolveProviderAccount(single,owner,'github').alias,'PERSONAL');
  assert.equal(resolveProviderAccount(single,owner,'cloudflare').alias,'PERSONAL');
  assert.equal(resolveProviderAccount(single,owner,'neon').alias,'PERSONAL');
  assert.equal(resolveProviderAccount(single,owner,'vercel').alias,'PERSONAL');
  assert.equal(resolveProviderAccount(single,owner,'supabase').alias,'PERSONAL');
  const old={...env,GH_KEY_PERSONAL:undefined,GH_KEY_WORK:undefined,GH_TOKEN_OLD:'older-github-test',
    CF_KEY_PERSONAL:undefined,CF_KEY_WORK:undefined,CLOUDFLARE_TOKEN_OLD:'older-cloudflare-test',
    NEON_KEY_PERSONAL:undefined,NEON_KEY_WORK:undefined,NEON_TOKEN_OLD:'older-neon-test',
    VERCEL_KEY_PERSONAL:undefined,VERCEL_KEY_WORK:undefined,VERCEL_TOKEN_OLD:'older-vercel-test',
    SUPABASE_KEY_PERSONAL:undefined,SUPABASE_KEY_WORK:undefined,SUPABASE_ACCESS_TOKEN_OLD:'older-supabase-test'};
  assert.deepEqual(availableAccounts(old,owner,'github'),['OLD']);
  assert.equal(resolveProviderAccount(old,owner,'github').token,'older-github-test');
  assert.deepEqual(availableAccounts(old,oauthOwner,'cloudflare'),['OLD']);
  assert.deepEqual(availableAccounts(old,owner,'neon'),['OLD']);
  assert.deepEqual(availableAccounts(old,owner,'vercel'),['OLD']);
  assert.deepEqual(availableAccounts(old,owner,'supabase'),['OLD']);
  assert.throws(()=>resolveProviderAccount({...env,GH_TOKEN_WORK:'ambiguous'},owner,'github','WORK'),/Duplicate/);
});

test('Cloudflare provider calls use only requested credential; redact upstream extras',async()=>{
  const requests=[];
  const fetcher=async(url,options)=>{
    requests.push({url,options});
    if(url.includes('/builds/workers/')&&url.endsWith('/triggers'))return Response.json({success:true,result:[{trigger_uuid:'trig-1',branch_includes:['main']}]});
    if(url.includes('/builds/triggers/trig-1/builds')&&options?.method==='POST')return Response.json({success:true,result:{build_uuid:'build-new-1',status:'queued',created_on:'2026-11-27T19:30:00Z'}});
    if(url.includes('/builds/workers/'))return Response.json({success:true,result:[{build_uuid:'856f46e5-bac5-4733-ba7f-9362b70f778e',status:'stopped',build_outcome:'fail',build_trigger_metadata:{branch:'main',commit_hash:'301de643'},created_on:'2026-11-26T16:59:45Z',stopped_on:'2026-11-26T17:00:41Z',secret:'DO_NOT_RETURN'}]});
    if(url.includes('/builds/builds/'))return Response.json({success:true,result:{lines:['step 1 ok','ERR_PNPM_OUTDATED_LOCKFILE']}});
    if(url.endsWith('/workers/subdomain'))return Response.json({success:true,result:{subdomain:'my-acct'}});
    if(url.endsWith('/workers/scripts/app/subdomain'))return Response.json({success:true,result:{enabled:true}});
    if(url.endsWith('/workers/scripts/app/secrets')&&(!options?.method||options.method==='GET'))return Response.json({success:true,result:[{name:'APP_URL',type:'secret_text',secret:'DO_NOT_RETURN'},{name:'SYSTEM_DATABASE_URL_1',type:'secret_text'}]});
    if(url.endsWith('/workers/scripts/app/secrets/SYSTEM_DATABASE_URL_1')&&options?.method==='DELETE')return Response.json({success:true,result:{name:'SYSTEM_DATABASE_URL_1'}});
    if(url.endsWith('/workers/scripts/app/deployments'))return Response.json({success:true,result:{deployments:[{id:'dep-1',source:'wrangler',strategy:'percentage',created_on:'2026-11-27T18:35:14Z',versions:[{version_id:'ver-1',percentage:100}]}]}});
    if(url.includes('/workers/scripts/app/versions'))return Response.json({success:true,result:{items:[{id:'ver-1',number:42,metadata:{created_on:'2026-11-27T18:35:14Z',source:'wrangler'}}]}});
    if(url.includes('/workers/scripts'))return Response.json({success:true,result:[{id:'app',tag:'tag-app-123',modified_on:'2026-11-22',secret:'DO_NOT_RETURN'}]});
    return Response.json({success:true,result:[{id:'abc12345',name:'Account',secret:'DO_NOT_RETURN'}]});
  };
  const accounts=await invoke('atax_cloudflare_accounts_list',{account:'WORK'},oauthOwner,env,fetcher);
  const scripts=await invoke('atax_cloudflare_workers_list',{account:'WORK'},oauthOwner,env,fetcher);
  const inspect=await invoke('atax_cloudflare_worker_inspect',{account:'WORK',script_id:'app'},oauthOwner,env,fetcher);
  const secrets=await invoke('atax_cloudflare_worker_secrets_list',{account:'WORK',script_id:'app'},oauthOwner,env,fetcher);
  const deleted=await invoke('atax_cloudflare_worker_secret_delete',{account:'WORK',script_id:'app',secret_name:'SYSTEM_DATABASE_URL_1'},oauthOwner,env,fetcher);
  const builds=await invoke('atax_cloudflare_worker_builds_list',{account:'WORK',script_id:'app'},oauthOwner,env,fetcher);
  const triggered=await invoke('atax_cloudflare_worker_build_trigger',{account:'WORK',script_id:'app',branch:'main'},oauthOwner,env,fetcher);
  const logs=await invoke('atax_cloudflare_build_logs_get',{account:'WORK',build_uuid:'856f46e5-bac5-4733-ba7f-9362b70f778e',tail_lines:10},oauthOwner,env,fetcher);
  assert.equal(accounts.accounts[0].id,'abc12345');
  assert.equal(scripts.scripts[0].id,'app');
  assert.equal(scripts.scripts[0].tag,'tag-app-123');
  assert.equal(inspect.workers_dev_url,'https://app.my-acct.workers.dev');
  assert.equal(inspect.deployments[0].id,'dep-1');
  assert.equal(inspect.versions[0].number,42);
  assert.deepEqual(secrets.secrets,[{name:'APP_URL',type:'secret_text'},{name:'SYSTEM_DATABASE_URL_1',type:'secret_text'}]);
  assert.equal(deleted.deleted,true);
  assert.equal(deleted.secret_name,'SYSTEM_DATABASE_URL_1');
  assert.equal(builds.worker_tag,'tag-app-123');
  assert.equal(builds.builds[0].build_outcome,'fail');
  assert.equal(triggered.build_uuid,'build-new-1');
  assert.equal(triggered.trigger_uuid,'trig-1');
  assert.deepEqual(logs.lines,['step 1 ok','ERR_PNPM_OUTDATED_LOCKFILE']);
  assert.ok(requests.every(x=>x.options.headers.authorization==='Bearer cloudflare-work-test'));
  assert.ok(!JSON.stringify({accounts,scripts,inspect,secrets,deleted,builds,triggered,logs}).includes('DO_NOT_RETURN'));
  await assert.rejects(invoke('atax_cloudflare_workers_list',{account:'WORK',account_id:'wrong'},owner,env,fetcher),/differs/);
  await assert.rejects(invoke('atax_cloudflare_accounts_list',{account:'WORK'},outsider,env,fetcher),/not authorized/);
});

test('bad configuration, API failures and empty credentials fail closed',async()=>{
  assert.deepEqual(availableAccounts({...env,GH_KEY_BAD:''},owner,'github'),['PERSONAL','WORK']);
  assert.deepEqual(availableAccounts({...env,MCP_ATAX_OWNER_JWT_SUBJECT:''},oauthOwner,'github'),[]);
  await assert.rejects(invoke('atax_cloudflare_accounts_list',{account:'WORK'},owner,env,async()=>Response.json({}, {status:403})),/HTTP 403/);
  await assert.rejects(invoke('atax_cloudflare_accounts_list',{account:'WORK'},owner,env,async()=>new Response('invalid')),/invalid JSON/);
  await assert.rejects(invoke('atax_cloudflare_workers_list',{account:'PERSONAL'},owner,env),/account ID required/);
  assert.throws(()=>availableAccounts(env,owner,'unknown_provider'),/Unknown provider/);
});

test('compute account resolution is owner-scoped and requires explicit alias when ambiguous',()=>{
  assert.deepEqual(availableComputeAccounts(env,owner,'fly'),['DEV']);
  assert.equal(resolveComputeAccount(env,owner,'fly','dev').token,'fly-dev-test');
  assert.throws(()=>resolveComputeAccount({...env,FRNES_KEY_fly__WORK:'fly-work-test'},owner,'fly'),/Specify a compute account alias/);
  assert.throws(()=>resolveComputeAccount(env,outsider,'fly','DEV'),/not authorized/);
});

test('fetchProviderUsageSnapshot queries live APIs for cloudflare, neon, supabase, vercel, and groq',async()=>{
  const cfSnap=await fetchProviderUsageSnapshot(
    {provider:'cloudflare',alias:'TODADJP',token:'cf-tok',accountId:'acct-1',capability:'compute'},
    async(url)=>url.includes('/graphql')
      ? Response.json({data:{viewer:{accounts:[{workersInvocationsAdaptive:[{sum:{requests:1250,subrequests:400}}]}]}}})
      : Response.json({success:true,result:[]})
  );
  assert.equal(cfSnap.confidence,'fresh');
  assert.equal(cfSnap.quota_total,100000);
  assert.equal(cfSnap.quota_used,1250);
  assert.equal(cfSnap.quota_remaining,98750);

  const neonUrls=[];
  const neonSnap=await fetchProviderUsageSnapshot(
    {provider:'neon',alias:'TODADJP',token:'neon-tok',accountId:'org-1',capability:'storage'},
    async(url)=>{
      neonUrls.push(url);
      return Response.json({projects:[{periods:[{consumption:[{metrics:[{metric_name:'compute_unit_seconds',value:7200}]}]}]}]});
    }
  );
  assert.ok(neonUrls.some(u=>u.includes('metrics=compute_unit_seconds')));
  assert.ok(neonUrls.some(u=>u.includes('org_id=org-1')));
  assert.equal(neonSnap.confidence,'fresh');
  assert.equal(neonSnap.quota_used,2);
  assert.equal(neonSnap.quota_remaining,189.9);

  const groqSnap=await fetchProviderUsageSnapshot(
    {provider:'groq',alias:'TODADJP_GMAIL_COM',token:'groq-tok',capability:'inference'},
    async()=>new Response(JSON.stringify({data:[]}),{
      status:200,
      headers:{'content-type':'application/json','x-ratelimit-limit-tokens':'6000','x-ratelimit-remaining-tokens':'5400'}
    })
  );
  assert.equal(groqSnap.confidence,'fresh');
  assert.equal(groqSnap.quota_total,6000);
  assert.equal(groqSnap.quota_remaining,5400);
  assert.equal(groqSnap.unit,'tokens_per_minute');
});

test('fetchProviderUsageSnapshot tolerates partial Cloudflare GraphQL errors when data is present',async()=>{
  const cfSnap=await fetchProviderUsageSnapshot(
    {provider:'cloudflare',alias:'TODADJP',token:'cf-tok',accountId:'acct-1',capability:'compute'},
    async(url)=>url.includes('/graphql')
      ? Response.json({
          data:{viewer:{accounts:[{workersInvocationsAdaptive:[{sum:{requests:900,subrequests:100}}]}]}},
          errors:[{message:'intermittent analytics timeout'}],
        })
      : Response.json({success:true,result:[]})
  );
  assert.equal(cfSnap.source,'cloudflare_graphql_workers_invocations');
  assert.equal(cfSnap.confidence,'fresh');
  assert.equal(cfSnap.quota_used,900);
  assert.ok(cfSnap.note.includes('Partial GraphQL errors'));
  assert.ok(cfSnap.note.includes('intermittent analytics timeout'));
});

test('fetchProviderUsageSnapshot reports Cloudflare GraphQL failure details instead of a blank fallback',async()=>{
  const cfSnap=await fetchProviderUsageSnapshot(
    {provider:'cloudflare',alias:'TODADJP',token:'cf-tok',accountId:'acct-1',capability:'compute'},
    async(url)=>url.includes('/graphql')
      ? Response.json({errors:[{message:'account is not authorized for analytics'}]},{status:200})
      : Response.json({success:true,result:[]})
  );
  assert.equal(cfSnap.source,'cloudflare_graphql_unavailable');
  assert.equal(cfSnap.confidence,'unavailable');
  assert.ok(cfSnap.note.includes('account is not authorized for analytics'));
  assert.ok(cfSnap.note.includes('Account Analytics:Read'));
});

test('fetchProviderUsageSnapshot surfaces Neon consumption history failures with plan context',async()=>{
  const neonSnap=await fetchProviderUsageSnapshot(
    {provider:'neon',alias:'TODADJP',token:'neon-tok',accountId:'org-1',capability:'storage'},
    async()=>Response.json({message:'Consumption history v2 is not available on the free plan'},{status:403})
  );
  assert.equal(neonSnap.source,'neon_consumption_history_unavailable');
  assert.equal(neonSnap.confidence,'unavailable');
  assert.ok(neonSnap.note.includes('HTTP 403'));
  assert.ok(neonSnap.note.includes('free plan'));
});

test('fetchProviderUsageSnapshot falls back to legacy Neon consumption keys when metrics array is absent',async()=>{
  const neonSnap=await fetchProviderUsageSnapshot(
    {provider:'neon',alias:'TODADJP',token:'neon-tok',accountId:'org-1',capability:'storage'},
    async()=>Response.json({projects:[{periods:[{consumption:[{compute_time_seconds:3600}]}]}]})
  );
  assert.equal(neonSnap.confidence,'fresh');
  assert.equal(neonSnap.quota_used,1);
  assert.equal(neonSnap.quota_remaining,190.9);
});

test('fetchProviderUsageSnapshot uses the OpenRouter credits API when the key has no credit limit',async()=>{
  const urls=[];
  const snap=await fetchProviderUsageSnapshot(
    {provider:'openrouter',alias:'TODADJP_GMAIL_COM',token:'or-tok',capability:'inference'},
    async(url)=>{
      urls.push(url);
      return url.endsWith('/auth/key')
        ? Response.json({data:{label:'main',usage:0.010287872,limit:null,limit_remaining:null}})
        : Response.json({data:{total_credits:50,total_usage:12.5}});
    }
  );
  assert.ok(urls.some(u=>u.endsWith('/api/v1/credits')));
  assert.equal(snap.source,'openrouter_credits_api');
  assert.equal(snap.confidence,'fresh');
  assert.equal(snap.quota_total,50);
  assert.equal(snap.quota_used,12.5);
  assert.equal(snap.quota_remaining,37.5);
});

test('fetchProviderUsageSnapshot keeps key-limit quota when the OpenRouter key has a credit limit',async()=>{
  const urls=[];
  const snap=await fetchProviderUsageSnapshot(
    {provider:'openrouter',alias:'TODADJP_GMAIL_COM',token:'or-tok',capability:'inference'},
    async(url)=>{
      urls.push(url);
      return Response.json({data:{label:'main',usage:2,limit:20,limit_remaining:18}});
    }
  );
  assert.ok(!urls.some(u=>u.endsWith('/api/v1/credits')));
  assert.equal(snap.source,'openrouter_auth_key');
  assert.equal(snap.confidence,'fresh');
  assert.equal(snap.quota_total,20);
  assert.equal(snap.quota_remaining,18);
});

test('atax_cloudflare_worker_delete deletes a Worker, verifies removal, and protects atax by default',async()=>{
  let deleted=false;
  const requests=[];
  const fetcher=async(url,options={})=>{
    requests.push({url,method:options.method||'GET',auth:options.headers?.authorization});
    if(url.endsWith('/workers/scripts/old-worker?force=true')&&options.method==='DELETE'){
      deleted=true;
      return Response.json({success:true,result:{id:'old-worker'}});
    }
    if(url.endsWith('/workers/scripts')){
      return Response.json({success:true,result:deleted?[{id:'atax',tag:'tag-atax'}]:[{id:'atax',tag:'tag-atax'},{id:'old-worker',tag:'tag-old'}]});
    }
    return Response.json({success:false},{status:404});
  };
  await assert.rejects(
    invoke('atax_cloudflare_worker_delete',{account:'WORK',script_id:'atax'},oauthOwner,env,fetcher),
    /Refusing to delete the "atax" control-plane Worker/
  );
  const res=await invoke('atax_cloudflare_worker_delete',{account:'WORK',script_id:'old-worker'},oauthOwner,env,fetcher);
  assert.equal(res.operation,'cloudflare_worker_delete');
  assert.equal(res.script_id,'old-worker');
  assert.equal(res.deleted,true);
  assert.equal(res.verified_deleted,true);
  assert.ok(requests.some(r=>r.method==='DELETE'&&r.url.includes('/workers/scripts/old-worker?force=true')));
  assert.ok(requests.every(r=>r.auth==='Bearer cloudflare-work-test'));
});

test('atax_cloudflare_worker_git_deploy connects a new Worker to GitHub via Workers Builds and prefers CF_USER_TOKEN',async()=>{
  const envWithUserToken={...env,CF_USER_TOKEN_WORK:'cf-user-builds-token'};
  const calls=[];
  const fetcher=async(url,options={})=>{
    const body=options.body?JSON.parse(options.body):null;
    calls.push({url,method:options.method||'GET',auth:options.headers?.authorization,body});
    if(url==='https://api.github.com/repos/dextro1n1laevo/Srkl-Engine'){
      return Response.json({id:998877,default_branch:'main',owner:{id:112233}});
    }
    if(url.endsWith('/builds/repos/connections')&&options.method==='PUT'){
      return Response.json({success:true,result:{repo_connection_uuid:'conn-uuid-1'}});
    }
    if(url.endsWith('/workers/scripts')&&(!options.method||options.method==='GET')){
      return Response.json({success:true,result:[{id:'atax',tag:'tag-atax'}]});
    }
    if(url.endsWith('/workers/workers')&&options.method==='POST'){
      return Response.json({success:true,result:{id:'tag-srkl-new',name:'srkl-engine'}});
    }
    if(url.endsWith('/builds/tokens')){
      return Response.json({success:true,result:[{build_token_uuid:'btok-uuid-1'}]});
    }
    if(url.endsWith('/builds/workers/tag-srkl-new/triggers')){
      return Response.json({success:true,result:[]});
    }
    if(url.endsWith('/builds/triggers')&&options.method==='POST'){
      return Response.json({success:true,result:{trigger_uuid:'trig-uuid-1'}});
    }
    if(url.endsWith('/builds/triggers/trig-uuid-1/builds')&&options.method==='POST'){
      return Response.json({success:true,result:{build_uuid:'build-uuid-1',status:'queued',created_on:'2026-12-10T15:00:00Z'}});
    }
    return Response.json({success:false},{status:404});
  };
  const res=await invoke('atax_cloudflare_worker_git_deploy',{
    account:'WORK',
    repository:'dextro1n1laevo/Srkl-Engine',
    github_account:'WORK',
    build_command:'bun run build',
  },oauthOwner,envWithUserToken,fetcher);
  assert.equal(res.operation,'cloudflare_worker_git_deploy');
  assert.equal(res.script_id,'srkl-engine');
  assert.equal(res.worker_created,true);
  assert.equal(res.external_script_id,'tag-srkl-new');
  assert.equal(res.token_source,'user_token');
  assert.equal(res.repo_connection_uuid,'conn-uuid-1');
  assert.equal(res.trigger_uuid,'trig-uuid-1');
  assert.equal(res.trigger_created,true);
  assert.equal(res.build.build_uuid,'build-uuid-1');
  const connCall=calls.find(c=>c.url.endsWith('/builds/repos/connections'));
  assert.equal(connCall.auth,'Bearer cf-user-builds-token');
  assert.equal(connCall.body.provider_account_id,'112233');
  assert.equal(connCall.body.repo_id,'998877');
  const trigCall=calls.find(c=>c.url.endsWith('/builds/triggers'));
  assert.equal(trigCall.body.build_command,'bun run build');
  assert.equal(trigCall.body.deploy_command,'npx wrangler deploy');
  assert.ok(!JSON.stringify(res).includes('cf-user-builds-token'));
});

test('atax_cloudflare_worker_triggers_list surfaces actionable 401 guidance for Workers Builds tokens',async()=>{
  const fetcher=async(url)=>{
    if(url.endsWith('/workers/scripts'))return Response.json({success:true,result:[{id:'srkl-engine',tag:'tag-srkl'}]});
    if(url.includes('/builds/workers/tag-srkl/triggers'))return Response.json({success:false,errors:[{message:'Authentication error'}]},{status:401});
    return Response.json({success:false},{status:404});
  };
  await assert.rejects(
    invoke('atax_cloudflare_worker_triggers_list',{account:'WORK',script_id:'srkl-engine'},oauthOwner,env,fetcher),
    /Workers Builds Configuration: Edit/
  );
});
