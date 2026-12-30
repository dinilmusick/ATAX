/**
 * Thin-Orchestrator Capability Artifact Dispatcher
 *
 * Core ATAX 3.0 Principle:
 *   The Cloudflare Worker MCP app is strictly a thin orchestrator. It MUST NOT
 *   perform bulk repository loops or heavy processing inside Worker CPU/subrequest
 *   limits. Instead, it:
 *     1. Resolves the canonical artifact (CI workflow YAML, script, or skill)
 *        stored under a module or custom Capability in Supabase (`capability_artifacts`).
 *     2. Renders caller/cron variables into the artifact template safely.
 *     3. Routes execution extensively to non-repo external CI services
 *        (CircleCI, Semaphore, Buildkite, AppVeyor) or ATAX remote workers,
 *        enforcing hard policies (e.g. forbidding GitHub Actions CI for Terra
 *        Burrow deployments) and allowing autonomous last-ditch FMRL only when
 *        all higher tiers are genuinely exhausted.
 */

import { executeCiWithFailover } from './ci-allocator.mjs';
import {
  resolveModuleGravityDomain,
  routeUnifiedComputeViaGravity,
} from './gravity-remote-compute-pool.mjs';

export const NON_REPO_CI_PROVIDERS = Object.freeze([
  'circleci',
  'semaphore',
  'buildkite',
  'appveyor',
]);

export const MODULE_CAPABILITY_SLUGS = Object.freeze({
  hydra: 'module-hydra',
  ferna: 'module-ferna',
  terra: 'module-terra',
  neura: 'module-neura',
  agora: 'module-agora',
  techne: 'module-techne',
});

export const HYDRA_CI_RUNNER_REPOSITORY = 'dinilmusick/ATAX';

