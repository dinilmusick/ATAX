import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inferenceTools, INFERENCE_PROVIDER_IDS} from './inference-tools.mjs';
import {
  getAccountUsage,
  recordAccountUsage,
  resetAccountUsage,
} from './resource-telemetry.mjs';
import { createAtaxGravityRuntime } from '../../shared/gravity/atax-runtime.mjs';
import { createInferenceResourceSource } from './gravity-resource-sources.mjs';
import { GRAVITY_DOMAIN_PROFILES } from '../../shared/gravity-policy.mjs';
import { listInferenceModels } from './provider-adapters.mjs';
import {providerTools} from './provider-accounts.mjs';

const findTool=(name)=>inferenceTools.find(x=>x.name===name);
const owner={id:'owner',authMethod:'shared'};
const outsider={id:'outsider',authMethod:'jwt'};

const baseEnv={
  MCP_SHARED_SUBJECT:'owner',
  MCP_SHARED_TOKEN_SHA256:'test-hash',
  AI_KEY_groq__GROUP_A:'groq-group-a-secret-token',
  AI_KEY_groq__GROUP_B:'groq-group-b-secret-token',
  AI_KEY_google__GROUP_A:'google-group-a-secret-token',
  AI_INFERENCE_ACCOUNTS_JSON:JSON.stringify([
    {providerId:'openrouter',alias:'GROUP_C',token:'openrouter-group-c-secret-token',weight:3},
  ]),
};

test('gravity neura_inference applies usage spread, error penalty, and 429 cooldowns',async()=>{
  resetAccountUsage();
  const candidates=[
    {providerId:'groq',alias:'GROUP_A',weight:1},
    {providerId:'groq',alias:'GROUP_B',weight:1},
  ];
  const scoreFor=async(nowMs)=>{
    const rt=createAtaxGravityRuntime();
    rt.discovery.registerSource(createInferenceResourceSource({accounts:candidates,nowMs}));
    return rt.route('neura_inference',{requirements:{}},{nowMs});
  };
  const d0=await scoreFor(1000);
  assert.equal(d0.status,'routed');
  recordAccountUsage('groq','GROUP_A',{ok:true},1000);
  const d1=await scoreFor(1000);
  const sA=d1.rankedCandidates.find(c=>c.resource.account==='GROUP_A').gravityScore;
  const sB=d1.rankedCandidates.find(c=>c.resource.account==='GROUP_B').gravityScore;
  assert.ok(sA<sB,'usage spread must lower GROUP_A score after a call');

  recordAccountUsage('groq','GROUP_B',{ok:false,rateLimited:true},1000);
  assert.equal(getAccountUsage('groq','GROUP_B').cooldownUntil,61000);
  const d2=await scoreFor(2000);
  assert.equal(d2.selected.resource.account,'GROUP_A');
  assert.ok(d2.excludedCandidates.some(e=>String(e?.resource?.id||e?.resourceId||e?.id||'').includes('GROUP_B')),'cooldown account must be excluded by Gravity');
  resetAccountUsage();
});

test('atax_inference_providers exposes all 12 inference providers, apiKeyUrls, and aliases without leaking tokens',async()=>{
  resetAccountUsage();
  const res=await findTool('atax_inference_providers').invoke({},null,owner,{env:baseEnv,fetcher:fetch});
  assert.equal(res.providers.length,12);
  for(const pid of ['nvidia','vercel_ai','zai']){
    const entry=res.providers.find(p=>p.providerId===pid);
    assert.ok(entry,`expected provider ${pid}`);
    assert.equal(entry.isFreeTier,true);
    assert.ok(entry.defaultModel);
    assert.ok(entry.apiKeyUrl.startsWith('https://'));
  }
  assert.deepEqual(res.providers.map(p=>p.providerId),INFERENCE_PROVIDER_IDS);
  const groq=res.providers.find(p=>p.providerId==='groq');
  assert.deepEqual(groq.aliases,['GROUP_A','GROUP_B']);
  assert.equal(groq.apiKeyUrl,'https://console.groq.com/keys');
  const openrouter=res.providers.find(p=>p.providerId==='openrouter');
  assert.deepEqual(openrouter.aliases,['GROUP_C']);
  assert.equal(JSON.stringify(res).includes('secret-token'),false);

  const listTool=providerTools.find(t=>t.name==='atax_provider_accounts_list');
  const safe=await listTool.invoke({},null,owner,{env:baseEnv,fetcher:fetch});
  assert.ok(Array.isArray(safe.inference));
  assert.equal(JSON.stringify(safe).includes('secret-token'),false);
});

