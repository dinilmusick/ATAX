import { ensureTestWorkingBrainSession } from './test-session-bootstrap.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createFmrlAuthorization} from './fmrl-authorization.mjs';
import {createHash, webcrypto} from 'node:crypto';
import {createHandler as createRuntimeHandler} from './worker.mjs';
import {CANONICAL_RPC_ALLOWLIST} from './data-api-ledger.mjs';

const token='test-operator-token-1234567890';
const tokenSha=createHash('sha256').update(token).digest('hex');
const env={
  SUPABASE_URL:'https://vcaerawuwffziufvpbvw.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY:'dummy-service-role-jwt',
  MCP_SHARED_TOKEN_SHA256:tokenSha,
  MCP_SHARED_SUBJECT:'test-external-agent',
  MCP_OWNER_SUBJECT:'test-canonical-owner',
  MCP_SHARED_SCOPES:'atax:read atax:write atax:verify',
  MCP_ALLOWED_ORIGINS:'https://client.example',
  MCP_TOOL_SURFACE:'legacy',
};
const requests=[];
const upstream=async (url, options={})=>{
  requests.push({url,options});
  if(url.includes('/repos/private-owner/private-repo'))return Response.json({full_name:'private-owner/private-repo',private:true,default_branch:'main',html_url:'https://github.com/private-owner/private-repo'});
  if(url.includes('/rpc/'))return Response.json({rpc:url.split('/').at(-1),params:JSON.parse(options.body||'{}')});
  if(url.includes('/skill_versions?'))return Response.json([{version:'2.0',instructions:'Canonical skill instructions',is_published:true}]);
  if(url.includes('/skills?'))return Response.json([{id:17,slug:'coding-router',name:'Coding Router',status:'active',current_version_id:'version-test'}]);
  throw Error('Unexpected upstream '+url);
};
// In-memory REST fixture for historical MCP protocol tests only.
function testLedger(fetcher){
  const sessionBindings = new Map();
  const request=async (path,method='GET',body)=>{
    const res=await fetcher('https://project.supabase.co/rest/v1/'+path,{
      method,headers:{apikey:'synthetic-unit-test',accept:'application/json'},
      ...(body===undefined?{}:{body:JSON.stringify(body)})
    });
    return res.json();
  };
  return {
    rpc:async (name,params={})=>{
      if(name==='atax_working_brain_session_get_v1') {
        if(String(params.session_id_in).startsWith('oauth-')) assert.equal(params.owner_subject_in,'test-canonical-owner');
        return sessionBindings.get(`${params.owner_subject_in}::${params.session_id_in}`) || null;
      }
      if(name==='atax_working_brain_session_select_v1'){
        if(String(params.session_id_in).startsWith('oauth-')) assert.equal(params.owner_subject_in,'test-canonical-owner');
        const binding={principal_id:params.owner_subject_in,session_id:params.session_id_in,working_brain_id:params.working_brain_id_in,selected_at:new Date().toISOString()};
        sessionBindings.set(`${params.owner_subject_in}::${params.session_id_in}`,binding);
        return binding;
      }
      return request('rpc/'+name,'POST',params);
    },
    skills:query=>request('skills?select=id,name,slug,description,status,current_version_id&status=eq.active&or=(slug.ilike.*'+encodeURIComponent(String(query))+'*,name.ilike.*'+encodeURIComponent(String(query))+'*)&limit=30'),
    skill:async slug=>{
      const records=await request('skills?select=id,name,slug,status,current_version_id&slug=eq.'+encodeURIComponent(slug)+'&limit=1');
      if(!records.length)throw Error('Skill unavailable');
      const versions=await request('skill_versions?select=version,instructions,is_published&id=eq.'+encodeURIComponent(records[0].current_version_id)+'&limit=1');
      return {...records[0],...versions[0]};
    },
    request
  };
}
function createHandler(fetcher){
  const ledger=testLedger(fetcher);
  return createRuntimeHandler(fetcher,async env=>({...env,__ledgerDb:ledger}));
}
const handler=createHandler(upstream);
const selectedTestSessions = new Set();
async function ensureTestSession(targetEnv=env, sessionId='worker-test-session'){
  const owner=String(targetEnv.MCP_SHARED_SUBJECT||env.MCP_SHARED_SUBJECT);
  const key=`${owner}::${sessionId}`;
  if(selectedTestSessions.has(key)) return;
  const selectionEnv={...targetEnv,MCP_SHARED_SCOPES:'atax:read atax:write atax:verify'};
  const moduleSurface = String(selectionEnv.MCP_TOOL_SURFACE || 'modules').toLowerCase() !== 'legacy';
  const optionsCall = moduleSurface
    ? { name:'atax_module_brains', arguments:{ operation:'atax_session_brain_options', input:{} } }
    : { name:'atax_session_brain_options', arguments:{} };
  const optionsResponse = await handler(new Request('https://atax.example/mcp',{
    method:'POST',
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,'Mcp-Session-Id':sessionId},
    body:JSON.stringify({jsonrpc:'2.0',id:'test-session-options',method:'tools/call',params:optionsCall})
  }),selectionEnv);
  const available = optionsResponse.result?.structuredContent?.result?.options || [];
  const reusable = Array.isArray(available) ? available[0] : null;
  const selectionInput = reusable
    ? { working_brain_id: reusable.id }
    : { create:{name:`MCP Worker Test Workspace ${sessionId.slice(-12)}`,description:'Explicit session fixture for isolated worker tests'} };
  const selectionCall = moduleSurface
    ? { name:'atax_module_brains', arguments:{ operation:'atax_session_brain_select', input:selectionInput } }
    : { name:'atax_session_brain_select', arguments:selectionInput };
  const response=await handler(new Request('https://atax.example/mcp',{
    method:'POST',
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,'Mcp-Session-Id':sessionId},
    body:JSON.stringify({jsonrpc:'2.0',id:'test-session-bootstrap',method:'tools/call',params:selectionCall})
  }),selectionEnv);
  const payload=await response.json();
  if(payload.error||payload.result?.isError) throw new Error('Unable to select MCP test Working Brain: '+JSON.stringify(payload));
  selectedTestSessions.add(key);
}
async function post(method,params={},config={}){
  const targetEnv=config.env||env;
  const sessionId=config.sessionId||'worker-test-session';
  const isBootstrap=method==='tools/call' && (
    ['atax_session_brain_options','atax_session_brain_select','atax_brain_working_list'].includes(params?.name) ||
    (params?.name==='atax_module_brains' && ['atax_session_brain_options','atax_session_brain_select','atax_brain_working_list'].includes(params?.arguments?.operation))
  );
  if(method==='tools/call' && !config.skipSessionBootstrap && !isBootstrap){
    await ensureTestSession(targetEnv,sessionId);
  }
  const body=JSON.stringify(config.body||{jsonrpc:'2.0',id:config.id??1,method,params});
  return handler(new Request('https://atax.example/mcp', {method:'POST',headers:{
    'Content-Type':'application/json',
    'Mcp-Session-Id':sessionId,
    ...(config.auth===false?{}:{Authorization:'Bearer '+token}),
    ...(config.headers||{})
  },body}),targetEnv);
}
async function call(name,args={},config={}){const res=await post('tools/call',{name,arguments:args},config);return {status:res.status,payload:await res.json()};}

