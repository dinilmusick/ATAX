/**
 * Compatibility adapters & normalizers mapping legacy provider manifests and accounts
 * into the canonical ATAX Capability -> Service -> Account & TargetEnvironment model.
 *
 * Pure ES module (zero external npm dependencies).
 */
import { ALL_PROVIDER_MANIFESTS, getProviderManifest, resolveAccountCapabilities, resolveServiceTier } from './provider-manifests.mjs';

const RUNTIME_ALIASES = Object.freeze({
  ubuntu_latest: { os: 'linux', arch: 'x64', runtimes: ['node', 'python', 'bash', 'docker', 'go', 'rust'] },
  'ubuntu-latest': { os: 'linux', arch: 'x64', runtimes: ['node', 'python', 'bash', 'docker', 'go', 'rust'] },
  'ubuntu-24.04': { os: 'linux', arch: 'x64', runtimes: ['node', 'python', 'bash', 'docker', 'go', 'rust'] },
  'windows-latest': { os: 'windows', arch: 'x64', runtimes: ['node', 'python', 'powershell', 'dotnet'] },
  'macos-latest': { os: 'macos', arch: 'arm64', runtimes: ['node', 'python', 'bash', 'swift', 'rust'] },
  'saas-linux-small-amd64': { os: 'linux', arch: 'x64', runtimes: ['node', 'python', 'bash', 'docker', 'go', 'rust'] },
  'saas-linux-medium-amd64': { os: 'linux', arch: 'x64', runtimes: ['node', 'python', 'bash', 'docker', 'go', 'rust'] },
  docker: { os: 'linux', arch: 'x64', runtimes: ['docker', 'node', 'python', 'bash', 'go', 'rust', 'deno'] },
  machine: { os: 'linux', arch: 'x64', runtimes: ['docker', 'node', 'python', 'bash', 'go', 'rust'] },
  macos: { os: 'macos', arch: 'arm64', runtimes: ['node', 'python', 'bash', 'swift'] },
  arm: { os: 'linux', arch: 'arm64', runtimes: ['docker', 'node', 'python', 'bash', 'rust', 'go'] },
  'atlassian-cloud-docker': { os: 'linux', arch: 'x64', runtimes: ['docker', 'node', 'python', 'bash'] },
  self_hosted_runner: { os: 'linux', arch: 'x64', runtimes: ['node', 'python', 'bash', 'docker'] },
  self_hosted_agent: { os: 'linux', arch: 'x64', runtimes: ['node', 'python', 'bash', 'docker'] },
  v8_isolate_workers: { os: 'edge', arch: 'wasm', runtimes: ['javascript', 'typescript', 'v8_isolate', 'wasm'] },
  pages_functions: { os: 'edge', arch: 'wasm', runtimes: ['javascript', 'typescript', 'v8_isolate'] },
  durable_objects: { os: 'edge', arch: 'wasm', runtimes: ['javascript', 'typescript', 'v8_isolate'] },
  cloudflare_containers: { os: 'linux', arch: 'x64', runtimes: ['docker', 'node', 'python', 'go', 'rust'] },
  nodejs_serverless: { os: 'linux', arch: 'x64', runtimes: ['node', 'javascript', 'typescript'] },
  edge_runtime: { os: 'edge', arch: 'wasm', runtimes: ['javascript', 'typescript', 'edge'] },
  python: { os: 'linux', arch: 'x64', runtimes: ['python'] },
  go: { os: 'linux', arch: 'x64', runtimes: ['go'] },
  node: { os: 'linux', arch: 'x64', runtimes: ['node', 'javascript', 'typescript'] },
  rust: { os: 'linux', arch: 'x64', runtimes: ['rust'] },
  local_macos_intel: {
    os: 'macos',
    arch: 'x64',
    runtimes: ['node', 'typescript', 'javascript', 'bash', 'python', 'git', 'pnpm', 'npm', 'bun'],
    persistenceSupported: true,
    timeoutSeconds: 900,
    kind: 'compute',
  },
  local_ubuntu_linux: {
    os: 'linux',
    arch: 'x64',
    runtimes: ['node', 'typescript', 'javascript', 'bash', 'python', 'git', 'pnpm', 'npm', 'bun', 'docker'],
    persistenceSupported: true,
    timeoutSeconds: 900,
    kind: 'compute',
  },
  cloud_shell_debian: {
    os: 'linux',
    arch: 'x64',
    runtimes: ['bash', 'python', 'node', 'go', 'docker'],
    persistenceSupported: true,
    diskMb: 5120,
    timeoutSeconds: 1200,
    kind: 'cloud_shell',
  },
  cloud_run_container: {
    os: 'linux',
    arch: 'x64',
    runtimes: ['docker', 'python', 'node', 'go', 'rust'],
    timeoutSeconds: 3600,
    kind: 'containers',
  },
  cloud_build_step: { os: 'linux', arch: 'x64', runtimes: ['docker', 'node', 'python', 'bash', 'go'], kind: 'ci_cd' },
  cloud_functions: { os: 'linux', arch: 'x64', runtimes: ['node', 'python', 'go'], kind: 'functions' },
  firecracker_microvm: { os: 'linux', arch: 'x64', runtimes: ['docker', 'node', 'python', 'go', 'rust', 'bash'], kind: 'vm' },
  buildpack: { os: 'linux', arch: 'x64', runtimes: ['node', 'python', 'go', 'rust'], kind: 'containers' },
  nixpacks: { os: 'linux', arch: 'x64', runtimes: ['node', 'python', 'go', 'rust'], kind: 'containers' },
  deno_edge_functions: { os: 'linux', arch: 'x64', runtimes: ['deno', 'typescript', 'javascript'], kind: 'functions' },
  serverless_postgres: { os: 'linux', arch: 'x64', runtimes: ['postgres', 'sql'], kind: 'storage' },
  postgres: { os: 'linux', arch: 'x64', runtimes: ['postgres', 'sql'], kind: 'storage' },
  modal_sandbox: {
    os: 'linux',
    arch: 'x64',
    runtimes: ['python', 'docker', 'bash', 'node'],
    persistenceSupported: false,
    timeoutSeconds: 3600,
    kind: 'compute',
  },
  blaxel_microvm: {
    os: 'linux',
    arch: 'x64',
    runtimes: ['docker', 'node', 'python', 'bash', 'go', 'rust'],
    persistenceSupported: true,
    timeoutSeconds: 3600,
    kind: 'vm',
  },
  daytona_sandbox: {
    os: 'linux',
    arch: 'x64',
    runtimes: ['bash', 'node', 'python', 'docker', 'git', 'go', 'rust'],
    persistenceSupported: true,
    diskMb: 10240,
    timeoutSeconds: 3600,
    kind: 'cloud_shell',
  },
  e2b_firecracker_microvm: {
    os: 'linux',
    arch: 'x64',
    runtimes: ['python', 'node', 'bash', 'docker'],
    persistenceSupported: true,
    timeoutSeconds: 3600,
    kind: 'vm',
  },
  snapdeploy_docker: {
    os: 'linux',
    arch: 'x64',
    runtimes: ['docker', 'node', 'python', 'go', 'rust'],
    persistenceSupported: false,
    timeoutSeconds: 3600,
    kind: 'containers',
  },
  libsql_sqlite: {
    os: 'linux',
    arch: 'x64',
    runtimes: ['sqlite', 'libsql', 'sql'],
    persistenceSupported: true,
    kind: 'storage',
  },
  oci_arm_vm: {
    os: 'linux',
    arch: 'arm64',
    runtimes: ['bash', 'docker', 'node', 'python', 'go', 'rust'],
    persistenceSupported: true,
    diskMb: 204800,
    timeoutSeconds: 86400,
    kind: 'vm',
  },
  oci_amd_vm: {
    os: 'linux',
    arch: 'x64',
    runtimes: ['bash', 'docker', 'node', 'python', 'go', 'rust'],
    persistenceSupported: true,
    diskMb: 51200,
    timeoutSeconds: 86400,
    kind: 'vm',
  },
  hf_spaces_docker: {
    os: 'linux',
    arch: 'x64',
    runtimes: ['docker', 'python', 'node', 'bash'],
    persistenceSupported: false,
    timeoutSeconds: 3600,
    kind: 'containers',
  },
  hosted_llm_inference: { os: 'hosted', arch: 'api', runtimes: ['llm', 'inference'], kind: 'inference' },
});

