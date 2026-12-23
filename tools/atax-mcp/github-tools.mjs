import {resolveProviderAccount,availableAccounts,buildUnifiedAccounts,resolveUnifiedCredential} from './provider-accounts.mjs';
import {FMRL_STATUS,validateFmrlAuthorization,normalizeAccountAlias} from './fmrl-authorization.mjs';
import {hasPrVerificationReceipt} from './pr-preview-verify.mjs';
import {ensureGithubFmrlPool,configureGithubFmrlRun,releaseGithubFmrlPool} from './fmrl-pool.mjs';
import {
  classifyGravityFailure,
  defaultGravityFailoverState,
  getGravityAccountHealthRecord,
  recordGravityAccountOutcome,
} from './gravity-router.mjs';
import {
  SUPPORTED_CI_PROVIDERS,
  executeCiWithFailover,
} from './ci-allocator.mjs';
import {
  normalizeRepoDetails,
  listRepositories,
  listRepositoryBranches,
  forkRepository,
  verifyRepositoryFork,
  generateMigrationReadinessReport,
  transferRepository,
  verifyRepositoryTransfer,
} from './github-repo-management.mjs';
/** First-class GitHub/FMRL control-plane tools. No target code or credentials enter MCP results. */
// Phase 3: OWNER constant is kept as a build-time safety net for the FMRL controller
// repository path, but assertOwner() now validates against the env var rather than
// enforcing a hardcoded string identity — enabling owners with different GitHub logins
// to operate their own ATAX deployments without code changes.
const OWNER = 'dinilmusick';
const CONTROLLER = `${OWNER}/ATAX`;
const ACTIONS_WORKFLOW = 'private-repo-ci.yml';
const ACTIONS_URL = `https://api.github.com/repos/${CONTROLLER}/actions/workflows/${ACTIONS_WORKFLOW}`;
const API = 'https://api.github.com';
const NAME = /^[A-Za-z0-9._-]{1,100}$/;
const FULL_NAME = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/;
const REF = /^[0-9a-f]{40}$/;
const BRANCH_NAME = /^[A-Za-z0-9][A-Za-z0-9._\/-]{0,119}$/;
const REQUEST_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const FMRL_RECEIPT = /^(FMRL (?:coverage|direct suite|failure categories|failing gate|TypeScript codes|TypeScript locations|Skipo rule IDs|Skipo migration categories|dependency migration categories|lockfile parse cause|Frnes diagnostic state|Frnes verifier JSON|Frnes exception class|last observed nested script)|Nested failure categories|Safe error identifiers):/;
const one = (description, properties, required=[]) => ({type:'object',description,properties,required,additionalProperties:false});
const s = (description,maxLength=256)=>({type:'string',minLength:1,maxLength,description});
const tool = (name,description,scope,inputSchema,invoke,meta={})=>({name,description,scope,inputSchema,invoke,...meta});

export const githubGuide = Object.freeze({
  title:'ATAX GitHub and disposable FMRL workflows',
  canonical:'GitHub-native repo/tools remains fully supported; this MCP surface is an alternate interface to the same ATAX control plane.',
  order:[
    'Always hydrate ATAX Supabase context and current skills and claim an eligible ledger task before work.',
    'Use CI providers (CircleCI, external CI, GitHub Actions via atax_ci_run) for standard CI, lint, build, and test workloads.',
    'For tasks requiring a real local machine, shell, or CLI commands, prioritize connected online ATAX local workers (atax_compute_local_workers_list -> atax_compute_local_job_submit) FIRST to conserve GitHub Codespaces core-hours; fall back to GitHub Codespaces ONLY when no eligible online local worker is available.',
    'Use your own agent container and clone the TARGET repo there when possible; never use ATAX as a checkout workspace.',
    'Create a permanent project with atax_github_repository_create. It never creates FMRL repositories or grants CI execution.',
    'FMRL is part of Ferna (Furnace). Exhaust local workers, external CI providers (CircleCI, GitLab, Azure DevOps, Bitbucket), and direct GitHub Actions across configured accounts FIRST. Use atax_fmrl_create_run_dispose (public FMRL-* bridge) ONLY as a last-ditch effort AFTER two-stage explicit user authorization: (1) user approves FMRL fallback for the exact workload fingerprint, and (2) user explicitly selects the FMRL host account (with independent source-account authorization when private-source access uses another account).',
    'Poll atax_fmrl_get_status with the returned request_id. Dispatch acceptance is NOT an execution result. Verify controller and disposable CI result plus independent bridge deletion/404. Failed cleanup is a blocker, never success.',
    'Record the precise result and evidence in the canonical ledger; obtain a separate verifier. Do not self-verify.',
  ],
  rules:[
    'FMRL public repos contain ONLY a trusted static CI bridge; a private target is cloned only inside the FMRL ephemeral runner.',
    'Do not put private source, secrets, target SHA, private target paths or raw logs in public FMRL commits, artifacts or MCP responses.',
    'Never run target code or private checkouts in ATAX Actions, nor fall back to Agent-Workspace-1.',
    'Do not reuse one MCP operator token for worker and independent verifier; tool permissions are scope-gated.',
    'Permanent repositories and disposable FMRL have separate creation permissions; FMRL has mandatory teardown on failure as well as success.',
    'Never mistake a GitHub 403/429 rate-limit error for deletion proof; only independent 404 (plus precreation evidence) verifies cleanup.',
  ],
  auth:{
    read:'atax:github:read', permanentCreation:'atax:github:create',
    disposableExecution:'atax:fmrl:execute',
    serverSecrets:['GH_KEY_<ALIAS> (GH_TOKEN_<ALIAS> accepted for migration)'],
    serverBindings:['MCP_GITHUB_OWNER (canonical owner for FMRL)'],
  },
  lifecycle:'The FMRL control plane owns provider/account pool leasing, 48-hour rotation, dispatch, secret provisioning, log redaction, and independent pool deletion verification.',
  capabilityRouting:{
    mcpEndpoint:'atax_capabilities',
    discoverOperation:'atax_capabilities_discover',
    composeOperation:'atax_workflow_compose',
    executeOperation:'atax_workflow_execute',
    capabilityCategory:'stock',
    capabilityId:'atax-platform',
    accountDiscoveryEndpoint:'atax_provider_accounts_list',
    accountField:'account',
    preferAtaxOverGenericConnector:true,
    primaryEndpoints:['atax_github_repository_inspect','atax_github_file_get','atax_github_repositories_list','atax_github_repository_branches_list'],
    directive:'Use ATAX first-class GitHub capabilities through atax_capabilities Capability Workflows instead of generic GitHub connectors whenever ATAX provides the capability. Supply the explicit Vault account alias in input.account when multiple GitHub accounts are configured.',
  },
});