test('health, route and configuration fail closed',async()=>{
  const healthRes=await handler(new Request('https://atax.example/health'),{});
  assert.equal(healthRes.status,200);
  const healthData=await healthRes.json();
  assert.equal(healthData.service,'atax-mcp');
  assert.equal(healthData.status,'ok');
  assert.equal(healthData.databaseTransport,'supabase-data-api');
  assert.equal((await handler(new Request('https://atax.example/private'),env)).status,404);
  const production=createRuntimeHandler(upstream);
  const missing=new Request('https://atax.example/mcp',{
    method:'POST',headers:{'content-type':'application/json'},body:'{}'
  });
  assert.equal((await production(missing,{})).status,503);
});
test('reject missing and invalid bearer, origin, wrong content-type and request size',async()=>{
  assert.equal((await post('initialize',{}, {auth:false})).status,401);
  assert.equal((await post('initialize',{}, {headers:{Authorization:'Bearer invalid-token-123456789'}})).status,401);
  assert.equal((await post('initialize',{}, {headers:{Origin:'https://evil.example'}})).status,403);
  assert.equal((await post('initialize',{}, {headers:{Origin:'https://client.example'}})).status,200);
  assert.equal((await handler(new Request('https://atax.example/mcp',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'text/plain'},body:'{}'}),env)).status,415);
  assert.equal((await post('ping',{}, {headers:{'Content-Length':'2000000'}})).status,413);
});
test('MCP initialize, protocol negotiation, ping and stateless GET contract',async()=>{
  const res=await post('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'probe',version:'1'}});
  assert.equal(res.status,200);const b=await res.json();
  assert.equal(b.result.protocolVersion,'2025-06-18');
  assert.equal(b.result.serverInfo.name,'atax-mcp');
  assert.ok(b.result.capabilities.tools);
  assert.ok(b.result.capabilities.resources);
  assert.equal((await post('ping')).status,200);
  assert.equal((await handler(new Request('https://atax.example/mcp',{headers:{Authorization:'Bearer '+token}}),env)).status,405);
});
test('module surface exposes one tool per first-class dashboard tab', async()=>{
  const moduleEnv={...env,MCP_TOOL_SURFACE:'modules'};
  const listed=await post('tools/list',{}, {env:moduleEnv});
  const names=(await listed.json()).result.tools.map((entry)=>entry.name);
  assert.deepEqual(names,[
    'atax_module_brains','atax_module_hydra',
      'atax_module_ferna',
      'atax_module_terra',
    'atax_module_workers','atax_module_intelligence','atax_module_skills',
    'atax_module_workflows','atax_module_settings',
  ]);
  const operations=await call('atax_module_brains',{operation:'operations.list'},{env:moduleEnv});
  assert.ok(operations.payload.result.structuredContent.result.operations.some((entry)=>entry.name==='atax_upsert_node'));
  const legacy=await call('atax_query_graph',{}, {env:moduleEnv});
  assert.equal(legacy.payload.result.isError,true);
  const state=await call('atax_module_brains',{operation:'state.get'},{env:moduleEnv});
  assert.equal(state.payload.result.structuredContent.result.moduleId,'brains');
});

test('tools: list includes pruned dual-modality tools and scope-gates writes',async()=>{
  const res=await post('tools/list'); const payload=await res.json();
  const names=payload.result.tools.map(t=>t.name);
  for(const name of ['atax_intro_documentation','atax_upsert_node','atax_query_graph','atax_claim_socket','atax_commit_socket','atax_skill_get'])assert.ok(names.includes(name),name);
  assert.ok(!names.includes('atax_agents_spawn'));
  assert.ok(!names.includes('atax_admin_sweep'));
  for(const deprecated of ['atax_vision_create','atax_vision_list','atax_goal_create_bounded','atax_goal_create_omni','atax_task_claim_next','atax_task_submit','atax_strategy_resolve','atax_preemptive_guidance_get'])assert.ok(!names.includes(deprecated),`deprecated tool still exposed: ${deprecated}`);
  const reduced={...env,MCP_SHARED_SCOPES:'atax:read'};
  const filtered=await(await post('tools/list',{}, {env:reduced})).json();
  const reducedNames=filtered.result.tools.map(t=>t.name);
  assert.ok(reducedNames.includes('atax_query_graph'),'read-only graph query remains available');
  assert.ok(reducedNames.includes('atax_skill_get'),'read-only skill get remains available');
  for(const mutation of ['atax_upsert_node','atax_claim_socket','atax_commit_socket','atax_admin_sweep']) assert.ok(!reducedNames.includes(mutation),`write tool leaked to read-only principal: ${mutation}`);
  assert.equal((await call('atax_claim_socket',{}, {env:reduced})).payload.result.isError,true);
  const graphRes=await call('atax_query_graph',{}, {env:reduced});
  assert.notEqual(graphRes.payload.result.isError,true);
});
test('Multi-Brain first-contact instructions and preemptive _guidance envelope are returned on tool calls',async()=>{
  const init=await(await post('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'probe',version:'1'}})).json();
  assert.match(init.result.instructions,/FIRST CONTACT/i);
  assert.match(init.result.instructions,/Working Brain/i);
  assert.match(init.result.instructions,/atax_brain_viewport_get/i);
  assert.match(init.result.instructions,/atax_work_socket_delegation_handoff/i);
  const intro=await call('atax_intro_documentation');
  assert.equal(intro.status,200);
  assert.equal(intro.payload.result.structuredContent.result.title,'ATAX agent orientation');
  assert.equal(intro.payload.result.structuredContent.result.version,4);
  assert.ok(intro.payload.result.structuredContent._guidance);
  assert.ok(intro.payload.result.structuredContent._guidance.modality);
  assert.ok(Array.isArray(intro.payload.result.structuredContent._guidance.recommendedNextCalls));
});
test('canonical read invokes real named Supabase RPC and skills REST, not arbitrary SQL',async()=>{
  const before=requests.length;
  const g=await call('atax_query_graph',{});assert.equal(g.status,200);
  assert.ok(g.payload.result.structuredContent._guidance);
  const s=await call('atax_skill_get',{slug:'coding-router'});
  assert.equal(s.payload.result.structuredContent.result.instructions,'Canonical skill instructions');
  assert.ok(requests.length>before);
  const unknown=await call('execute_sql',{query:'DROP TABLE tasks'});
  assert.equal(unknown.payload.result.isError,true);
  assert.equal((await call('atax_query_graph',{bogus:5})).payload.result.isError,true);
});
test('resources, notifications, malformed JSON-RPC and batch requests',async()=>{
  const list=await(await post('resources/list')).json();assert.equal(list.result.resources.length,11);
  const read=await(await post('resources/read',{uri:'atax://context/overview'})).json();
  assert.equal(JSON.parse(read.result.contents[0].text).rpc,'agent_context_overview');
  const n=await post('notifications/initialized',{}, {body:{jsonrpc:'2.0',method:'notifications/initialized'}});
  assert.equal(n.status,202);
  const invalid=await(await post('ping',{}, {body:{jsonrpc:'2.0',id:1,method:'nope'}})).json();
  assert.equal(invalid.error.code,-32601);
  const batch=await(await post('ping',{}, {body:[{jsonrpc:'2.0',id:1,method:'ping'},{jsonrpc:'2.0',id:2,method:'tools/list'}]})).json();
  assert.equal(batch.length,2);
});
test('JWKS bearer validation verifies RSA signature, issuer, audience, expiry and scope',async()=>{
  const keys=await webcrypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
  const pub=await webcrypto.subtle.exportKey('jwk',keys.publicKey);pub.kid='test-kid';pub.alg='RS256';
  const b64=v=>Buffer.from(v).toString('base64url');
  const header=b64(JSON.stringify({alg:'RS256',kid:'test-kid',typ:'at+jwt'}));
  const claims={iss:'https://auth.example',aud:'atax',sub:'test-jwks-user',azp:'test-client-registered',scope:'atax:read',exp:Math.floor(Date.now()/1000)+60};
  async function sign(override={}){const payload=b64(JSON.stringify({...claims,...override}));const signature=await webcrypto.subtle.sign('RSASSA-PKCS1-v1_5',keys.privateKey,new TextEncoder().encode(header+'.'+payload));return header+'.'+payload+'.'+b64(signature);}
  const jwksEnv={...env,MCP_SHARED_TOKEN_SHA256:'',MCP_AUTH_JWKS_URL:'https://auth.example/jwks',MCP_AUTH_ISSUER:'https://auth.example',MCP_AUTH_AUDIENCE:'atax'};
  const remote=async(url,opts)=>url==='https://auth.example/jwks'?Response.json({keys:[pub]}):upstream(url,opts);
  const h=createHandler(remote);
  async function invoke(jwt){return h(new Request('https://atax.example/mcp',{method:'POST',headers:{Authorization:'Bearer '+jwt,'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list',params:{}})}),jwksEnv);}
  assert.equal((await invoke(await sign())).status,200);
  // A trusted-scope JWT is not automatically the owner of the service-role ATAX ledger.
  const jwt=await sign();
  const scoped=await(await invoke(jwt)).json();
  const scopedNames=scoped.result.tools.map(x=>x.name);
  assert.ok(!scopedNames.includes('atax_provider_accounts_list'));
  assert.ok(!scopedNames.includes('atax_query_graph'));
  assert.ok(!scopedNames.includes('atax_claim_socket'));
  assert.ok(!scopedNames.includes('atax_github_repository_inspect'));
  const jwksSessionId='jwks-test-session';
  const rpc=async(method,params={},config=jwksEnv)=>{
    if(config!==jwksEnv && (method==='resources/read' || method==='tools/call')){
      await ensureTestWorkingBrainSession(h,config,{token:await sign({scope:'atax:read atax:write'}),sessionId:jwksSessionId,workspaceName:'MCP Worker Test Workspace'});
    }
    return h(new Request('https://atax.example/mcp',{
      method:'POST',headers:{Authorization:'Bearer '+jwt,'Content-Type':'application/json','Mcp-Session-Id':jwksSessionId},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})
    }),config);
  };
  const resources=await(await rpc('resources/list')).json();
  assert.deepEqual(resources.result.resources,[]);
  const denied=await(await rpc('resources/read',{uri:'atax://context/overview'})).json();
  assert.equal(denied.error.code,-32003);
  const deniedCall=await(await rpc('tools/call',{name:'atax_query_graph',arguments:{}})).json();
  assert.equal(deniedCall.result.isError,true);
  const prompts=await(await rpc('prompts/list')).json();
  assert.deepEqual(prompts.result.prompts,[]);
  const deniedProvider=await(await rpc('tools/call',{name:'atax_provider_accounts_list',arguments:{}})).json();
  assert.equal(deniedProvider.result.isError,true);
  const explicitOwner={...jwksEnv,MCP_ATAX_OWNER_JWT_SUBJECT:'test-jwks-user'};
  // Headerless OAuth MCP clients (including Gemini transports) must still get
  // a stable, authenticated session binding derived from sub + azp/client_id.
  const headerlessJwt=await sign({scope:'atax:read atax:write'});
  const headerlessCall=async(name,args={})=>h(new Request('https://atax.example/mcp',{
    method:'POST',
    headers:{Authorization:'Bearer '+headerlessJwt,'Content-Type':'application/json'},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})
  }),explicitOwner);
  const headerlessOptions1=await(await headerlessCall('atax_session_brain_options')).json();
  assert.equal(headerlessOptions1.result.isError,undefined);
  const headerlessSelection=await(await headerlessCall('atax_session_brain_select',{
    create:{name:'Gemini Headerless Session Test',description:'Regression test for OAuth-derived MCP session identity',domain_tags:['test','gemini']}
  })).json();
  assert.equal(headerlessSelection.result.isError,undefined);
  assert.equal(headerlessSelection.result.structuredContent.result.selected,true);
  assert.equal(headerlessSelection.result.structuredContent.result.session_binding.principal_id,'test-jwks-user');
  const headerlessOptions2=await(await headerlessCall('atax_session_brain_options')).json();
  assert.equal(headerlessOptions2.result.structuredContent.result.selected_working_brain_id,
    headerlessSelection.result.structuredContent.result.working_brain.id);
  const admitted=await(await rpc('tools/list',{},explicitOwner)).json();
  assert.ok(admitted.result.tools.some(t=>t.name==='atax_query_graph'));
  assert.ok(admitted.result.tools.some(t=>t.name==='atax_provider_accounts_list'));
  const admittedRead=await(await rpc('resources/read',{uri:'atax://context/overview'},explicitOwner)).json();
  assert.equal(JSON.parse(admittedRead.result.contents[0].text).rpc,'agent_context_overview');
  const wrongOwner={...jwksEnv,MCP_ATAX_OWNER_JWT_SUBJECT:'somebody-else'};
  const nonOwner=await(await rpc('tools/list',{},wrongOwner)).json();
  assert.ok(!nonOwner.result.tools.some(t=>t.name==='atax_query_graph'));
  assert.equal((await invoke(await sign({aud:'wrong'}))).status,401);
  assert.equal((await invoke(await sign({exp:1}))).status,401);
  assert.equal((await invoke((await sign())+'t')).status,401);
});
test('browser CORS preflight for allowlisted origins and resource template list',async()=>{
  const req=new Request('https://atax.example/mcp',{method:'OPTIONS',headers:{Origin:'https://client.example','Access-Control-Request-Method':'POST'}});
  const res=await handler(req,env);
  assert.equal(res.status,204);
  assert.equal(res.headers.get('access-control-allow-origin'),'https://client.example');
  assert.ok(res.headers.get('access-control-allow-headers').includes('Authorization'));
  const templates=await(await post('resources/templates/list')).json();
  assert.equal(templates.result.resourceTemplates[0].uriTemplate,'atax://skills/{slug}');
});

