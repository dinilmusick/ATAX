#!/usr/bin/env python3
"""Provision, reuse, lease, and retire disposable FMRL public bridges for private CI.

ATAX is control-plane only. Private source is never copied into the public
repository. The bridge contains only a static workflow (and optional static
writeback helpers), stores least-privilege tokens and target metadata as
encrypted Actions secrets, clones the private target at runtime at an exact
40-character commit SHA, executes checks, removes the checkout before the job
ends, and enforces configurable retention, concurrency isolation, and
independent 404 deletion verification.
"""
from __future__ import annotations

import argparse
import base64
from datetime import datetime, timedelta, timezone
import fcntl
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
from typing import Any, Callable, Mapping
from urllib import error, request
import uuid

API_ROOT = "https://api.github.com"
HEADERS = {
    "Accept": "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "atax-disposable-github-workspace",
}

DEFAULT_RETENTION_HOURS = 48.0
MAX_RETENTION_HOURS = 720.0
DEFAULT_LEASE_TTL_SECONDS = 3600
ALIAS_RE = re.compile(r"^[A-Z][A-Z0-9_]{0,47}$")
REPO_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
SHA40_RE = re.compile(r"^[0-9a-f]{40}$")
FMRL_NAME_RE = re.compile(r"^FMRL-[A-Za-z0-9-]+$")
PURPOSE_BY_MODE = {
    "direct": "ci",
    "act": "ci",
    "repair": "repair",
    "artifact": "artifact",
    "skill": "skill",
}