test('atax_inference_execute rotates accounts, fails over on 429, and rejects unauthorized callers',async()=>{
  resetAccountUsage();
  const calls=[];
  const fetcher=async(url,init)=>{
    calls.push({url,headers:init.headers,body:JSON.parse(init.body)});
    if(init.headers.authorization==='Bearer groq-group-a-secret-token'){
      return new Response(JSON.stringify({error:'rate_limited'}),{status:429});
    }
    return Response.json({choices:[{message:{content:'Hello from failover!'}}]});
  };

  const out=await findTool('atax_inference_execute').invoke({
    providerId:'groq',
    prompt:'Say hi',
  },null,owner,{env:baseEnv,fetcher});

  assert.equal(out.providerId,'groq');
  assert.equal(out.text,'Hello from failover!');
  assert.ok(out.failoverChain.length>=1);

  await assert.rejects(
    findTool('atax_inference_execute').invoke({prompt:'Hi'},null,outsider,{env:baseEnv,fetcher}),
    /not authorized/
  );
  resetAccountUsage();
});

test('atax_inference_execute supports Google AI Studio format',async()=>{
  resetAccountUsage();
  const fetcher=async(url,init)=>{
    assert.ok(url.includes('generativelanguage.googleapis.com'));
    assert.equal(init.headers['x-goog-api-key'],'google-group-a-secret-token');
    return Response.json({candidates:[{content:{parts:[{text:'Gemini ok'}]}}]});
  };
  const out=await findTool('atax_inference_execute').invoke({
    providerId:'google',
    alias:'GROUP_A',
    prompt:'Ping',
  },null,owner,{env:baseEnv,fetcher});
  assert.equal(out.text,'Gemini ok');
  resetAccountUsage();
});

test('atax_inference_execute preserves zero remainingRequests, token usage, and retry-after metadata',async()=>{
  resetAccountUsage();
  const observed=[];
  const fakeDb={
    async rpc(name,args){
      if(name==='atax_inference_capacity_observe_v1') observed.push(args);
      return {};
    },
  };
  const fetcher=async()=>new Response(JSON.stringify({
    choices:[{message:{content:'Quota boundary ok'}}],
    usage:{prompt_tokens:12,completion_tokens:34},
  }),{
    status:200,
    headers:{
      'content-type':'application/json',
      'x-ratelimit-remaining-requests':'0',
      'x-ratelimit-remaining-tokens':'500',
      'retry-after':'30',
    },
  });
  const out=await findTool('atax_inference_execute').invoke({
    providerId:'groq',
    alias:'GROUP_A',
    prompt:'Check headers',
  },fakeDb,owner,{env:baseEnv,fetcher});
  assert.equal(out.remainingRequests,0);
  assert.equal(out.remainingTokens,500);
  assert.equal(out.inputTokens,12);
  assert.equal(out.outputTokens,34);
  assert.equal(observed.length,1);
  assert.equal(observed[0].remaining_requests_in,0);
  assert.equal(observed[0].input_tokens_in,12);
  assert.equal(observed[0].output_tokens_in,34);
  resetAccountUsage();
});

test('Cloudflare Workers AI native binding is available without an API token',async()=>{
  resetAccountUsage();
  const calls=[];
  const env={...baseEnv,AI:{run:async(model,input)=>{calls.push({model,input});return {response:'Workers AI binding ok'};}}};
  const out=await findTool('atax_inference_execute').invoke({
    providerId:'cloudflare',
    alias:'WORKERS_AI',
    prompt:'Ping',
  },null,owner,{env,fetcher:fetch});
  assert.equal(out.providerId,'cloudflare');
  assert.equal(out.text,'Workers AI binding ok');
  assert.equal(calls.length,1);
  assert.equal(calls[0].model,'@cf/meta/llama-3.3-70b-instruct-fp8-fast');
  assert.equal(out.quotaUnit,'neurons');
  assert.equal(out.quotaUsage,null);
  resetAccountUsage();
});

