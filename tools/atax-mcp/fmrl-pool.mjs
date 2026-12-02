import nacl from './vendor/sealed-box.mjs';

const API = 'https://api.github.com';
const WORKFLOW_PATH = '.github/workflows/fmrl-pool.yml';
const POOL_TTL_HOURS = 48;
const NAME_SAFE = /^[A-Za-z0-9_.-]{1,100}$/;

const POOL_WORKFLOW = [
  'name: ATAX FMRL pooled CI',
  'run-name: FMRL ${{ inputs.request_id }}',
  '',
  'on:',
  '  workflow_dispatch:',
  '    inputs:',
  '      request_id: { required: true, type: string }',
    '      mode: { required: false, default: direct, type: string }',
  '',
  'concurrency:',
  '  group: fmrl-pool-${{ github.repository }}',
  '  queue: max',
  '  cancel-in-progress: false',
  '',
  'permissions:',
  '  contents: read',
  '',
  'jobs:',
  '  ci:',
  '    runs-on: ubuntu-latest',
  '    timeout-minutes: 60',
  '    env:',
  '      FMRL_TARGET_REPOSITORY: ${{ secrets.FMRL_TARGET_REPOSITORY }}',
  '      FMRL_TARGET_REF: ${{ secrets.FMRL_TARGET_REF }}',
  '      FMRL_TARGET_EVENT: ${{ secrets.FMRL_TARGET_EVENT }}',
  '      FMRL_TARGET_WORKFLOW: ${{ secrets.FMRL_TARGET_WORKFLOW }}',
  '      FMRL_EXECUTION_MODE: ${{ secrets.FMRL_EXECUTION_MODE }}',
  '      FMRL_TARGET_BRANCH: ${{ secrets.FMRL_TARGET_BRANCH }}',
  '    steps:',
  '      - name: Checkout exact private target',
  '        uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683',
  '        with:',
  '          repository: ${{ secrets.FMRL_TARGET_REPOSITORY }}',
  '          ref: ${{ secrets.FMRL_TARGET_REF }}',
  '          token: ${{ secrets.FMRL_PRIVATE_REPO_TOKEN }}',
  '          path: target',
  '          persist-credentials: false',
  '      - name: Verify exact target revision',
  '        shell: bash',
  '        run: |',
  '          set -euo pipefail',
  '          test "$(git -C target rev-parse HEAD)" = "$FMRL_TARGET_REF"',
  '          echo "FMRL exact target revision verified"',
  '      - name: Execute portable CI gates',
  "        if: env.FMRL_EXECUTION_MODE == 'direct'",
  '        shell: bash',
  '        run: |',
  '          set -euo pipefail',
  '          cd target',
  '          test -f package.json',
  '          if [[ -f pnpm-lock.yaml ]]; then corepack enable; pnpm install --frozen-lockfile; PM=pnpm; elif [[ -f package-lock.json ]]; then npm ci --include=optional --no-audit --no-fund; PM=npm; else exit 2; fi',
  '          for gate in lint typecheck build test; do',
  "            if node -e \"const s=require('./package.json').scripts||{}; process.exit(s[process.argv[1]]?0:1)\" \"$gate\"; then",
  '              "$PM" run "$gate"',
  '            fi',
  '          done',
  '      - name: Execute requested target workflow',
  "        if: env.FMRL_EXECUTION_MODE == 'workflow'",
  '        shell: bash',
  '        run: |',
  '          set -euo pipefail',
  '          test -n "$FMRL_TARGET_WORKFLOW"',
  '          test -f "target/.github/workflows/$FMRL_TARGET_WORKFLOW"',
  '          cd target',
  '          curl -fsSL --retry 5 --retry-delay 3 --connect-timeout 20 --max-time 180 https://github.com/nektos/act/releases/download/v0.2.89/act_Linux_x86_64.tar.gz -o /tmp/act.tar.gz',
  '          echo "0191d6f1f3b716b5c55820032605d05fc3c1cdbf581ebeff655019e5dd1524c0  /tmp/act.tar.gz" | sha256sum -c -',
  '          tar -xzf /tmp/act.tar.gz -C /tmp act',
  '          sudo install -m 0755 /tmp/act /usr/local/bin/act',
  '          act "$FMRL_TARGET_EVENT" --bind --directory "$PWD" --platform "ubuntu-latest=catthehacker/ubuntu:act-latest" -W ".github/workflows/$FMRL_TARGET_WORKFLOW"',
  '      - name: Remove private checkout',
  '        if: always()',
  '        run: sudo rm -rf -- target',
].join('\n');

function headers(token) {
  return {
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    'user-agent': 'atax-fmrl-pool-controller',
    authorization: 'Bearer ' + token,
    'content-type': 'application/json',
  };
}

async function gh(fetcher, url, token, method='GET', body) {
  const response=await fetcher(url,{method,headers:headers(token),...(body===undefined?{}:{body:JSON.stringify(body)})});
  let data=null;
  try { data=await response.json(); } catch {}
  if(!response.ok) throw new Error('GitHub API ' + method + ' failed (HTTP ' + response.status + ')' + (data?.message ? ': ' + data.message : ''));
  return data;
}