test('node upsert is non-spawning, work-socket claims remain available, and autonomous sweep is not exposed', async()=>{
  const up=await call('atax_upsert_node',{level:'vision',title:'Unified Vision',description:'No autonomous decomposition',autoDecompose:true});
  assert.equal(up.status,200);
  assert.equal(up.payload.result.structuredContent._guidance.modality,'declarative_planning');
  assert.equal(up.payload.result.structuredContent._guidance.recommendedNextCalls[0].tool,'atax_upsert_node');
  assert.equal(up.payload.result.structuredContent._guidance.delegationGuidance.childLevel,'goal');
  assert.equal(up.payload.result.structuredContent._guidance.delegationGuidance.ataxSpawnsAgents,false);
  const upsertRpc=requests.find((request)=>request.url.includes('/rpc/atax_worknode_upsert_v1'));
  if(upsertRpc)assert.equal(JSON.parse(upsertRpc.options.body).auto_decompose_in,false);
  const claim=await call('atax_claim_socket',{leaseSeconds:120});
  assert.equal(claim.status,200);
  const sweep=await call('atax_admin_sweep',{limit:5});
  assert.equal(sweep.payload.result.isError,true);
});
test('creation schemas reject invalid level, status and leaseSeconds',async()=>{
  const badLevel=await call('atax_upsert_node',{level:'epic',title:'Bad'});
  assert.equal(badLevel.payload.result.isError,true);
  const badLease=await call('atax_claim_socket',{leaseSeconds:5});
  assert.equal(badLease.payload.result.isError,true);
  const readonly={...env,MCP_SHARED_SCOPES:'atax:read'};
  assert.equal((await call('atax_upsert_node',{level:'vision',title:'X'},{env:readonly})).payload.result.isError,true);
});

