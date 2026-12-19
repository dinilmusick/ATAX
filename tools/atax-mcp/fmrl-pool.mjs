import nacl from './vendor/sealed-box.mjs';

const API = 'https://api.github.com';
const WORKFLOW_PATH = '.github/workflows/fmrl-pool.yml';
export const MIN_POOL_RETENTION_HOURS = 168;
const DEFAULT_POOL_TTL_HOURS = 168;
const MAX_POOL_TTL_HOURS = 720;
export const MIN_POOL_PR_RUNS_BEFORE_DELETE = 2000;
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
  '      runner_os: { required: false, default: ubuntu-latest, type: string }',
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
  "    runs-on: ${{ inputs.runner_os == 'macos-15' && 'macos-15' || (inputs.runner_os == 'macos-15-intel' && 'macos-15-intel' || (inputs.runner_os == 'macos-14' && 'macos-14' || 'ubuntu-latest')) }}",
  '    timeout-minutes: 60',
  '    env:',
  '      FMRL_RUN_CONFIG: ${{ secrets.FMRL_RUN_CONFIG }}',
  '    steps:',
  '      - name: Verify secret-bound private identity and exact commit',
  '        shell: bash',
  '        run: |',
  '          set -euo pipefail',
  "          node -e 'const c=JSON.parse(process.env.FMRL_RUN_CONFIG||\"{}\"); const fs=require(\"fs\"); fs.appendFileSync(process.env.GITHUB_ENV, \"TARGET_REPOSITORY=\"+(c.repository||\"\")+\"\\nTARGET_REF=\"+(c.ref||\"\")+\"\\nFMRL_EXECUTION_MODE=\"+(c.mode||\"direct\")+\"\\nTARGET_EVENT=\"+(c.event||\"push\")+\"\\nTARGET_WORKFLOW=\"+(c.workflow||\"\")+\"\\nFMRL_DIRECT_COMMAND_B64=\"+(c.command_b64||\"\")+\"\\n\");'",
  '          source "$GITHUB_ENV" || true',
  '          [[ "$TARGET_REPOSITORY" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]',
  '          [[ "$TARGET_REF" =~ ^[0-9a-f]{40}$ ]]',
  '          [[ "$FMRL_EXECUTION_MODE" =~ ^(direct|workflow)$ ]]',
  '      - name: Clone exact private target at runtime',
  '        env:',
  '          FMRL_PRIVATE_REPO_TOKEN: ${{ secrets.FMRL_PRIVATE_REPO_TOKEN }}',
  '        shell: bash',
  '        run: |',
  '          set -euo pipefail',
  '          test -n "$FMRL_PRIVATE_REPO_TOKEN"',
  '          rm -rf target',
  '          askpass="$(mktemp)"',
  '          trap \'rm -f "$askpass" /tmp/fmrl-clone-private.log\' EXIT',
  '          cat > "$askpass" <<\'ASKPASS\'',
  '          #!/usr/bin/env bash',
  '          case "$1" in',
  '            *Username*) printf %s \'x-access-token\' ;;',
  '            *Password*) printf %s "$FMRL_PRIVATE_REPO_TOKEN" ;;',
  '            *) exit 1 ;;',
  '          esac',
  '          ASKPASS',
  '          chmod 700 "$askpass"',
  '          export GIT_ASKPASS="$askpass" GIT_TERMINAL_PROMPT=0',
  '          if ! git -c credential.helper= clone --no-checkout "https://github.com/$TARGET_REPOSITORY.git" target >/tmp/fmrl-clone-private.log 2>&1; then',
  '            echo "FMRL private clone failed (details suppressed)" >&2',
  '            exit 1',
  '          fi',
  '          if ! git -C target -c credential.helper= fetch --no-tags origin "$TARGET_REF" >>/tmp/fmrl-clone-private.log 2>&1; then',
  '            echo "FMRL exact private SHA fetch failed (details suppressed)" >&2',
  '            exit 1',
  '          fi',
  '          if ! git -C target checkout --detach FETCH_HEAD >>/tmp/fmrl-clone-private.log 2>&1; then',
  '            echo "FMRL exact private SHA checkout failed (details suppressed)" >&2',
  '            exit 1',
  '          fi',
  '          test "$(git -C target rev-parse HEAD)" = "$TARGET_REF"',
  '          rm -f /tmp/fmrl-clone-private.log',
  '          echo "FMRL exact target revision verified without exposing its value"',
  '      - name: Execute portable CI gates',
  "        if: env.FMRL_EXECUTION_MODE == 'direct'",
  '        shell: bash',
  '        run: |',
  '          set -euo pipefail',
  '          RUNNER_KIND="unknown"',
  '          set +e',
  '          (',
  '            set -euo pipefail',
  '            cd target',
  '            if [[ -n "${FMRL_DIRECT_COMMAND_B64:-}" ]]; then',
  '              cmd="$(node -e \'process.stdout.write(Buffer.from(process.env.FMRL_DIRECT_COMMAND_B64, "base64").toString("utf8"))\')"',
  '              bash -eo pipefail -c "$cmd"',
  '            elif [[ -f package.json ]]; then',
  '              if [[ -f pnpm-lock.yaml ]]; then corepack enable; pnpm install --frozen-lockfile; PM=pnpm; elif [[ -f package-lock.json ]]; then npm ci --include=optional --no-audit --no-fund; PM=npm; else exit 2; fi',
  '              for gate in lint typecheck build test; do',
  '                if node -e "const s=require(\'./package.json\').scripts||{}; process.exit(s[process.argv[1]]?0:1)" "$gate"; then',
  '                  "$PM" run "$gate"',
  '                fi',
  '              done',
  '            elif [[ -f Package.swift ]]; then',
  '              swift build && swift test',
  '            elif [[ "$(uname -s)" == "Darwin" && ( -d macos/tests || -f macos/install-macos-menubar.sh ) ]]; then',
  '              if [[ -f macos/tests/WorkspaceTests.swift ]]; then',
  '                swiftc -framework Foundation -framework AppKit -framework Security -framework WebKit -framework SwiftUI \\',
  '                  $(find macos -maxdepth 1 -name "*.swift" ! -name "AtaxRemoteApp.swift" | sort) \\',
  '                  macos/tests/WorkspaceTests.swift -o /tmp/fmrl-macos-tests && /tmp/fmrl-macos-tests',
  '              fi',
  '              if [[ -f macos/install-macos-menubar.sh ]]; then',
  '                bash macos/install-macos-menubar.sh --bundle-only /tmp/fmrl-macos-dist',
  '              fi',
  '            elif [[ -f Cargo.toml ]]; then',
  '              cargo test',
  '            elif [[ -f go.mod ]]; then',
  '              go test ./...',
  '            elif [[ -f pyproject.toml || -f pytest.ini ]]; then',
  '              pytest',
  '            elif [[ -f Makefile ]]; then',
  '              make test',
  '            else',
  '              exit 2',
  '            fi',
  '          ) >/tmp/fmrl-direct-raw.log 2>&1',
  '          status=$?',
  '          set -e',
  '          echo "FMRL direct suite: $([[ $status == 0 ]] && echo PASS || echo FAIL); exit=$status; os=$(uname -s)"',
  '          echo "FMRL coverage: polyglot direct gates (custom command, Node, Swift/macOS, Rust, Go, Python, Make); raw target output suppressed"',
  '          rm -f /tmp/fmrl-direct-raw.log /tmp/fmrl-macos-tests',
  '          rm -rf /tmp/fmrl-macos-dist',
  '          exit "$status"',
  '      - name: Execute requested target workflow',
  "        if: env.FMRL_EXECUTION_MODE == 'workflow'",
  '        shell: bash',
  '        run: |',
  '          set -euo pipefail',
  '          test -n "$TARGET_WORKFLOW"',
  '          test -f "target/.github/workflows/$TARGET_WORKFLOW"',
  '          cd target',
  '          if [[ "$(uname -s)" == "Darwin" ]]; then',
  '            set +e',
  '            python3 - ".github/workflows/$TARGET_WORKFLOW" >/tmp/fmrl-nested-raw.log 2>&1 <<\'PYEOF\'',
  '          import re, subprocess, sys',
  '          text = open(sys.argv[1], "r", encoding="utf-8").read().splitlines()',
  '          scripts = []',
  '          i = 0',
  '          while i < len(text):',
  '              m = re.match(r"^(\\s*)run:\\s*(.*)$", text[i])',
  '              if m:',
  '                  indent = len(m.group(1))',
  '                  rest = m.group(2).strip()',
  '                  if rest in ("|", "|-", "|+", ">", ">-", ">+"):',
  '                      block = []',
  '                      i += 1',
  '                      block_indent = None',
  '                      while i < len(text):',
  '                          line = text[i]',
  '                          if line.strip() == "":',
  '                              block.append("")',
  '                              i += 1',
  '                              continue',
  '                          cur_indent = len(line) - len(line.lstrip(" "))',
  '                          if cur_indent <= indent:',
  '                              break',
  '                          if block_indent is None:',
  '                              block_indent = cur_indent',
  '                          block.append(line[block_indent:] if len(line) >= block_indent else line.lstrip(" "))',
  '                          i += 1',
  '                      scripts.append("\\n".join(block).strip())',
  '                      continue',
  '                  elif rest:',
  '                      scripts.append(rest)',
  '              i += 1',
  '          if not scripts:',
  '              sys.exit(2)',
  '          for idx, script in enumerate(scripts, 1):',
  '              res = subprocess.run(["/bin/bash", "-euo", "pipefail", "-c", script])',
  '              if res.returncode != 0:',
  '                  sys.exit(res.returncode)',
  '          PYEOF',
  '            nested_status=$?',
  '            set -e',
  '            echo "FMRL nested macOS native workflow: $([[ $nested_status == 0 ]] && echo PASS || echo FAIL); exit=$nested_status; raw target output suppressed"',
  '            rm -f /tmp/fmrl-nested-raw.log',
  '            exit "$nested_status"',
  '          fi',
  '          curl -fsSL --retry 5 --retry-delay 3 --connect-timeout 20 --max-time 180 https://github.com/nektos/act/releases/download/v0.2.89/act_Linux_x86_64.tar.gz -o /tmp/act.tar.gz',
  '          echo "0191d6f1f3b716b5c55820032605d05fc3c1cdbf581ebeff655019e5dd1524c0  /tmp/act.tar.gz" | sha256sum -c -',
  '          tar -xzf /tmp/act.tar.gz -C /tmp act',
  '          sudo install -m 0755 /tmp/act /usr/local/bin/act',
  '          set +e',
  '          act "$TARGET_EVENT" --bind --directory "$PWD" --platform "ubuntu-latest=catthehacker/ubuntu:act-latest" -W ".github/workflows/$TARGET_WORKFLOW" >/tmp/fmrl-nested-raw.log 2>&1',
  '          nested_status=$?',
  '          set -e',
  '          echo "FMRL nested execution diagnostic: raw target output suppressed"',
  '          rm -f /tmp/fmrl-nested-raw.log',
  '          exit "$nested_status"',
  '      - name: Remove private checkout',
  '        if: always()',
  '        run: |',
  '          set -euo pipefail',
  '          sudo rm -rf -- target',
  '          test ! -e target',
].join('\n');