test('Cloudflare Workers AI REST path uses account ID and scoped token',async()=>{
  resetAccountUsage();
  const env={
    ...baseEnv,
    CLOUDFLARE_ACCOUNT_ID:'cf-account-123',
    AI_KEY_cloudflare__PRIMARY:'cf-secret-token',
  };
  let request;
  const fetcher=async(url,init)=>{
    request={url,headers:init.headers,body:JSON.parse(init.body)};
    return Response.json({choices:[{message:{content:'Workers AI REST ok'}}]});
  };
  const out=await findTool('atax_inference_execute').invoke({
    providerId:'cloudflare',
    alias:'PRIMARY',
    model:'@cf/meta/llama-3.1-8b-instruct',
    prompt:'Ping',
  },null,owner,{env,fetcher});
  assert.equal(out.text,'Workers AI REST ok');
  assert.equal(request.url,'https://api.cloudflare.com/client/v4/accounts/cf-account-123/ai/v1/chat/completions');
  assert.equal(request.headers.authorization,'Bearer cf-secret-token');
  assert.equal(request.headers['cf-aig-gateway-id'],'default');
  assert.equal(JSON.stringify(out).includes('cf-secret-token'),false);
  resetAccountUsage();
});

test('Cloudflare inference reuses the canonical provider-account vault and gateway metadata',async()=>{
  resetAccountUsage();
  const env={
    ...baseEnv,
    MCP_UNIFIED_ACCOUNTS_JSON:JSON.stringify([{
      provider:'cloudflare',
      alias:'PRIMARY',
      token:'cf-unified-secret',
      accountId:'cf-unified-account',
      metadata:{ai_gateway_id:'atax-gateway'},
    }]),
  };
  const listed=await findTool('atax_inference_providers').invoke({},null,owner,{env,fetcher:fetch});
  const cloudflare=listed.providers.find(provider=>provider.providerId==='cloudflare');
  assert.deepEqual(cloudflare.aliases,['PRIMARY']);
  let request;
  const fetcher=async(url,init)=>{
    request={url,headers:init.headers};
    return Response.json({choices:[{message:{content:'Unified Cloudflare account ok'}}]});
  };
  const out=await findTool('atax_inference_execute').invoke({
    providerId:'cloudflare',alias:'PRIMARY',prompt:'Ping',
  },null,owner,{env,fetcher});
  assert.equal(out.text,'Unified Cloudflare account ok');
  assert.equal(request.url,'https://api.cloudflare.com/client/v4/accounts/cf-unified-account/ai/v1/chat/completions');
  assert.equal(request.headers.authorization,'Bearer cf-unified-secret');
  assert.equal(request.headers['cf-aig-gateway-id'],'atax-gateway');
  assert.equal(JSON.stringify(out).includes('cf-unified-secret'),false);
  resetAccountUsage();
});

test('atax_inference_execute fails over across providers on HTTP 402, 404, and empty completions, and cools down 402 accounts',async()=>{
  resetAccountUsage();
  const env={
    MCP_SHARED_SUBJECT:'owner',
    MCP_SHARED_TOKEN_SHA256:'test-hash',
    AI_KEY_cerebras__TODADJP:'cerebras-test-placeholder',
    AI_KEY_groq__PRIMARY:'groq-test-placeholder',
  };
  const seenUrls=[];
  const fetcher=async(url)=>{
    seenUrls.push(url);
    if(url.includes('api.cerebras.ai')){
      return new Response(JSON.stringify({error:{message:'Payment required'}}),{status:402});
    }
    return Response.json({choices:[{message:{content:'Failover succeeded'}}]});
  };
  const out=await findTool('atax_inference_execute').invoke({
    prompt:'Reply OK',
  },null,owner,{env,fetcher});
  assert.equal(out.providerId,'groq');
  assert.equal(out.text,'Failover succeeded');
  assert.ok(seenUrls.some(u=>u.includes('api.cerebras.ai')));
  assert.ok(out.failoverChain.includes('cerebras:TODADJP:failed'));
  assert.ok(getAccountUsage('cerebras','TODADJP').cooldownUntil>Date.now());

  // Subsequent auto-routed call should skip cooled-down Cerebras completely
  seenUrls.length=0;
  const out2=await findTool('atax_inference_execute').invoke({
    prompt:'Second call',
  },null,owner,{env,fetcher});
  assert.equal(out2.providerId,'groq');
  assert.equal(seenUrls.some(u=>u.includes('api.cerebras.ai')),false);
  resetAccountUsage();
});

test('reasoning models enforce a 256-token floor when called with low maxTokens',async()=>{
  resetAccountUsage();
  const env={
    ...baseEnv,
    CLOUDFLARE_ACCOUNT_ID:'cf-account-123',
    AI_KEY_cloudflare__PRIMARY:'cf-test-placeholder',
  };
  let body=null;
  const fetcher=async(_url,init)=>{
    body=JSON.parse(init.body);
    return Response.json({choices:[{message:{content:'OK'}}]});
  };
  const out=await findTool('atax_inference_execute').invoke({
    providerId:'cloudflare',
    alias:'PRIMARY',
    model:'@cf/zai-org/glm-4.7-flash',
    maxTokens:32,
    prompt:'Reply OK',
  },null,owner,{env,fetcher});
  assert.equal(out.text,'OK');
  assert.equal(body.max_tokens,256);
  resetAccountUsage();
});