export const BUILTIN_MODULE_ARTIFACTS = Object.freeze([
  {
    capability_slug: 'module-hydra',
    slug: 'hydra-sync-mirror-circleci',
    name: 'Hydra Sync & Mirror (CircleCI)',
    artifact_kind: 'ci_workflow_yaml',
    ci_provider: 'circleci',
    file_path: '.circleci/hydra-sync-mirror.yml',
    media_type: 'text/yaml',
    metadata: { non_repo_ci: true, orchestrator_mode: 'thin_worker_external_ci', module: 'hydra', vault_sole_provider: true, static_ci_secrets_forbidden: true },
    content: [
      'version: 2.1',
      'parameters:',
      '  drive_id:',
      '    type: string',
      '    default: "{{DRIVE_ID}}"',
      '  target_repository:',
      '    type: string',
      '    default: "{{TARGET_REPOSITORY}}"',
      '  max_repos:',
      '    type: integer',
      '    default: {{MAX_REPOS}}',
      'jobs:',
      '  hydra-sync-mirror:',
      '    docker:',
      '      - image: cimg/python:3.12',
      '    steps:',
      '      - checkout',
      '      - run:',
      '          name: Run Hydrive Discovery and GitLab Mirror Sync',
      '          command: python3 scripts/hydra-gitlab-mirror.py --drive-id "{{DRIVE_ID}}" --repository "{{TARGET_REPOSITORY}}" --max-repos "{{MAX_REPOS}}" --vault-broker-url "{{ATAX_VAULT_BROKER_URL}}" --vault-lease-token "{{ATAX_VAULT_LEASE_TOKEN}}"',
      'workflows:',
      '  hydra-sync:',
      '    jobs:',
      '      - hydra-sync-mirror',
      '',
    ].join('\n'),
  },
  {
    capability_slug: 'module-hydra',
    slug: 'hydra-sync-mirror-semaphore',
    name: 'Hydra Sync & Mirror (Semaphore)',
    artifact_kind: 'ci_workflow_yaml',
    ci_provider: 'semaphore',
    file_path: '.semaphore/hydra-sync-mirror.yml',
    media_type: 'text/yaml',
    metadata: { non_repo_ci: true, orchestrator_mode: 'thin_worker_external_ci', module: 'hydra', vault_sole_provider: true, static_ci_secrets_forbidden: true },
    content: [
      'version: v1.0',
      'name: Hydra Sync & Mirror',
      'agent:',
      '  machine:',
      '    type: e1-standard-2',
      '    os_image: ubuntu2204',
      'blocks:',
      '  - name: Hydrive Mirror Sync',
      '    task:',
      '      env_vars:',
      '        - name: HYDRA_DRIVE_ID',
      '          value: "{{DRIVE_ID}}"',
      '        - name: HYDRA_TARGET_REPOSITORY',
      '          value: "{{TARGET_REPOSITORY}}"',
      '        - name: HYDRA_MAX_REPOS',
      '          value: "{{MAX_REPOS}}"',
      '      jobs:',
      '        - name: Mirror Repositories',
      '          commands:',
      '            - checkout',
      '            - python3 scripts/hydra-gitlab-mirror.py --drive-id "$HYDRA_DRIVE_ID" --repository "$HYDRA_TARGET_REPOSITORY" --max-repos "$HYDRA_MAX_REPOS" --vault-broker-url "{{ATAX_VAULT_BROKER_URL}}" --vault-lease-token "{{ATAX_VAULT_LEASE_TOKEN}}"',
      '',
    ].join('\n'),
  },
  {
    capability_slug: 'module-hydra',
    slug: 'hydra-sync-mirror-buildkite',
    name: 'Hydra Sync & Mirror (Buildkite)',
    artifact_kind: 'ci_workflow_yaml',
    ci_provider: 'buildkite',
    file_path: '.buildkite/hydra-sync-mirror.yml',
    media_type: 'text/yaml',
    metadata: { non_repo_ci: true, orchestrator_mode: 'thin_worker_external_ci', module: 'hydra', vault_sole_provider: true, static_ci_secrets_forbidden: true },
    content: [
      'steps:',
      '  - label: ":hydrive: Hydra GitLab Mirror Sync"',
      '    command: "python3 scripts/hydra-gitlab-mirror.py --drive-id \\"{{DRIVE_ID}}\\" --repository \\"{{TARGET_REPOSITORY}}\\" --max-repos \\"{{MAX_REPOS}}\\" --vault-broker-url \\"{{ATAX_VAULT_BROKER_URL}}\\" --vault-lease-token \\"{{ATAX_VAULT_LEASE_TOKEN}}\\""',
      '',
    ].join('\n'),
  },
  {
    capability_slug: 'module-hydra',
    slug: 'hydra-sync-mirror-appveyor',
    name: 'Hydra Sync & Mirror (AppVeyor)',
    artifact_kind: 'ci_workflow_yaml',
    ci_provider: 'appveyor',
    file_path: 'appveyor.yml',
    media_type: 'text/yaml',
    metadata: { non_repo_ci: true, orchestrator_mode: 'thin_worker_external_ci', module: 'hydra', vault_sole_provider: true, static_ci_secrets_forbidden: true },
    content: [
      'image: Ubuntu2204',
      'build: off',
      'test_script:',
      '  - sh: python3 scripts/hydra-gitlab-mirror.py --drive-id "{{DRIVE_ID}}" --repository "{{TARGET_REPOSITORY}}" --max-repos "{{MAX_REPOS}}" --vault-broker-url "{{ATAX_VAULT_BROKER_URL}}" --vault-lease-token "{{ATAX_VAULT_LEASE_TOKEN}}"',
      '',
    ].join('\n'),
  },
  {
    capability_slug: 'module-hydra',
    slug: 'hydra-repo-b2-backup-circleci',
    name: 'Hydra Large-Repo B2 Backup (CircleCI)',
    artifact_kind: 'ci_workflow_yaml',
    ci_provider: 'circleci',
    file_path: '.circleci/hydra-b2-backup.yml',
    media_type: 'text/yaml',
    metadata: { non_repo_ci: true, orchestrator_mode: 'thin_worker_external_ci', module: 'hydra', workload_type: 'hydra_b2_backup', vault_sole_provider: true, static_ci_secrets_forbidden: true },
    content: [
      'version: 2.1',
      'jobs:',
      '  hydra-b2-backup:',
      '    docker:',
      '      - image: cimg/python:3.12',
      '    steps:',
      '      - checkout',
      '      - run:',
      '          name: Run Hydrive Large-Repo Backblaze B2 Backup',
      '          command: python3 scripts/hydra-b2-backup.py --repository "{{TARGET_REPOSITORY}}" --account-alias "{{GITHUB_ACCOUNT}}" --bucket-name "{{B2_BUCKET}}" --vault-broker-url "{{ATAX_VAULT_BROKER_URL}}" --vault-lease-token "{{ATAX_VAULT_LEASE_TOKEN}}"',
      'workflows:',
      '  hydra-b2-backup:',
      '    jobs:',
      '      - hydra-b2-backup',
      '',
    ].join('\n'),
  },
  {
    capability_slug: 'module-hydra',
    slug: 'hydra-repo-b2-backup-semaphore',
    name: 'Hydra Large-Repo B2 Backup (Semaphore)',
    artifact_kind: 'ci_workflow_yaml',
    ci_provider: 'semaphore',
    file_path: '.semaphore/hydra-b2-backup.yml',
    media_type: 'text/yaml',
    metadata: { non_repo_ci: true, orchestrator_mode: 'thin_worker_external_ci', module: 'hydra', workload_type: 'hydra_b2_backup', vault_sole_provider: true, static_ci_secrets_forbidden: true },
    content: [
      'version: v1.0',
      'name: Hydra Large-Repo B2 Backup',
      'agent:',
      '  machine:',
      '    type: e1-standard-2',
      '    os_image: ubuntu2204',
      'blocks:',
      '  - name: Hydrive B2 Bundle Backup',
      '    task:',
      '      jobs:',
      '        - name: Backup Repository to B2',
      '          commands:',
      '            - checkout',
      '            - python3 scripts/hydra-b2-backup.py --repository "{{TARGET_REPOSITORY}}" --account-alias "{{GITHUB_ACCOUNT}}" --bucket-name "{{B2_BUCKET}}" --vault-broker-url "{{ATAX_VAULT_BROKER_URL}}" --vault-lease-token "{{ATAX_VAULT_LEASE_TOKEN}}"',
      '',
    ].join('\n'),
  },
  {
    capability_slug: 'module-hydra',
    slug: 'hydra-repo-b2-backup-buildkite',
    name: 'Hydra Large-Repo B2 Backup (Buildkite)',
    artifact_kind: 'ci_workflow_yaml',
    ci_provider: 'buildkite',
    file_path: '.buildkite/hydra-b2-backup.yml',
    media_type: 'text/yaml',
    metadata: { non_repo_ci: true, orchestrator_mode: 'thin_worker_external_ci', module: 'hydra', workload_type: 'hydra_b2_backup', vault_sole_provider: true, static_ci_secrets_forbidden: true },
    content: [
      'steps:',
      '  - label: ":hydrive: Hydra Large-Repo B2 Backup"',
      '    command: "python3 scripts/hydra-b2-backup.py --repository \\"{{TARGET_REPOSITORY}}\\" --account-alias \\"{{GITHUB_ACCOUNT}}\\" --bucket-name \\"{{B2_BUCKET}}\\" --vault-broker-url \\"{{ATAX_VAULT_BROKER_URL}}\\" --vault-lease-token \\"{{ATAX_VAULT_LEASE_TOKEN}}\\""',
      '',
    ].join('\n'),
  },
  {
    capability_slug: 'module-terra',
    slug: 'terra-burrow-deploy-circleci',
    name: 'Terra Burrow Deploy (CircleCI — Non-GitHub CI)',
    artifact_kind: 'ci_workflow_yaml',
    ci_provider: 'circleci',
    file_path: '.circleci/terra-burrow-deploy.yml',
    media_type: 'text/yaml',
    metadata: {
      non_repo_ci: true,
      forbid_github_ci: true,
      workload_type: 'burrow_deploy',
      module: 'terra',
    },
    content: [
      'version: 2.1',
      'jobs:',
      '  terra-burrow-deploy:',
      '    docker:',
      '      - image: cimg/node:20.18',
      '    environment:',
      '      TERRA_BURROW_ID: "{{BURROW_ID}}"',
      '      TERRA_BURROW_NAME: "{{BURROW_NAME}}"',
      '      TERRA_TARGET_PROVIDER: "{{TARGET_PROVIDER}}"',
      '    steps:',
      '      - checkout',
      '      - run:',
      '          name: Build Burrow',
      '          command: "{{BUILD_COMMAND}}"',
      '      - run:',
      '          name: Deploy Burrow',
      '          command: "{{DEPLOY_COMMAND}}"',
      'workflows:',
      '  burrow-deploy:',
      '    jobs:',
      '      - terra-burrow-deploy',
      '',
    ].join('\n'),
  },
  {
    capability_slug: 'module-terra',
    slug: 'terra-burrow-deploy-semaphore',
    name: 'Terra Burrow Deploy (Semaphore — Non-GitHub CI)',
    artifact_kind: 'ci_workflow_yaml',
    ci_provider: 'semaphore',
    file_path: '.semaphore/terra-burrow-deploy.yml',
    media_type: 'text/yaml',
    metadata: {
      non_repo_ci: true,
      forbid_github_ci: true,
      workload_type: 'burrow_deploy',
      module: 'terra',
    },
    content: [
      'version: v1.0',
      'name: Terra Burrow Deploy',
      'agent:',
      '  machine:',
      '    type: e1-standard-2',
      '    os_image: ubuntu2204',
      'blocks:',
      '  - name: Build and Deploy Burrow',
      '    task:',
      '      env_vars:',
      '        - name: TERRA_BURROW_ID',
      '          value: "{{BURROW_ID}}"',
      '        - name: TERRA_BURROW_NAME',
      '          value: "{{BURROW_NAME}}"',
      '        - name: TERRA_TARGET_PROVIDER',
      '          value: "{{TARGET_PROVIDER}}"',
      '      jobs:',
      '        - name: Deploy',
      '          commands:',
      '            - checkout',
      '            - "{{BUILD_COMMAND}}"',
      '            - "{{DEPLOY_COMMAND}}"',
      '',
    ].join('\n'),
  },
  {
    capability_slug: 'module-ferna',
    slug: 'ferna-endpoint-parity-cloud-sandbox',
    name: 'Ferna Endpoint Parity Verification (Daytona / Cloud Sandbox)',
    artifact_kind: 'script',
    ci_provider: 'daytona',
    file_path: 'scripts/ferna-endpoint-parity.mjs',
    media_type: 'application/javascript',
    metadata: {
      execution_plane: 'cloud_compute_sandbox',
      allowed_providers: ['daytona', 'e2b', 'modal', 'blaxel', 'atax_remote_worker'],
      forbid_github_codespaces: true,
      module: 'ferna',
    },
    content: [
      '#!/usr/bin/env node',
      'const baseUrl = String(process.env.BASE_URL || "{{BASE_URL}}").replace(/\\/+$/, "");',
      'const endpoints = JSON.parse(process.env.ENDPOINTS_JSON || \'{{ENDPOINTS_JSON}}\' || "[]");',
      'let failed = 0;',
      'for (const ep of endpoints) {',
      '  const url = baseUrl + (ep.path || "/");',
      '  const res = await fetch(url, { method: ep.method || "GET", headers: ep.headers || {}, body: ep.body ? JSON.stringify(ep.body) : undefined });',
      '  const ok = ep.expectedStatus ? res.status === ep.expectedStatus : res.ok;',
      '  console.log(JSON.stringify({ url, status: res.status, ok }));',
      '  if (!ok) failed += 1;',
      '}',
      'if (failed > 0) process.exit(1);',
      '',
    ].join('\n'),
  },
]);