export function resolvePoolTtlHours(env = {}, requestedHours = undefined) {
  const raw = requestedHours !== undefined && requestedHours !== null
    ? requestedHours
    : (env.FMRL_POOL_TTL_HOURS ?? env.FMRL_RETENTION_HOURS);
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return DEFAULT_POOL_TTL_HOURS;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > MAX_POOL_TTL_HOURS) {
    throw new Error(`FMRL pool TTL hours must be > 0 and <= ${MAX_POOL_TTL_HOURS}`);
  }
  return Math.max(MIN_POOL_RETENTION_HOURS, parsed);
}

export function isFmrlPoolEligibleForDeletion(pool = {}, nowMs = Date.now()) {
  const createdAtRaw = pool?.created_at ?? pool?.createdAt ?? null;
  const createdAtMs = typeof createdAtRaw === 'number' ? createdAtRaw : Date.parse(String(createdAtRaw || ''));
  const ageHours = Number.isFinite(createdAtMs) ? Math.max(0, (nowMs - createdAtMs) / (60 * 60 * 1000)) : 0;
  const prRunCountRaw =
    pool?.pr_run_count ??
    pool?.run_count ??
    pool?.total_runs ??
    pool?.dispatch_count ??
    0;
  const prRunCount = Number.isFinite(Number(prRunCountRaw)) ? Math.max(0, Number(prRunCountRaw)) : 0;
  const ageSatisfied = ageHours >= MIN_POOL_RETENTION_HOURS;
  const runsSatisfied = prRunCount >= MIN_POOL_PR_RUNS_BEFORE_DELETE;
  const eligible = ageSatisfied && runsSatisfied;
  const reason = eligible
    ? 'eligible_for_deletion'
    : !ageSatisfied
      ? `retained_under_min_age (${ageHours.toFixed(1)}h < ${MIN_POOL_RETENTION_HOURS}h)`
      : `retained_under_min_pr_runs (${prRunCount} < ${MIN_POOL_PR_RUNS_BEFORE_DELETE})`;
  return {
    eligible,
    ageHours,
    minRetentionHours: MIN_POOL_RETENTION_HOURS,
    prRunCount,
    minPrRuns: MIN_POOL_PR_RUNS_BEFORE_DELETE,
    reason,
  };
}