test('nvidia, vercel_ai, and zai execute OpenAI-compatible inference and apply Z.ai temperature + reasoning guards',async()=>{
  resetAccountUsage();
  const env={
    MCP_SHARED_SUBJECT:'owner',
    MCP_SHARED_TOKEN_SHA256:'test-hash',
    AI_KEY_nvidia__PRIMARY:'nvidia-test-placeholder',
    AI_KEY_vercel_ai__PRIMARY:'vercel-ai-test-placeholder',
    AI_KEY_zai__PRIMARY:'zai-test-placeholder',
  };
  const calls=[];
  const fetcher=async(url,init)=>{
    calls.push({url,auth:init.headers.authorization,body:JSON.parse(init.body)});
    return Response.json({
      choices:[{message:{content:'OK'}}],
      usage:{prompt_tokens:5,completion_tokens:2,total_tokens:7},
    });
  };

  const nv=await findTool('atax_inference_execute').invoke({
    providerId:'nvidia',
    alias:'PRIMARY',
    prompt:'Reply OK',
    maxTokens:32,
  },null,owner,{env,fetcher});
  assert.equal(nv.providerId,'nvidia');
  assert.equal(nv.text,'OK');
  assert.equal(calls[0].url,'https://integrate.api.nvidia.com/v1/chat/completions');
  assert.equal(calls[0].body.model,'meta/llama-3.1-8b-instruct');

  const vc=await findTool('atax_inference_execute').invoke({
    providerId:'vercel_ai',
    alias:'PRIMARY',
    prompt:'Reply OK',
    maxTokens:32,
  },null,owner,{env,fetcher});
  assert.equal(vc.providerId,'vercel_ai');
  assert.equal(vc.text,'OK');
  assert.equal(calls[1].url,'https://ai-gateway.vercel.sh/v1/chat/completions');
  assert.equal(calls[1].body.model,'google/gemini-2.5-flash-lite');

  const zai=await findTool('atax_inference_execute').invoke({
    providerId:'zai',
    alias:'PRIMARY',
    prompt:'Reply OK',
    temperature:0,
    maxTokens:32,
  },null,owner,{env,fetcher});
  assert.equal(zai.providerId,'zai');
  assert.equal(zai.text,'OK');
  assert.equal(calls[2].url,'https://api.z.ai/api/paas/v4/chat/completions');
  assert.equal(calls[2].body.model,'glm-4.7-flash');
  assert.equal(calls[2].body.temperature,0.1);
  assert.equal(calls[2].body.max_tokens,256);
  resetAccountUsage();
});

test('vercel_ai catalogue discovery filters non-language models and Gravity policy prioritizes new free providers',async()=>{
  const order=GRAVITY_DOMAIN_PROFILES.neura_inference.providerPreferenceOrder;
  assert.ok(order.includes('nvidia'));
  assert.ok(order.includes('vercel_ai'));
  assert.ok(order.includes('zai'));
  assert.ok(order.indexOf('nvidia')<order.indexOf('cerebras'));
  assert.ok(order.indexOf('vercel_ai')<order.indexOf('cerebras'));
  assert.ok(order.indexOf('zai')<order.indexOf('cerebras'));

  const fetcher=async(url)=>{
    assert.equal(url,'https://ai-gateway.vercel.sh/v1/models');
    return Response.json({
      object:'list',
      data:[
        {id:'google/gemini-2.5-flash-lite',type:'language',name:'Gemini 2.5 Flash Lite'},
        {id:'alibaba/happywan',type:'video',name:'HappyWan'},
        {id:'cohere/embed-v4.0',type:'embedding',name:'Embed v4'},
      ],
    });
  };
  const cat=await listInferenceModels(
    {provider:'vercel_ai',alias:'PRIMARY',token:'vercel-ai-test-placeholder'},
    fetcher
  );
  assert.equal(cat.catalogueStatus,'available');
  const chatModels=cat.models.filter(m=>m.chatCapable);
  assert.equal(chatModels.length,1);
  assert.equal(chatModels[0].runtimeModelId,'google/gemini-2.5-flash-lite');
});