function inferEnvironmentSpec(providerId, envSlug, manifest) {
  const meta = RUNTIME_ALIASES[envSlug] || { os: 'linux', arch: 'x64', runtimes: [envSlug] };
  const isCicd = Array.isArray(manifest.capabilities) && manifest.capabilities.includes('ci_cd');
  const kind = meta.kind || (isCicd ? 'ci_cd' : 'compute');
  return {
    id: `${providerId}:${envSlug}`,
    slug: envSlug,
    name: `${manifest.label} (${envSlug})`,
    providerId,
    environmentKind: kind,
    runtime: meta.runtimes[0] || envSlug,
    supportedRuntimes: [...meta.runtimes],
    operatingSystem: meta.os,
    architecture: meta.arch,
    persistenceSupported: Boolean(meta.persistenceSupported),
    diskMb: meta.diskMb ?? null,
    timeoutSeconds:
      meta.timeoutSeconds ??
      manifest.timeout_job_limits?.max_timeout_seconds ??
      manifest.timeout_job_limits?.max_job_seconds ??
      (manifest.timeout_job_limits?.max_job_minutes ? Number(manifest.timeout_job_limits.max_job_minutes) * 60 : null),
    serviceIds: [`${providerId}:${kind === 'cloud_shell' ? 'cloud_shell' : kind}`],
    requirements: [],
  };
}