export function renderArtifactTemplate(template = '', variables = {}) {
  const safeVars = variables && typeof variables === 'object' ? variables : {};
  const lowerLookup = new Map();
  for (const [k, v] of Object.entries(safeVars)) {
    if (v !== undefined && v !== null && String(v) !== '') {
      lowerLookup.set(String(k).trim().toLowerCase(), v);
    }
  }
  const substituted = [];
  const missing = [];
  const rendered = String(template || '').replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_match, rawKey) => {
    const key = String(rawKey).trim();
    if (Object.prototype.hasOwnProperty.call(safeVars, key) && safeVars[key] !== undefined && safeVars[key] !== null && String(safeVars[key]) !== '') {
      substituted.push(key);
      return String(safeVars[key]).replace(/\0/g, '');
    }
    const ciVal = lowerLookup.get(key.toLowerCase());
    if (ciVal !== undefined && ciVal !== null && String(ciVal) !== '') {
      substituted.push(key);
      return String(ciVal).replace(/\0/g, '');
    }
    missing.push(key);
    return '';
  });
  return {
    rendered,
    substituted: [...new Set(substituted)],
    missing: [...new Set(missing)],
  };
}

export async function listCapabilityArtifacts(db, {
  capability = null,
  artifactKind = null,
  ciProvider = null,
} = {}) {
  if (db && typeof db.rpc === 'function') {
    try {
      const rows = await db.rpc('atax_mcp_capability_artifacts_list_v1', {
        capability_in: capability || null,
        artifact_kind_in: artifactKind || null,
        ci_provider_in: ciProvider || null,
      });
      if (Array.isArray(rows) && rows.length > 0) {
        return { source: 'supabase', artifacts: rows };
      }
    } catch {
      // Fall through to built-in module artifacts.
    }
  }

  const capNorm = capability ? String(capability).trim().toLowerCase() : null;
  const kindNorm = artifactKind ? String(artifactKind).trim().toLowerCase() : null;
  const provNorm = ciProvider ? String(ciProvider).trim().toLowerCase() : null;

  const filtered = BUILTIN_MODULE_ARTIFACTS.filter((a) => {
    if (capNorm && a.capability_slug !== capNorm && a.metadata?.module !== capNorm) return false;
    if (kindNorm && a.artifact_kind !== kindNorm) return false;
    if (provNorm && a.ci_provider !== provNorm) return false;
    return true;
  });
  return { source: 'builtin_fallback', artifacts: filtered };
}