async function verify404(fetcher, repository) {
  const response=await fetcher(API + '/repos/' + repository,{
    headers:{accept:'application/vnd.github+json','x-github-api-version':'2022-11-28','user-agent':'atax-fmrl-pool-controller'}
  });
  if(response.status!==404) throw new Error('FMRL pool deletion was not independently verified (HTTP ' + response.status + ')');
}

async function putFile(fetcher, repository, path, content, token, message) {
  await gh(fetcher,API + '/repos/' + repository + '/contents/' + path,token,'PUT',{
    message,
    content:Buffer.from(content,'utf8').toString('base64'),
    branch:'main'
  });
}

async function putSecret(fetcher, repository, token, name, value) {
  const key=await gh(fetcher,API + '/repos/' + repository + '/actions/secrets/public-key',token);
  const publicKey=Uint8Array.from(atob(key.key),c=>c.charCodeAt(0));
  const encrypted=nacl.seal(new TextEncoder().encode(String(value)),publicKey);
  await gh(fetcher,API + '/repos/' + repository + '/actions/secrets/' + encodeURIComponent(name),token,'PUT',{
    encrypted_value:btoa(String.fromCharCode(...encrypted)),
    key_id:key.key_id,
  });
}

function poolName(alias) {
  const suffix=Math.random().toString(36).slice(2,10).toUpperCase();
  const clean=String(alias||'ACCOUNT').replace(/[^A-Za-z0-9-]/g,'-').slice(0,45);
  return 'FMRL-POOL-' + clean + '-' + suffix;
}

async function deleteRepoAllow404(fetcher, repository, token) {
  const response = await fetcher(API + '/repos/' + repository, { method: 'DELETE', headers: headers(token) });
  if (response.status === 204 || response.status === 404) return;
  let data = null;
  try { data = await response.json(); } catch {}
  throw new Error('GitHub API DELETE failed (HTTP ' + response.status + ')' + (data?.message ? ': ' + data.message : ''));
}

export async function ensureGithubFmrlPool({db,fetcher,selected,secretWriter=putSecret}) {
  const leased=await db.rpc('atax_fmrl_pool_lease_v1',{provider_in:'github',account_alias_in:selected.alias});
  if(leased?.status==='active') return leased;
  if(leased?.status==='expired' && leased.repository_full_name) {
    await deleteRepoAllow404(fetcher,leased.repository_full_name,selected.token);
    await verify404(fetcher,leased.repository_full_name);
    await db.rpc('atax_fmrl_pool_retire_v1',{pool_id_in:leased.pool_id});
  }
  const identity=await gh(fetcher,API + '/user',selected.token);
  const name=poolName(selected.alias);
  const created=await gh(fetcher,API + '/user/repos',selected.token,'POST',{
    name,
    description:'ATAX FMRL pooled CI bridge; public by design, no source code.',
    private:false,
    auto_init:true,
  });
  try {
    if(created.full_name!==identity.login + '/' + name) throw new Error('FMRL pool owner verification failed');
    await putFile(fetcher,created.full_name,WORKFLOW_PATH,POOL_WORKFLOW,selected.token,'chore: install ATAX FMRL pooled CI bridge');
    await secretWriter(fetcher,created.full_name,selected.token,'FMRL_PRIVATE_REPO_TOKEN',selected.token);
    return await db.rpc('atax_fmrl_pool_register_v1',{
      provider_in:'github',
      account_alias_in:selected.alias,
      repository_provider_in:'github',
      repository_full_name_in:created.full_name,
    });
  } catch (err) {
    try { await deleteRepoAllow404(fetcher,created.full_name,selected.token); } catch {}
    throw err;
  }
}

export async function configureGithubFmrlRun({db,fetcher,selected,pool,requestId,repository,ref,event,workflow,mode,branch,secretWriter=putSecret}) {
  if(!NAME_SAFE.test((pool.repository_full_name.split('/').pop()||''))) throw new Error('Invalid FMRL pool repository');
  const values=[
    ['FMRL_TARGET_REPOSITORY',repository],
    ['FMRL_TARGET_REF',ref],
    ['FMRL_TARGET_EVENT',event||'push'],
    ['FMRL_TARGET_WORKFLOW',workflow||''],
    ['FMRL_EXECUTION_MODE',mode||'direct'],
    ['FMRL_TARGET_BRANCH',branch||''],
    ['FMRL_REQUEST_ID',requestId],
  ];
  for(const item of values) await secretWriter(fetcher,pool.repository_full_name,selected.token,item[0],item[1]);
  return db.rpc('atax_fmrl_run_register_v1',{
    request_id_in:requestId,
    pool_id_in:pool.pool_id,
    provider_in:'github',
    account_alias_in:selected.alias,
    repository_full_name_in:pool.repository_full_name,
    target_repository_in:repository,
    target_ref_in:ref,
    mode_in:mode||'direct',
    workflow_in:workflow||null,
    branch_in:branch||null,
  });
}

export const fmrlPoolConstants={POOL_TTL_HOURS,WORKFLOW_PATH};