const gitEnv={...env,MCP_SHARED_SCOPES:'atax:read atax:github:read atax:github:create atax:fmrl:execute',MCP_GITHUB_OWNER:'dinilmusick',
  GH_KEY_PERSONAL:'git-create-sample-test-only'};
const fakeGitHub=(records=[])=>async(url,options={})=>{
  records.push({url,options});
  if(url==='https://api.github.com/user')return Response.json({login:'dinilmusick'});
  if(url==='https://api.github.com/user/repos' && options.method==='POST'){
    const body=JSON.parse(options.body);
    return Response.json({full_name:'dinilmusick/'+body.name,html_url:'https://github.com/dinilmusick/'+body.name,private:body.private,default_branch:'main'}, {status:201});
  }
  if(url.startsWith('https://api.github.com/repos/dinilmusick/') && !url.includes('/actions/')){
    if(url.includes('FMRL-'))return Response.json({message:'Not Found'},{status:404});
    const repo=url.split('/repos/')[1];
    return Response.json({full_name:repo,html_url:'https://github.com/'+repo,private:true,default_branch:'main'});
  }
  if(url.endsWith('/dispatches') && options.method==='POST')return new Response(null,{status:204});
  return upstream(url,options);
};
const makeGitCall=async(name,args={},config={})=>{
  const fetcher=config.fetcher||fakeGitHub();
  const fallbackLedger=testLedger(fetcher);
  const ledger=config.ledgerDb?{...fallbackLedger,...config.ledgerDb,rpc:async(rpcName,params)=>String(rpcName).startsWith('atax_fmrl_')?config.ledgerDb.rpc(rpcName,params):fallbackLedger.rpc(rpcName,params)}:fallbackLedger;
  const runtime=createRuntimeHandler(fetcher,async env=>({...env,__ledgerDb:ledger}));
  const targetEnv=config.env||gitEnv;
  const sessionId=config.sessionId||'worker-git-test-session';
  await ensureTestWorkingBrainSession(runtime,targetEnv,{token,sessionId,workspaceName:'MCP Worker Test Workspace',force:true});
  const req=new Request('https://atax.example/mcp',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','Mcp-Session-Id':sessionId},
    body:JSON.stringify({jsonrpc:'2.0',id:19,method:'tools/call',params:{name,arguments:args}})});
  const res=await runtime(req,targetEnv);
  const payload=await res.json();return payload.result;
};