WORKFLOW = """name: Disposable FMRL Private CI

on:
  push:
    branches: [main]
    paths: [.fmrl/execute]
  workflow_dispatch:

permissions:
  contents: read

jobs:
  private-ci:
    runs-on: ubuntu-latest
    timeout-minutes: 45
    env:
      FMRL_EXECUTION_MODE: ${{ secrets.FMRL_EXECUTION_MODE }}
    steps:
      - name: Checkout trusted static public FMRL writeback helper
        if: env.FMRL_EXECUTION_MODE == 'repair' || env.FMRL_EXECUTION_MODE == 'artifact'
        uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683
        with:
          persist-credentials: false

      - name: Verify secret-bound private identity and exact commit
        env:
          TARGET_REPOSITORY: ${{ secrets.FMRL_TARGET_REPOSITORY }}
          TARGET_REF: ${{ secrets.FMRL_TARGET_REF }}
        shell: bash
        run: |
          set -euo pipefail
          [[ "$TARGET_REPOSITORY" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]
          [[ "$TARGET_REF" =~ ^[0-9a-f]{40}$ ]]
          [[ "$FMRL_EXECUTION_MODE" =~ ^(direct|act|repair|artifact|skill)$ ]]

      - name: Clone private target at runtime
        env:
          PRIVATE_REPO_TOKEN: ${{ secrets.PRIVATE_REPO_TOKEN }}
          TARGET_REPOSITORY: ${{ secrets.FMRL_TARGET_REPOSITORY }}
          TARGET_REF: ${{ secrets.FMRL_TARGET_REF }}
        shell: bash
        run: |
          set -euo pipefail
          test -n "$PRIVATE_REPO_TOKEN"
          rm -rf target
          # GitHub Git-over-HTTPS uses username/token credentials, not a REST API Bearer header.
          # Credentials are supplied only to this checkout step, never stored in a remote URL.
          askpass="$(mktemp)"
          trap 'rm -f "$askpass" /tmp/fmrl-clone-private.log' EXIT
          cat > "$askpass" <<'ASKPASS'
          #!/usr/bin/env bash
          case "$1" in
            *Username*) printf %s 'x-access-token' ;;
            *Password*) printf %s "$PRIVATE_REPO_TOKEN" ;;
            *) exit 1 ;;
          esac
          ASKPASS
          chmod 700 "$askpass"
          export GIT_ASKPASS="$askpass" GIT_TERMINAL_PROMPT=0
          # Even Git stderr can contain the private repository URL and SHA.
          # Suppress all raw clone/checkout output to a transient runner-only
          # file; only sanitized step status is allowed in public job logs.
          if ! git -c credential.helper= \\
            clone --no-checkout "https://github.com/$TARGET_REPOSITORY.git" target \\
            >/tmp/fmrl-clone-private.log 2>&1; then
            echo "FMRL private clone failed (details suppressed)" >&2
            exit 1
          fi
          if ! git -C target -c credential.helper= \\
            fetch --no-tags origin "$TARGET_REF" \\
            >>/tmp/fmrl-clone-private.log 2>&1; then
            echo "FMRL exact private SHA fetch failed (details suppressed)" >&2
            exit 1
          fi
          if ! git -C target checkout --detach FETCH_HEAD \\
            >>/tmp/fmrl-clone-private.log 2>&1; then
            echo "FMRL exact private SHA checkout failed (details suppressed)" >&2
            exit 1
          fi
          test "$(git -C target rev-parse HEAD)" = "$TARGET_REF"
          rm -f /tmp/fmrl-clone-private.log
          echo "FMRL exact private SHA verified without exposing its value"

      - name: Execute executable skill
        if: env.FMRL_EXECUTION_MODE == 'skill'
        env:
          SKILL_COMMAND: ${{ secrets.FMRL_SKILL_COMMAND }}
          SKILL_INSTALL: ${{ secrets.FMRL_SKILL_INSTALL }}
          SKILL_WORKDIR: ${{ secrets.FMRL_SKILL_WORKDIR }}
          SKILL_OUTPUT: ${{ secrets.FMRL_SKILL_OUTPUT }}
        shell: bash
        run: |
          set -euo pipefail
          [[ -n "$SKILL_COMMAND" ]] || { echo "FMRL skill command missing" >&2; exit 2; }
          if [[ -n "$SKILL_WORKDIR" ]]; then
            [[ -d "target/$SKILL_WORKDIR" ]] || { echo "FMRL skill working directory missing" >&2; exit 2; }
            cd "target/$SKILL_WORKDIR"
          else
            cd target
          fi
          if [[ -n "$SKILL_INSTALL" ]]; then
            bash -lc "$SKILL_INSTALL" >/tmp/fmrl-skill-install.log 2>&1 || {
              echo "FMRL skill dependency installation failed"
              grep -Eo 'TS[0-9]{4}|ERR_[A-Z0-9_]+|E[A-Z0-9_]+' /tmp/fmrl-skill-install.log | sort -u | head -n 16 | sed 's/^/Safe error identifier: /' || true
              rm -f /tmp/fmrl-skill-install.log
              exit 1
            }
            rm -f /tmp/fmrl-skill-install.log
          fi
          set +e
          bash -lc "$SKILL_COMMAND" >/tmp/fmrl-skill-raw.log 2>&1
          status=$?
          set -e
          echo "FMRL executable skill: $([[ $status == 0 ]] && echo PASS || echo FAIL)"
          echo "FMRL executable skill exit code: $status"
          if [[ -n "$SKILL_OUTPUT" && -f "$SKILL_OUTPUT" ]]; then
            test "$(wc -c < "$SKILL_OUTPUT")" -le 1048576
            mkdir -p "$GITHUB_WORKSPACE/fmrl-output"
            cp -- "$SKILL_OUTPUT" "$GITHUB_WORKSPACE/fmrl-output/result"
            echo "FMRL executable skill produced bounded output artifact."
          fi
          if [[ "$status" != 0 ]]; then
            grep -Eo 'TS[0-9]{4}|ERR_[A-Z0-9_]+|E[A-Z0-9_]+' /tmp/fmrl-skill-raw.log | sort -u | head -n 16 | sed 's/^/Safe error identifier: /' || true
          fi
          rm -f /tmp/fmrl-skill-raw.log
          exit "$status"

      - name: Install pinned act
        if: env.FMRL_EXECUTION_MODE == 'act'
        shell: bash
        run: |
          set -euo pipefail
          curl -fsSL --retry 6 --retry-delay 4 --retry-all-errors --connect-timeout 20 --max-time 180 \\
            https://github.com/nektos/act/releases/download/v0.2.89/act_Linux_x86_64.tar.gz -o /tmp/act.tar.gz
          echo "0191d6f1f3b716b5c55820032605d05fc3c1cdbf581ebeff655019e5dd1524c0  /tmp/act.tar.gz" | sha256sum -c -
          tar -xzf /tmp/act.tar.gz -C /tmp act
          sudo install -m 0755 /tmp/act /usr/local/bin/act

      - name: Execute target workflow
        if: env.FMRL_EXECUTION_MODE == 'act'
        env:
          TARGET_EVENT: ${{ secrets.FMRL_TARGET_EVENT }}
          TARGET_WORKFLOW: ${{ secrets.FMRL_TARGET_WORKFLOW }}
        shell: bash
        run: |
          set -euo pipefail
          cd target
          test -d .git
          # Nested act on GitHub-hosted runners must mount the checked-out private worktree.
          # This mount exists only inside the ephemeral runner; no source is committed to FMRL.
          args=("$TARGET_EVENT" "--bind" "--directory" "$PWD" "--platform" "ubuntu-latest=catthehacker/ubuntu:act-latest" "--platform" "ubuntu-24.04=catthehacker/ubuntu:act-latest")
          if [[ -n "$TARGET_WORKFLOW" && "$TARGET_WORKFLOW" != "-" ]]; then
            [[ "$TARGET_WORKFLOW" =~ ^[A-Za-z0-9_.-]+\\.ya?ml$ ]] || exit 2
            test -f ".github/workflows/$TARGET_WORKFLOW"
            args+=("-W" ".github/workflows/$TARGET_WORKFLOW")
          fi
          # Never stream private target test output into the public FMRL job log.
          # Retain raw output only in this transient runner and report safe
          # categories/codes, not paths, source fragments, or secret values.
          set +e
          act "${args[@]}" >/tmp/fmrl-nested-raw.log 2>&1
          nested_status=$?
          set -e
          python3 - <<'DIAGNOSTICS'
          import collections
          import re
          from pathlib import Path

          value = Path('/tmp/fmrl-nested-raw.log').read_text(errors='replace')
          counts = collections.Counter()
          signals = (
              ('typescript', r'TS[0-9]{4}'),
              ('npm-install', r'npm (?:ERR!|error) code [A-Za-z0-9_-]+'),
              ('dependency-resolution', r'ERESOLVE|ERR_PNPM_[A-Z0-9_]+'),
              ('missing-module', r'cannot find module|module not found'),
              ('docker-daemon', r'cannot connect to the docker daemon'),
              ('docker-image', r'failed to pull image|docker.*(?:denied|rate limit|error response)'),
              ('permission', r'permission denied|resource not accessible'),
              ('network', r'getaddrinfo|econnreset|etimedout|name resolution'),
              ('disk', r'no space left on device'),
              ('runtime-error', r'(?:typeerror|syntaxerror|referenceerror|assertionerror)'),
              ('act-error', r'(?:act).*?(?:error|failed|fatal)'),
          )
          for category, pattern in signals:
              counts[category] = len(re.findall(pattern, value, flags=re.I))
          codes = sorted(set(re.findall(r'TS[0-9]{4}|ERR_PNPM_[A-Z0-9_]+|(?<=npm error code )[A-Z0-9_-]+', value)))
          print('FMRL nested execution diagnostic: raw target output suppressed')
          print('Nested failure categories: ' + ', '.join(
              '%s=%d' % (key, num) for key, num in counts.items() if num
          ) if any(counts.values()) else 'No recognized safe failure categories')
          print('Safe error identifiers: ' + ', '.join(codes[:16]) if codes else 'No safe code identifier found')
          DIAGNOSTICS
          rm -f /tmp/fmrl-nested-raw.log
          exit "$nested_status"

      - name: Set up direct-suite Node host
        if: env.FMRL_EXECUTION_MODE == 'direct' || env.FMRL_EXECUTION_MODE == 'repair' || env.FMRL_EXECUTION_MODE == 'artifact'
        uses: actions/setup-node@v4
        with:
          node-version: '24'

      - name: Set up frozen pnpm host
        if: env.FMRL_EXECUTION_MODE == 'direct' || env.FMRL_EXECUTION_MODE == 'repair' || env.FMRL_EXECUTION_MODE == 'artifact'
        uses: pnpm/action-setup@v4
        with:
          version: 10.33.0

      - name: Run portable private-suite checks (not full workflow parity)
        if: env.FMRL_EXECUTION_MODE == 'direct'
        shell: bash
        run: |
          set -euo pipefail
          set +e
          (
            set -euo pipefail
            cd target
            test -f package.json
            if [[ -f pnpm-lock.yaml ]]; then
              pnpm install --frozen-lockfile
              export FMRL_PACKAGE_MANAGER=pnpm
            elif [[ -f package-lock.json ]]; then
              npm ci --include=optional --no-audit --no-fund
              export FMRL_PACKAGE_MANAGER=npm
            else
              exit 42
            fi
            node --input-type=module <<'NODE'
            import fs from 'node:fs';
            import {spawnSync} from 'node:child_process';
            const p=JSON.parse(fs.readFileSync('package.json','utf8'));
            const scripts=p.scripts || {};
            const manager=process.env.FMRL_PACKAGE_MANAGER;
            if (!scripts.test || !scripts.build || !(scripts.typecheck || scripts.lint))
              throw new Error('Direct CI requires test, build and lint/typecheck');
            // Verify generated bundle/artifacts only AFTER building the app.
            // Running verify:bundle against a missing dist/ is a false CI failure.
            const ordered=['check:canonical-ui','lint','typecheck','validate:api',
              'verify:ecosystem-package-chain','verify:architecture','build',
              'verify:bundle','test','verify:build-artifacts'];
            const executed=[];
            for (const name of ordered) {
              if (!scripts[name]) continue;
              const r=spawnSync(manager,['run',name],{cwd:process.cwd(),
                stdio:'inherit',env:process.env});
              if (r.error) throw r.error;
              if (r.status !== 0) {
                // The mandatory gate has already failed. The diagnostic is
                // strictly additive, owner-scoped, and read-only. Its entire
                // output remains in the ephemeral private raw log; only the
                // static allowlisted categories below leave this runner.
                if (name === 'validate:api' && p.name === 'frnes' &&
                    scripts['validate:diagnostic'] === 'node scripts/frnes-validate-skipo.mjs') {
                  const diagnostic=spawnSync(manager,['run','validate:diagnostic'],{
                    cwd:process.cwd(),encoding:'utf8',stdio:['ignore','pipe','pipe'],
                    env:process.env,timeout:40000,maxBuffer:16*1024*1024,
                  });
                  // Fixed status only; child stdout/stderr stay private and
                  // never enter the disposable public runner's printed logs.
                  const diagnosticText=String(diagnostic.stderr||'');
                  const state=diagnostic.error?'spawn-error'
                    :diagnosticText.includes('Skipo verifier could not execute')?'process-unavailable'
                    :diagnosticText.includes('Skipo verifier returned invalid JSON')?'invalid-json'
                    :diagnosticText.includes('Skipo canonical verification failed')?'report-rejected'
                    :diagnostic.status===0?'diagnostic-clean'
                    :'unclassified';
                  console.log('FMRL Frnes diagnostic state: '+state);
                  if (state === 'invalid-json' || state === 'process-unavailable' ||
                      state === 'unclassified') {
                    // Only inspect a second read-only Skipo verify privately.
                    // The code/trace stays in memory in the disposable runner.
                    const direct=spawnSync(manager,['exec','skipo','verify','.'],{
                      cwd:process.cwd(),encoding:'utf8',
                      stdio:['ignore','pipe','pipe'],env:process.env,
                      timeout:40000,maxBuffer:16*1024*1024,
                    });
                    let parseable=false;
                    try {
                      const report=JSON.parse(String(direct.stdout||''));
                      parseable=report!==null && typeof report==='object';
                    } catch {}
                    console.log('FMRL Frnes verifier JSON: '+(parseable?'yes':'no'));
                    const matches=String(direct.stderr||'').match(
                      /\\b(?:FileNotFoundError|ValueError|KeyError|TypeError|ModuleNotFoundError|ImportError|PermissionError|RuntimeError|JSONDecodeError)\\b/g
                    );
                    const fixedTypes=new Set(['FileNotFoundError','ValueError',
                      'KeyError','TypeError','ModuleNotFoundError','ImportError',
                      'PermissionError','RuntimeError','JSONDecodeError']);
                    const code=matches?.at(-1);
                    console.log('FMRL Frnes exception class: '+
                      (fixedTypes.has(code)?code:'none'));
                  }
                }
                throw new Error('Direct CI failed: '+name+' exit='+r.status);
              }
              executed.push(name);
            }
            if (!executed.includes('test') || !executed.includes('build'))
              throw new Error('Missing mandatory direct CI gates');
            console.log('FMRL portable checks passed: '+executed.join(','));
          NODE
          ) >/tmp/fmrl-direct-raw.log 2>&1
          result=$?
          set -e
          python3 - "$result" <<'SAFE'
          from pathlib import Path
          import re,sys
          output=Path('/tmp/fmrl-direct-raw.log').read_text(errors='replace')
          code=int(sys.argv[1])
          print('FMRL direct suite: '+('PASS' if code==0 else 'FAIL')+'; exit='+str(code))
          print('FMRL coverage: frozen install plus portable package scripts; NOT full workflow parity')
          receipt=re.findall(r'FMRL portable checks passed: ([A-Za-z0-9:_, -]+)',output)
          if receipt: print('FMRL verified script names: '+receipt[-1][:250])
          if code:
              categories={
                'lockfile':r'ERR_PNPM_OUTDATED_LOCKFILE|ERR_PNPM_LOCKFILE_CONFIG_MISMATCH|npm (?:error|ERR!) code EUSAGE|package-lock.json.*(?:in sync|out of sync)',
                'dependency':r'ERESOLVE|ERR_PNPM_[A-Z0-9_]+|npm (?:error|ERR!) code (?:ETARGET|E404)',
                'network':r'getaddrinfo|econnreset|etimedout|ENOTFOUND',
                'typescript':r'TS[0-9]{4}',
                'module':r'cannot find module|module not found',
                'runtime':r'typeerror|syntaxerror|referenceerror|assertionerror'}
              codes=sorted(set(re.findall(
                r'ERR_PNPM_[A-Z0-9_]+|(?<=npm error code )[A-Z0-9_]+|(?<=npm ERR! code )[A-Z0-9_]+',
                output,re.I)))
              summary=', '.join(
                key+'='+str(len(re.findall(pat,output,re.I))) for key,pat in categories.items()
                if re.search(pat,output,re.I))
              if codes: summary+=' codes='+','.join(codes[:8])
              clean_out=re.sub(r'\\x1b\\[[0-9;]*m','',output)
              not_oks=re.findall(r'^\\s*not ok\\s+[0-9]+\\s+-\\s+([^\\r\\n]{1,100})',clean_out,re.M)
              if not_oks:
                  safe_test=re.sub(r'(?:gh[pousr]_[A-Za-z0-9_]+|Bearer\\s+\\S+)','[redacted]',not_oks[-1].strip())
                  summary=(summary+' | test='+safe_test) if summary else ('test='+safe_test)
              assertions=re.findall(r'AssertionError(?:\\s*\\[ERR_ASSERTION\\])?:\\s*([^\\r\\n]{1,140}(?:\\r?\\n[^\\r\\n]{0,80}){0,5})',clean_out,re.I)
              if assertions:
                  flat=' '.join(line.strip() for line in assertions[-1].splitlines() if line.strip() and not line.strip().startswith('+ actual'))
                  safe_msg=re.sub(r'(?:gh[pousr]_[A-Za-z0-9_]+|Bearer\\s+\\S+)','[redacted]',flat)
                  summary=(summary+' | assert='+safe_msg) if summary else ('assert='+safe_msg)
              print('FMRL failure categories: '+summary[:320])
              failed=re.search(r'Direct CI failed: ([A-Za-z0-9:._-]+) exit=([0-9]+)',output)
              print('FMRL failing gate: '+(failed.group(1) if failed else 'frozen-install-or-setup'))
              # Only fixed-format error identifiers and npm script names are public.
              # Source lines, paths, stack traces and arbitrary target stdout remain private.
              ts_codes=sorted(set(re.findall(r'TS[0-9]{4}',output)))
              if ts_codes:
                  print('FMRL TypeScript codes: '+','.join(ts_codes[:12]))
              locs=re.findall(
                  r'(?m)^FMRL TypeScript locations: ([A-Za-z0-9_./@\\-]+\\.(?:tsx?|mts|cts)):([0-9]{1,5}):([0-9]{1,5}) (TS[0-9]{4}) (.{1,180})$',output)
              relayed=set()
              for path,line,col,ts_code,reason in locs:
                  if (path,line,ts_code) in relayed:
                      continue
                  relayed.add((path,line,ts_code))
                  safe_reason=re.sub(r'(?:gh[pousr]_[A-Za-z0-9_]+|Bearer\\s+\\S+)','[redacted]',reason)
                  print('FMRL TypeScript locations: '+path+':'+line+':'+col+' '+ts_code+' '+safe_reason)
                  if len(relayed)>=8:
                      break
              nested=re.findall(
                  r'^> .{1,120} (test:[A-Za-z0-9:_-]+|verify:[A-Za-z0-9:_-]+|check:[A-Za-z0-9:_-]+|build(?::[A-Za-z0-9:_-]+)?|typecheck) *$',
                  output,re.M)
              if nested:
                  print('FMRL last observed nested script: '+nested[-1])
              # Restrict public diagnostics to package-manager error identifiers.
              # Do not print dependency names, private paths, source, or raw logs.
              codes=sorted(set(re.findall(
                r'ERR_PNPM_[A-Z0-9_]+|(?<=npm error code )[A-Z0-9_-]+|(?<=npm ERR! code )[A-Z0-9_-]+',
                output,re.I)))
              print('Safe error identifiers: '+(','.join(codes[:12]) if codes else 'none'))
              # Fixed-format error codes and allowlisted test-script stages only.
              ts_codes=sorted(set(re.findall(r'\\bTS[0-9]{4}\\b',output)))
              print('FMRL TypeScript codes: '+(','.join(ts_codes[:12]) if ts_codes else 'none'))
              # Only these audited Skipo invariant codes may leave the
              # private runner; no raw diagnostics, paths, strings or tokens.
              approved={
                  'SKIPO_CANONICAL_DEPENDENCY_MISMATCH',
                  'SKIPO_DEPENDENCY_STATE_MISMATCH',
                  'SKIPO_VERSION_MISMATCH',
                  'SKIPO_MIGRATION_NOT_APPLIED',
                  'SKIPO_MIGRATION_PENDING',
                  'SKIPO_MIGRATION_STATE_INVALID',
                  'SKIPO_GENERATED_MISSING',
                  'SKIPO_CHECKSUM_MISMATCH',
                  'SKIPO_PROVIDER_OWNERSHIP_MISMATCH',
                  'SKIPO_ARCHITECTURE_AMBIGUOUS',
                  'SKIPO_NONCANONICAL_SOURCE',
                  'SKIPO_CONSTRAINT_ENV-001',
                  'SKIPO_CONSTRAINT_VALIDATOR_FAILED',
                  'SKIPO_DEPENDENCY_MIGRATION_INCOMPLETE',
                  'SKIPO_FORBIDDEN_ENVIRONMENT_VARIABLE',
                  'SKIPO_CANONICAL_SHELL_INVALID',
                  'SKIPO_ARCHITECTURAL_DRIFT_RETIRE',
                  'SEM000',
                  'SEM101',
                  'SEM102',
                  'SEM103',
                  'SEM104',
                  'SEM105',
                  'SEM106',
                  'SEM107',
                  'SEM108',
                  'SEM109',
                  'SKP-POL-DEP-AWS',
                  'SKP-POL-DEP-GOOGLE',
                  'SKP-POL-EXCEPTION-EXPIRED',
                  'SKP-POL-EXT-RESERVED',
                  'SKP-POL-GEN-AUTH',
                  'SKP-POL-IMP-AWS-SDK',
                  'SKP-POL-IMP-GOOGLE-SDK',
                  'SKP-POL-IMP-GOOGLEAPIS',
                  'SKP-POL-INV-GUEST-LEASE',
                  'SKP-POL-INV-NO-MODULE',
                  'SKP-POL-LOCAL-AUTH-PAGE',
                  'SKP-POL-LOCAL-CREATE-DIALOG',
                  'SKP-POL-LOCAL-TILES-MENU',
                  'SKP-POL-OWN-FLOKS',
                  'SKP-POL-OWN-FRNLTS',
                  'SKP-POL-OWN-KLOKS',
                  'SKP-POL-OWN-KRNL',
                  'SKP-POL-POLICY-INVALID',
                  'SKP-POL-ROOT-INVALID',
                  'SKP-POL-STRUCT-AUTH',
                  'SKP-POL-STRUCT-MAIN',
                  'SKP-POL-STRUCT-SETTINGS',
                  'SKP-POL-STRUCT-WORKSPACE',
                  'SKP-POL-UNSAFE-PATH',
              }
              seen=set(re.findall(r'\\b(?:SKIPO_[A-Z0-9_-]+|SKP-POL-[A-Z0-9-]+|SEM[0-9]{3})\\b',output))
              safe=sorted(seen.intersection(approved))
              print('FMRL Skipo rule IDs: '+(','.join(safe) if safe else 'none'))
              # Frnes emits only fixed private migration error categories.
              allowed_categories={'missing-contract','unapplied','lockfile',
                  'installed','migration-path','unsafe-path','deprecated-pattern',
                  'integrity','version','unclassified',
                  'invalid-exact-version','unsupported-specifier',
                  'invalid-requirement','invalid-package-declaration',
                  'required-dependency','conflicting-constraints',
                  'incompatible-range','skipo-version-requirement',
                  'invalid-contract','missing-provider-declaration',
                  'invalid-baseline','version-other',
                  # Frnes read-only Skipo verification status classifier emits
                  # only these fixed enums (never raw input or rule text).
                  'cli-exit-nonzero','root-not-ok','operation-unexpected',
                  'root-status-unexpected','diagnostics-not-array',
                  'diagnostics-present','independent-absent',
                  'architecture-failed','maintenance-failed',
                  'capabilities-failed','environment-failed',
                  'dependency-failed','shell-failed','independent-failed',
                  'independent-unclassified','policy-diagnostics',
                  'semantic-diagnostics','skipo-diagnostics',
                  'other-diagnostics','policy-not-compliant',
                  'semantic-not-compliant','contract-status'}
              observed=re.findall(
                  r'(?m)^FMRL Skipo migration categories: ([a-z,-]{1,160})$',
                  output)
              items=set(observed[-1].split(',')) if observed else set()
              safe_classes=sorted(items.intersection(allowed_categories))
              print('FMRL Skipo migration categories: '+(
                  ','.join(safe_classes) if safe_classes else 'none'))
              # Consolidated bounded diagnoses from legacy PRs #1550/#1465.
              # Only fixed category labels leave the private transient runner.
              # No lines/columns, filenames, package names or raw logs.
              migration_signatures={
                  'missing-shipped-contract':r'Missing package-shipped migration contract',
                  'missing-provider-contract':r'No migration contract shipped by',
                  'bad-contract-schema':r'Invalid migration contract identity/schema',
                  'pending-journal':r'Pending migration journal',
                  'unapplied-steps':r'Unapplied dependency migrations',
                  'installed-identity':r'Installed package identity mismatch',
                  'installed-lock-mismatch':r'Manifest/installed/lockfile mismatch',
                  'invalid-importer':r'Missing or inconsistent pnpm importer entry',
                  'unsupported-lock':r'Unsupported pnpm lockfile',
                  'invalid-version':r'Invalid exact dependency version',
                  'bad-specifier':r'Unsupported or ambiguous package specifier',
                  'missing-declaration':r'Required migration dependency not declared',
                  'incompatible-requirement':r'violates required range',
                  'conflicting-requirements':r'Conflicting dependency constraints',
                  'missing-package-file':r'FileNotFoundError',
              }
              migration_labels=sorted(name for name,pat in migration_signatures.items()
                  if re.search(pat,output,re.I))
              print('FMRL dependency migration categories: '+(
                  ','.join(migration_labels[:8]) if migration_labels else 'none'))
              if 'ERR_PNPM_BROKEN_LOCKFILE' in output:
                  pnpm_parse_signatures={
                      'multiple-documents':r'expected a single document in the stream',
                      'unexpected-scalar':r'unexpected event: expected string scalar',
                      'duplicate-yaml-key':r'duplicated mapping key',
                      'yaml-indentation':r'bad indentation|mapping values are not allowed',
                      'yaml-document-boundary':r'end of the stream or a document separator is expected',
                      'yaml-unexpected-end':r'unexpected end of the stream',
                      'yaml-unknown-anchor':r'unidentified alias|unknown anchor',
                      'invalid-lockfile-shape':r'invalid type|expected.*mapping|unexpected mapping',
                  }
                  matched=next((name for name,pat in pnpm_parse_signatures.items()
                      if re.search(pat,output,re.I)), 'unclassified')
                  print('FMRL lockfile parse cause: '+matched)

              allowed_states={'spawn-error','process-unavailable',
                  'invalid-json','report-rejected','diagnostic-clean','unclassified'}
              receipts=re.findall(
                  r'(?m)^FMRL Frnes diagnostic state: ([a-z-]{1,40})$',output)
              state=receipts[-1] if receipts and receipts[-1] in allowed_states else 'not-run'
              print('FMRL Frnes diagnostic state: '+state)
              values=re.findall(r'(?m)^FMRL Frnes verifier JSON: (yes|no)$',output)
              print('FMRL Frnes verifier JSON: '+(values[-1] if values else 'unknown'))
              allowed_errors={'FileNotFoundError','ValueError','KeyError','TypeError',
                  'ModuleNotFoundError','ImportError','PermissionError',
                  'RuntimeError','JSONDecodeError','none'}
              errors=re.findall(
                  r'(?m)^FMRL Frnes exception class: ([A-Za-z]{1,40})$',output)
              code=errors[-1] if errors and errors[-1] in allowed_errors else 'unknown'
              print('FMRL Frnes exception class: '+code)
              subgates=re.findall(
                r'(?m)^>\\s*[^\\n\\s]+\\s+(test:(?:google-sdk-boundary|integration|system-env|architecture|ecosystem-hardening)|verify:ecosystem-package-chain)(?:\\s|$)',
                output)
              print('FMRL last observed nested script: '+(subgates[-1] if subgates else 'unknown'))
          SAFE
          rm -f /tmp/fmrl-direct-raw.log
          exit "$result"

      - name: Regenerate one lockfile without executing target scripts
        if: env.FMRL_EXECUTION_MODE == 'repair'
        shell: bash
        env:
          TARGET_REPOSITORY: ${{ secrets.FMRL_TARGET_REPOSITORY }}
        run: |
          set -euo pipefail
          test -d target/.git
          test ! -e target/.pnpmfile.cjs
          test ! -e target/.pnpmfile.mjs
          status=0
          if [[ -f target/pnpm-lock.yaml ]]; then
            test -f target/package.json
            (
              cd target && pnpm install --lockfile-only --ignore-scripts --fix-lockfile --no-frozen-lockfile &&
                pnpm install --frozen-lockfile --ignore-scripts
              if [[ -f scaffolds/vite/pnpm-lock.yaml && -f scaffolds/vite/package.json ]]; then
                cd scaffolds/vite && pnpm install --lockfile-only --ignore-scripts --fix-lockfile --no-frozen-lockfile &&
                  pnpm install --frozen-lockfile --ignore-scripts
              fi
            ) >/tmp/fmrl-repair-raw.log 2>&1 || status=$?
          elif [[ -f target/package.json ]]; then
            (cd target && npm install --package-lock-only --ignore-scripts --no-audit --no-fund &&
               npm ci --ignore-scripts --no-audit --no-fund) >/tmp/fmrl-repair-raw.log 2>&1 || status=$?
          else
            echo 'FMRL repair denied: no supported package manifest'
            exit 1
          fi
          if [[ "$status" != 0 ]]; then
            echo 'FMRL lockfile regeneration failed; target output suppressed'
            grep -Eo 'ERR_PNPM_[A-Z0-9_]+|npm error code [A-Z0-9_]+' /tmp/fmrl-repair-raw.log \\
              | sort -u | head -n 8 | sed 's/^/FMRL safe package error: /' || true
            rm -f /tmp/fmrl-repair-raw.log
            exit 1
          fi
          rm -f /tmp/fmrl-repair-raw.log
          git -C target diff --check >/dev/null
          echo 'FMRL lockfile regenerated and frozen install independently passed'

      - name: Atomically commit only the lockfile to exact private PR head
        if: env.FMRL_EXECUTION_MODE == 'repair'
        shell: bash
        env:
          FMRL_TARGET_REPOSITORY: ${{ secrets.FMRL_TARGET_REPOSITORY }}
          FMRL_TARGET_REF: ${{ secrets.FMRL_TARGET_REF }}
          FMRL_TARGET_BRANCH: ${{ secrets.FMRL_TARGET_BRANCH }}
          FMRL_REPAIR_WRITE_TOKEN: ${{ secrets.FMRL_REPAIR_WRITE_TOKEN }}
        run: |
          set -euo pipefail
          python3 tools/github/fmrl_lock_writer.py


      - name: Rebuild canonical Worker artifact in private ephemeral checkout
        if: env.FMRL_EXECUTION_MODE == 'artifact'
        shell: bash
        env:
          TARGET_REPOSITORY: ${{ secrets.FMRL_TARGET_REPOSITORY }}
        run: |
          set -euo pipefail
          test -d target/.git
          test -f target/package-lock.json
          test ! -e target/.npmrc
          status=0
          (
            set -euo pipefail
            cd target
            npm ci --include=optional --no-audit --no-fund
            npm run build
            npm run typecheck
            test -s api/index.js
            git diff --check -- api/index.js
          ) >/tmp/fmrl-artifact-raw.log 2>&1 || status=$?
          if [[ "$status" != 0 ]]; then
            echo 'FMRL private artifact build failed; raw logs suppressed'
            grep -Eo 'TS[0-9]{4}|npm error code [A-Z0-9_]+|ERR_PNPM_[A-Z0-9_]+' /tmp/fmrl-artifact-raw.log \\
              | sort -u | head -n 12 | sed 's/^/FMRL safe build error: /' || true
          fi
          rm -f /tmp/fmrl-artifact-raw.log
          test "$status" = 0
          echo 'FMRL canonical artifact built; exact-head writeback gated'

      - name: Commit only regenerated Worker artifact to exact private PR head
        if: env.FMRL_EXECUTION_MODE == 'artifact'
        shell: bash
        env:
          FMRL_TARGET_REPOSITORY: ${{ secrets.FMRL_TARGET_REPOSITORY }}
          FMRL_TARGET_REF: ${{ secrets.FMRL_TARGET_REF }}
          FMRL_TARGET_BRANCH: ${{ secrets.FMRL_TARGET_BRANCH }}
          FMRL_REPAIR_WRITE_TOKEN: ${{ secrets.FMRL_REPAIR_WRITE_TOKEN }}
        run: |
          set -euo pipefail
          python3 tools/github/fmrl_artifact_writer.py

      - name: Remove private checkout
        if: always()
        run: |
          set -euo pipefail
          # Nested act containers can create root-owned files in a bind-mounted checkout.
          # Use the host runner sudo to remove the checkout even after a failing target job.
          sudo rm -rf -- target
          test ! -e target
"""