export async function selectCapabilityArtifact(db, {
  capability,
  artifactSlug = null,
  artifactKind = 'ci_workflow_yaml',
  preferredCiProviders = NON_REPO_CI_PROVIDERS,
  forbidGitHubCi = false,
} = {}) {
  const { source, artifacts } = await listCapabilityArtifacts(db, {
    capability,
    artifactKind,
  });

  const eligible = (Array.isArray(artifacts) ? artifacts : []).filter((a) => {
    const provider = String(a?.ci_provider || '').trim().toLowerCase();
    if (forbidGitHubCi && provider === 'github') return false;
    return true;
  });

  if (artifactSlug) {
    const exact = eligible.find((a) => String(a.slug || '').trim() === String(artifactSlug).trim());
    if (exact) return { found: true, source, artifact: exact };
  }

  const prefList = Array.isArray(preferredCiProviders) && preferredCiProviders.length > 0
    ? preferredCiProviders.map((p) => String(p).trim().toLowerCase())
    : [...NON_REPO_CI_PROVIDERS];

  for (const provider of prefList) {
    const match = eligible.find((a) => String(a?.ci_provider || '').trim().toLowerCase() === provider);
    if (match) return { found: true, source, artifact: match };
  }

  if (eligible.length > 0) {
    return { found: true, source, artifact: eligible[0] };
  }
  return { found: false, source, artifact: null };
}