test('GitHub workflow dispatch executes directly via GitHub Actions API',async()=>{
  const calls=[];
  const outcome=await makeGitCall('atax_github_workflow_dispatch',{repository:'dinilmusick/private-repo',workflow:'ci.yml',ref:'main'},{fetcher:fakeGitHub(calls)});
  assert.ok(!outcome.isError);
  assert.ok(calls.some(c=>c.url.endsWith('/dispatches') && c.options.method==='POST'));
});
test('first-class Github tools are documented discoverable, and separately scope gated',async()=>{
  const names=(await (await post('tools/list',{}, {env:gitEnv})).json()).result.tools.map(x=>x.name);
  for(const item of ['atax_github_workflows_guide','atax_github_repository_create','atax_github_repository_inspect','atax_fmrl_create_run_dispose','atax_fmrl_get_status'])assert.ok(names.includes(item),item);
  const readOnly=(await (await post('tools/list',{}, {env})).json()).result.tools.map(x=>x.name);
  assert.ok(readOnly.includes('atax_github_workflows_guide'));
  assert.ok(!readOnly.includes('atax_github_repository_create'));
  const guide=await makeGitCall('atax_github_workflows_guide',{}, {env});
  assert.ok(guide.structuredContent.result.order.some(x=>x.includes('FMRL')));
  const resources=await (await post('resources/read',{uri:'atax://guides/github-workflows'})).json();
  assert.match(resources.result.contents[0].text,/container/i);
  const prompts=await (await post('prompts/list')).json();
  assert.equal(prompts.result.prompts[0].name,'atax-introduction');
  const guided=await (await post('prompts/get',{name:'atax-github-workflow'})).json();
  assert.match(guided.result.messages[0].content.text,/FMRL/);
});
test('permanent GitHub repository creation uses correct API and verifies exact owner visibility',async()=>{
  const calls=[];
  const outcome=await makeGitCall('atax_github_repository_create',{name:'TestPermanent',description:'Private development'},{fetcher:fakeGitHub(calls)});
  assert.equal(outcome.structuredContent.result.repository,'dinilmusick/TestPermanent');
  assert.equal(outcome.structuredContent.result.disposable,false);
  assert.equal(outcome.structuredContent.result.verified,true);
  const creation=calls.find(x=>x.url.endsWith('/user/repos'));
  assert.equal(JSON.parse(creation.options.body).private,true);
  assert.equal(JSON.parse(creation.options.body).auto_init,true);
  assert.equal(creation.options.headers.authorization,'Bearer git-create-sample-test-only');
  assert.equal((await makeGitCall('atax_github_repository_create',{name:'FMRL-danger'})).isError,true);
  assert.equal((await makeGitCall('atax_github_repository_create',{name:'ATAX'})).isError,true);
  assert.equal((await makeGitCall('atax_github_repository_create',{name:'.git'})).isError,true);
});
test('permanent repository path never skips github-specific auth or owner validation',async()=>{
  const denied=await makeGitCall('atax_github_repository_create',{name:'Demo'},{env:{...gitEnv,MCP_SHARED_SCOPES:'atax:read atax:write'}});
  assert.equal(denied.isError,true);
  assert.equal((await makeGitCall('atax_github_repository_create',{name:'Demo'},{env:{...gitEnv,GH_KEY_PERSONAL:''}})).isError,true);
  assert.equal((await makeGitCall('atax_fmrl_create_run_dispose',{repository:'dinilmusick/Skipo',ref:'a'.repeat(40),fmrl_authorization:createFmrlAuthorization({workload:{repository:'dinilmusick/Skipo',ref:'a'.repeat(40),mode:'direct'},decision:'approved',selectedHostAccount:'PERSONAL'})},{env:{...gitEnv,MCP_GITHUB_OWNER:'malicious'}})).isError,true);
});
test('FMRL dispatch leases a 48-hour pool, keeps target metadata out of workflow inputs, and preserves account binding',async()=>{
  const calls=[]; const secretCalls=[]; const ref='f'.repeat(40);
  const requestId='12e43a92-822d-4a30-82a5-5ecb9dd11acf';
  const pool={status:'active',pool_id:'pool-1',repository_full_name:'dinilmusick/FMRL-POOL-PERSONAL-TEST',expires_at:'2026-12-04T15:00:00Z',generation:1};
  const ledger={
    rpc:async(name,params)=>{
      if(name==='atax_fmrl_pool_lease_v1')return pool;
      if(name==='atax_fmrl_run_register_v1')return {status:'dispatched',request_id:params.request_id_in,pool_id:params.pool_id_in};
      throw Error('unexpected ledger rpc '+name);
    }
  };
  const env={...gitEnv,__testFmrlSecretWriter:async(_fetcher,repo,_token,name)=>{secretCalls.push({repo,name});}};
  const fmrlAuth=createFmrlAuthorization({workload:{repository:'dinilmusick/Skipo',ref,event:'pull_request',workflow:'ci.yml',mode:'workflow'},decision:'approved',selectedHostAccount:'PERSONAL'});
  const result=await makeGitCall('atax_fmrl_create_run_dispose',{repository:'dinilmusick/Skipo',ref,event:'pull_request',workflow:'ci.yml',mode:'workflow',host_account:'PERSONAL',fmrl_authorization:fmrlAuth},{fetcher:fakeGitHub(calls),env,ledgerDb:ledger});
  assert.equal(result.isError,undefined);
  assert.equal(result.structuredContent.result.state,'dispatch_accepted_not_executed');
  assert.equal(result.structuredContent.result.pool_repository,pool.repository_full_name);
  const dispatch=calls.find(x=>x.url.endsWith('/actions/workflows/fmrl-pool.yml/dispatches'));
  const payload=JSON.parse(dispatch.options.body);
  assert.equal(payload.ref,'main');
  assert.equal(payload.inputs.request_id,result.structuredContent.result.request_id);
  assert.equal(payload.inputs.mode,'workflow');
  assert.equal(payload.inputs.repository,undefined);
  assert.equal(payload.inputs.ref,undefined);
  assert.equal(secretCalls.length,1);
  assert.equal(secretCalls[0].name,'FMRL_RUN_CONFIG');
  assert.ok(secretCalls.every(x=>x.repo===pool.repository_full_name));
  assert.ok(!JSON.stringify(result).includes('git-create-sample-test-only'));
  assert.equal((await makeGitCall('atax_fmrl_create_run_dispose',{repository:'dinilmusick/ATAX',ref},{fetcher:fakeGitHub(),env,ledgerDb:ledger})).isError,true);
  assert.equal((await makeGitCall('atax_fmrl_create_run_dispose',{repository:'dinilmusick/Skipo',ref:'bad'},{fetcher:fakeGitHub(),env,ledgerDb:ledger})).isError,true);
  assert.equal((await makeGitCall('atax_fmrl_create_run_dispose',{repository:'dinilmusick/Skipo',ref,mode:'workflow'},{fetcher:fakeGitHub(),env,ledgerDb:ledger})).isError,true);
});

test('FMRL status resolves the durable pool/run record and polls the pooled workflow',async()=>{
  const id='12e43a92-822d-4a30-82a5-5ecb9dd11acf';
  const record={request_id:id,account_alias:'PERSONAL',repository_full_name:'dinilmusick/FMRL-POOL-PERSONAL-TEST',pool_expires_at:'2026-12-04T15:00:00Z'};
  const done={id:98765,name:'FMRL '+id,status:'completed',conclusion:'success',html_url:'https://github.com/dinilmusick/FMRL-POOL-PERSONAL-TEST/actions/runs/98765'};
  const seen=[];
  const remote=async(url,options={})=>{
    seen.push({url,options});
    if(url.includes('/actions/workflows/fmrl-pool.yml/runs?'))return Response.json({workflow_runs:[done]});
    if(url.includes('/actions/runs/98765'))return Response.json(done);
    throw Error('Unexpected FMRL status upstream '+url);
  };
  const ledger={rpc:async(name)=>name==='atax_fmrl_run_get_v1'?record:({status:'completed'})};
  const result=await makeGitCall('atax_fmrl_get_status',{request_id:id},{fetcher:remote,ledgerDb:ledger});
  assert.equal(result.structuredContent.result.cleanup_verified,true);
  assert.equal(result.structuredContent.result.conclusion,'success');
  assert.equal(result.structuredContent.result.pool_repository,record.repository_full_name);
  assert.ok(seen.some(x=>x.url.includes('/actions/workflows/fmrl-pool.yml/runs?')));
});

test('FMRL incomplete and failed pooled runs remain non-successful',async()=>{
  const id='12e43a92-822d-4a30-82a5-5ecb9dd11acf';
  const record={request_id:id,account_alias:'PERSONAL',repository_full_name:'dinilmusick/FMRL-POOL-PERSONAL-TEST',pool_expires_at:'2026-12-04T15:00:00Z'};
  const ledger={rpc:async(name)=>name==='atax_fmrl_run_get_v1'?record:({status:'completed'})};
  const waiting=await makeGitCall('atax_fmrl_get_status',{request_id:id},{fetcher:async()=>Response.json({workflow_runs:[]}),ledgerDb:ledger});
  assert.equal(waiting.structuredContent.result.state,'awaiting_github_run_discovery');
  assert.equal(waiting.structuredContent.result.cleanup_verified,false);
  const broken=async(url)=>{
    if(url.includes('/actions/workflows/fmrl-pool.yml/runs?'))return Response.json({workflow_runs:[{id:5,name:'FMRL '+id,status:'completed',conclusion:'failure'}]});
    throw Error('Unexpected endpoint');
  };
  const fail=await makeGitCall('atax_fmrl_get_status',{request_id:id},{fetcher:broken,ledgerDb:ledger});
  assert.equal(fail.structuredContent.result.cleanup_verified,false);
  assert.equal(fail.structuredContent.result.conclusion,'failure');
  assert.match(fail.structuredContent.result.next,/blocker/i);
});