WORKFLOW_SHA256 = hashlib.sha256(WORKFLOW.encode("utf-8")).hexdigest()


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def parse_iso(value: str | None) -> datetime | None:
    if not value:
        return None
    normalized = value.strip()
    if normalized.endswith("Z"):
        normalized = normalized[:-1] + "+00:00"
    dt = datetime.fromisoformat(normalized)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


def format_iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat()


def resolve_retention_hours(
    requested: float | None = None,
    env: Mapping[str, str] | None = None,
) -> float:
    """Resolve configurable workspace retention interval in hours (0 = single-use)."""
    environ = os.environ if env is None else env
    raw = requested
    if raw is None:
        raw_str = environ.get("FMRL_RETENTION_HOURS") or environ.get("FMRL_POOL_TTL_HOURS")
        if raw_str is None or not str(raw_str).strip():
            return DEFAULT_RETENTION_HOURS
        try:
            raw = float(str(raw_str).strip())
        except ValueError as exc:
            raise SystemExit(f"Invalid FMRL_RETENTION_HOURS: {raw_str!r}") from exc
    if not math.isfinite(raw) or raw < 0 or raw > MAX_RETENTION_HOURS:
        raise SystemExit(
            f"Retention hours must be between 0 and {int(MAX_RETENTION_HOURS)}."
        )
    return float(raw)