const requireEnv = (env,key) => {
  const value = String(env[key]||'').trim();
  if (!value) throw new Error(`${key} not configured`);
  return value;
};
function assertOwner(env) {
  const owner = requireEnv(env,'MCP_GITHUB_OWNER');
  if (!/^[a-zA-Z0-9-]{1,39}$/.test(owner)) throw new Error('MCP_GITHUB_OWNER is not a valid GitHub username');
  return owner;
}
function ensureName(name, permanent=false) {
  if (typeof name !== 'string' || !NAME.test(name) || name === '.' || name === '..' || name.startsWith('.'))
    throw new Error('Invalid GitHub repository name');
  if (permanent && (/^FMRL(?:-|$)/i.test(name) || /^ATAX$/i.test(name) || /^Agent-Workspace-1$/i.test(name)))
    throw new Error('Reserved repository; use the dedicated FMRL controller for disposable work');
  return name;
}
function ensureBranchName(raw) {
  const name = String(raw || '').trim().replace(/^refs\/heads\//, '');
  if (!BRANCH_NAME.test(name) || name.includes('..') || name.includes('//') || name.endsWith('/') || name.endsWith('.lock')) {
    throw new Error('Invalid GitHub branch name');
  }
  return name;
}
function parseRepo(repo, env) {
  const configuredOwner = assertOwner(env);
  const match = String(repo||'').match(FULL_NAME);
  if (!match || match[1] !== configuredOwner) throw new Error('Repository must be under the configured canonical owner');
  ensureName(match[2]);
  return `${match[1]}/${match[2]}`;
}
function controllerRepo(env) {
  return `${assertOwner(env)}/ATAX`;
}
async function githubRequest(fetcher, url, token, {method='GET',body, anonymous=false}={}) {
  if (!url.startsWith(`${API}/repos/`) && url!==`${API}/user/repos` && url!==`${API}/user`)
    throw new Error('Unsupported GitHub API endpoint');
  const headers={'accept':'application/vnd.github+json','x-github-api-version':'2022-11-28','user-agent':'atax-mcp-control-plane'};
  if (!anonymous) headers.authorization=`Bearer ${token}`;
  if (body!==undefined) headers['content-type']='application/json';
  const res=await fetcher(url,{method,headers,redirect:'manual',...(body===undefined?{}:{body:JSON.stringify(body)})});
  if (!res.ok) {
    let message='';
    try {
      const errData=await res.json();
      if (errData&&typeof errData.message==='string') message=errData.message;
    } catch {}
    return {status:res.status,ok:false,...(message?{message}:{})};
  }
  if (res.status===204) return {status:204,ok:true,data:null};
  let data;
  try {data=await res.json();}catch{throw new Error('GitHub returned invalid JSON');}
  return {status:res.status,ok:true,data};
}
function requireOk(res, context){if(!res.ok){const e=new Error(`${context} failed (HTTP ${res.status}${res.message?`: ${res.message}`:''})`);e.statusCode=res.status;throw e;}return res.data;}
async function fetchJobLogLines(fetcher,repo,jobId,token,{throwOnError=false}={}) {
  const url=`${API}/repos/${repo}/actions/jobs/${jobId}/logs`;
  try{
    let res=await fetcher(url,{method:'GET',redirect:'manual',headers:{
      accept:'application/vnd.github+json','x-github-api-version':'2022-11-28',
      'user-agent':'atax-mcp-control-plane',authorization:`Bearer ${token}`}});
    if(res.status>=300&&res.status<400){
      const loc=res.headers?.get?.('location')||'';
      if(!loc||!/^https:\/\//.test(loc)){
        if(throwOnError)throw new Error('GitHub job logs redirect location invalid');
        return [];
      }
      res=await fetcher(loc,{method:'GET',redirect:'follow',headers:{'user-agent':'atax-mcp-control-plane'}});
    }
    if(!res.ok){
      if(throwOnError)throw new Error(`GitHub job logs lookup failed (HTTP ${res.status})`);
      return [];
    }
    const text=await res.text();
    return text.split(/\r?\n/).map(raw=>raw.replace(/\x1b\[[0-9;]*[A-Za-z]/g,'').replace(/^\S+Z\s+/,'').trimEnd());
  }catch(err){
    if(throwOnError)throw err;
    return [];
  }
}
function boundedTailLines(lines,{tailLines=200,maxBytes=32768,filter=''}={}) {
  const nonEmpty=lines.filter(l=>l!==undefined&&l!==null&&l.trim()!=='');
  const needle=filter?String(filter).toLowerCase():'';
  const filtered=needle?nonEmpty.filter(l=>l.toLowerCase().includes(needle)):nonEmpty;
  const truncated=filtered.length>tailLines;
  const sliced=filtered.slice(-tailLines);
  const bounded=[];
  let totalBytes=0;
  for(let i=sliced.length-1;i>=0;i--) {
    const line=String(sliced[i]).slice(0,2000);
    if(totalBytes+line.length>maxBytes)break;
    bounded.unshift(line);
    totalBytes+=line.length+1;
  }
  return {truncated:truncated||bounded.length<sliced.length,line_count:bounded.length,lines:bounded};
}
async function jobFailureReceipts(fetcher,repo,job,token) {
  const lines=await fetchJobLogLines(fetcher,repo,job.id,token);
  const receipts=[];
  for(const raw of lines){
    const line=raw.trim();
    if(!FMRL_RECEIPT.test(line)||receipts.includes(line))continue;
    receipts.push(line.slice(0,500));
    if(receipts.length>=16)break;
  }
  return receipts;
}
async function repositoryInfo(repo,ctx,token) {
  const data=requireOk(await githubRequest(ctx.fetcher,`${API}/repos/${repo}`,token),'GitHub repository lookup');
  if (String(data.full_name||'').toLowerCase()!==repo.toLowerCase())
    throw new Error(`Repository identity mismatch: requested ${repo}, canonical ${data.full_name||'<missing>'}`);
  const normalized=normalizeRepoDetails(data,repo);
  return {
    repository:data.full_name,
    url:data.html_url,
    visibility:normalized.visibility,
    default_branch:data.default_branch,
    id:normalized.id,
    owner:normalized.owner,
    owner_id:normalized.owner_id,
    owner_type:normalized.owner_type,
    private:normalized.private,
    archived:normalized.archived,
    fork:normalized.fork,
    permissions:normalized.permissions,
  };
}
async function autoIndexCreatedRepoInHydra(env, verified, accountAlias, fetcher = fetch) {
  const supabaseUrl = String(env?.ATAX_SUPABASE_URL || env?.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const serviceKey = String(env?.ATAX_SUPABASE_SECRET_KEY || env?.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const alias = String(accountAlias || '').trim().toUpperCase();
  const fullName = String(verified?.repository || '').trim();
  const repoName = fullName.split('/').pop() || '';
  if (
    !supabaseUrl ||
    !serviceKey ||
    !fullName ||
    !repoName ||
    alias === 'DEXTRO1N1LAEVO' ||
    /^(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|[^/]+\.test)(?::\d+)?(?:\/|$)/i.test(supabaseUrl)
  ) {
    return { hydra_indexed: false };
  }
  const headers = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  const drivesResp = await fetcher(`${supabaseUrl}/rest/v1/hydra_drives?select=drive_id,owner_subject&limit=1`, { headers });
  if (!drivesResp?.ok) return { hydra_indexed: false };
  const drives = await drivesResp.json();
  const drive = Array.isArray(drives) ? drives[0] : null;
  if (!drive?.drive_id) return { hydra_indexed: false };

  const shardsResp = await fetcher(
    `${supabaseUrl}/rest/v1/hydra_shards?drive_id=eq.${encodeURIComponent(drive.drive_id)}&category=eq.git&select=shard_id,role,provider,account_alias`,
    { headers }
  );
  const shards = shardsResp?.ok ? await shardsResp.json() : [];
  const primaryShard = (Array.isArray(shards) ? shards : []).find(
    (s) => s.role === 'primary' && String(s.provider || '').toLowerCase() === 'github' && String(s.account_alias || '').toUpperCase() === alias
  );
  const mirrorShard = (Array.isArray(shards) ? shards : []).find(
    (s) => s.role === 'mirror' && String(s.provider || '').toLowerCase() === 'gitlab'
  );
  if (!primaryShard?.shard_id) return { hydra_indexed: false };

  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(fullName)));
  const checksum = Array.from(digest).map((b) => b.toString(16).padStart(2, '0')).join('');
  const slug = repoName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 48) || 'repo';
  const assetId = `hast_git_${slug}_${checksum.slice(0, 8)}`;
  const nowIso = new Date().toISOString();
  const branch = String(verified?.default_branch || 'main').trim() || 'main';
  const logicalPath = `/git/${alias}/${repoName}`;

  const insResp = await fetcher(`${supabaseUrl}/rest/v1/hydra_assets?on_conflict=drive_id,logical_path`, {
    method: 'POST',
    headers: { ...headers, Prefer: 'resolution=ignore-duplicates' },
    body: JSON.stringify({
      asset_id: assetId,
      drive_id: drive.drive_id,
      owner_subject: drive.owner_subject,
      logical_path: logicalPath,
      folder_path: `/git/${alias}`,
      filename: repoName,
      mime_type: 'application/x-git-repository',
      size_bytes: 0,
      sha256_checksum: checksum,
      classification_category: 'git',
      classification_reason: 'Auto-indexed on GitHub repository creation',
      sensitivity: 'standard',
      protection_status: 'degraded_mirror_pending',
      primary_shard_id: primaryShard.shard_id,
      primary_object_key: `${fullName}::${branch}`,
      mirror_shard_id: mirrorShard?.shard_id || null,
      metadata: {
        repository: fullName,
        provider: 'github',
        accountAlias: alias,
        visibility: verified?.visibility || 'private',
        defaultBranch: branch,
        githubRepoId: verified?.id || null,
        indexedOnCreateAt: nowIso,
      },
      created_at: nowIso,
      updated_at: nowIso,
    }),
  });
  return { hydra_indexed: Boolean(insResp?.ok), hydra_asset_id: insResp?.ok ? assetId : null };
}

async function createRepository(a,_db,p,ctx){
  const env=ctx.env;
  const selected=resolveProviderAccount(env,p,'github',a.account);
  const owner=requireOk(await githubRequest(ctx.fetcher,`${API}/user`,selected.token),'GitHub identity lookup').login;
  if(!owner||!/^[a-zA-Z0-9-]{1,39}$/.test(owner))throw new Error('Unable to verify token GitHub account');
  const name=ensureName(a.name,true);
  const token=selected.token;
  const description=a.description||'';
  const visibility=a.visibility||'private';
  const body={name,description,private:visibility==='private',auto_init:a.initialize??true};
  const result=requireOk(await githubRequest(ctx.fetcher,`${API}/user/repos`,token,{method:'POST',body}),'GitHub repository creation');
  if(result.full_name!==`${owner}/${name}`)throw new Error('Created repository owner/name mismatch');
  const verified=await repositoryInfo(result.full_name,ctx,token);
  if(verified.visibility!==visibility)throw new Error('Created repository visibility mismatch');
  const hydraFetcher = ctx.fetcher && ctx.fetcher !== globalThis.fetch ? null : globalThis.fetch;
  const hydraHook = hydraFetcher
    ? await autoIndexCreatedRepoInHydra(env, verified, selected.alias, hydraFetcher).catch(() => ({ hydra_indexed: false }))
    : { hydra_indexed: false };
  return {operation:'create_permanent_repository',account:selected.alias,...verified,verified:true,disposable:false,...hydraHook};
}
async function inspectRepository(a,_db,p,ctx){
  const selected=resolveProviderAccount(ctx.env,p,'github',a.account);
  const repo=String(a.repository||'');
  if(!FULL_NAME.test(repo))throw new Error('Invalid GitHub repository owner/name');
  return {operation:'inspect_repository',account:selected.alias,...await repositoryInfo(repo,ctx,selected.token)};
}
function validateFmrlArgs(a,env){
  const controller=controllerRepo(env);
  const match=String(a.repository||'').match(FULL_NAME);
  if(!match)throw new Error('Invalid GitHub repository');
  ensureName(match[2]);
  const repo=`${match[1]}/${match[2]}`;
  if(repo===controller)throw new Error('ATAX itself is never a CI target');
  if(!REF.test(a.ref||''))throw new Error('FMRL requires exact lowercase 40-character Git commit SHA');
  if(a.workflow!==undefined && !/^[A-Za-z0-9_.-]{1,100}\.ya?ml$/.test(a.workflow))throw new Error('Invalid target workflow file');
  return repo;
}
async function executeSkill(a,db,principal,ctx){
  const slug=String(a.slug||'').trim();
  if(!/^[a-z0-9][a-z0-9._-]{0,119}$/.test(slug)) throw new Error('Invalid skill slug');
  const spec=await db.rpc('atax_mcp_skill_executable_spec_v1',{slug_in:slug});
  if(!spec||spec.status!=='ok') throw new Error(String(spec?.code||'SKILL_EXECUTION_SPEC_UNAVAILABLE'));
  const account=String(spec.account||a.account||'').trim();
  if(spec.account && a.account && String(a.account).toUpperCase()!==String(spec.account).toUpperCase()) throw new Error('Executable skill account does not match requested GitHub account');
  const eligibleGithubAccounts=availableAccounts(ctx.env,principal,'github');
  const skillWorkload={repository:spec.repository,ref:spec.revision,mode:'skill',event:'push',workflow:'',branch:'',command:spec.command||'',runner_os:'ubuntu-latest'};
  const authCheck=validateFmrlAuthorization({
    workload:skillWorkload,
    authorization:a.fmrl_authorization||null,
    eligibleHostAccounts:eligibleGithubAccounts,
    sourceAccount:account||null,
    interactiveClient:a.interactive_client!==false,
    consumeNonce:true,
    enforceDispatchPreflight:true,
  });
  if(!authCheck.permitted){
    return {
      ok:false,
      state:authCheck.status,
      fmrl_status:authCheck.status,
      code:authCheck.code,
      requires_user_decision:authCheck.requires_user_decision,
      ...(authCheck.user_approval_received?{user_approval_received:true}:{}),
      prompt:authCheck.prompt,
      eligible_fmrl_host_accounts:authCheck.eligible_fmrl_host_accounts,
      workload_fingerprint:authCheck.workload_fingerprint,
      reason:authCheck.reason,
      fmrl_authorization:authCheck,
      execution:'not_started',
    };
  }
  const inputs={repository:spec.repository,ref:spec.revision,event:'push',workflow:'',request_id:crypto.randomUUID(),mode:'skill',branch:'',skill_command:spec.command,skill_install:spec.install||'',skill_workdir:spec.working_directory||'',skill_output:spec.output_path||''};
  const selected=resolveProviderAccount(ctx.env,principal,'github',authCheck.selected_host_account);
  const controller=controllerRepo(ctx.env);
  const actionsUrl=API+'/repos/'+controller+'/actions/workflows/'+ACTIONS_WORKFLOW;
  const res=await githubRequest(ctx.fetcher,actionsUrl+'/dispatches',selected.token,{method:'POST',body:{ref:'main',inputs}});
  requireOk(res,'Executable skill FMRL dispatch');
  return {ok:true,request_id:inputs.request_id,skill:slug,repository:spec.repository,revision:spec.revision,account:selected.alias,host_account:selected.alias,fmrl_status:FMRL_STATUS.FMRL_DISPATCH_PERMITTED,fmrl_authorization_audit:authCheck.audit,state:'dispatch_accepted_not_executed',execution:'fmrl',next_tool:'atax_fmrl_get_status'};
}
async function dispatchFmrl(a,db,principal,ctx){
  const repository=validateFmrlArgs(a,ctx.env);
  const mode=a.mode||'direct';
  const branch=String(a.branch||'').trim();
  const command=typeof a.command==='string'?a.command.trim():'';
  if(!['direct','workflow'].includes(mode)) throw new Error('Pooled FMRL supports direct or workflow execution; use the canonical repair path for lockfile writeback.');
  if(mode==='workflow'&&!a.workflow) throw new Error('Pooled workflow mode requires a target workflow file');
  if(branch&&!BRANCH_NAME.test(branch)) throw new Error('Invalid FMRL target branch');
  const runnerOs=['macos-15','macos-15-intel','macos-14'].includes(a.runner_os)?a.runner_os:'ubuntu-latest';

  // Enforce mandatory two-stage FMRL authorization BEFORE any account resolution,
  // pool provisioning, secret write, or GitHub API side effect.
  const eligibleGithubAccounts=availableAccounts(ctx.env,principal,'github');
  const workload={
    repository,
    ref:a.ref,
    mode,
    event:a.event||'push',
    workflow:a.workflow||'',
    branch,
    command,
    runner_os:runnerOs,
  };
  const explicitSourceAlias=normalizeAccountAlias(a.source_account||a.account||'');
  const authCheck=validateFmrlAuthorization({
    workload,
    authorization:a.fmrl_authorization||null,
    eligibleHostAccounts:eligibleGithubAccounts,
    sourceAccount:explicitSourceAlias||null,
    interactiveClient:a.interactive_client!==false,
    consumeNonce:true,
    enforceDispatchPreflight:true,
  });
  if(!authCheck.permitted){
    return {
      ok:false,
      state:authCheck.status,
      fmrl_status:authCheck.status,
      code:authCheck.code,
      requires_user_decision:authCheck.requires_user_decision,
      ...(authCheck.user_approval_received?{user_approval_received:true}:{}),
      prompt:authCheck.prompt,
      eligible_fmrl_host_accounts:authCheck.eligible_fmrl_host_accounts,
      workload_fingerprint:authCheck.workload_fingerprint,
      reason:authCheck.reason,
      fmrl_authorization:authCheck,
      execution:'not_started',
    };
  }
  const requestedHostAlias=normalizeAccountAlias(a.host_account||'');
  if(requestedHostAlias && requestedHostAlias!==authCheck.selected_host_account){
    return {
      ok:false,
      state:FMRL_STATUS.FMRL_AUTHORIZATION_REJECTED,
      fmrl_status:FMRL_STATUS.FMRL_AUTHORIZATION_REJECTED,
      code:'FMRL_HOST_ACCOUNT_MISMATCH',
      requires_user_decision:false,
      prompt:null,
      eligible_fmrl_host_accounts:authCheck.eligible_fmrl_host_accounts,
      workload_fingerprint:authCheck.workload_fingerprint,
      reason:`Requested host_account "${requestedHostAlias}" does not match explicitly authorized FMRL host account "${authCheck.selected_host_account}".`,
      execution:'not_started',
    };
  }
  // Never silently default host_account; use ONLY the user-selected host account from authorization.
  const hostAlias=authCheck.selected_host_account;
  const sourceAlias=authCheck.authorized_source_account||hostAlias;
  const selected=resolveProviderAccount(ctx.env,principal,'github',hostAlias);
  const sourceSelected=sourceAlias&&String(sourceAlias).toUpperCase()!==selected.alias
    ? resolveProviderAccount(ctx.env,principal,'github',sourceAlias)
    : selected;
  const cloneToken=sourceSelected.alias!==selected.alias?sourceSelected.token:null;
  const requestId=crypto.randomUUID();
  const pool=await ensureGithubFmrlPool({db,fetcher:ctx.fetcher,selected,sourceRepository:repository,purpose:mode,requestId,env:ctx.env,cloneToken,secretWriter:ctx.env.__testFmrlSecretWriter});
  try{
    await configureGithubFmrlRun({db,fetcher:ctx.fetcher,selected,pool,requestId,repository,ref:a.ref,event:a.event||'push',workflow:a.workflow||'',mode,branch,command,secretWriter:ctx.env.__testFmrlSecretWriter});
    const res=await githubRequest(ctx.fetcher,`${API}/repos/${pool.repository_full_name}/actions/workflows/fmrl-pool.yml/dispatches`,selected.token,{method:'POST',body:{ref:'main',inputs:{request_id:requestId,mode,runner_os:runnerOs}}});
    requireOk(res,'FMRL pooled workflow dispatch');
  }catch(err){
    if(pool?.pool_id){
      await releaseGithubFmrlPool({db,fetcher:ctx.fetcher,selected,poolId:pool.pool_id,requestId,repositoryFullName:pool.repository_full_name,outcome:'cancelled',checkoutCleaned:true}).catch(()=>{});
    }
    throw err;
  }
  return {ok:true,request_id:requestId,account:selected.alias,dispatched_account:selected.alias,host_account:selected.alias,source_account:sourceSelected.alias,runner_os:runnerOs,pool_repository:pool.repository_full_name,pool_expires_at:pool.expires_at,fmrl_status:FMRL_STATUS.FMRL_DISPATCH_PERMITTED,fmrl_authorization_audit:authCheck.audit,state:'dispatch_accepted_not_executed',execution:'fmrl_pooled_168h',cleanup_verified:false,next_tool:'atax_fmrl_get_status',important:'Poll until terminal. Dispatch acceptance is not execution success, and execution success is not cleanup verification.'};
}
async function getFmrlStatus(a,db,principal,ctx){
  if(!REQUEST_ID.test(a.request_id))throw new Error('Invalid FMRL correlation request_id');
  const record=await db.rpc('atax_fmrl_run_get_v1',{request_id_in:a.request_id});
  if(!record){
    const fallbackAlias=a.account?resolveProviderAccount(ctx.env,principal,'github',a.account).alias:null;
    return {request_id:a.request_id,account:fallbackAlias,state:'unknown_request',next:'Retry with the exact request_id returned by FMRL dispatch.'};
  }
  const effectiveAccount=a.account||record.account_alias;
  const selected=resolveProviderAccount(ctx.env,principal,'github',effectiveAccount);
  if(String(record.account_alias).toUpperCase()!==selected.alias)throw new Error('FMRL status account mismatch');
  const poolRepository=record.repository_full_name;
  const token=selected.token;
  let run;
  if(a.run_id!==undefined){
    run=requireOk(await githubRequest(ctx.fetcher,`${API}/repos/${poolRepository}/actions/runs/${a.run_id}`,token),'FMRL pooled run lookup');
  }else{
    const data=requireOk(await githubRequest(ctx.fetcher,`${API}/repos/${poolRepository}/actions/workflows/fmrl-pool.yml/runs?event=workflow_dispatch&per_page=100`,token),'FMRL pooled run list');
    run=(data.workflow_runs||[]).find(x=>String(x.name||x.display_title||'').includes(a.request_id));
  }
  if(!run)return {request_id:a.request_id,account:selected.alias,pool_repository:poolRepository,pool_expires_at:record.pool_expires_at,state:'awaiting_github_run_discovery',cleanup_verified:false,next:'Retry after GitHub Actions dispatch propagation.'};
  const state=run.status||'unknown';
  const terminal=state==='completed';
  let cleanupVerified=false;
  if(terminal){
    let checkoutCleaned=run.conclusion==='success';
    try{
      const jobsData=requireOk(await githubRequest(ctx.fetcher,`${API}/repos/${poolRepository}/actions/runs/${run.id}/jobs?per_page=50`,token),'FMRL pooled jobs lookup');
      const steps=(jobsData.jobs||[]).flatMap(j=>j.steps||[]);
      const cleanupStep=steps.find(s=>String(s.name||'').toLowerCase().includes('remove private checkout'));
      if(cleanupStep){checkoutCleaned=cleanupStep.conclusion==='success';}
      else if(run.conclusion==='cancelled' && steps.length===0){checkoutCleaned=true;}
    }catch{}
    cleanupVerified=checkoutCleaned;
    if(record.pool_id){
      try{
        await releaseGithubFmrlPool({db,fetcher:ctx.fetcher,selected,poolId:record.pool_id,requestId:a.request_id,repositoryFullName:poolRepository,outcome:run.conclusion||'failure',checkoutCleaned});
      }catch{}
    }
  }
  let executedStepsCount=null;
  if(terminal){
    try{
      const jobsCheck=await githubRequest(ctx.fetcher,`${API}/repos/${poolRepository}/actions/runs/${run.id}/jobs?per_page=50`,token);
      if(jobsCheck.ok){
        const allSteps=(jobsCheck.data?.jobs||[]).flatMap(j=>j.steps||[]);
        executedStepsCount=allSteps.length;
      }
    }catch{}
  }
  const actionsCancelledZeroSteps=terminal && run.conclusion==='cancelled' && executedStepsCount===0;
  const result={request_id:a.request_id,account:selected.alias,host_account:selected.alias,pool_repository:poolRepository,pool_expires_at:record.pool_expires_at,run_id:run.id,state,conclusion:run.conclusion||null,run_url:run.html_url||null,cleanup_verified:cleanupVerified,pool_lifecycle:'configurable_ttl_reuse',...(actionsCancelledZeroSteps?{actions_cancelled_zero_steps:true}:{})};
  await db.rpc('atax_fmrl_run_update_v1',{request_id_in:a.request_id,status_in:state,github_run_id_in:run.id,conclusion_in:run.conclusion||null});
  if(!terminal){result.next='Poll this tool; pooled FMRL run is not terminal.';return result;}
  result.next=run.conclusion==='success'
    ?'Persist exact CI evidence and independently verify the result.'
    :actionsCancelledZeroSteps
      ?'Host GitHub account Actions cancelled with 0 steps (likely billing/Actions disabled on host_account). Do NOT silently rotate accounts; ask the user to authorize a fresh FMRL dispatch and explicitly select another host_account.'
      :'CI failed; persist the failure as a blocker and do not claim success.';
  return result;
}
function isGithubAccountQuarantinedInGravity(alias,nowMs=Date.now()){
  const rec=getGravityAccountHealthRecord(defaultGravityFailoverState,'github',alias);
  if(!rec)return false;
  if(rec.state==='suspended'&&typeof rec.suspendedUntil==='number'&&rec.suspendedUntil>nowMs)return true;
  if(rec.state==='rate_limited'&&typeof rec.rateLimitedUntil==='number'&&rec.rateLimitedUntil>nowMs)return true;
  if((rec.state==='cooldown'||rec.state==='unhealthy')&&((typeof rec.cooldownUntil==='number'&&rec.cooldownUntil>nowMs)||(typeof rec.unhealthyUntil==='number'&&rec.unhealthyUntil>nowMs)))return true;
  return false;
}
function buildFallbackCiAccountsFromEnv(env,principal,excludeGithubAlias){
  const excluded=excludeGithubAlias?String(excludeGithubAlias).trim().toUpperCase():null;
  const supported=new Set(SUPPORTED_CI_PROVIDERS.map((s)=>String(s).toLowerCase()));
  const seen=new Set();
  const accounts=[];
  let unified=[];
  try{
    unified=buildUnifiedAccounts(env,principal)||[];
  }catch{
    unified=[];
  }
  for(const acc of unified){
    const provider=String(acc?.provider||'').trim().toLowerCase();
    const alias=String(acc?.alias||'').trim().toUpperCase();
    if(!provider||!alias||!supported.has(provider))continue;
    if(provider==='github'&&excluded&&alias===excluded)continue;
    const key=`${provider}:${alias}`;
    if(seen.has(key))continue;
    seen.add(key);
    accounts.push({provider,alias,enabled:acc.enabled!==false,health:acc.health||{state:'healthy'}});
  }
  return accounts;
}
async function dispatchWorkflow(a,_db,p,ctx){
  const selected=resolveProviderAccount(ctx.env,p,'github',a.account);
  const repo=String(a.repository||'');
  if(!FULL_NAME.test(repo))throw new Error('Invalid GitHub repository owner/name');
  const workflow=String(a.workflow||'');
  if(!/^[A-Za-z0-9_.-]{1,100}\.ya?ml$/.test(workflow)&&!/^\d+$/.test(workflow))
    throw new Error('Invalid workflow filename or ID');
  const ref=a.ref||'main';
  const strictGithubOnly=a.strict_github_only===true;
  const fallbackEnabled=!strictGithubOnly&&a.fallback_to_ci_pool!==false;
  const nowMs=Date.now();
  const fallbackAccounts=fallbackEnabled?buildFallbackCiAccountsFromEnv(ctx.env,p,selected.alias):[];
  const alreadyQuarantined=fallbackEnabled&&fallbackAccounts.length>0&&isGithubAccountQuarantinedInGravity(selected.alias,nowMs);

  let repoInfo=null;
  let primaryErr=null;
  let classified=null;

  if(!alreadyQuarantined){
    try{
      repoInfo=await repositoryInfo(repo,ctx,selected.token);
      const body={ref,inputs:a.inputs||{}};
      const url=`${API}/repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`;
      const res=await githubRequest(ctx.fetcher,url,selected.token,{method:'POST',body});
      requireOk(res,'GitHub Actions workflow dispatch');
      recordGravityAccountOutcome(defaultGravityFailoverState,'github',selected.alias,{ok:true,statusCode:res.status||204},nowMs);
      return {operation:'workflow_dispatch',account:selected.alias,repository:repo,workflow,ref,status:'dispatched',note:'Workflow dispatched successfully to GitHub Actions.'};
    }catch(err){
      primaryErr=err;
      classified=classifyGravityFailure(err,{nowMs});
      recordGravityAccountOutcome(defaultGravityFailoverState,'github',selected.alias,classified,nowMs);
      if(!fallbackEnabled||classified.failoverEligible===false||fallbackAccounts.length===0){
        throw err;
      }
    }
  }else{
    const rec=getGravityAccountHealthRecord(defaultGravityFailoverState,'github',selected.alias);
    classified={
      ok:false,
      kind:rec?.lastFailureKind||'runner_unavailable',
      failoverEligible:true,
      error:rec?.lastError||`GitHub account ${selected.alias} is quarantined in global Gravity failover state.`,
    };
  }

  const fallbackResult=await executeCiWithFailover({
    accounts:fallbackAccounts,
    request:{
      repository:repo,
      ref,
      branch:ref,
      workflow,
      pipeline_parameters:a.inputs||{},
      runner_os:a.runner_os,
      preferred_providers:Array.isArray(a.preferred_providers)?a.preferred_providers:undefined,
      visibility:repoInfo?.private?'private':'public',
      source_provider:'github',
      allow_direct_private_github_actions:true,
      interactive_client:false,
    },
    resolveCredential:(prov,alias)=>resolveUnifiedCredential(ctx.env,p,prov,alias),
    fetcher:ctx.fetcher,
    gravityFailoverState:defaultGravityFailoverState,
    nowMs,
  });

  if(fallbackResult?.ok){
    return {
      operation:'workflow_dispatch',
      status:'dispatched_via_gravity_fallback',
      fallback_used:true,
      primary_provider:'github',
      primary_account:selected.alias,
      primary_failure:classified?.error||(primaryErr instanceof Error?primaryErr.message:String(primaryErr||'GitHub Actions unavailable')),
      primary_failure_kind:classified?.kind||'provider_error',
      provider:fallbackResult.provider,
      account:fallbackResult.account,
      tier:fallbackResult.tier,
      execution_mode:fallbackResult.execution_mode,
      repository:repo,
      workflow,
      ref,
      execution:fallbackResult.execution,
      attempts:fallbackResult.attempts||[],
      note:`GitHub Actions (${selected.alias}) unavailable (${classified?.kind||'failure'}); Gravity automatically routed dispatch to ${fallbackResult.provider}:${fallbackResult.account}.`,
    };
  }

  if(primaryErr)throw primaryErr;
  throw new Error(fallbackResult?.error||fallbackResult?.reason||'GitHub Actions quarantined and no eligible CI fallback provider succeeded.');
}
async function rerunWorkflow(a,_db,p,ctx){
  const selected=resolveProviderAccount(ctx.env,p,'github',a.account);
  const repo=String(a.repository||'');
  if(!FULL_NAME.test(repo))throw new Error('Invalid GitHub repository owner/name');
  await repositoryInfo(repo,ctx,selected.token);
  if(!Number.isInteger(a.run_id)||a.run_id<1)throw new Error('Valid run_id is required');
  const failedOnly=a.failed_only!==false;
  const endpoint=failedOnly?'rerun-failed-jobs':'rerun';
  const url=`${API}/repos/${repo}/actions/runs/${a.run_id}/${endpoint}`;
  const res=await githubRequest(ctx.fetcher,url,selected.token,{method:'POST'});
  requireOk(res,'GitHub Actions workflow rerun');
  return {operation:'workflow_rerun',account:selected.alias,repository:repo,run_id:a.run_id,failed_only:failedOnly,status:'rerun_requested'};
}
async function listWorkflowRuns(a,_db,p,ctx){
  const selected=resolveProviderAccount(ctx.env,p,'github',a.account);
  const repo=String(a.repository||'');
  if(!FULL_NAME.test(repo))throw new Error('Invalid GitHub repository owner/name');
  if(a.run_id!==undefined){
    const url=`${API}/repos/${repo}/actions/runs/${a.run_id}`;
    const data=requireOk(await githubRequest(ctx.fetcher,url,selected.token),'Workflow run lookup');
    const jobsUrl=`${API}/repos/${repo}/actions/runs/${a.run_id}/jobs?per_page=50`;
    let jobs=[];
    try{
      const jobsData=requireOk(await githubRequest(ctx.fetcher,jobsUrl,selected.token),'Workflow jobs lookup');
      for(const j of (jobsData.jobs||[])){
        const entry={id:j.id,name:j.name,status:j.status,conclusion:j.conclusion,steps:(j.steps||[]).map(s=>({name:s.name,status:s.status,conclusion:s.conclusion}))};
        if(j.conclusion==='failure'){
          const logLines=await fetchJobLogLines(ctx.fetcher,repo,j.id,selected.token);
          const receipts=[];
          for(const raw of logLines){
            const line=raw.trim();
            if(!FMRL_RECEIPT.test(line)||receipts.includes(line))continue;
            receipts.push(line.slice(0,500));
            if(receipts.length>=16)break;
          }
          entry.failure_receipts=receipts;
          entry.failure_log_tail=boundedTailLines(logLines,{tailLines:80,maxBytes:8192}).lines;
        }
        jobs.push(entry);
      }
    }catch{}
    const actionsCancelledZeroSteps=data.conclusion==='failure'&&jobs.length>0&&jobs.every(j=>j.conclusion==='cancelled'&&(!Array.isArray(j.steps)||j.steps.length===0));
    if(actionsCancelledZeroSteps){
      recordGravityAccountOutcome(defaultGravityFailoverState,'github',selected.alias,{
        ok:false,
        kind:'runner_unavailable',
        statusCode:503,
        retryable:true,
        failoverEligible:true,
        suspended:false,
        authFailed:false,
        rateLimited:false,
        missingProject:false,
        cooldownMs:15*60_000,
        error:'GitHub Actions job cancelled with 0 steps (runner/billing unavailable).',
      });
    }
    return {operation:'workflow_run_detail',account:selected.alias,repository:repo,run_id:data.id,name:data.name,status:data.status,conclusion:data.conclusion,html_url:data.html_url,jobs,...(actionsCancelledZeroSteps?{actions_cancelled_zero_steps:true,gravity_failover_recorded:true}:{})};
  }
  let url=`${API}/repos/${repo}/actions/runs?per_page=15`;
  if(a.workflow)url=`${API}/repos/${repo}/actions/workflows/${encodeURIComponent(a.workflow)}/runs?per_page=15`;
  if(a.status)url+=`&status=${encodeURIComponent(a.status)}`;
  const data=requireOk(await githubRequest(ctx.fetcher,url,selected.token),'Workflow runs list');
  const runs=(data.workflow_runs||[]).map(r=>({id:r.id,name:r.name,event:r.event,status:r.status,conclusion:r.conclusion,head_sha:r.head_sha,head_branch:r.head_branch,html_url:r.html_url,created_at:r.created_at}));
  return {operation:'workflow_runs_list',account:selected.alias,repository:repo,runs};
}
async function getJobLogs(a,_db,p,ctx){
  const selected=resolveProviderAccount(ctx.env,p,'github',a.account);
  const repo=String(a.repository||'');
  if(!FULL_NAME.test(repo))throw new Error('Invalid GitHub repository owner/name');
  if(!Number.isInteger(a.job_id)||a.job_id<1)throw new Error('Valid job_id is required');
  const lines=await fetchJobLogLines(ctx.fetcher,repo,a.job_id,selected.token,{throwOnError:true});
  const bounded=boundedTailLines(lines,{tailLines:a.tail_lines??200,maxBytes:32768,filter:a.filter||''});
  return {operation:'github_job_logs_get',account:selected.alias,repository:repo,job_id:a.job_id,...bounded};
}
async function getCheckRuns(a,_db,p,ctx){
  const selected=resolveProviderAccount(ctx.env,p,'github',a.account);
  const repo=String(a.repository||'');
  if(!FULL_NAME.test(repo))throw new Error('Invalid GitHub repository owner/name');
  const ref=encodeURIComponent(String(a.ref||''));
  if(!ref)throw new Error('Git commit ref or branch name is required');
  const url=`${API}/repos/${repo}/commits/${ref}/check-runs?per_page=30`;
  const data=requireOk(await githubRequest(ctx.fetcher,url,selected.token),'Check runs lookup');
  const check_runs=(data.check_runs||[]).map(cr=>({id:cr.id,name:cr.name,status:cr.status,conclusion:cr.conclusion,started_at:cr.started_at,completed_at:cr.completed_at,html_url:cr.html_url,output_title:cr.output?.title||null,output_summary:cr.output?.summary?String(cr.output.summary).slice(0,1000):null}));
  return {operation:'check_runs',account:selected.alias,repository:repo,ref:a.ref,total_count:data.total_count??check_runs.length,check_runs};
}
async function getFile(a,_db,p,ctx){
  const selected=resolveProviderAccount(ctx.env,p,'github',a.account);
  const repo=String(a.repository||'');
  if(!FULL_NAME.test(repo))throw new Error('Invalid GitHub repository owner/name');
  const rawPath=String(a.path||'').trim();
  if(!rawPath)throw new Error('File path required');
  const path=(rawPath==='.'||rawPath==='/')?'':rawPath.replace(/^\/+/,'');
  let url=path?`${API}/repos/${repo}/contents/${encodeURI(path)}`:`${API}/repos/${repo}/contents`;
  if(a.ref)url+=`?ref=${encodeURIComponent(a.ref)}`;
  const data=requireOk(await githubRequest(ctx.fetcher,url,selected.token),'GitHub file get');
  if(Array.isArray(data)){
    return {operation:'directory_listing',account:selected.alias,repository:repo,path:path||'.',entries:data.map(item=>({name:item.name,path:item.path,type:item.type,size:item.size}))};
  }
  if(data.type!=='file')throw new Error('Target path is not a regular file');
  let content='';
  if(data.content&&data.encoding==='base64'){
    content=Buffer.from(data.content,'base64').toString('utf8');
  }
  return {operation:'file_get',account:selected.alias,repository:repo,path:data.path,sha:data.sha,size:data.size,content};
}
async function putFile(a,_db,p,ctx){
  const selected=resolveProviderAccount(ctx.env,p,'github',a.account);
  const repo=String(a.repository||'');
  if(!FULL_NAME.test(repo))throw new Error('Invalid GitHub repository owner/name');
  const path=String(a.path||'').replace(/^\/+/,'');
  if(!path)throw new Error('File path required');
  const message=String(a.message||'').trim();
  if(!message)throw new Error('Commit message is required');
  const content=String(a.content??'');
  if (path.startsWith('.github/workflows/')) return putFileGitData(a,_db,p,ctx);
  const base64Content=Buffer.from(content,'utf8').toString('base64');
  const body={message,content:base64Content,...(a.branch?{branch:a.branch}:{}),...(a.sha?{sha:a.sha}:{})};
  const url=`${API}/repos/${repo}/contents/${encodeURI(path)}`;
  const data=requireOk(await githubRequest(ctx.fetcher,url,selected.token,{method:'PUT',body}),'GitHub file put');
  return {operation:'file_put',account:selected.alias,repository:repo,path,commit_sha:data.commit?.sha,commit_url:data.commit?.html_url,content_sha:data.content?.sha};
}
async function patchFile(a,_db,p,ctx){
  const selected=resolveProviderAccount(ctx.env,p,'github',a.account);
  const repo=String(a.repository||'');
  if(!FULL_NAME.test(repo))throw new Error('Invalid GitHub repository owner/name');
  const path=String(a.path||'').replace(/^\/+/,'');
  if(!path)throw new Error('File path required');
  const message=String(a.message||'').trim();
  if(!message)throw new Error('Commit message is required');
  if(!Array.isArray(a.edits)||a.edits.length===0)throw new Error('At least one edit is required');
  let getUrl=`${API}/repos/${repo}/contents/${encodeURI(path)}`;
  if(a.branch)getUrl+=`?ref=${encodeURIComponent(a.branch)}`;
  const fileData=requireOk(await githubRequest(ctx.fetcher,getUrl,selected.token),'GitHub file lookup');
  if(Array.isArray(fileData)||fileData.type!=='file'||fileData.encoding!=='base64'||!fileData.sha)
    throw new Error('Target path is not a regular text file');
  let content=Buffer.from(fileData.content||'','base64').toString('utf8');
  for(const edit of a.edits){
    const search=edit?.search;
    const replace=edit?.replace;
    if(typeof search!=='string'||search.length===0||typeof replace!=='string')
      throw new Error('Each edit requires a non-empty search string and string replace');
    const first=content.indexOf(search);
    if(first===-1)throw new Error('Edit search string not found in file. Re-read the file via atax_github_file_get before patching it.');
    if(content.indexOf(search,first+1)!==-1)
      throw new Error('Edit search string matched multiple locations; provide a more specific search string');
    content=content.slice(0,first)+replace+content.slice(first+search.length);
  }
  const putRes=await putFile({...a,path,content,sha:fileData.sha},_db,p,ctx);
  return {...putRes,operation:'file_patch',edits_applied:a.edits.length};
}

async function putFileGitData(a,_db,p,ctx){
  const selected=resolveProviderAccount(ctx.env,p,'github',a.account);
  const repo=String(a.repository||'');
  if(!FULL_NAME.test(repo))throw new Error('Invalid GitHub repository owner/name');
  const path=String(a.path||'').replace(/^\\+/,'');
  if(!path)throw new Error('File path required');
  const message=String(a.message||'').trim();
  if(!message)throw new Error('Commit message is required');
  const branch=ensureBranchName(a.branch||'main');
  const expected=a.expected_head?String(a.expected_head).trim():'';
  if(expected && !REF.test(expected))throw new Error('expected_head must be a 40-character lowercase commit SHA');
  const headData=requireOk(await githubRequest(ctx.fetcher,`${API}/repos/${repo}/git/ref/heads/${encodeURIComponent(branch)}`,selected.token),'GitHub branch lookup');
  const currentHead=String(headData.object?.sha||'');
  if(!REF.test(currentHead))throw new Error('Unable to resolve current branch head');
  if(expected && expected!==currentHead)throw new Error('Branch head changed; refusing non-fast-forward write');
  const commitData=requireOk(await githubRequest(ctx.fetcher,`${API}/repos/${repo}/git/commits/${currentHead}`,selected.token),'GitHub commit lookup');
  const blobData=requireOk(await githubRequest(ctx.fetcher,`${API}/repos/${repo}/git/blobs`,selected.token,{method:'POST',body:{
    content:Buffer.from(String(a.content??''),'utf8').toString('base64'),
    encoding:'base64'
  }}),'GitHub blob creation');
  const treeData=requireOk(await githubRequest(ctx.fetcher,`${API}/repos/${repo}/git/trees`,selected.token,{method:'POST',body:{
    base_tree:commitData.tree.sha,
    tree:[{path,mode:'100644',type:'blob',sha:blobData.sha}]
  }}),'GitHub tree creation');
  const newCommit=requireOk(await githubRequest(ctx.fetcher,`${API}/repos/${repo}/git/commits`,selected.token,{method:'POST',body:{
    message,
    tree:treeData.sha,
    parents:[currentHead]
  }}),'GitHub commit creation');
  const updated=requireOk(await githubRequest(ctx.fetcher,`${API}/repos/${repo}/git/refs/heads/${encodeURIComponent(branch)}`,selected.token,{method:'PATCH',body:{sha:newCommit.sha,force:false}}),'GitHub branch update');
  return {operation:'file_put_gitdata',account:selected.alias,repository:repo,path,branch,previous_head:currentHead,commit_sha:newCommit.sha,commit_url:newCommit.html_url||null,ref:updated.ref};
}

async function deleteFile(a,_db,p,ctx){
  const selected=resolveProviderAccount(ctx.env,p,'github',a.account);
  const repo=String(a.repository||'');
  if(!FULL_NAME.test(repo))throw new Error('Invalid GitHub repository owner/name');
  const path=String(a.path||'').replace(/^\/+/,'');
  if(!path)throw new Error('File path required');
  const message=String(a.message||'').trim();
  if(!message)throw new Error('Commit message is required');
  if(!REF.test(String(a.sha||'')))throw new Error('Valid 40-character blob SHA is required');
  const body={message,sha:a.sha,...(a.branch?{branch:a.branch}:{})};
  const url=`${API}/repos/${repo}/contents/${encodeURI(path)}`;
  const data=requireOk(await githubRequest(ctx.fetcher,url,selected.token,{method:'DELETE',body}),'GitHub file delete');
  return {operation:'file_delete',account:selected.alias,repository:repo,path,commit_sha:data.commit?.sha,commit_url:data.commit?.html_url};
}
async function createBranch(a,_db,p,ctx){
  const selected=resolveProviderAccount(ctx.env,p,'github',a.account);
  const repo=String(a.repository||'');
  if(!FULL_NAME.test(repo))throw new Error('Invalid GitHub repository owner/name');
  const branch=ensureBranchName(a.branch);
  let sha=a.sha?String(a.sha).trim():'';
  const base=a.base?ensureBranchName(a.base):'main';
  if(sha){
    if(!REF.test(sha))throw new Error('Commit SHA must be a 40-character lowercase hex SHA');
  } else {
    const refUrl=`${API}/repos/${repo}/git/ref/heads/${encodeURIComponent(base)}`;
    const refData=requireOk(await githubRequest(ctx.fetcher,refUrl,selected.token),'GitHub base branch lookup');
    sha=String(refData.object?.sha||'');
    if(!REF.test(sha))throw new Error('Unable to resolve base branch commit SHA');
  }
  const createUrl=`${API}/repos/${repo}/git/refs`;
  const created=requireOk(await githubRequest(ctx.fetcher,createUrl,selected.token,{
    method:'POST',body:{ref:`refs/heads/${branch}`,sha},
  }),'GitHub branch creation');
  return {operation:'branch_create',account:selected.alias,repository:repo,branch,base:a.sha?null:base,sha,ref:created.ref};
}
async function deleteBranch(a,_db,p,ctx){
  const selected=resolveProviderAccount(ctx.env,p,'github',a.account);
  const repo=String(a.repository||'');
  if(!FULL_NAME.test(repo))throw new Error('Invalid GitHub repository owner/name');
  const branch=ensureBranchName(a.branch);
  if(branch==='main'||branch==='master')throw new Error('Refusing to delete protected default branch');
  const info=await repositoryInfo(repo,ctx,selected.token);
  if(branch===info.default_branch)throw new Error('Refusing to delete repository default branch');
  const url=`${API}/repos/${repo}/git/refs/heads/${encodeURIComponent(branch)}`;
  requireOk(await githubRequest(ctx.fetcher,url,selected.token,{method:'DELETE'}),'GitHub branch deletion');
  return {operation:'branch_delete',account:selected.alias,repository:repo,branch,deleted:true};
}
async function mergeBranches(a,_db,p,ctx){
  const selected=resolveProviderAccount(ctx.env,p,'github',a.account);
  const repo=String(a.repository||'');
  if(!FULL_NAME.test(repo))throw new Error('Invalid GitHub repository owner/name');
  const base=ensureBranchName(a.base);
  const head=String(a.head||'').trim();
  if(!head)throw new Error('Head branch or commit SHA is required');
  const commit_message=(a.message&&String(a.message).trim())||`Merge ${head} into ${base}`;
  const mergeRes=await githubRequest(ctx.fetcher,`${API}/repos/${repo}/merges`,selected.token,{method:'POST',body:{base,head,commit_message}});
  if(mergeRes.status===204){
    return {operation:'branch_merge',account:selected.alias,repository:repo,base,head,merged:true,sha:null,message:'Base branch already contains head'};
  }
  if(mergeRes.ok){
    return {operation:'branch_merge',account:selected.alias,repository:repo,base,head,merged:true,sha:mergeRes.data?.sha||null,message:mergeRes.data?.commit?.message||commit_message};
  }
  const resolved=a.resolved_files&&typeof a.resolved_files==='object'&&!Array.isArray(a.resolved_files)?Object.entries(a.resolved_files):[];
  if(mergeRes.status!==409||resolved.length===0){
    throw new Error(`GitHub branch merge failed (HTTP ${mergeRes.status}${mergeRes.message?`: ${mergeRes.message}`:''})`);
  }
  const baseRef=requireOk(await githubRequest(ctx.fetcher,`${API}/repos/${repo}/git/ref/heads/${encodeURIComponent(base)}`,selected.token),'GitHub base branch lookup');
  const baseSha=String(baseRef.object?.sha||'');
  if(!REF.test(baseSha))throw new Error('Unable to resolve base branch head');
  let headSha=head;
  if(!REF.test(headSha)){
    const headBranch=ensureBranchName(head);
    const headRef=requireOk(await githubRequest(ctx.fetcher,`${API}/repos/${repo}/git/ref/heads/${encodeURIComponent(headBranch)}`,selected.token),'GitHub head branch lookup');
    headSha=String(headRef.object?.sha||'');
  }
  if(!REF.test(headSha))throw new Error('Unable to resolve head commit SHA');
  const baseCommit=requireOk(await githubRequest(ctx.fetcher,`${API}/repos/${repo}/git/commits/${baseSha}`,selected.token),'GitHub base commit lookup');
  const treeEntries=[];
  for(const [rawPath,content] of resolved){
    const path=String(rawPath||'').replace(/^\/+/,'');
    if(!path||typeof content!=='string')throw new Error('Each resolved_files entry must map a file path to UTF-8 string content');
    const blob=requireOk(await githubRequest(ctx.fetcher,`${API}/repos/${repo}/git/blobs`,selected.token,{method:'POST',body:{
      content:Buffer.from(content,'utf8').toString('base64'),
      encoding:'base64',
    }}),'GitHub blob creation');
    treeEntries.push({path,mode:'100644',type:'blob',sha:blob.sha});
  }
  const treeData=requireOk(await githubRequest(ctx.fetcher,`${API}/repos/${repo}/git/trees`,selected.token,{method:'POST',body:{
    base_tree:baseCommit.tree.sha,
    tree:treeEntries,
  }}),'GitHub merge tree creation');
  const newCommit=requireOk(await githubRequest(ctx.fetcher,`${API}/repos/${repo}/git/commits`,selected.token,{method:'POST',body:{
    message:commit_message,
    tree:treeData.sha,
    parents:[baseSha,headSha],
  }}),'GitHub merge commit creation');
  const updated=requireOk(await githubRequest(ctx.fetcher,`${API}/repos/${repo}/git/refs/heads/${encodeURIComponent(base)}`,selected.token,{method:'PATCH',body:{sha:newCommit.sha,force:false}}),'GitHub branch update');
  return {operation:'branch_merge',account:selected.alias,repository:repo,base,head,merged:true,sha:newCommit.sha,parents:[baseSha,headSha],ref:updated.ref,message:commit_message};
}
async function createPullRequest(a,_db,p,ctx){
  const selected=resolveProviderAccount(ctx.env,p,'github',a.account);
  const repo=String(a.repository||'');
  if(!FULL_NAME.test(repo))throw new Error('Invalid GitHub repository owner/name');
  const title=String(a.title||'').trim();
  if(!title)throw new Error('Pull request title required');
  const head=String(a.head||'').trim();
  if(!head)throw new Error('Head branch required');
  const base=String(a.base||'main').trim();
  const body={title,head,base,body:a.body||''};
  const url=`${API}/repos/${repo}/pulls`;
  const data=requireOk(await githubRequest(ctx.fetcher,url,selected.token,{method:'POST',body}),'GitHub pull request creation');
  return {operation:'pull_request_create',account:selected.alias,repository:repo,number:data.number,title:data.title,url:data.html_url,state:data.state};
}
async function updatePullRequestDescription(a,_db,p,ctx){
  const selected=resolveProviderAccount(ctx.env,p,'github',a.account);
  const repo=String(a.repository||'');
  if(!FULL_NAME.test(repo))throw new Error('Invalid GitHub repository owner/name');
  if(!Number.isInteger(a.pull_number)||a.pull_number<1)throw new Error('Valid pull_number is required');
  const requestedBody=String(a.body??'');
  if(requestedBody.length>20000)throw new Error('Pull request description exceeds 20000 characters');
  const mode=String(a.mode||'replace');
  if(!['replace','append','prepend'].includes(mode))throw new Error('Invalid description update mode');
  const url=`${API}/repos/${repo}/pulls/${a.pull_number}`;
  const current=requireOk(await githubRequest(ctx.fetcher,url,selected.token),'GitHub pull request lookup');
  if(current.state!=='open')throw new Error(`Pull request #${a.pull_number} is not open`);
  const currentHead=String(current.head?.sha||'');
  if(a.expected_head_sha!==undefined && String(a.expected_head_sha).trim()!==currentHead)
    throw new Error('Pull request head SHA mismatch');
  const currentBody=String(current.body||'');
  const body=mode==='append'
    ? (currentBody ? `${currentBody}\\n\\n${requestedBody}` : requestedBody)
    : mode==='prepend'
      ? (requestedBody ? `${requestedBody}\\n\\n${currentBody}` : currentBody)
      : requestedBody;
  if(body.length>20000)throw new Error('Resulting pull request description exceeds 20000 characters');
  const updated=requireOk(await githubRequest(ctx.fetcher,url,selected.token,{method:'PATCH',body:{body}}),'GitHub pull request description update');
  return {
    operation:'pull_request_description_update',
    account:selected.alias,
    repository:repo,
    pull_number:a.pull_number,
    mode,
    url:updated.html_url,
    head_sha:String(updated.head?.sha||currentHead),
    description_length:String(updated.body||'').length,
  };
}
async function listPullRequests(a,_db,p,ctx){
  const selected=resolveProviderAccount(ctx.env,p,'github',a.account);
  const repo=String(a.repository||'');
  if(!FULL_NAME.test(repo))throw new Error('Invalid GitHub repository owner/name');
  const state=a.state||'open';
  const url=`${API}/repos/${repo}/pulls?state=${encodeURIComponent(state)}&per_page=30`;
  const data=requireOk(await githubRequest(ctx.fetcher,url,selected.token),'GitHub pull request list');
  const pull_requests=(Array.isArray(data)?data:[]).map(pr=>({
    number:pr.number,title:pr.title,state:pr.state,draft:Boolean(pr.draft),
    head:pr.head?.ref,head_sha:pr.head?.sha,base:pr.base?.ref,url:pr.html_url,
  }));
  return {operation:'pull_request_list',account:selected.alias,repository:repo,state,pull_requests};
}
async function mergePullRequest(a,_db,p,ctx){
  const selected=resolveProviderAccount(ctx.env,p,'github',a.account);
  const repo=String(a.repository||'');
  if(!FULL_NAME.test(repo))throw new Error('Invalid GitHub repository owner/name');
  if(!Number.isInteger(a.pull_number)||a.pull_number<1)throw new Error('Valid pull_number is required');
  if(a.require_functional_verification){
    const prMeta=requireOk(await githubRequest(ctx.fetcher,`${API}/repos/${repo}/pulls/${a.pull_number}`,selected.token),'GitHub pull request lookup');
    const headSha=a.sha?String(a.sha).trim():String(prMeta.head?.sha||'').trim();
    const check=await hasPrVerificationReceipt(ctx.fetcher,selected.token,repo,a.pull_number,headSha);
    if(!check.verified){
      throw new Error(`Merge blocked by PR functional verification gate: ${check.reason}`);
    }
  }
  const merge_method=a.merge_method||'squash';
  const body={
    merge_method,
    ...(a.commit_title?{commit_title:String(a.commit_title).trim()}:{}),
    ...(a.sha?{sha:String(a.sha).trim()}:{}),
  };
  const url=`${API}/repos/${repo}/pulls/${a.pull_number}/merge`;
  const res=await githubRequest(ctx.fetcher,url,selected.token,{method:'PUT',body});
  if(res.ok){
    const data=res.data||{};
    return {operation:'pull_request_merge',account:selected.alias,repository:repo,pull_number:a.pull_number,merged:Boolean(data.merged),sha:data.sha,message:data.message};
  }
  if(res.status!==403&&res.status!==405){
    throw new Error(`GitHub pull request merge failed (HTTP ${res.status}${res.message?`: ${res.message}`:''})`);
  }
  const pr=requireOk(await githubRequest(ctx.fetcher,`${API}/repos/${repo}/pulls/${a.pull_number}`,selected.token),'GitHub pull request lookup');
  if(pr.state!=='open')throw new Error(`Pull request #${a.pull_number} is not open`);
  if(a.sha&&pr.head?.sha!==String(a.sha).trim())throw new Error('Pull request head SHA mismatch');
  const base=String(pr.base?.ref||'').trim();
  const head=String(pr.head?.sha||pr.head?.ref||'').trim();
  if(!base||!head)throw new Error('Pull request missing base or head ref');
  const commit_message=a.commit_title?String(a.commit_title).trim():`${pr.title||`Merge pull request #${a.pull_number}`} (#${a.pull_number})`;
  const mergeRes=await githubRequest(ctx.fetcher,`${API}/repos/${repo}/merges`,selected.token,{method:'POST',body:{base,head,commit_message}});
  if(mergeRes.status===204){
    return {operation:'pull_request_merge',account:selected.alias,repository:repo,pull_number:a.pull_number,merged:true,sha:pr.head?.sha||null,message:'Base branch already contains pull request head',fallback:'branch_merge'};
  }
  const mergeData=requireOk(mergeRes,'GitHub branch merge fallback');
  return {operation:'pull_request_merge',account:selected.alias,repository:repo,pull_number:a.pull_number,merged:true,sha:mergeData.sha,message:mergeData.commit?.message||commit_message,fallback:'branch_merge'};
}
export const githubTools=[
  tool('atax_github_workflows_guide',
    'READ FIRST for GitHub work: choose permanent repository vs disposable FMRL; container-first workflow, security rules, mandatory cleanup and evidence. No credentials are exposed.',
    'atax:read',one('GitHub operations guide',{}),()=>githubGuide),
  tool('atax_github_repository_inspect',
    'Inspect a private or public GitHub repository (metadata, visibility, default branch, head SHA) via ATAX Vault-backed credentials without exposing tokens. Prefer this first-class ATAX capability over generic GitHub connectors.',
    'atax:github:read',one('Inspect a private or public GitHub repository',{repository:s('GitHub owner/name repository (private or public, e.g. dinilsmobileapps/atax-remote-android)',205),account:{type:'string',maxLength:48,description:'GitHub Vault account alias (GH_KEY_<ALIAS>, e.g. RICHARDNALLASOPARA). Required when multiple GitHub accounts are configured; discover aliases via atax_provider_accounts_list.'}},['repository']),inspectRepository,{
      discoveryKeywords:['github','repo','repository','private','private repo','inspect','metadata','source code','codebase','default branch','visibility','owner'],
      examples:[
        {
          summary:'Inspect a private GitHub repository using an explicit Vault account alias',
          input:{repository:'owner/private-repo',account:'ACCOUNT_ALIAS'},
          workflowNode:{
            id:'inspect_repo',
            kind:'capability_endpoint',
            capabilityCategory:'stock',
            capabilityId:'atax-platform',
            endpointId:'atax_github_repository_inspect',
            input:{repository:'owner/private-repo',account:'ACCOUNT_ALIAS'},
          },
        },
      ],
    }),
  tool('atax_github_repository_create',
    'CREATE A PERMANENT GitHub repository using the existing ATAX GitHub repository-lifecycle contract. Defaults PRIVATE, README initialised, verifies created owner/visibility. Prompt the user for a repository name first (or pick a clean, tasteful name if none is given) — never prefix repo names with ATAX module names like ferna-, terra-, or hydra-. Never use for FMRL; separate scope atax:github:create.',
    'atax:github:create',one('Permanent GitHub repository',{name:s('New repository name (prompt user first or pick a tasteful name; NEVER prefix with ferna-, terra-, hydra-, FMRL-*, or ATAX)',100),account:{type:'string',maxLength:48,description:'Named GH_KEY_<ALIAS> credential; omit when exactly one is available'},description:{type:'string',maxLength:300,description:'Public description; must contain no credentials or private content'},visibility:{type:'string',enum:['private','public'],description:'Defaults to private'},initialize:{type:'boolean',description:'Initialize repository with README (default true)'}},['name']),createRepository),
  tool('atax_github_repository_fork',
    'Create an official GitHub fork of an upstream repository under the explicitly authenticated personal GitHub account. Uses GitHub fork-network semantics, handles asynchronous creation, and verifies owner, parent, visibility, default branch and head SHAs. A pending response is not success.',
    'atax:github:create',one('Fork upstream repository',{repository:s('Upstream GitHub owner/name repository',205),account:s('Explicit GH_KEY_<ALIAS> destination account alias',48),wait_seconds:{type:'integer',minimum:1,maximum:60,description:'Maximum seconds to wait for GitHub fork creation (default 30)'}},['repository','account']),forkRepository),
  tool('atax_github_repository_fork_verify',
    'Independently verify an upstream repository fork under the explicitly authenticated personal GitHub account, including the GitHub parent relationship and default-branch head SHAs.',
    'atax:github:read',one('Verify upstream repository fork',{repository:s('Upstream GitHub owner/name repository',205),account:s('Explicit GH_KEY_<ALIAS> destination account alias',48)},['repository','account']),verifyRepositoryFork),
  tool('atax_fmrl_create_run_dispose',
    'DISPOSABLE PRIVATE-TARGET CI LAST-RESORT FALLBACK (CONFIRMATION REQUIRED). Never activate automatically. Exhaust local runtime, external CI, and permitted GitHub Actions first. Requires two-stage explicit user authorization bound to the exact workload fingerprint: (1) explicit user approval, and (2) explicit selection of the FMRL host_account (never defaulted, reused, or rotated) plus independent source_account authorization when distinct. Returns structured fmrl_decision_required / fmrl_account_selection_required / fmrl_authorization_rejected when unauthorized, or request_id when permitted. Poll atax_fmrl_get_status and independently verify cleanup. Requires atax:fmrl:execute scope.',
    'atax:fmrl:execute',one('Dispatch FMRL remote CI',{repository:s('Private repository owner/name under the canonical owner (NOT ATAX)',205),ref:s('Exact 40-character lowercase target commit SHA',40),account:{type:'string',maxLength:48,description:'Optional source GitHub account alias (NEVER used as an implicit FMRL host_account default)'},event:{type:'string',enum:['push','pull_request','workflow_dispatch'],description:'Target event; default push'},workflow:{type:'string',maxLength:105,description:'Optional workflow filename ending .yml or .yaml'},mode:{type:'string',enum:['direct','workflow','repair','artifact'],description:'Optional FMRL execution mode; default direct'},branch:{type:'string',maxLength:180,description:'Target PR head branch (required for repair and artifact modes)'},host_account:{type:'string',maxLength:48,description:'Explicitly user-selected GitHub account alias that hosts/runs the disposable FMRL infrastructure (must match fmrl_authorization.selected_host_account; never silently defaulted)'},source_account:{type:'string',maxLength:48,description:'Optional GitHub account alias with read/clone access to the private target repository (requires independent authorization when distinct from host_account)'},command:{type:'string',maxLength:4000,description:'Optional secret-bound shell command to run inside the cloned target repository in direct mode'},runner_os:{type:'string',enum:['ubuntu-latest','macos-15','macos-15-intel','macos-14'],description:'Optional FMRL runner OS; default ubuntu-latest (macos-15, macos-15-intel, macos-14 allowed for macOS builds)'},interactive_client:{type:'boolean',description:'Set false for non-interactive MCP clients (fails closed without dispatching FMRL)'},fmrl_authorization:{type:'object',description:'Workload-bound, non-replayable two-stage FMRL user authorization envelope (decision, approval_id, workload_fingerprint, expires_at, selected_host_account, optional source_account_authorization)'}},['repository','ref']),dispatchFmrl,{confirmationRequired:true}),
  tool('atax_skill_execute', 'Execute a published executable skill in a disposable FMRL workspace (CONFIRMATION REQUIRED). Requires valid workload-bound two-stage FMRL user authorization and explicit host account selection before dispatch.', 'atax:fmrl:execute', one('Execute executable skill',{slug:s('Published skill slug',120),account:{type:'string',maxLength:48,description:'Optional named GH_KEY_<ALIAS> source credential; must match the skill manifest when the skill pins one'},interactive_client:{type:'boolean',description:'Set false for non-interactive MCP clients (fails closed)'},fmrl_authorization:{type:'object',description:'Workload-bound, non-replayable two-stage FMRL user authorization envelope'}},['slug']),executeSkill,{confirmationRequired:true}),
  tool('atax_fmrl_get_status',
    'POLL one FMRL controller dispatch by correlation request_id until terminal. Reports exact controller result, confirms provisioning+cleanup steps, independently reads the public bridge for HTTP 404, and BLOCKS acceptance without verified deletion. Never infer CI success from dispatch acceptance.',
    'atax:fmrl:execute',one('FMRL status',{request_id:s('Correlation ID returned by atax_fmrl_create_run_dispose',36),account:{type:'string',maxLength:48,description:'Same GitHub account used for dispatch'},dispatched_account:{type:'string',maxLength:48,description:'Optional dispatched_account returned by atax_fmrl_create_run_dispose to enforce account consistency'},run_id:{type:'integer',minimum:1,maximum:9007199254740991,description:'Optional known exact controller GitHub Actions run ID (for >100 recent runs)'}},['request_id']),getFmrlStatus),
  tool('atax_github_workflow_dispatch',
    'Dispatch a GitHub Actions workflow for a public or private repository, with automatic global Gravity failover to other eligible CI services (CircleCI, Buildkite, Semaphore, AppVeyor, GitLab, Bitbucket, Azure DevOps) when GitHub Actions fails or is quarantined (set strict_github_only=true to disable fallback).',
    'atax:github:create',one('Workflow dispatch',{repository:s('GitHub owner/name repository',205),workflow:s('Workflow filename (e.g. lint.yml, build.yml) or ID',100),ref:s('Git branch or commit SHA (default main)',120),inputs:{type:'object',description:'Optional workflow inputs object'},account:{type:'string',maxLength:48,description:'Named GH_KEY_<ALIAS> credential'},strict_github_only:{type:'boolean',description:'Disable automatic Gravity failover to other CI services on GitHub failure (default false)'},fallback_to_ci_pool:{type:'boolean',description:'Enable automatic Gravity failover to other CI services when GitHub fails or is quarantined (default true)'},preferred_providers:{type:'array',items:{type:'string'},description:'Optional ordered list of preferred fallback CI providers'},runner_os:s('Optional target runner OS (e.g. macos-15, ubuntu-latest)',64)},['repository','workflow']),dispatchWorkflow),
  tool('atax_github_workflow_rerun',
    'Re-run a GitHub Actions workflow for a public or private repository directly (preferred over disposable public FMRL-* bridge to protect GitHub accounts from create/clone/delete flags).',
    'atax:github:create',one('Workflow rerun',{repository:s('GitHub owner/name repository',205),run_id:{type:'integer',minimum:1,maximum:9007199254740991,description:'GitHub Actions workflow run ID'},failed_only:{type:'boolean',description:'Re-run only failed jobs (default true)'},account:{type:'string',maxLength:48,description:'Named GH_KEY_<ALIAS> credential'}},['repository','run_id']),rerunWorkflow),
  tool('atax_github_workflow_runs',
    'List or inspect GitHub Actions workflow runs for a repository, reporting execution status, conclusion (success, failure), jobs, steps, failure_receipts and failure_log_tail for failed jobs, and URL.',
    'atax:github:read',one('Workflow runs lookup',{repository:s('GitHub owner/name repository',205),workflow:s('Optional workflow filename filter (e.g. ci.yml, lint.yml)',100),run_id:{type:'integer',minimum:1,maximum:9007199254740991,description:'Optional exact run ID to inspect in detail'},status:s('Optional status filter (e.g. completed, in_progress, queued)',50),account:{type:'string',maxLength:48,description:'Named GH_KEY_<ALIAS> credential'}},['repository']),listWorkflowRuns),
  tool('atax_github_job_logs_get',
    'Read bounded, ANSI-stripped step logs for a GitHub Actions job_id without needing a browser.',
    'atax:github:read',one('Job logs lookup',{repository:s('GitHub owner/name repository',205),job_id:{type:'integer',minimum:1,maximum:9007199254740991,description:'GitHub Actions job ID'},tail_lines:{type:'integer',minimum:1,maximum:500,description:'Number of trailing non-empty lines to return (default 200)'},filter:{type:'string',maxLength:200,description:'Optional case-insensitive substring filter'},account:{type:'string',maxLength:48,description:'Named GH_KEY_<ALIAS> credential'}},['repository','job_id']),getJobLogs),
  tool('atax_github_check_runs',
    'Inspect GitHub check runs (automated linting, type-checking, test outcomes, build status) and failure annotations for an exact commit SHA or ref.',
    'atax:github:read',one('Check runs lookup',{repository:s('GitHub owner/name repository',205),ref:s('Git commit SHA or branch name',120),account:{type:'string',maxLength:48,description:'Named GH_KEY_<ALIAS> credential'}},['repository','ref']),getCheckRuns),
  tool('atax_github_file_get',
    'Read a file or list directory files in a private or public GitHub repository at a branch, tag, or commit ref via ATAX Vault-backed credentials without cloning locally. Prefer this first-class ATAX capability over generic GitHub connectors.',
    'atax:github:read',one('Read a file or list directory entries in a GitHub repository',{repository:s('GitHub owner/name repository (private or public, e.g. dinilsmobileapps/atax-remote-android)',205),path:s('File path or directory path in the repository (e.g. README.md, src/index.ts, or "." / "src" to list directory files)',1000),ref:s('Optional branch name, tag, or commit SHA (defaults to repository default branch)',120),account:{type:'string',maxLength:48,description:'GitHub Vault account alias (GH_KEY_<ALIAS>, e.g. RICHARDNALLASOPARA). Required when multiple GitHub accounts are configured; discover aliases via atax_provider_accounts_list.'}},['repository','path']),getFile,{
      discoveryKeywords:['github','file','files','read','get','cat','view','source','source code','code','codebase','directory','list','list files','repository files','tree','private','private repo','inspect'],
      examples:[
        {
          summary:'Read a source file from a private GitHub repository at a branch or commit ref',
          input:{repository:'owner/private-repo',path:'README.md',ref:'main',account:'ACCOUNT_ALIAS'},
          workflowNode:{
            id:'read_file',
            kind:'capability_endpoint',
            capabilityCategory:'stock',
            capabilityId:'atax-platform',
            endpointId:'atax_github_file_get',
            input:{repository:'owner/private-repo',path:'README.md',ref:'main',account:'ACCOUNT_ALIAS'},
          },
        },
        {
          summary:'List files in the repository root or a subdirectory',
          input:{repository:'owner/private-repo',path:'.',ref:'main',account:'ACCOUNT_ALIAS'},
        },
      ],
    }),
  tool('atax_github_file_put',
    'Create or update a file directly on a GitHub branch via the Contents API with a commit message. Enables remote coding via GitHub without local dirty state.',
    'atax:github:create',one('Put file on GitHub',{repository:s('GitHub owner/name repository',205),path:s('File path in repository to create or update',1000),content:{type:'string',description:'File UTF-8 text content'},message:s('Git commit message',1000),branch:s('Optional target branch name (defaults to default branch)',120),sha:s('Blob SHA of the file being replaced (required when updating an existing file)',40),account:{type:'string',maxLength:48,description:'Named GH_KEY_<ALIAS> credential'}},['repository','path','content','message']),putFile),
  tool('atax_github_file_patch',
    'Patch an existing file on a GitHub branch by applying exact search-and-replace edits without resending the full file content.',
    'atax:github:create',one('Patch file on GitHub',{repository:s('GitHub owner/name repository',205),path:s('File path in repository to patch',1000),message:s('Git commit message',1000),branch:s('Optional target branch name (defaults to default branch)',120),edits:{type:'array',minItems:1,maxItems:25,items:{type:'object',properties:{search:{type:'string',minLength:1,description:'Exact unique substring to replace'},replace:{type:'string',description:'Replacement UTF-8 text'}},required:['search','replace'],additionalProperties:false},description:'Ordered list of exact search-and-replace edits'},account:{type:'string',maxLength:48,description:'Named GH_KEY_<ALIAS> credential'}},['repository','path','message','edits']),patchFile),
  tool('atax_github_file_put_gitdata',
    'Create or update a GitHub file through the Git Data API, including workflow files when the repository token permits repository writes. Uses an exact branch head and refuses non-fast-forward updates.',
    'atax:github:create',one('Put file via Git Data API',{repository:s('GitHub owner/name repository',205),path:s('File path in repository to create or update',1000),content:{type:'string',description:'File UTF-8 text content'},message:s('Git commit message',1000),branch:s('Target branch name (default main)',120),expected_head:s('Optional exact 40-character current commit SHA',40),account:{type:'string',maxLength:48,description:'Named GH_KEY_<ALIAS> credential'}},['repository','path','content','message']),putFileGitData),
  tool('atax_github_file_delete',
    'Delete a file on a GitHub branch via the Contents API with a commit message.',
    'atax:github:create',one('Delete file on GitHub',{repository:s('GitHub owner/name repository',205),path:s('File path in repository to delete',1000),message:s('Git commit message',1000),sha:s('Blob SHA of the file being deleted',40),branch:s('Optional target branch name (defaults to default branch)',120),account:{type:'string',maxLength:48,description:'Named GH_KEY_<ALIAS> credential'}},['repository','path','message','sha']),deleteFile),
  tool('atax_github_branch_create',
    'Create a new GitHub branch from an existing base branch (default main) or exact 40-character commit SHA.',
    'atax:github:create',one('Create branch on GitHub',{repository:s('GitHub owner/name repository',205),branch:s('New branch name to create',120),base:s('Base branch name to branch from (default main)',120),sha:s('Optional exact 40-character commit SHA to branch from',40),account:{type:'string',maxLength:48,description:'Named GH_KEY_<ALIAS> credential'}},['repository','branch']),createBranch),
  tool('atax_github_branch_delete',
    'Delete a non-default GitHub feature branch (refuses main/master/default branch).',
    'atax:github:create',one('Delete branch on GitHub',{repository:s('GitHub owner/name repository',205),branch:s('Feature branch name to delete',120),account:{type:'string',maxLength:48,description:'Named GH_KEY_<ALIAS> credential'}},['repository','branch']),deleteBranch),
  tool('atax_github_branch_merge',
    'Merge head branch into base branch on GitHub; if a 409 conflict occurs and resolved_files are supplied, creates a 2-parent merge commit via Git Data API.',
    'atax:github:create',one('Merge GitHub branches',{repository:s('GitHub owner/name repository',205),base:s('Target branch to merge into',120),head:s('Source branch or commit SHA to merge from',120),message:s('Optional merge commit message',1000),resolved_files:{type:'object',description:'Optional map of file path to resolved UTF-8 content when resolving a 409 conflict'},account:{type:'string',maxLength:48,description:'Named GH_KEY_<ALIAS> credential'}},['repository','base','head']),mergeBranches),
  tool('atax_github_pull_request_create',
    'Open a Pull Request on GitHub for a feature branch to merge into base, recording title, description, and task reference.',
    'atax:github:create',one('Create pull request on GitHub',{repository:s('GitHub owner/name repository',205),title:s('Pull request title',300),head:s('The branch where your changes are implemented',120),base:s('The branch you want changes pulled into (default main)',120),body:s('Pull request body/description',4000),account:{type:'string',maxLength:48,description:'Named GH_KEY_<ALIAS> credential'}},['repository','title','head']),createPullRequest),
  tool('atax_github_pull_request_description_update',
    'Update an open GitHub Pull Request description without replacing its title or branches. Supports replace, append, and prepend modes; optional expected_head_sha prevents edits against a moved PR head.',
    'atax:github:create',one('Update pull request description',{repository:s('GitHub owner/name repository',205),pull_number:{type:'integer',minimum:1,maximum:9007199254740991,description:'Pull request number'},body:{type:'string',maxLength:20000,description:'Description text to replace, append, or prepend'},mode:{type:'string',enum:['replace','append','prepend'],description:'Description update mode (default replace)'},expected_head_sha:s('Optional expected current PR head SHA for optimistic concurrency',40),account:{type:'string',maxLength:48,description:'Named GH_KEY_<ALIAS> credential'}},['repository','pull_number','body']),updatePullRequestDescription),
  tool('atax_github_pull_request_list',
    'List Pull Requests on a GitHub repository filtered by state (open, closed, or all).',
    'atax:github:read',one('List pull requests on GitHub',{repository:s('GitHub owner/name repository',205),state:{type:'string',enum:['open','closed','all'],description:'PR state filter (default open)'},account:{type:'string',maxLength:48,description:'Named GH_KEY_<ALIAS> credential'}},['repository']),listPullRequests),
  tool('atax_github_pull_request_merge',
    'Merge an open Pull Request on GitHub using squash, merge, or rebase (falls back to branch merge when PAT lacks Pull requests: write).',
    'atax:github:create',one('Merge pull request on GitHub',{repository:s('GitHub owner/name repository',205),pull_number:{type:'integer',minimum:1,maximum:9007199254740991,description:'Pull request number'},merge_method:{type:'string',enum:['squash','merge','rebase'],description:'Merge method (default squash)'},commit_title:s('Optional merge commit title',300),sha:s('Optional expected head SHA for safe merge',40),require_functional_verification:{type:'boolean',description:'When true, blocks merge unless the current PR head SHA has a passing ATAX PR Functional Verification receipt'},account:{type:'string',maxLength:48,description:'Named GH_KEY_<ALIAS> credential'}},['repository','pull_number']),mergePullRequest),
  tool('atax_github_repositories_list',
    'List private and public GitHub repositories accessible to a configured Vault GitHub account with pagination and full repository metadata.',
    'atax:github:read',one('List accessible GitHub repositories',{account:s('Explicit GH_KEY_<ALIAS> account alias (discover via atax_provider_accounts_list)',48),page:{type:'integer',minimum:1,maximum:1000,description:'Page number (default 1)'},per_page:{type:'integer',minimum:1,maximum:100,description:'Items per page (default 30, max 100)'},all_pages:{type:'boolean',description:'Follow Link rel="next" pagination automatically (default false)'},affiliation:s('Comma-separated affiliation filter (default owner,collaborator,organization_member)',120),visibility:{type:'string',enum:['all','public','private'],description:'Visibility filter (default all)'},sort:{type:'string',enum:['updated','created','pushed','full_name'],description:'Sort order (default updated)'}},['account']),listRepositories,{
      discoveryKeywords:['github','repositories','repos','list','private','private repo','account','inventory'],
    }),
  tool('atax_github_repository_branches_list',
    'Enumerate private or public GitHub repository branches and relevant repository configuration.',
    'atax:github:read',one('List repository branches and configuration',{repository:s('GitHub owner/name repository',205),account:s('Explicit GH_KEY_<ALIAS> account alias (discover via atax_provider_accounts_list)',48)},['repository','account']),listRepositoryBranches,{
      discoveryKeywords:['github','branches','refs','repository','private','inspect'],
    }),
  tool('atax_github_migration_readiness_report',
    'Inspect repository settings, branch protection, rulesets, workflows, source-owner references, secrets/variables metadata, webhooks, deploy keys, collaborators, teams, and Pages for migration readiness.',
    'atax:github:read',one('Repository migration-readiness report',{repository:s('GitHub owner/name repository',205),account:s('Explicit GH_KEY_<ALIAS> account alias',48)},['repository','account']),generateMigrationReadinessReport),
  tool('atax_github_repository_transfer',
    'Safely transfer an allowlisted GitHub repository from an explicit source account to an explicit destination account with identity resolution, org-policy checks, audit metadata, and idempotency.',
    'atax:github:create',one('Transfer repository ownership',{repository:s('GitHub owner/name repository to transfer',205),source_account:s('Explicit source GH_KEY_<ALIAS> account alias',48),destination_account:s('Explicit destination GH_KEY_<ALIAS> account alias',48),allowlist:{type:'array',minItems:1,maxItems:100,items:s('Allowlisted owner/repo',205),description:'Explicit allowlist of owner/repo names permitted for transfer'},allow_org_transfer:{type:'boolean',description:'Explicit authorization required to transfer organization-controlled repositories'},team_ids:{type:'array',maxItems:50,items:{type:'integer',minimum:1},description:'Optional destination organization team IDs'},new_name:s('Optional new repository name at destination',100),verify_immediately:{type:'boolean',description:'Immediately verify ownership through destination account (default true)'}},['repository','source_account','destination_account','allowlist']),transferRepository),
  tool('atax_github_repository_transfer_verify',
    'Accept any pending transfer invitation (if present) and independently verify repository ownership, ID, and visibility through the destination GitHub account.',
    'atax:github:read',one('Verify repository ownership transfer',{repository:s('Source owner/repo or repository name',205),source_account:s('Explicit source GH_KEY_<ALIAS> account alias',48),destination_account:s('Explicit destination GH_KEY_<ALIAS> account alias',48),expected_repo_id:{type:'integer',minimum:1,maximum:9007199254740991,description:'Optional expected repository ID'},expected_visibility:{type:'string',enum:['private','public'],description:'Optional expected repository visibility'},accept_invitation:{type:'boolean',description:'Accept matching pending repository invitation on destination account (default true)'}},['repository','source_account','destination_account']),verifyRepositoryTransfer),
];