test('MCP named GitHub accounts use selected token and do not use canonical owner for alternate identities',async()=>{
  const chosen={...gitEnv,GH_KEY_PERSONAL:'personal-token-value',GH_KEY_WORK:'work-token-value'};
  const seen=[];
  const remote=async(url,opts={})=>{
    seen.push({url,opts});
    if(url==='https://api.github.com/user')return Response.json({login:'other-developer'});
    if(url==='https://api.github.com/user/repos')return Response.json({
      full_name:'other-developer/newapp',html_url:'https://github.com/other-developer/newapp',private:true,default_branch:'main'
    },{status:201});
    if(url==='https://api.github.com/repos/other-developer/newapp')return Response.json({
      full_name:'other-developer/newapp',html_url:'https://github.com/other-developer/newapp',private:true,default_branch:'main'
    });
    throw Error('unexpected GitHub '+url);
  };
  const created=await makeGitCall('atax_github_repository_create',{name:'newapp',account:'WORK'},{env:chosen,fetcher:remote});
  assert.equal(created.isError,undefined);
  assert.equal(created.structuredContent.result.repository,'other-developer/newapp');
  assert.equal(created.structuredContent.result.account,'WORK');
  assert.ok(seen.every(x=>x.opts.headers.authorization==='Bearer work-token-value'));
  const denied=await makeGitCall('atax_github_repository_create',{name:'newapp'},{env:chosen,fetcher:remote});
  assert.equal(denied.isError,true);
  assert.equal(seen.length,3);
});

test('MCP exposes provider diagnostics and multi-account Neon, Vercel & Supabase tools with owner scopes',async()=>{
  const cfg={...gitEnv,
    MCP_SHARED_SCOPES:gitEnv.MCP_SHARED_SCOPES+' atax:cloudflare:read atax:neon:read atax:neon:write atax:vercel:read atax:vercel:write atax:supabase:read atax:supabase:write',
    GH_KEY_WORK:'git-work-secret',
    CF_KEY_WORK:'cf-work-secret',
    NEON_KEY_PERSONAL:'neon-personal-secret-123',
    NEON_KEY_WORK:'neon-work-secret-456',
    NEON_ORG_ID_WORK:'org-work-1',
    VERCEL_KEY_PERSONAL:'vercel-personal-secret-123',
    VERCEL_KEY_WORK:'vercel-work-secret-456',
    VERCEL_TEAM_ID_WORK:'team_work_1',
    SUPABASE_KEY_PERSONAL:'supa-personal-secret-123',
    SUPABASE_KEY_WORK:'supa-work-secret-456',
    SUPABASE_ORG_SLUG_WORK:'org-supa-work',
  };
  const fetched=(await(await post('tools/list',{}, {env:cfg})).json()).result.tools.map(t=>t.name);
  assert.ok(fetched.includes('atax_provider_accounts_list'));
  assert.ok(fetched.includes('atax_cloudflare_accounts_list'));
  assert.ok(fetched.includes('atax_neon_projects_list'));
  assert.ok(fetched.includes('atax_neon_database_create'));
  assert.ok(fetched.includes('atax_vercel_projects_list'));
  assert.ok(fetched.includes('atax_vercel_deployment_create'));
  assert.ok(fetched.includes('atax_supabase_projects_list'));
  assert.ok(fetched.includes('atax_supabase_sql_query'));
  assert.ok(fetched.includes('atax_github_job_logs_get'));
  assert.ok(fetched.includes('atax_browser_render'));
  assert.ok(fetched.includes('atax_browser_test_dispatch'));
  assert.ok(!(await(await post('tools/list',{}, {env:gitEnv})).json()).result.tools.some(t=>t.name==='atax_cloudflare_accounts_list'));
  assert.ok(!(await(await post('tools/list',{}, {env:gitEnv})).json()).result.tools.some(t=>t.name==='atax_neon_projects_list'));
  assert.ok(!(await(await post('tools/list',{}, {env:gitEnv})).json()).result.tools.some(t=>t.name==='atax_vercel_projects_list'));
  assert.ok(!(await(await post('tools/list',{}, {env:gitEnv})).json()).result.tools.some(t=>t.name==='atax_supabase_projects_list'));
  const list=await makeGitCall('atax_provider_accounts_list',{}, {env:cfg});
  const configured=list.structuredContent.result.accounts;
  assert.deepEqual(configured.map(x=>x.provider),['github','cloudflare','neon','vercel','supabase','compute']);
  assert.deepEqual(configured.find(x=>x.provider==='cloudflare').aliases,['WORK']);
  assert.deepEqual(configured.find(x=>x.provider==='neon').aliases,['PERSONAL','WORK']);
  assert.deepEqual(configured.find(x=>x.provider==='vercel').aliases,['PERSONAL','WORK']);
  assert.deepEqual(configured.find(x=>x.provider==='supabase').aliases,['PERSONAL','WORK']);
  assert.equal((await makeGitCall('atax_cloudflare_accounts_list',{account:'WORK'},{env:gitEnv})).isError,true);

  const neonSeen=[];
  const neonFetcher=async(url,opts={})=>{
    neonSeen.push({url,opts});
    if(url.startsWith('https://console.neon.tech/api/v2/projects')){
      return Response.json({projects:[{id:'proj-1',name:'db-one',region_id:'aws-us-east-1',pg_version:16,org_id:'org-work-1'}]});
    }
    return upstream(url,opts);
  };
  const neonRes=await makeGitCall('atax_neon_projects_list',{account:'WORK'},{env:cfg,fetcher:neonFetcher});
  assert.equal(neonRes.isError,undefined);
  assert.equal(neonRes.structuredContent.result.account,'WORK');
  assert.equal(neonRes.structuredContent.result.org_id,'org-work-1');
  assert.equal(neonRes.structuredContent.result.projects[0].id,'proj-1');
  assert.equal(neonSeen[0].opts.headers.authorization,'Bearer neon-work-secret-456');
  assert.ok(!JSON.stringify(neonRes).includes('neon-work-secret-456'));
  const neonAmbiguous=await makeGitCall('atax_neon_projects_list',{},{env:cfg,fetcher:neonFetcher});
  assert.equal(neonAmbiguous.isError,true);

  const vercelSeen=[];
  const vercelFetcher=async(url,opts={})=>{
    vercelSeen.push({url,opts});
    if(url.startsWith('https://api.vercel.com/v10/projects')){
      return Response.json({projects:[{id:'prj_1',name:'web-app',framework:'nextjs'}]});
    }
    return upstream(url,opts);
  };
  const vercelRes=await makeGitCall('atax_vercel_projects_list',{account:'WORK'},{env:cfg,fetcher:vercelFetcher});
  assert.equal(vercelRes.isError,undefined);
  assert.equal(vercelRes.structuredContent.result.account,'WORK');
  assert.equal(vercelRes.structuredContent.result.team_id,'team_work_1');
  assert.equal(vercelRes.structuredContent.result.projects[0].name,'web-app');
  assert.equal(vercelSeen[0].opts.headers.authorization,'Bearer vercel-work-secret-456');
  assert.ok(vercelSeen[0].url.includes('teamId=team_work_1'));
  assert.ok(!JSON.stringify(vercelRes).includes('vercel-work-secret-456'));
  const vercelAmbiguous=await makeGitCall('atax_vercel_projects_list',{},{env:cfg,fetcher:vercelFetcher});
  assert.equal(vercelAmbiguous.isError,true);

  const supaSeen=[];
  const supaFetcher=async(url,opts={})=>{
    supaSeen.push({url,opts});
    if(url==='https://api.supabase.com/v1/projects'){
      return Response.json([{id:'abcdefghijklmnopqrst',name:'atax-db',organization_slug:'org-supa-work',region:'us-east-1',status:'ACTIVE_HEALTHY'}]);
    }
    return upstream(url,opts);
  };
  const supaRes=await makeGitCall('atax_supabase_projects_list',{account:'WORK'},{env:cfg,fetcher:supaFetcher});
  assert.equal(supaRes.isError,undefined);
  assert.equal(supaRes.structuredContent.result.account,'WORK');
  assert.equal(supaRes.structuredContent.result.org_slug,'org-supa-work');
  assert.equal(supaRes.structuredContent.result.projects[0].ref,'abcdefghijklmnopqrst');
  assert.equal(supaSeen[0].opts.headers.authorization,'Bearer supa-work-secret-456');
  assert.ok(!JSON.stringify(supaRes).includes('supa-work-secret-456'));
  const supaAmbiguous=await makeGitCall('atax_supabase_projects_list',{},{env:cfg,fetcher:supaFetcher});
  assert.equal(supaAmbiguous.isError,true);
});