/**
 * Normalize a legacy provider manifest into canonical Services, Service Features/Operations,
 * and TargetEnvironments without mutating or breaking legacy `capabilities` fields.
 */
export function normalizeProviderManifestToServices(manifest) {
  if (!manifest || typeof manifest !== 'object') {
    return { services: [], environments: [] };
  }
  const providerId = String(manifest.provider_id || '').toLowerCase();
  const rawFeatures = Array.isArray(manifest.capabilities) ? manifest.capabilities : [];
  const rawEnvs = Array.isArray(manifest.compute_runtime_environments)
    ? manifest.compute_runtime_environments
    : [];

  const environments = rawEnvs.map((envSlug) => inferEnvironmentSpec(providerId, envSlug, manifest));
  const envIds = environments.map((e) => e.id);

  const services = rawFeatures.map((featureKey) => {
    const contract = manifest.capability_contracts?.[featureKey] || { supported: true };
    const matchingEnvIds = environments
      .filter((env) => {
        if (featureKey === 'cloud_shell') return env.environmentKind === 'cloud_shell';
        if (featureKey === 'codespaces') return env.environmentKind === 'codespaces';
        if (featureKey === 'ci_cd') return env.environmentKind === 'ci_cd' || env.operatingSystem === 'linux' || env.operatingSystem === 'macos' || env.operatingSystem === 'windows';
        if (featureKey === 'functions') return env.environmentKind === 'functions' || env.operatingSystem === 'edge';
        if (featureKey === 'vm') return env.environmentKind === 'vm';
        return true;
      })
      .map((e) => e.id);

    return {
      id: `${providerId}:${featureKey}`,
      slug: `${providerId}-${featureKey.replace(/_/g, '-')}`,
      name: `${manifest.label} ${featureKey.replace(/_/g, ' ').toUpperCase()}`,
      type: 'api',
      providerId,
      serviceFeature: featureKey,
      operations: [
        {
          id: `${providerId}:${featureKey}:execute`,
          name: `${featureKey}_execute`,
          description: contract.note || `${manifest.label} ${featureKey} service operation`,
        },
      ],
      environmentIds: matchingEnvIds.length > 0 ? matchingEnvIds : envIds,
      quotaUnit: contract.quota_unit || manifest.quota_unit || 'units',
      contract,
      metadata: {
        authMethod: manifest.auth_method,
        unsupportedOperations: manifest.unsupported_operations || [],
        routingPolicyConstraints: manifest.routing_policy_constraints || {},
        serviceTier: resolveServiceTier(providerId, featureKey),
      },
    };
  });

  // Expose disposable FMRL bridge and interactive Codespaces as explicit, policy-gated Services + Environments on GitHub
  if (providerId === 'github') {
    const codespacesEnvId = 'github:codespaces_linux';
    environments.push({
      id: codespacesEnvId,
      slug: 'codespaces_linux',
      name: 'GitHub Codespaces (Interactive Linux Dev Workspace)',
      providerId: 'github',
      environmentKind: 'codespaces',
      runtime: 'docker',
      supportedRuntimes: ['node', 'python', 'bash', 'docker', 'go', 'rust', 'typescript'],
      operatingSystem: 'linux',
      architecture: 'x64',
      persistenceSupported: true,
      diskMb: 32768,
      timeoutSeconds: 1800,
      serviceIds: ['github:codespaces'],
      requirements: ['codespaces_write', 'codespaces_lifecycle_admin', 'ssh_execution_bridge', 'mandatory_delete_404_cleanup'],
    });
    const existingCodespacesSvc = services.find((svc) => svc.id === 'github:codespaces');
    if (existingCodespacesSvc) {
      existingCodespacesSvc.environmentIds = [codespacesEnvId];
      existingCodespacesSvc.quotaUnit = 'core_hours';
      existingCodespacesSvc.operations = [
        { id: 'github:codespaces:create', name: 'codespace_create', description: 'POST /repos/{owner}/{repo}/codespaces' },
        { id: 'github:codespaces:list', name: 'codespace_list', description: 'GET /user/codespaces' },
        { id: 'github:codespaces:inspect', name: 'codespace_inspect', description: 'GET /user/codespaces/{name}' },
        { id: 'github:codespaces:start', name: 'codespace_start', description: 'POST /user/codespaces/{name}/start' },
        { id: 'github:codespaces:stop', name: 'codespace_stop', description: 'POST /user/codespaces/{name}/stop' },
        { id: 'github:codespaces:delete', name: 'codespace_delete', description: 'DELETE /user/codespaces/{name} + 404 verify' },
        { id: 'github:codespaces:publish', name: 'codespace_publish', description: 'POST /user/codespaces/{name}/publish' },
        { id: 'github:codespaces:exec', name: 'codespace_exec', description: 'Remote SSH / execution bridge command and file operations' },
      ];
      existingCodespacesSvc.metadata = {
        ...existingCodespacesSvc.metadata,
        executionPlane: 'github_codespaces',
        separateFromActionsAndFmrl: true,
      };
    }

    const fmrlEnvId = 'github:fmrl_disposable_bridge';
    environments.push({
      id: fmrlEnvId,
      slug: 'fmrl_disposable_bridge',
      name: 'GitHub Disposable FMRL Bridge (Last Resort)',
      providerId: 'github',
      environmentKind: 'fmrl',
      runtime: 'docker',
      supportedRuntimes: ['node', 'python', 'bash', 'docker', 'go', 'rust'],
      operatingSystem: 'linux',
      architecture: 'x64',
      persistenceSupported: false,
      diskMb: 14000,
      timeoutSeconds: 21600,
      serviceIds: ['github:fmrl_bridge'],
      requirements: ['exact_40_char_sha', 'non_atax_repo', 'mandatory_404_cleanup'],
    });
    services.push({
      id: 'github:fmrl_bridge',
      slug: 'github-fmrl-bridge',
      name: 'GitHub Disposable FMRL Bridge',
      type: 'api',
      providerId: 'github',
      serviceFeature: 'ci_cd',
      operations: [
        { id: 'github:fmrl:create_run_dispose', name: 'fmrl_create_run_dispose' },
        { id: 'github:fmrl:get_status', name: 'fmrl_get_status' },
      ],
      environmentIds: [fmrlEnvId],
      quotaUnit: 'minutes',
      contract: { supported: true, last_resort_only: true, mandatory_404_cleanup: true },
      metadata: { lastResortOnly: true },
    });
  }

  return { services, environments };
}