def list_configured_github_accounts(env: Mapping[str, str] | None = None) -> list[str]:
    """Discover configured GitHub account aliases across GH_KEY_*, GH_TOKEN_*, and CODING_REPO_TOKEN_*."""
    environ = os.environ if env is None else env
    aliases: set[str] = set()
    for key, val in environ.items():
        if not isinstance(val, str) or not val.strip():
            continue
        for prefix in ("GH_KEY_", "GH_TOKEN_", "CODING_REPO_TOKEN_"):
            if key.startswith(prefix):
                alias = key[len(prefix):]
                if ALIAS_RE.fullmatch(alias):
                    aliases.add(alias)
    return sorted(aliases)


def resolve_account_tokens(
    account: str | None = None,
    env: Mapping[str, str] | None = None,
) -> dict[str, str]:
    """Resolve management, secrets, private-clone, and independent-read tokens for an account."""
    environ = os.environ if env is None else env
    requested = (account or environ.get("FMRL_GITHUB_ACCOUNT") or "").strip().upper() or None
    if requested is not None:
        if not ALIAS_RE.fullmatch(requested):
            raise SystemExit("Invalid GitHub account alias.")
        mgmt = (
            environ.get(f"CODING_REPO_TOKEN_{requested}")
            or environ.get(f"GH_KEY_{requested}")
            or environ.get(f"GH_TOKEN_{requested}")
            or ""
        ).strip()
        if not mgmt:
            raise SystemExit(f"Configured GitHub account {requested} is unavailable.")
        return {
            "alias": requested,
            "management_token": mgmt,
            "secrets_token": (
                environ.get(f"FMRL_SECRETS_TOKEN_{requested}")
                or environ.get("FMRL_SECRETS_TOKEN")
                or ""
            ).strip(),
            "private_repo_token": (
                environ.get(f"PRIVATE_REPO_TOKEN_{requested}")
                or environ.get("PRIVATE_REPO_TOKEN")
                or ""
            ).strip(),
            "independent_read_token": (
                environ.get(f"GITHUB_INDEPENDENT_READ_TOKEN_{requested}")
                or environ.get("GITHUB_INDEPENDENT_READ_TOKEN")
                or ""
            ).strip(),
        }

    default_mgmt = (environ.get("CODING_REPO_TOKEN") or "").strip()
    aliases = list_configured_github_accounts(environ)
    if default_mgmt:
        alias = aliases[0] if len(aliases) == 1 else "DEFAULT"
        return {
            "alias": alias,
            "management_token": default_mgmt,
            "secrets_token": (environ.get("FMRL_SECRETS_TOKEN") or "").strip(),
            "private_repo_token": (environ.get("PRIVATE_REPO_TOKEN") or "").strip(),
            "independent_read_token": (environ.get("GITHUB_INDEPENDENT_READ_TOKEN") or "").strip(),
        }

    if len(aliases) == 1:
        return resolve_account_tokens(aliases[0], environ)
    if len(aliases) > 1:
        raise SystemExit("Specify --account when multiple GitHub accounts are configured.")
    raise SystemExit("Missing CODING_REPO_TOKEN for repository provisioning.")