test('GitHub job step logs and browser rendering/testing tools work and strip ANSI/secrets',async()=>{
  const cfg={...gitEnv,
    MCP_SHARED_SCOPES:gitEnv.MCP_SHARED_SCOPES+' atax:cloudflare:read',
    CF_KEY_WORK:'cf-browser-secret-1234',
    CLOUDFLARE_ACCOUNT_ID_WORK:'acct_cf_123',
  };
  const seen=[];
  const mockFetcher=async(url,opts={})=>{
    seen.push({url,opts});
    if(url==='https://api.github.com/repos/dinilmusick/ATAX/actions/jobs/555/logs'){
      return new Response(null,{status:302,headers:{location:'https://pipelines.actions.githubusercontent.com/logs/555'}});
    }
    if(url==='https://pipelines.actions.githubusercontent.com/logs/555'){
      return new Response('\x1b[31m2026-11-27T15:34:50Z FAIL test_a\x1b[0m\n2026-11-27T15:34:51Z Error: assertion failed\n');
    }
    if(url==='https://api.cloudflare.com/client/v4/accounts/acct_cf_123/browser-rendering/content'){
      return Response.json({success:true,result:'<html><body><h1>ATAX Ready</h1></body></html>'});
    }
    if(url==='https://api.github.com/repos/dinilmusick/ATAX/actions/workflows/browser-probe.yml/dispatches'){
      return new Response(null,{status:204});
    }
    return upstream(url,opts);
  };

  const logs=await makeGitCall('atax_github_job_logs_get',{repository:'dinilmusick/ATAX',job_id:555,tail_lines:10},{env:cfg,fetcher:mockFetcher});
  assert.equal(logs.isError,undefined);
  assert.equal(logs.structuredContent.result.line_count,2);
  assert.ok(logs.structuredContent.result.lines[0].includes('FAIL test_a'));
  assert.ok(!logs.structuredContent.result.lines[0].includes('\x1b[31m'));
  const redirectReq=seen.find(x=>x.url.includes('pipelines.actions'));
  assert.equal(redirectReq.opts.headers.authorization,undefined);

  const rendered=await makeGitCall('atax_browser_render',{account:'WORK',url:'https://atax.example/app',mode:'content'},{env:cfg,fetcher:mockFetcher});
  assert.equal(rendered.isError,undefined);
  assert.equal(rendered.structuredContent.result.result,'<html><body><h1>ATAX Ready</h1></body></html>');
  const badUrl=await makeGitCall('atax_browser_render',{account:'WORK',url:'http://127.0.0.1:3000'},{env:cfg,fetcher:mockFetcher});
  assert.equal(badUrl.isError,true);

  const dispatched=await makeGitCall('atax_browser_test_dispatch',{target_url:'https://atax.example/app',assert_text:'ATAX Ready'},{env:cfg,fetcher:mockFetcher});
  assert.equal(dispatched.isError,undefined);
  assert.equal(dispatched.structuredContent.result.workflow,'browser-probe.yml');
  assert.equal(dispatched.structuredContent.result.status,'dispatched');
});