/**
 * Build the complete catalog of canonical TargetEnvironments across local runtime and all providers.
 */
export function buildCanonicalEnvironmentCatalog(manifests = ALL_PROVIDER_MANIFESTS) {
  const environments = [
    {
      id: 'local_runtime:container',
      slug: 'local_container',
      name: 'Authorized Local Container Runtime',
      providerId: 'local_runtime',
      environmentKind: 'local',
      runtime: 'docker',
      supportedRuntimes: ['node', 'python', 'bash', 'docker', 'go', 'rust', 'typescript', 'javascript'],
      operatingSystem: 'linux',
      architecture: 'x64',
      persistenceSupported: true,
      diskMb: null,
      timeoutSeconds: 7200,
      serviceIds: ['local_runtime:execution'],
      requirements: ['local_runtime_authorized'],
    },
    {
      id: 'atax_sandbox:js_lite',
      slug: 'atax_js_sandbox',
      name: 'ATAX Native JS Sandbox (<=200 lines, no imports)',
      providerId: 'atax_sandbox',
      environmentKind: 'inbuilt_sandbox',
      runtime: 'javascript',
      supportedRuntimes: ['javascript'],
      operatingSystem: 'sandbox',
      architecture: 'wasm-free',
      persistenceSupported: false,
      diskMb: 0,
      timeoutSeconds: 1,
      maxLines: 200,
      importsAllowed: false,
      serviceIds: ['atax_sandbox:execution'],
      requirements: [],
    },
  ];
  const services = [
    {
      id: 'local_runtime:execution',
      slug: 'local-runtime-execution',
      name: 'Local Container Execution Service',
      type: 'api',
      providerId: 'local_runtime',
      serviceFeature: 'compute',
      operations: [{ id: 'local_runtime:execute', name: 'local_execute' }],
      environmentIds: ['local_runtime:container'],
      quotaUnit: 'local',
      contract: { supported: true },
      metadata: {},
    },
    {
      id: 'atax_sandbox:execution',
      slug: 'atax-js-sandbox-execution',
      name: 'ATAX Inbuilt JS Sandbox Service',
      type: 'api',
      providerId: 'atax_sandbox',
      serviceFeature: 'inbuilt_script_eval',
      operations: [{ id: 'atax_sandbox:eval_script', name: 'eval_script_node' }],
      environmentIds: ['atax_sandbox:js_lite'],
      quotaUnit: 'inbuilt',
      contract: { supported: true, max_lines: 200, imports_allowed: false },
      metadata: { inbuilt: true },
    },
  ];

  for (const manifest of Object.values(manifests)) {
    const normalized = normalizeProviderManifestToServices(manifest);
    services.push(...normalized.services);
    environments.push(...normalized.environments);
  }

  return { services, environments };
}