export async function workflowDigestHex(content = POOL_WORKFLOW) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    let h = 0;
    for (let i = 0; i < content.length; i++) h = (Math.imul(31, h) + content.charCodeAt(i)) | 0;
    return `fallback-${(h >>> 0).toString(16)}`;
  }
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(content));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function headers(token) {
  return {
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    'user-agent': 'atax-fmrl-pool-controller',
    authorization: 'Bearer ' + token,
    'content-type': 'application/json',
  };
}

async function gh(fetcher, url, token, method = 'GET', body) {
  const response = await fetcher(url, {
    method,
    headers: headers(token),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  let data = null;
  try { data = await response.json(); } catch {}
  if (!response.ok) {
    throw new Error(
      'GitHub API ' + method + ' failed (HTTP ' + response.status + ')' + (data?.message ? ': ' + data.message : '')
    );
  }
  return data;
}

async function verify404(fetcher, repository, independentToken = null, preDeletedConfirmed = false) {
  const response = await fetcher(API + '/repos/' + repository, {
    headers: {
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'atax-fmrl-pool-controller',
    },
  });
  if (response.status === 404) return;
  if ((response.status === 403 || response.status === 429) && preDeletedConfirmed && independentToken) {
    const authRes = await fetcher(API + '/repos/' + repository, { headers: headers(independentToken) });
    if (authRes.status === 404) return;
  }
  throw new Error('FMRL pool deletion was not independently verified (HTTP ' + response.status + ')');
}

async function putFile(fetcher, repository, path, content, token, message, sha = null) {
  await gh(fetcher, API + '/repos/' + repository + '/contents/' + path, token, 'PUT', {
    message,
    content: Buffer.from(content, 'utf8').toString('base64'),
    branch: 'main',
    ...(sha ? { sha } : {}),
  });
}

async function putSecret(fetcher, repository, token, name, value, cachedKey = null) {
  const key = cachedKey || await gh(fetcher, API + '/repos/' + repository + '/actions/secrets/public-key', token);
  const publicKey = Uint8Array.from(atob(key.key), (c) => c.charCodeAt(0));
  const encrypted = nacl.seal(new TextEncoder().encode(String(value)), publicKey);
  await gh(fetcher, API + '/repos/' + repository + '/actions/secrets/' + encodeURIComponent(name), token, 'PUT', {
    encrypted_value: btoa(String.fromCharCode(...encrypted)),
    key_id: key.key_id,
  });
  return key;
}

function poolName(alias) {
  const suffix = Math.random().toString(36).slice(2, 10).toUpperCase();
  const clean = String(alias || 'ACCOUNT').replace(/[^A-Za-z0-9-]/g, '-').slice(0, 45);
  return 'FMRL-POOL-' + clean + '-' + suffix;
}

async function deleteRepoAllow404(fetcher, repository, token) {
  const response = await fetcher(API + '/repos/' + repository, { method: 'DELETE', headers: headers(token) });
  if (response.status === 204 || response.status === 404) return;
  let data = null;
  try { data = await response.json(); } catch {}
  throw new Error(
    'GitHub API DELETE failed (HTTP ' + response.status + ')' + (data?.message ? ': ' + data.message : '')
  );
}

async function retirePoolWith404({ db, fetcher, repositoryFullName, poolId, token }) {
  await deleteRepoAllow404(fetcher, repositoryFullName, token);
  await verify404(fetcher, repositoryFullName, token, true);
  await db.rpc('atax_fmrl_pool_retire_v1', { pool_id_in: poolId });
}

export async function ensureGithubFmrlPool({
  db,
  fetcher,
  selected,
  sourceRepository = null,
  purpose = 'ci',
  requestId = null,
  env = {},
  ttlHours = undefined,
  cloneToken = null,
  secretWriter = putSecret,
}) {
  const effectiveTtl = resolvePoolTtlHours(env, ttlHours);
  const securityHash = await workflowDigestHex(POOL_WORKFLOW);
  const leaseParams = {
    provider_in: 'github',
    account_alias_in: selected.alias,
    ...(sourceRepository ? { source_repository_in: sourceRepository } : {}),
    ...(purpose && purpose !== 'ci' ? { purpose_in: purpose } : {}),
    ...(requestId ? { request_id_in: requestId } : {}),
  };

  const leased = await db.rpc('atax_fmrl_pool_lease_v1', leaseParams);
  if (leased?.status === 'active') {
    if (sourceRepository && leased.source_repository && leased.source_repository.toLowerCase() !== sourceRepository.toLowerCase()) {
      throw new Error('FMRL pool source repository isolation violation');
    }
    if (leased.repository_full_name && leased.security_config_hash && leased.security_config_hash !== securityHash) {
      try {
        const existingWf = await gh(fetcher, API + '/repos/' + leased.repository_full_name + '/contents/' + WORKFLOW_PATH, selected.token);
        if (existingWf?.sha) {
          await putFile(
            fetcher,
            leased.repository_full_name,
            WORKFLOW_PATH,
            POOL_WORKFLOW,
            selected.token,
            'chore: upgrade ATAX FMRL pooled CI bridge workflow',
            existingWf.sha
          );
        }
      } catch {}
    }
    if (leased.repository_full_name && cloneToken) {
      await secretWriter(fetcher, leased.repository_full_name, selected.token, 'FMRL_PRIVATE_REPO_TOKEN', cloneToken);
    }
    return leased;
  }

  if (leased?.status === 'busy') {
    const staleCheckTs = Date.parse(leased.updated_at || leased.leased_at || '');
    const isStaleAge = Number.isFinite(staleCheckTs) && (Date.now() - staleCheckTs) > 5 * 60 * 1000;
    let recovered = false;
    if (isStaleAge && leased.pool_id && leased.active_run_id) {
      try {
        const existingRun = await db.rpc('atax_fmrl_run_get_v1', { request_id_in: leased.active_run_id });
        if (!existingRun) {
          const released = await db.rpc('atax_fmrl_pool_release_v1', {
            pool_id_in: leased.pool_id,
            request_id_in: leased.active_run_id,
            outcome_in: 'cancelled',
            checkout_cleaned_in: true,
          });
          if (released?.status === 'active' || released?.status === 'idle') {
            const reLeased = await db.rpc('atax_fmrl_pool_lease_v1', leaseParams);
            if (reLeased?.status === 'active') {
              return reLeased;
            }
          }
        }
      } catch {}
    }
    if (!recovered) {
      throw new Error(
        `FMRL workspace ${leased.repository_full_name} is currently leased by active run ${leased.active_run_id}; refusing concurrent mutation.`
      );
    }
  }

  if (
    (leased?.status === 'expired' || leased?.status === 'abandoned' || leased?.status === 'failed' || leased?.status === 'incompatible') &&
    leased.repository_full_name
  ) {
    const deletionGate = isFmrlPoolEligibleForDeletion(leased);
    if (deletionGate.eligible) {
      await retirePoolWith404({
        db,
        fetcher,
        repositoryFullName: leased.repository_full_name,
        poolId: leased.pool_id,
        token: selected.token,
      });
    } else if (leased.status === 'expired') {
      // Keep reusing the existing FMRL public repo until BOTH >= 7 days old AND >= 2000 PR runs.
      if (cloneToken) {
        await secretWriter(fetcher, leased.repository_full_name, selected.token, 'FMRL_PRIVATE_REPO_TOKEN', cloneToken);
      }
      return {
        ...leased,
        status: 'active',
        retention_extended: true,
        retention_gate: deletionGate,
      };
    }
  }

  const identity = await gh(fetcher, API + '/user', selected.token);
  const name = poolName(selected.alias);
  const created = await gh(fetcher, API + '/user/repos', selected.token, 'POST', {
    name,
    description: 'ATAX FMRL pooled CI bridge; public by design, no source code.',
    private: false,
    auto_init: true,
  });

  try {
    if (created.full_name !== identity.login + '/' + name) {
      throw new Error('FMRL pool owner verification failed');
    }
    await putFile(fetcher, created.full_name, WORKFLOW_PATH, POOL_WORKFLOW, selected.token, 'chore: install ATAX FMRL pooled CI bridge');
    await secretWriter(fetcher, created.full_name, selected.token, 'FMRL_PRIVATE_REPO_TOKEN', cloneToken || selected.token);
    return await db.rpc('atax_fmrl_pool_register_v1', {
      provider_in: 'github',
      account_alias_in: selected.alias,
      repository_provider_in: 'github',
      repository_full_name_in: created.full_name,
      ...(sourceRepository ? { source_repository_in: sourceRepository } : {}),
      ...(purpose && purpose !== 'ci' ? { purpose_in: purpose } : {}),
      ttl_hours_in: effectiveTtl,
      ...(sourceRepository ? { security_config_hash_in: securityHash, owner_login_in: identity.login } : {}),
      ...(requestId ? { request_id_in: requestId } : {}),
    });
  } catch (err) {
    try {
      await deleteRepoAllow404(fetcher, created.full_name, selected.token);
      await verify404(fetcher, created.full_name, selected.token, true);
    } catch {}
    throw err;
  }
}

export async function releaseGithubFmrlPool({ db, fetcher, selected, poolId, requestId, repositoryFullName, outcome, checkoutCleaned, nowMs = Date.now() }) {
  const released = await db.rpc('atax_fmrl_pool_release_v1', {
    pool_id_in: poolId,
    request_id_in: requestId,
    outcome_in: outcome,
    checkout_cleaned_in: checkoutCleaned,
  });
  if (released?.status === 'retiring' && repositoryFullName) {
    const deletionGate = isFmrlPoolEligibleForDeletion(released, nowMs);
    if (!deletionGate.eligible) {
      return {
        ...released,
        status: 'retained',
        deletion_deferred: true,
        retention_gate: deletionGate,
      };
    }
    await retirePoolWith404({
      db,
      fetcher,
      repositoryFullName,
      poolId,
      token: selected.token,
    });
    return { ...released, status: 'retired', cleanup_verified: true, retention_gate: deletionGate };
  }
  return released;
}

export async function cleanupExpiredGithubFmrlPools({ db, fetcher, selected, nowMs = Date.now() }) {
  const candidates = await db.rpc('atax_fmrl_pool_cleanup_candidates_v1', {
    provider_in: 'github',
    account_alias_in: selected.alias,
  });
  const deleted = [];
  const retained = [];
  const failed = [];
  for (const item of Array.isArray(candidates) ? candidates : []) {
    const deletionGate = isFmrlPoolEligibleForDeletion(item, nowMs);
    if (!deletionGate.eligible) {
      retained.push({
        pool_id: item.pool_id,
        repository: item.repository_full_name,
        ...deletionGate,
      });
      continue;
    }
    try {
      await retirePoolWith404({
        db,
        fetcher,
        repositoryFullName: item.repository_full_name,
        poolId: item.pool_id,
        token: selected.token,
      });
      deleted.push(item.repository_full_name);
    } catch (err) {
      failed.push({ repository: item.repository_full_name, error: err.message });
    }
  }
  if (failed.length > 0) {
    throw new Error('FMRL pool cleanup verification failed: ' + failed.map((f) => `${f.repository} (${f.error})`).join(', '));
  }
  return { deleted, retained, failed };
}

export async function configureGithubFmrlRun({
  db,
  fetcher,
  selected,
  pool,
  requestId,
  repository,
  ref,
  event,
  workflow,
  mode,
  branch,
  command = '',
  secretWriter = putSecret,
}) {
  if (!NAME_SAFE.test(pool.repository_full_name.split('/').pop() || '')) {
    throw new Error('Invalid FMRL pool repository');
  }
  if (pool.source_repository && pool.source_repository.toLowerCase() !== repository.toLowerCase()) {
    throw new Error('Refusing to configure FMRL run: pool is bound to a different source repository');
  }
  const cleanCommand = typeof command === 'string' ? command.trim() : '';
  const runConfig = JSON.stringify({
    repository,
    ref,
    event: event || 'push',
    workflow: workflow || '',
    mode: mode || 'direct',
    branch: branch || '',
    command_b64: cleanCommand ? Buffer.from(cleanCommand, 'utf8').toString('base64') : '',
    request_id: requestId,
  });
  await secretWriter(fetcher, pool.repository_full_name, selected.token, 'FMRL_RUN_CONFIG', runConfig);
  return db.rpc('atax_fmrl_run_register_v1', {
    request_id_in: requestId,
    pool_id_in: pool.pool_id,
    provider_in: 'github',
    account_alias_in: selected.alias,
    repository_full_name_in: pool.repository_full_name,
    target_repository_in: repository,
    target_ref_in: ref,
    mode_in: mode || 'direct',
    workflow_in: workflow || null,
    branch_in: branch || null,
  });
}

export const fmrlPoolConstants = {
  POOL_TTL_HOURS: DEFAULT_POOL_TTL_HOURS,
  MIN_POOL_RETENTION_HOURS,
  DEFAULT_POOL_TTL_HOURS,
  MAX_POOL_TTL_HOURS,
  MIN_POOL_PR_RUNS_BEFORE_DELETE,
  WORKFLOW_PATH,
  POOL_WORKFLOW,
};