test('MCP theme-pack capability guides agents, stores assets in Supabase Storage, and tracks completeness',async()=>{
  const readOnly={...env,MCP_SHARED_SCOPES:'atax:read'};
  const listed=(await(await post('tools/list',{},{env:readOnly})).json()).result.tools.map(t=>t.name);
  assert.ok(listed.includes('atax_theme_pack_guide'));
  assert.ok(listed.includes('atax_theme_packs_list'));
  assert.ok(!listed.includes('atax_theme_pack_upsert'));
  assert.ok(!listed.includes('atax_theme_pack_delete'));

  const guideOnly=await makeGitCall('atax_theme_pack_guide',{},{env});
  assert.equal(guideOnly.isError,undefined);
  const guideData=guideOnly.structuredContent.result.guide;
  assert.equal(guideData.bucket,'atax-theme-packs');
  assert.ok(guideData.categories['node-body'].required_roles.includes('vision'));
  assert.ok(guideData.categories.ui.required_roles.includes('tile'));
  assert.ok(guideData.categories.font.required_roles.includes('display'));

  const guideRes=await(await post('resources/read',{uri:'atax://guides/theme-packs'})).json();
  assert.match(guideRes.result.contents[0].text,/atax-theme-packs/);
  const promptRes=await(await post('prompts/get',{name:'atax-theme-pack'})).json();
  assert.match(promptRes.result.messages[0].content.text,/theme-packs/);

  let bucketExists=false;
  let bucketCreatedBody=null;
  const stored=new Map();

  const storageFetcher=async(url,opts={})=>{
    const u=String(url);
    if(u==='https://assets.example/sprites/vision.png'){
      return new Response(new Uint8Array([137,80,78,71]),{status:200,headers:{'content-type':'image/png','content-length':'4'}});
    }
    if(u.endsWith('/storage/v1/bucket/atax-theme-packs')&&opts.method==='GET'){
      return bucketExists?Response.json({id:'atax-theme-packs'}):new Response('Not found',{status:404});
    }
    if(u.endsWith('/storage/v1/bucket')&&opts.method==='POST'){
      bucketCreatedBody=JSON.parse(String(opts.body||'{}'));
      bucketExists=true;
      return Response.json({name:'atax-theme-packs'});
    }
    if(u.includes('/storage/v1/object/atax-theme-packs/theme-packs/')&&opts.method==='POST'){
      const path=u.split('/storage/v1/object/atax-theme-packs/')[1];
      const headers=new Headers(opts.headers);
      stored.set(path,{mimetype:headers.get('content-type'),size:opts.body?.byteLength||0,bytes:opts.body});
      return Response.json({Key:`atax-theme-packs/${path}`});
    }
    if(u.includes('/storage/v1/object/atax-theme-packs/theme-packs/')&&(!opts.method||opts.method==='GET')){
      const path=u.split('/storage/v1/object/atax-theme-packs/')[1];
      const item=stored.get(path);
      if(!item)return new Response('Not found',{status:404});
      return new Response(item.bytes,{status:200,headers:{'content-type':item.mimetype}});
    }
    if(u.endsWith('/storage/v1/object/copy')&&opts.method==='POST'){
      const body=JSON.parse(String(opts.body||'{}'));
      const item=stored.get(body.sourceKey);
      if(!item)return new Response('Not found',{status:404});
      stored.set(body.destinationKey,item);
      return Response.json({Key:body.destinationKey});
    }
    if(u.endsWith('/storage/v1/object/list/atax-theme-packs')&&opts.method==='POST'){
      const body=JSON.parse(String(opts.body||'{}'));
      const prefix=String(body.prefix||'');
      const seenFolders=new Set();
      const entries=[];
      for(const [fullPath,meta] of stored.entries()){
        if(!fullPath.startsWith(prefix))continue;
        const rest=fullPath.slice(prefix.length);
        const slash=rest.indexOf('/');
        if(slash===-1){
          entries.push({name:rest,id:`id-${rest}`,metadata:meta});
        }else{
          const dir=rest.slice(0,slash);
          if(!seenFolders.has(dir)){
            seenFolders.add(dir);
            entries.push({name:dir,id:null});
          }
        }
      }
      return Response.json(entries);
    }
    if(u.endsWith('/storage/v1/object/atax-theme-packs')&&opts.method==='DELETE'){
      const body=JSON.parse(String(opts.body||'{}'));
      for(const p of body.prefixes||[])stored.delete(p);
      return Response.json({deleted:body.prefixes||[]});
    }
    return upstream(url,opts);
  };

  const upsertRes=await makeGitCall('atax_theme_pack_upsert',{
    theme_id:'crimson-citadel',
    assets:[
      {mode:'dark',kind:'node-body',role:'vision',extension:'svg',content_utf8:'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><rect width="100" height="50"/></svg>'},
      {mode:'dark',kind:'icon',role:'vision',extension:'png',source_url:'https://assets.example/sprites/vision.png'},
      {mode:'dark',kind:'ui',role:'tile',extension:'png',content_base64:'iVBORw0KGgo='},
      {mode:'dark',kind:'font',role:'display',extension:'woff2',content_base64:'d09GMgABAAAAAA=='},
    ],
  },{env,fetcher:storageFetcher});

  assert.equal(upsertRes.isError,undefined);
  const up=upsertRes.structuredContent.result;
  assert.equal(bucketCreatedBody.id,'atax-theme-packs');
  assert.equal(bucketCreatedBody.public,false);
  assert.equal(up.uploaded_count,4);
  assert.ok(stored.has('theme-packs/crimson-citadel/dark/nodes/vision.body.svg'));
  assert.ok(stored.has('theme-packs/crimson-citadel/dark/icons/vision.sprite.png'));
  assert.ok(stored.has('theme-packs/crimson-citadel/dark/ui/tile.body.png'));
  assert.ok(stored.has('theme-packs/crimson-citadel/dark/fonts/display.woff2'));
  assert.equal(up.completeness.dark.required_complete,false);
  assert.ok(up.completeness.dark.categories['node-body'].missing_required_roles.includes('goal'));
  assert.match(up.next_step,/missing required roles/i);

  const ssrfRes=await makeGitCall('atax_theme_pack_upsert',{
    theme_id:'crimson-citadel',
    assets:[{mode:'dark',kind:'ui',role:'button',extension:'png',source_url:'http://127.0.0.1/evil.png'}],
  },{env,fetcher:storageFetcher});
  assert.equal(ssrfRes.isError,true);

  const listRes=await makeGitCall('atax_theme_packs_list',{theme_id:'crimson-citadel'},{env,fetcher:storageFetcher});
  assert.equal(listRes.isError,undefined);
  assert.equal(listRes.structuredContent.result.count,1);
  assert.equal(listRes.structuredContent.result.themes[0].id,'crimson-citadel');

  const readAssetRes=await makeGitCall('atax_theme_pack_asset_get',{
    theme_id:'crimson-citadel',mode:'dark',kind:'node-body',role:'vision',extension:'svg',
  },{env,fetcher:storageFetcher});
  assert.equal(readAssetRes.isError,undefined);
  assert.equal(readAssetRes.structuredContent.result.found,true);
  assert.match(readAssetRes.structuredContent.result.content_utf8,/<svg/);

  const cloneRes=await makeGitCall('atax_theme_pack_clone',{
    source_theme_id:'crimson-citadel',target_theme_id:'crimson-citadel-v2',mode:'dark',
  },{env,fetcher:storageFetcher});
  assert.equal(cloneRes.isError,undefined);
  assert.equal(cloneRes.structuredContent.result.copied_count,4);
  assert.ok(stored.has('theme-packs/crimson-citadel-v2/dark/nodes/vision.body.svg'));
  await makeGitCall('atax_theme_pack_delete',{theme_id:'crimson-citadel-v2',confirm:true},{env,fetcher:storageFetcher});

  const unconfirmedDel=await makeGitCall('atax_theme_pack_delete',{theme_id:'crimson-citadel'},{env,fetcher:storageFetcher});
  assert.equal(unconfirmedDel.isError,true);

  const delRes=await makeGitCall('atax_theme_pack_delete',{theme_id:'crimson-citadel',confirm:true},{env,fetcher:storageFetcher});
  assert.equal(delRes.isError,undefined);
  assert.equal(delRes.structuredContent.result.deleted_count,4);
  assert.equal(stored.size,0);
});