def token() -> str:
    value = os.environ.get("CODING_REPO_TOKEN")
    if not value:
        raise SystemExit("Missing CODING_REPO_TOKEN for repository provisioning.")
    return value


def secrets_token() -> str:
    """Use a separate Secrets:write credential; never fall back to the provisioning token."""
    value = os.environ.get("FMRL_SECRETS_TOKEN")
    if not value:
        raise SystemExit("Missing FMRL_SECRETS_TOKEN for disposable repository Actions secret creation.")
    return value


def api(path: str, bearer: str, method: str = "GET", payload: Any = None) -> Any:
    body = None if payload is None else json.dumps(payload).encode()
    req = request.Request(
        API_ROOT + path,
        data=body,
        method=method,
        headers={**HEADERS, "Authorization": f"Bearer {bearer}", "Content-Type": "application/json"},
    )
    try:
        with request.urlopen(req, timeout=30) as response:
            if response.status == 204:
                return None
            return json.load(response)
    except error.HTTPError as exc:
        raise RuntimeError(f"GitHub API {method} operation failed (HTTP {exc.code}); target redacted") from None


def verify_deleted_public_bridge(
    repository: str,
    independent_token: str | None = None,
    pre_deleted_confirmed: bool = False,
) -> None:
    """Check public repository absence without reusing the provisioning token."""
    req = request.Request(API_ROOT + f"/repos/{repository}", headers=HEADERS)
    for attempt in range(5):
        try:
            with request.urlopen(req, timeout=20):
                pass
        except error.HTTPError as exc:
            if exc.code == 404:
                return
            if exc.code in (403, 429) and pre_deleted_confirmed and independent_token:
                try:
                    api(f"/repos/{repository}", independent_token)
                except RuntimeError as second:
                    if "HTTP 404" in str(second):
                        return
                raise RuntimeError(f"Independent authenticated FMRL deletion check failed for {repository}") from None
            raise RuntimeError(f"Independent FMRL deletion check failed: HTTP {exc.code}") from None
        if attempt < 4:
            time.sleep(2)
    raise RuntimeError(f"FMRL deletion not confirmed by anonymous GitHub GET: {repository}")


def delete_and_verify_workspace(
    repository: str,
    bearer: str,
    independent_token: str | None = None,
) -> dict[str, Any]:
    """Delete an FMRL repository and independently verify its absence (404)."""
    if repository.lower() == "dinilmusick/atax":
        raise RuntimeError("Refusing to delete ATAX control-plane repository.")
    name = repository.split("/")[-1]
    if not FMRL_NAME_RE.fullmatch(name):
        raise RuntimeError(f"Refusing to delete non-FMRL repository: {repository}")

    pre_deleted_confirmed = False
    if independent_token and independent_token != bearer:
        before = api(f"/repos/{repository}", independent_token)
        if not before or str(before.get("full_name", "")).lower() != repository.lower():
            raise RuntimeError(f"Independent reader did not confirm repository before deletion: {repository}")
        pre_deleted_confirmed = True

    try:
        api(f"/repos/{repository}", bearer, "DELETE")
    except RuntimeError as exc:
        if "HTTP 404" not in str(exc):
            raise

    try:
        api(f"/repos/{repository}", bearer)
    except RuntimeError as exc:
        if "HTTP 404" not in str(exc):
            raise
    else:
        raise RuntimeError(f"FMRL delete verification failed: repository still exists via authenticated API: {repository}")

    verify_deleted_public_bridge(
        repository,
        independent_token=independent_token,
        pre_deleted_confirmed=pre_deleted_confirmed,
    )
    return {"repository": repository, "deleted": True, "cleanup_verified": True}


def default_state_path(env: Mapping[str, str] | None = None) -> Path:
    environ = os.environ if env is None else env
    configured = environ.get("FMRL_STATE_PATH", "").strip()
    if configured:
        return Path(configured)
    return Path.home() / ".cache" / "atax" / "fmrl-workspaces.json"