/**
 * Compatibility adapter: project legacy provider account records into Service -> Account links
 * without altering existing account IDs, aliases, credentials, or policy constraints.
 */
export function adaptLegacyAccountsToServiceAccounts(accounts = [], serviceId = null) {
  const list = Array.isArray(accounts) ? accounts : [];
  return list.map((account) => {
    const manifest = getProviderManifest(account.provider);
    const resolvedFeatures = account.capabilities || resolveAccountCapabilities(account.provider, account);
    const targetServiceId = serviceId || `${account.provider}:${Object.keys(resolvedFeatures)[0] || 'api'}`;
    return {
      serviceId: targetServiceId,
      providerId: account.provider,
      accountId: account.accountId ?? null,
      alias: account.alias,
      enabled: account.enabled !== false,
      verifiedIdentity: account.verifiedIdentity ?? null,
      serviceFeatures: resolvedFeatures,
      usageSnapshots: account.usageSnapshots || {},
      policyConstraints: account.policyConstraints || {},
      health: account.health || (account.lastProbeOk === false ? { ok: false, state: 'unhealthy' } : { ok: true }),
      metadata: {
        ...(account.metadata || {}),
        providerLabel: manifest?.label || account.provider,
      },
      // Preserve original account reference for downstream gravity/credential resolution
      _legacyAccount: account,
    };
  });
}