export async function dispatchCapabilityArtifactToCi({
  db = null,
  accounts = [],
  remoteWorkers = [],
  remoteWorkerExecutor = null,
  credentialLookup = null,
  capability,
  gravityDomain = null,
  artifactSlug = null,
  artifactKind = 'ci_workflow_yaml',
  variables = {},
  parameters = null,
  repository = '',
  ref = 'main',
  preferredCiProviders = NON_REPO_CI_PROVIDERS,
  forbidGitHubCi = false,
  workloadType = null,
  allowAutonomousFmrlLastResort = true,
  fetcher = fetch,
  nowMs = Date.now(),
} = {}) {
  const effectiveForbidGitHubCi =
    Boolean(forbidGitHubCi) ||
    String(workloadType || '').trim().toLowerCase() === 'burrow_deploy' ||
    String(capability || '').trim().toLowerCase() === 'module-terra';

  const selection = await selectCapabilityArtifact(db, {
    capability,
    artifactSlug,
    artifactKind,
    preferredCiProviders,
    forbidGitHubCi: effectiveForbidGitHubCi,
  });

  if (!selection.found || !selection.artifact) {
    return {
      ok: false,
      dispatched: false,
      orchestrator_mode: 'thin_worker_external_ci',
      error: 'CAPABILITY_ARTIFACT_NOT_FOUND',
      reason: `No eligible ${artifactKind} artifact found for capability "${capability}".`,
    };
  }

  const artifact = selection.artifact;
  const effectiveVariables = {
    ...(parameters && typeof parameters === 'object' ? parameters : {}),
    ...(variables && typeof variables === 'object' ? variables : {}),
  };
  const hasExplicitTargetRepository =
    Object.prototype.hasOwnProperty.call(effectiveVariables, 'TARGET_REPOSITORY') ||
    Object.prototype.hasOwnProperty.call(effectiveVariables, 'target_repository');
  if (repository && !hasExplicitTargetRepository) {
    effectiveVariables.TARGET_REPOSITORY = repository;
  }
  if (!effectiveVariables.MAX_REPOS && !effectiveVariables.max_repos && /\{\{\s*MAX_REPOS\s*\}\}/i.test(artifact.content || '')) {
    effectiveVariables.MAX_REPOS = 50;
  }

  const isHydraArtifact =
    String(capability || '').trim().toLowerCase() === 'module-hydra' ||
    String(artifact.metadata?.module || '').trim().toLowerCase() === 'hydra';
  const ciRunnerRepository = isHydraArtifact
    ? String(
        effectiveVariables.CI_RUNNER_REPOSITORY ||
          effectiveVariables.ci_runner_repository ||
          HYDRA_CI_RUNNER_REPOSITORY
      ).trim() || HYDRA_CI_RUNNER_REPOSITORY
    : repository;

  const rendered = renderArtifactTemplate(artifact.content || '', effectiveVariables);
  const artifactForbidsGitHub = Boolean(artifact.metadata?.forbid_github_ci) || effectiveForbidGitHubCi;

  const targetProvider = String(artifact.ci_provider || '').trim().toLowerCase();
  const filteredAccounts = (Array.isArray(accounts) ? accounts : []).filter((acc) => {
    const prov = String(acc?.provider || '').trim().toLowerCase();
    if (artifactForbidsGitHub && prov === 'github') return false;
    return true;
  });

  const prioritizedAccounts = [...filteredAccounts].sort((a, b) => {
    const pa = String(a?.provider || '').trim().toLowerCase();
    const pb = String(b?.provider || '').trim().toLowerCase();
    const aExact = pa === targetProvider ? 0 : 1;
    const bExact = pb === targetProvider ? 0 : 1;
    if (aExact !== bExact) return aExact - bExact;
    const aNonRepo = NON_REPO_CI_PROVIDERS.includes(pa) ? 0 : 1;
    const bNonRepo = NON_REPO_CI_PROVIDERS.includes(pb) ? 0 : 1;
    return aNonRepo - bNonRepo;
  });

  const preferredProvidersList = [...new Set([
    ...(targetProvider ? [targetProvider] : []),
    ...(Array.isArray(preferredCiProviders) ? preferredCiProviders.map((p) => String(p).trim().toLowerCase()) : []),
    ...NON_REPO_CI_PROVIDERS,
  ].filter(Boolean))];

  // Route through ONE unified Gravity runtime with the module's exact profile
  // (`hydra_sync`, `terra_transient`, `ferna_furnace`, `techne_workflow`), evaluating
  // online ATAX Remote workers alongside external non-repo CI accounts.
  const resolvedGravityDomain = resolveModuleGravityDomain(
    gravityDomain || capability,
    workloadType || artifact.metadata?.workload_type || ''
  );
  const gravityPoolResult = await routeUnifiedComputeViaGravity({
    domain: resolvedGravityDomain,
    accounts: prioritizedAccounts,
    remoteWorkers: Array.isArray(remoteWorkers) ? remoteWorkers : [],
    capability: 'ci_cd',
    request: {
      requirements: {
        ...(artifactForbidsGitHub ? { forbidGitHubCi: true } : {}),
      },
      preferences: {
        providers: ['atax_remote', ...preferredProvidersList],
      },
      ...(artifactForbidsGitHub
        ? { exclusions: { excludedProviders: ['github', 'github_actions', 'codespaces', 'github_codespaces'] } }
        : {}),
    },
    nowMs,
  });

  const gravitySummary = {
    engine: 'gravity',
    contractVersion: gravityPoolResult.contractVersion,
    domain: gravityPoolResult.domain,
    profileId: gravityPoolResult.profileId,
    status: gravityPoolResult.status,
    selectedProvider: gravityPoolResult.selectedProvider,
    selectedResourceId: gravityPoolResult.selectedResourceId,
    selectedIsRemoteWorker: gravityPoolResult.selectedIsRemoteWorker,
    selectedWorkerId: gravityPoolResult.selectedWorkerId,
    remoteWorkersConsidered: gravityPoolResult.remoteWorkersConsidered,
    onlineRemoteWorkersCount: gravityPoolResult.onlineRemoteWorkersCount,
    accountsConsidered: gravityPoolResult.accountsConsidered,
    rankedCount: gravityPoolResult.rankedCandidates.length,
  };

  if (gravityPoolResult.selectedIsRemoteWorker && typeof remoteWorkerExecutor === 'function') {
    try {
      const remoteExec = await remoteWorkerExecutor({
        workerId: gravityPoolResult.selectedWorkerId,
        resource: gravityPoolResult.selected?.resource || null,
        gravity: gravitySummary,
        capability,
        artifact,
        renderedWorkflow: rendered.rendered,
        repository: ciRunnerRepository,
        ref,
        variables: effectiveVariables,
        parameters: parameters && typeof parameters === 'object' ? parameters : effectiveVariables,
      });
      if (remoteExec && (remoteExec.ok || remoteExec.dispatched)) {
        return {
          ok: true,
          dispatched: true,
          orchestrator_mode: 'unified_gravity_remote_worker',
          forbid_github_ci: artifactForbidsGitHub,
          vault_sole_provider: Boolean(
            effectiveVariables?.ATAX_VAULT_LEASE_TOKEN ||
            effectiveVariables?.atax_vault_lease_token ||
            parameters?.atax_vault_lease_token
          ),
          gravity: gravitySummary,
          artifact: {
            capability,
            slug: artifact.slug,
            name: artifact.name,
            artifact_kind: artifact.artifact_kind,
            ci_provider: 'atax_remote',
            file_path: artifact.file_path || null,
            source: selection.source,
            substituted_variables: rendered.substituted,
            missing_variables: rendered.missing,
          },
          rendered_workflow_preview: rendered.rendered.slice(0, 600),
          dispatch: {
            ok: true,
            dispatched: true,
            tier: 'ATAX_REMOTE',
            provider: 'atax_remote',
            workerId: gravityPoolResult.selectedWorkerId,
            ...remoteExec,
          },
        };
      }
    } catch {
      // Fall through cleanly to Gravity-ranked external CI failover pool.
    }
  }

  // Re-order CI accounts according to Gravity's profile-ranked non-remote candidates.
  const gravityAccountOrder = new Map();
  let rankIdx = 0;
  for (const rc of gravityPoolResult.rankedCandidates) {
    if (rc?.resource?.provider === 'atax_remote') continue;
    const key = `${String(rc?.resource?.provider || '').toLowerCase()}:${String(rc?.resource?.account || '').toUpperCase()}`;
    if (!gravityAccountOrder.has(key)) {
      gravityAccountOrder.set(key, rankIdx++);
    }
  }
  const gravityOrderedAccounts = [...prioritizedAccounts].sort((a, b) => {
    const ka = `${String(a?.provider || a?.providerId || '').toLowerCase()}:${String(a?.alias || '').toUpperCase()}`;
    const kb = `${String(b?.provider || b?.providerId || '').toLowerCase()}:${String(b?.alias || '').toUpperCase()}`;
    const ra = gravityAccountOrder.has(ka) ? gravityAccountOrder.get(ka) : Number.MAX_SAFE_INTEGER;
    const rb = gravityAccountOrder.has(kb) ? gravityAccountOrder.get(kb) : Number.MAX_SAFE_INTEGER;
    return ra - rb;
  });

  const dispatchResult = await executeCiWithFailover({
    accounts: gravityOrderedAccounts,
    request: {
      repository: ciRunnerRepository,
      ref,
      workloadType: workloadType || artifact.metadata?.workload_type || 'capability_artifact_ci',
      forbidGitHubCi: artifactForbidsGitHub,
      allowDirectPrivateGithubActions: !artifactForbidsGitHub,
      preferNonRepoCi: true,
      preferredProviders: preferredProvidersList,
      allowAutonomousFmrlLastResort: !artifactForbidsGitHub && Boolean(allowAutonomousFmrlLastResort),
      pipelineFile: artifact.file_path || undefined,
      workflowContent: rendered.rendered,
      parameters: parameters && typeof parameters === 'object' ? parameters : effectiveVariables,
      inputs: effectiveVariables,
    },
    resolveCredential: credentialLookup,
    credentialLookup,
    fetcher,
    nowMs,
  });

  const dispatched = Boolean(dispatchResult?.ok || dispatchResult?.dispatched);

  return {
    ok: dispatched,
    dispatched,
    orchestrator_mode: 'thin_worker_external_ci',
    forbid_github_ci: artifactForbidsGitHub,
    vault_sole_provider: Boolean(
      effectiveVariables?.ATAX_VAULT_LEASE_TOKEN ||
      effectiveVariables?.atax_vault_lease_token ||
      parameters?.atax_vault_lease_token
    ),
    gravity: gravitySummary,
    artifact: {
      capability,
      slug: artifact.slug,
      name: artifact.name,
      artifact_kind: artifact.artifact_kind,
      ci_provider: artifact.ci_provider || null,
      file_path: artifact.file_path || null,
      source: selection.source,
      substituted_variables: rendered.substituted,
      missing_variables: rendered.missing,
    },
    rendered_workflow_preview: rendered.rendered.slice(0, 600),
    dispatch: dispatchResult,
  };
}