class WorkspaceRegistry:
    """Concurrency-safe file-locked registry for FMRL reusable workspaces."""

    def __init__(self, path: Path | str | None = None) -> None:
        self.path = Path(path) if path is not None else default_state_path()
        self.lock_path = self.path.with_suffix(self.path.suffix + ".lock")

    def _read_unlocked(self) -> dict[str, Any]:
        if not self.path.exists():
            return {"version": 1, "workspaces": {}}
        data = json.loads(self.path.read_text(encoding="utf-8"))
        if not isinstance(data, dict) or not isinstance(data.get("workspaces"), dict):
            return {"version": 1, "workspaces": {}}
        return data

    def _write_unlocked(self, data: dict[str, Any]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(f".tmp.{os.getpid()}.{uuid.uuid4().hex[:8]}")
        tmp.write_text(json.dumps(data, indent=2, sort_keys=True), encoding="utf-8")
        os.replace(tmp, self.path)

    def transaction(self, fn: Callable[[dict[str, Any]], Any]) -> Any:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with open(self.lock_path, "a+", encoding="utf-8") as lock_fh:
            fcntl.flock(lock_fh.fileno(), fcntl.LOCK_EX)
            try:
                state = self._read_unlocked()
                result = fn(state)
                self._write_unlocked(state)
                return result
            finally:
                fcntl.flock(lock_fh.fileno(), fcntl.LOCK_UN)

    def snapshot(self) -> dict[str, Any]:
        return self.transaction(lambda s: json.loads(json.dumps(s)))


def purpose_for_mode(mode: str) -> str:
    return PURPOSE_BY_MODE.get(mode, mode)


def is_workspace_compatible(
    record: Mapping[str, Any],
    *,
    owner: str,
    account_alias: str,
    source_repository: str,
    purpose: str,
    security_config_hash: str = WORKFLOW_SHA256,
    now: datetime | None = None,
) -> bool:
    """Return True only if ownership, account, source, purpose, security, and lifecycle state match."""
    current = now or utc_now()
    if str(record.get("owner") or "").lower() != owner.lower():
        return False
    if str(record.get("account_alias") or "").upper() != account_alias.upper():
        return False
    if str(record.get("source_repository") or "").lower() != source_repository.lower():
        return False
    if str(record.get("purpose") or "") != purpose:
        return False
    if str(record.get("security_config_hash") or "") != security_config_hash:
        return False
    if record.get("public") is not True or record.get("secret_scope_isolated") is not True:
        return False
    if record.get("lifecycle_state") != "active":
        return False
    if record.get("active_run_id"):
        return False
    expires_at = parse_iso(record.get("expires_at"))
    if expires_at is None or current >= expires_at:
        return False
    return True


def verify_live_workspace_for_reuse(
    workspace_repo: str,
    *,
    owner: str,
    bearer: str,
    expected_workflow_sha256: str = WORKFLOW_SHA256,
) -> bool:
    """Independently verify live GitHub visibility, owner, and static bridge workflow digest."""
    try:
        repo_meta = api(f"/repos/{workspace_repo}", bearer)
    except RuntimeError:
        return False
    if not isinstance(repo_meta, dict):
        return False
    if str(repo_meta.get("full_name") or "").lower() != workspace_repo.lower():
        return False
    if repo_meta.get("private") is not False:
        return False
    live_owner = ((repo_meta.get("owner") or {}).get("login") or "").lower()
    if live_owner and live_owner != owner.lower():
        return False
    try:
        wf_meta = api(
            f"/repos/{workspace_repo}/contents/.github/workflows/atax-private-ci.yml?ref=main",
            bearer,
        )
    except RuntimeError:
        return False
    if not isinstance(wf_meta, dict) or wf_meta.get("encoding") != "base64":
        return False
    try:
        decoded = base64.b64decode(wf_meta.get("content", "")).decode("utf-8")
    except Exception:
        return False
    return hashlib.sha256(decoded.encode("utf-8")).hexdigest() == expected_workflow_sha256


def _set_workspace_secrets(
    *,
    target: str,
    secret_writer: str,
    bearer: str,
    clone_token: str,
    source_repo: str,
    source_is_private: bool,
    target_ref: str,
    event: str,
    workflow: str,
    mode: str,
    branch: str = "",
    command: str = "",
    install: str = "",
    working_directory: str = "",
    output_path: str = "",
) -> None:
    if shutil.which("gh") is None:
        raise SystemExit("GitHub CLI (gh) is required to configure the encrypted Actions secret.")

    env = os.environ.copy()
    for credential in ("CODING_REPO_TOKEN", "PRIVATE_REPO_TOKEN", "FMRL_SECRETS_TOKEN", "GITHUB_TOKEN"):
        env.pop(credential, None)
    env["GH_TOKEN"] = secret_writer

    repair_secrets = (
        (("FMRL_TARGET_BRANCH", branch), ("FMRL_REPAIR_WRITE_TOKEN", bearer))
        if mode in ("repair", "artifact")
        else ()
    )
    secret_items = (
        ("PRIVATE_REPO_TOKEN", clone_token or ""),
        ("FMRL_SOURCE_VISIBILITY", "private" if source_is_private else "public"),
        ("FMRL_SKILL_COMMAND", command if mode == "skill" else ""),
        ("FMRL_SKILL_INSTALL", install if mode == "skill" else ""),
        ("FMRL_SKILL_WORKDIR", working_directory if mode == "skill" else ""),
        ("FMRL_SKILL_OUTPUT", output_path if mode == "skill" else ""),
        ("FMRL_TARGET_REPOSITORY", source_repo),
        ("FMRL_TARGET_REF", target_ref),
        ("FMRL_TARGET_EVENT", event),
        ("FMRL_TARGET_WORKFLOW", workflow or "-"),
        ("FMRL_EXECUTION_MODE", mode),
    ) + repair_secrets

    for secret_name, secret_value in secret_items:
        for attempt in range(4):
            try:
                subprocess.run(
                    ["gh", "secret", "set", secret_name, "--repo", target],
                    input=secret_value,
                    text=True,
                    env=env,
                    capture_output=True,
                    check=True,
                )
                break
            except subprocess.CalledProcessError as exc:
                diagnostic = exc.stderr or "GitHub CLI returned a nonzero status"
                for private_value in (clone_token, bearer, secret_writer, source_repo, target_ref, workflow):
                    if private_value:
                        diagnostic = diagnostic.replace(private_value, "[redacted]")
                if "Resource not accessible by personal access token" in diagnostic:
                    raise RuntimeError(
                        "FMRL requires FMRL_SECRETS_TOKEN with repository Secrets: write "
                        "access to newly created disposable repositories (GitHub HTTP 403). "
                        "Reauthorize its scope; never expose clone credentials in public workflow inputs."
                    ) from None
                if attempt == 3:
                    raise RuntimeError(
                        "Cannot install required encrypted FMRL binding after 4 attempts: " + diagnostic[:500]
                    ) from None
                time.sleep(3 * (attempt + 1))


def discover_workspaces(
    bearer: str,
    account_alias: str,
    registry: WorkspaceRegistry | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Discover all FMRL-* workspaces on GitHub and classify lifecycle state against registry."""
    current = now or utc_now()
    user_info = api("/user", bearer) or {}
    owner_login = str(user_info.get("login") or "")
    remote_repos: list[dict[str, Any]] = []
    page = 1
    while True:
        batch = api(f"/user/repos?affiliation=owner&per_page=100&page={page}", bearer)
        if not isinstance(batch, list) or not batch:
            break
        for repo in batch:
            name = str(repo.get("name") or "")
            if name.startswith("FMRL-"):
                remote_repos.append(repo)
        if len(batch) < 100:
            break
        page += 1

    state = registry.snapshot() if registry is not None else {"workspaces": {}}
    records = state.get("workspaces", {})
    seen: set[str] = set()
    classified: list[dict[str, Any]] = []

    for repo in remote_repos:
        full_name = str(repo.get("full_name") or "")
        seen.add(full_name.lower())
        rec = records.get(full_name)
        if rec is None:
            classified.append({
                "repository": full_name,
                "owner": (repo.get("owner") or {}).get("login") or owner_login,
                "account_alias": account_alias,
                "lifecycle_state": "abandoned",
                "reason": "untracked_remote_fmrl_repository",
                "public": not bool(repo.get("private", False)),
            })
            continue
        lifecycle = rec.get("lifecycle_state", "active")
        expires_at = parse_iso(rec.get("expires_at"))
        lease_expires_at = parse_iso(rec.get("lease_expires_at"))
        if lifecycle == "in_use" and lease_expires_at is not None and current >= lease_expires_at:
            lifecycle = "abandoned"
        elif lifecycle == "active" and (expires_at is None or current >= expires_at):
            lifecycle = "expired"
        elif lifecycle == "retired":
            lifecycle = "abandoned"
        classified.append({**rec, "lifecycle_state": lifecycle})

    for full_name, rec in records.items():
        if full_name.lower() in seen:
            continue
        if str(rec.get("account_alias") or "").upper() != account_alias.upper():
            continue
        if rec.get("lifecycle_state") in ("retired", "cleanup_failed"):
            continue
        classified.append({**rec, "lifecycle_state": "abandoned", "reason": "missing_on_github"})

    counts: dict[str, int] = {}
    for item in classified:
        st = str(item.get("lifecycle_state") or "unknown")
        counts[st] = counts.get(st, 0) + 1
    return {
        "owner": owner_login,
        "account_alias": account_alias,
        "workspaces": classified,
        "counts": counts,
    }


def cleanup_expired_and_abandoned(
    bearer: str,
    account_alias: str,
    registry: WorkspaceRegistry,
    *,
    independent_token: str | None = None,
    include_abandoned: bool = True,
    include_failed: bool = True,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Delete expired, failed, and abandoned workspaces with independent 404 verification."""
    current = now or utc_now()
    discovered = discover_workspaces(bearer, account_alias, registry=registry, now=current)
    target_states = {"expired", "retiring"}
    if include_abandoned:
        target_states.add("abandoned")
    if include_failed:
        target_states.add("failed")

    deleted: list[str] = []
    failed: list[dict[str, str]] = []
    for item in discovered["workspaces"]:
        if item.get("lifecycle_state") not in target_states:
            continue
        repo_name = item["repository"]
        if item.get("reason") == "missing_on_github":
            try:
                verify_deleted_public_bridge(repo_name, independent_token=independent_token)
                def _mark_missing_retired(state: dict[str, Any], rn: str = repo_name) -> None:
                    if rn in state["workspaces"]:
                        state["workspaces"][rn]["lifecycle_state"] = "retired"
                        state["workspaces"][rn]["cleanup_verified"] = True
                        state["workspaces"][rn]["active_run_id"] = None
                registry.transaction(_mark_missing_retired)
                deleted.append(repo_name)
            except Exception as exc:
                failed.append({"repository": repo_name, "error": str(exc)})
            continue

        try:
            delete_and_verify_workspace(repo_name, bearer, independent_token=independent_token)
            def _mark_retired(state: dict[str, Any], rn: str = repo_name) -> None:
                entry = state["workspaces"].setdefault(rn, {"repository": rn, "account_alias": account_alias})
                entry["lifecycle_state"] = "retired"
                entry["cleanup_verified"] = True
                entry["active_run_id"] = None
                entry["retired_at"] = format_iso(current)
            registry.transaction(_mark_retired)
            deleted.append(repo_name)
        except Exception as exc:
            def _mark_failed(state: dict[str, Any], rn: str = repo_name) -> None:
                entry = state["workspaces"].setdefault(rn, {"repository": rn, "account_alias": account_alias})
                entry["lifecycle_state"] = "cleanup_failed"
                entry["cleanup_verified"] = False
            registry.transaction(_mark_failed)
            failed.append({"repository": repo_name, "error": str(exc)})

    result = {"deleted": deleted, "failed": failed}
    if failed:
        raise RuntimeError(
            "FMRL cleanup verification failed for workspace(s): "
            + ", ".join(f"{item['repository']} ({item['error']})" for item in failed)
        )
    return result


def release_workspace(
    workspace_repo: str,
    *,
    run_id: str,
    bearer: str,
    registry: WorkspaceRegistry,
    outcome: str = "success",
    checkout_cleaned: bool = True,
    independent_token: str | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Release an active workspace lease; delete and verify 404 if failed, dirty, or expired."""
    current = now or utc_now()

    def _inspect_and_transition(state: dict[str, Any]) -> dict[str, Any]:
        rec = state["workspaces"].get(workspace_repo)
        if not rec:
            return {"action": "delete", "reason": "unregistered"}
        if rec.get("active_run_id") and rec["active_run_id"] != run_id:
            raise RuntimeError(
                f"Lease ownership mismatch for {workspace_repo}: active={rec['active_run_id']}, requested={run_id}"
            )
        expires_at = parse_iso(rec.get("expires_at"))
        retention_hours = float(rec.get("retention_hours") or 0)
        should_retire = (
            outcome != "success"
            or not checkout_cleaned
            or retention_hours <= 0
            or expires_at is None
            or current >= expires_at
        )
        rec["active_run_id"] = None
        rec["lease_expires_at"] = None
        rec["last_outcome"] = outcome
        rec["last_used_at"] = format_iso(current)
        if should_retire:
            rec["lifecycle_state"] = "retiring"
            return {"action": "delete", "reason": "failed_or_expired_or_single_use"}
        rec["lifecycle_state"] = "active"
        return {"action": "retained", "expires_at": rec["expires_at"]}

    decision = registry.transaction(_inspect_and_transition)
    if decision["action"] == "retained":
        return {
            "repository": workspace_repo,
            "released": True,
            "retained": True,
            "lifecycle_state": "active",
            "expires_at": decision["expires_at"],
        }

    delete_and_verify_workspace(workspace_repo, bearer, independent_token=independent_token)

    def _finalize_retired(state: dict[str, Any]) -> None:
        if workspace_repo in state["workspaces"]:
            state["workspaces"][workspace_repo]["lifecycle_state"] = "retired"
            state["workspaces"][workspace_repo]["cleanup_verified"] = True
            state["workspaces"][workspace_repo]["retired_at"] = format_iso(current)

    registry.transaction(_finalize_retired)
    return {
        "repository": workspace_repo,
        "released": True,
        "retained": False,
        "deleted": True,
        "cleanup_verified": True,
        "lifecycle_state": "retired",
    }


def _select_reusable_candidate(
    registry: WorkspaceRegistry,
    *,
    owner: str,
    account_alias: str,
    source_repository: str,
    purpose: str,
    run_id: str,
    lease_ttl_seconds: int,
    now: datetime,
) -> dict[str, Any] | None:
    def _claim(state: dict[str, Any]) -> dict[str, Any] | None:
        for repo_name, rec in state["workspaces"].items():
            if is_workspace_compatible(
                rec,
                owner=owner,
                account_alias=account_alias,
                source_repository=source_repository,
                purpose=purpose,
                security_config_hash=WORKFLOW_SHA256,
                now=now,
            ):
                rec["lifecycle_state"] = "in_use"
                rec["active_run_id"] = run_id
                rec["lease_expires_at"] = format_iso(now + timedelta(seconds=lease_ttl_seconds))
                rec["last_used_at"] = format_iso(now)
                return dict(rec)
        return None

    return registry.transaction(_claim)


def _unclaim_candidate(registry: WorkspaceRegistry, workspace_repo: str, run_id: str, new_state: str = "failed") -> None:
    def _release(state: dict[str, Any]) -> None:
        rec = state["workspaces"].get(workspace_repo)
        if rec and rec.get("active_run_id") == run_id:
            rec["active_run_id"] = None
            rec["lease_expires_at"] = None
            rec["lifecycle_state"] = new_state

    registry.transaction(_release)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--action", choices=("provision", "release", "cleanup", "discover"), default="provision")
    parser.add_argument("--source", default="", help="Private source owner/name.")
    parser.add_argument("--target", default=None, help="FMRL-prefixed temporary public repo name.")
    parser.add_argument("--ref", default="", help="Exact target SHA or safe branch/tag to test.")
    parser.add_argument("--event", default="push", choices=("push", "pull_request", "workflow_dispatch"))
    parser.add_argument("--workflow", default="", help="Optional target workflow filename.")
    parser.add_argument("--mode", choices=("direct", "act", "repair", "artifact", "skill"), default="direct", help="Portable exact-SHA CI, nested act, repair, artifact, or executable skill.")
    parser.add_argument("--command", default="", help="Executable skill command.")
    parser.add_argument("--install", default="", help="Executable skill dependency installation command.")
    parser.add_argument("--working-directory", default="", help="Executable skill working directory.")
    parser.add_argument("--output-path", default="", help="Executable skill output artifact path.")
    parser.add_argument("--branch", default="", help="Exact private PR branch for lockfile or artifact repair.")
    parser.add_argument("--account", default=None, help="Named GitHub account alias (GH_KEY_<ALIAS>).")
    parser.add_argument("--retention-hours", type=float, default=None, help="Workspace retention interval in hours (0 = single-use).")
    parser.add_argument("--reuse", action="store_true", help="Reuse an eligible compatible workspace if available.")
    parser.add_argument("--run-id", default=None, help="Correlation run ID for exclusive workspace leasing.")
    parser.add_argument("--outcome", default="success", choices=("success", "failure"), help="Execution outcome when releasing a workspace.")
    parser.add_argument("--checkout-cleaned", action="store_true", default=True, help="Whether runner checkout cleanup succeeded.")
    parser.add_argument("--no-checkout-cleaned", dest="checkout_cleaned", action="store_false")
    parser.add_argument("--state-file", default=None, help="Optional workspace lifecycle state file path.")
    args = parser.parse_args()

    registry = WorkspaceRegistry(args.state_file)

    if args.action == "discover":
        creds = resolve_account_tokens(args.account)
        print(json.dumps(discover_workspaces(creds["management_token"], creds["alias"], registry=registry), indent=2))
        return 0

    if args.action == "cleanup":
        creds = resolve_account_tokens(args.account)
        res = cleanup_expired_and_abandoned(
            creds["management_token"],
            creds["alias"],
            registry,
            independent_token=creds["independent_read_token"] or creds["secrets_token"] or None,
        )
        print(json.dumps(res, indent=2))
        return 0

    if args.action == "release":
        if not args.target:
            raise SystemExit("--target is required for release.")
        if not args.run_id:
            raise SystemExit("--run-id is required for release.")
        creds = resolve_account_tokens(args.account)
        res = release_workspace(
            args.target,
            run_id=args.run_id,
            bearer=creds["management_token"],
            registry=registry,
            outcome=args.outcome,
            checkout_cleaned=args.checkout_cleaned,
            independent_token=creds["independent_read_token"] or creds["secrets_token"] or None,
        )
        print(json.dumps(res, indent=2))
        return 0

    if not args.source:
        raise SystemExit("--source is required.")
    if args.source.count("/") != 1 or any(not p for p in args.source.split("/")):
        raise SystemExit("--source must be owner/name.")
    if not REPO_RE.fullmatch(args.source):
        raise SystemExit("--source must be a safe owner/name.")
    target_name = args.target or ("FMRL-" + uuid.uuid4().hex[:12])
    if not FMRL_NAME_RE.fullmatch(target_name):
        raise SystemExit("--target must be an FMRL-prefixed repository name.")
    if args.source.lower() == "dinilmusick/atax":
        raise SystemExit("ATAX is control plane, never target checkout or runner.")

    if args.ref and not re.fullmatch(r"[A-Za-z0-9_./-]+", args.ref):
        raise SystemExit("Unsafe target ref.")
    if args.mode in ("repair", "artifact"):
        if not re.fullmatch(r"[A-Za-z0-9_./-]{1,180}", args.branch) or ".." in args.branch:
            raise SystemExit("Repair requires a safe exact PR head branch.")

    if args.mode == "skill":
        if not args.command or len(args.command) > 2000 or "\n" in args.command or "\r" in args.command:
            raise SystemExit("Skill mode requires a bounded single-line command.")
        if args.install and (len(args.install) > 2000 or "\n" in args.install or "\r" in args.install):
            raise SystemExit("Skill install command must be bounded and single-line.")
        if args.working_directory and not re.fullmatch(r"[A-Za-z0-9_./-]{1,180}", args.working_directory):
            raise SystemExit("Unsafe skill working directory.")
        if args.output_path and not re.fullmatch(r"[A-Za-z0-9_./-]{1,300}", args.output_path):
            raise SystemExit("Unsafe skill output path.")

    if args.workflow and not re.fullmatch(r"[A-Za-z0-9_.-]+\.ya?ml", args.workflow):
        raise SystemExit("Unsafe workflow file.")

    if args.account or args.reuse or args.retention_hours is not None:
        creds = resolve_account_tokens(args.account)
        bearer = creds["management_token"]
        secret_writer = creds["secrets_token"]
        if not secret_writer:
            raise SystemExit("Missing FMRL_SECRETS_TOKEN for disposable repository Actions secret creation.")
        clone_token = creds["private_repo_token"]
        account_alias = creds["alias"]
        independent_token = creds["independent_read_token"] or secret_writer
    else:
        bearer = token()
        clone_token = os.environ.get("PRIVATE_REPO_TOKEN") or ""
        secret_writer = secrets_token()
        account_alias = "DEFAULT"
        independent_token = os.environ.get("GITHUB_INDEPENDENT_READ_TOKEN") or secret_writer

    retention_hours = resolve_retention_hours(args.retention_hours)
    run_id = args.run_id or uuid.uuid4().hex
    purpose = purpose_for_mode(args.mode)
    now = utc_now()

    source_reader = clone_token or bearer
    source = api(f"/repos/{args.source}", source_reader)
    if not isinstance(source, dict) or not source.get("default_branch"):
        raise SystemExit("Unable to verify source repository metadata.")
    canonical_source = str(source.get("full_name") or args.source)
    if canonical_source.lower() != args.source.lower():
        raise RuntimeError(f"Source repository identity mismatch: requested {args.source}, canonical {canonical_source}")
    if not re.fullmatch(r"[A-Za-z0-9_./-]+", source["default_branch"]):
        raise SystemExit("Unsafe source default branch.")
    target_ref = args.ref
    if not SHA40_RE.fullmatch(target_ref):
        raise SystemExit("Exact 40-character commit SHA is required for every private execution.")
    source_is_private = bool(source.get("private", False))
    if source_is_private and not clone_token:
        raise SystemExit("Private skill execution requires PRIVATE_REPO_TOKEN.")
    if not source_is_private:
        print("FMRL public-target execution: mode=" + args.mode, file=sys.stderr)

    user_info = api("/user", bearer)
    verified_owner = str(user_info.get("login") or "") if isinstance(user_info, dict) and user_info.get("login") else ""

    reused_workspace = False
    target = ""
    if args.reuse and retention_hours > 0 and verified_owner:
        candidate = _select_reusable_candidate(
            registry,
            owner=verified_owner,
            account_alias=account_alias,
            source_repository=canonical_source,
            purpose=purpose,
            run_id=run_id,
            lease_ttl_seconds=DEFAULT_LEASE_TTL_SECONDS,
            now=now,
        )
        if candidate is not None:
            cand_repo = candidate["repository"]
            if verify_live_workspace_for_reuse(cand_repo, owner=verified_owner, bearer=bearer):
                target = cand_repo
                reused_workspace = True
            else:
                _unclaim_candidate(registry, cand_repo, run_id, new_state="retiring")
                try:
                    delete_and_verify_workspace(cand_repo, bearer, independent_token=independent_token)
                    def _mark_ret(state: dict[str, Any], rn: str = cand_repo) -> None:
                        if rn in state["workspaces"]:
                            state["workspaces"][rn]["lifecycle_state"] = "retired"
                            state["workspaces"][rn]["cleanup_verified"] = True
                    registry.transaction(_mark_ret)
                except Exception:
                    _unclaim_candidate(registry, cand_repo, run_id, new_state="cleanup_failed")

    if not reused_workspace:
        created = api("/user/repos", bearer, "POST", {
            "name": target_name,
            "description": "Ephemeral FMRL public CI bridge, no source code.",
            "private": False,
            "auto_init": True,
        })
        target = created["full_name"]
        if verified_owner and target.split("/")[0].lower() != verified_owner.lower():
            raise RuntimeError(f"Created workspace owner mismatch: expected {verified_owner}, got {target}")

    try:
        if not reused_workspace:
            api(f"/repos/{target}/contents/.github/workflows/atax-private-ci.yml", bearer, "PUT", {
                "message": "chore: add ATAX private CI bridge",
                "content": base64.b64encode(WORKFLOW.encode()).decode(),
                "branch": "main",
            })

            if args.mode in ("repair", "artifact"):
                writer = Path(__file__).with_name(
                    "fmrl_lock_writer.py" if args.mode == "repair" else "fmrl_artifact_writer.py"
                ).read_bytes()
                api(
                    f"/repos/{target}/contents/tools/github/{'fmrl_lock_writer.py' if args.mode == 'repair' else 'fmrl_artifact_writer.py'}",
                    bearer,
                    "PUT",
                    {
                        "message": "chore: add static lockfile writeback helper",
                        "content": base64.b64encode(writer).decode(),
                        "branch": "main",
                    },
                )

        _set_workspace_secrets(
            target=target,
            secret_writer=secret_writer,
            bearer=bearer,
            clone_token=clone_token,
            source_repo=args.source,
            source_is_private=source_is_private,
            target_ref=target_ref,
            event=args.event,
            workflow=args.workflow,
            mode=args.mode,
            branch=args.branch,
            command=args.command,
            install=args.install,
            working_directory=args.working_directory,
            output_path=args.output_path,
        )

        verified = api(f"/repos/{target}", bearer)
        if verified.get("private") is not False:
            raise SystemExit("Public workspace verification failed.")

        expires_at = format_iso(now + timedelta(hours=retention_hours))
        if not reused_workspace and (args.reuse or args.state_file or args.retention_hours is not None):
            owner_name = verified_owner or target.split("/")[0]
            def _register_new(state: dict[str, Any]) -> None:
                state["workspaces"][target] = {
                    "repository": target,
                    "owner": owner_name,
                    "account_alias": account_alias,
                    "source_repository": canonical_source,
                    "purpose": purpose,
                    "mode": args.mode,
                    "public": True,
                    "security_config_hash": WORKFLOW_SHA256,
                    "secret_scope_isolated": True,
                    "lifecycle_state": "in_use",
                    "created_at": format_iso(now),
                    "expires_at": expires_at,
                    "last_used_at": format_iso(now),
                    "retention_hours": retention_hours,
                    "active_run_id": run_id,
                    "lease_expires_at": format_iso(now + timedelta(seconds=DEFAULT_LEASE_TTL_SECONDS)),
                    "last_outcome": None,
                    "cleanup_verified": False,
                }
            registry.transaction(_register_new)

        print(json.dumps({
            "source": args.source,
            "disposable_repository": target,
            "url": verified["html_url"],
            "public": True,
            "reused": reused_workspace,
            "account_alias": account_alias,
            "run_id": run_id,
            "retention_hours": retention_hours,
            "private_source_published": False,
            "private_target_metadata_published": False,
            "default_ref": source["default_branch"],
            "verified_target_ref": target_ref,
            "push_fallback_path": ".fmrl/execute",
            "workflow": "atax-private-ci.yml",
            "execution_mode": args.mode,
            "coverage": (
                "lockfile-only repair and frozen install" if args.mode == "repair" else
                "bounded Worker artifact repair and verified atomic writeback" if args.mode == "artifact" else
                "portable scripts only; not full workflow parity" if args.mode == "direct" else "nested act"
            ),
            "run": f"gh workflow run atax-private-ci.yml --repo {target}",
            "cleanup": f"python3 tools/github/repository_lifecycle.py delete --repository {target}",
        }, indent=2))
        return 0
    except Exception:
        if reused_workspace:
            _unclaim_candidate(registry, target, run_id, new_state="failed")
        try:
            api(f"/repos/{target}", bearer, "DELETE")
            verify_deleted_public_bridge(target)
        except Exception as cleanup_error:
            raise RuntimeError(
                f"FMRL provisioning failed and cleanup is unverified for {target}: {cleanup_error}"
            ) from None
        raise


if __name__ == "__main__":
    raise SystemExit(main())
