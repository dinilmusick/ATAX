/**
 * Karma Engine — Consolidated Provider Adapter Families (6 families)
 *
 * 1. atax_remote        -> local-worker-store.mjs (macOS, Linux, Android)
 * 2. cloud_sandbox      -> Daytona, E2B, Modal, Blaxel
 * 3. non_repo_ci        -> provider-adapters.mjs (CircleCI, Semaphore, Buildkite, AppVeyor)
 * 4. repo_ci            -> provider-adapters.mjs (GitHub Actions, GitLab CI, Bitbucket, Gitea; repo-lifecycle ONLY)
 * 5. edge_serverless    -> Cloudflare Workers / Pages
 * 6. persistent_hosting -> app-runner-adapters.mjs (Render, Fly) + Vercel, Railway
 */

import {
  KARMA_ADAPTER_FAMILIES,
  KARMA_STATUSES,
  KARMA_WORKLOAD_KINDS,
  KarmaError,
  evaluateKarmaPolicyBoundaries,
  normalizeProviderName,
  redactKarmaSecrets,
} from '../../shared/karma/index.mjs';
import { dispatchRemoteCi, inspectRemoteCi } from './provider-adapters.mjs';
import {
  flyControlMachine,
  flyDestroyMachine,
  flyGetMachineStatus,
  flyRunMachine,
  renderControlService,
  renderCreateAndDeployService,
  renderDeleteService,
  renderGetServiceStatus,
} from './app-runner-adapters.mjs';

function mapStatus(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (['succeeded', 'success', 'completed', 'passed', 'live', 'started', 'running_healthy'].includes(s)) return KARMA_STATUSES.SUCCEEDED;
  if (['running', 'in_progress', 'building', 'deploying', 'claimed', 'active'].includes(s)) return KARMA_STATUSES.RUNNING;
  if (['queued', 'pending', 'scheduled', 'created', 'accepted'].includes(s)) return KARMA_STATUSES.QUEUED;
  if (['cancelled', 'canceled', 'stopped', 'suspended', 'destroyed'].includes(s)) return KARMA_STATUSES.CANCELLED;
  if (['timed_out', 'timeout'].includes(s)) return KARMA_STATUSES.TIMED_OUT;
  if (['failed', 'error', 'errored', 'crashed', 'rejected'].includes(s)) return KARMA_STATUSES.FAILED;
  return KARMA_STATUSES.RUNNING;
}

function cmdStr(w) {
  if (w.command) return `${w.command}${w.args?.length ? ` ${w.args.join(' ')}` : ''}`.trim();
  return w.source?.inline || w.entrypoint || '';
}

function ciRoute(placement, request) {
  return {
    provider: normalizeProviderName(placement.provider),
    account: placement.accountAlias || placement.opaqueAccountRef || 'DEFAULT',
    repository: request.workload.source?.repository || null,
    ref: request.workload.source?.ref || 'main',
    workflow: request.workload.entrypoint || null,
    project: placement.metadata?.project || request.workload.source?.repository || null,
  };
}

export function createAtaxRemoteAdapter({ localWorkerStore } = {}) {
  return {
    id: 'karma.atax_remote',
    version: '1.0.0',
    family: KARMA_ADAPTER_FAMILIES.ATAX_REMOTE,
    providers: ['atax_remote', 'atax_remote_worker', 'local_worker'],
    capabilities: {
      workloadKinds: [KARMA_WORKLOAD_KINDS.CODE, KARMA_WORKLOAD_KINDS.SCRIPT, KARMA_WORKLOAD_KINDS.COMMAND, KARMA_WORKLOAD_KINDS.BUILD_TEST, KARMA_WORKLOAD_KINDS.ARTIFACT],
      operations: ['submit', 'get', 'collect'],
      persistentSemantics: false,
      maxTimeoutSeconds: 14_400,
      notes: 'ATAX Remote native macOS, Linux, and supported Android workers under Gravity placement.',
    },
    async submit({ executionId, placement, request, runtimeEnv }) {
      if (!localWorkerStore || typeof localWorkerStore.submitJob !== 'function') {
        throw new KarmaError('KARMA_REMOTE_STORE_UNAVAILABLE', 'ATAX Remote worker store is not configured.', { status: 503, retryable: true });
      }
      const workerId = placement.workerId || placement.opaqueResourceId || request.requirements?.target?.workerId || null;
      const submitted = await localWorkerStore.submitJob({
        workerId,
        executionId,
        kind: request.workload.kind,
        runtime: request.workload.runtime || 'shell',
        command: cmdStr(request.workload),
        code: request.workload.source?.inline || null,
        repository: request.workload.source?.repository || null,
        ref: request.workload.source?.ref || null,
        artifactRef: request.workload.source?.artifactRef || null,
        args: request.workload.args || [],
        cwd: request.workload.cwd || null,
        env: runtimeEnv,
        timeoutSeconds: request.policy.timeoutSeconds,
      });
      return {
        status: mapStatus(submitted?.status || 'queued'),
        providerExecutionId: String(submitted?.jobId || submitted?.id || executionId),
        exitCode: typeof submitted?.exitCode === 'number' ? submitted.exitCode : null,
        stdout: typeof submitted?.stdout === 'string' ? submitted.stdout : undefined,
        stderr: typeof submitted?.stderr === 'string' ? submitted.stderr : undefined,
        structuredOutput: submitted?.structuredOutput,
        artifacts: Array.isArray(submitted?.artifacts) ? submitted.artifacts : [],
        providerDiagnostics: { workerId, remoteOs: placement.metadata?.os || null, remoteArch: placement.metadata?.arch || null },
      };
    },
    async get(record) {
      if (!localWorkerStore || typeof localWorkerStore.getJob !== 'function') return { status: record.status };
      const job = await localWorkerStore.getJob(record.providerExecutionId || record.executionId);
      if (!job) return { status: record.status };
      return {
        status: mapStatus(job.status),
        exitCode: typeof job.exitCode === 'number' ? job.exitCode : null,
        stdout: typeof job.stdout === 'string' ? job.stdout : undefined,
        stderr: typeof job.stderr === 'string' ? job.stderr : undefined,
        structuredOutput: job.structuredOutput,
        artifacts: Array.isArray(job.artifacts) ? job.artifacts : [],
      };
    },
    async collect(record) {
      const live = await this.get(record);
      return {
        stdout: live.stdout ?? record.stdoutPreview ?? '',
        stderr: live.stderr ?? record.stderrPreview ?? '',
        structuredOutput: live.structuredOutput ?? record.structuredOutput ?? null,
        artifacts: live.artifacts || record.artifacts || [],
      };
    },
  };
}

export function createCloudSandboxAdapter({ resolveCredential, fetcher = globalThis.fetch, sandboxExecutor = null } = {}) {
  const ENDPOINTS = {
    daytona: 'https://app.daytona.io/api/sandbox',
    e2b: 'https://api.e2b.dev/sandboxes',
    modal: 'https://api.modal.com/v1/sandboxes',
    blaxel: 'https://api.blaxel.ai/v0/sandboxes',
  };
  return {
    id: 'karma.cloud_sandbox',
    version: '1.0.0',
    family: KARMA_ADAPTER_FAMILIES.CLOUD_SANDBOX,
    providers: ['daytona', 'e2b', 'modal', 'blaxel'],
    capabilities: {
      workloadKinds: [KARMA_WORKLOAD_KINDS.CODE, KARMA_WORKLOAD_KINDS.SCRIPT, KARMA_WORKLOAD_KINDS.COMMAND, KARMA_WORKLOAD_KINDS.BUILD_TEST, KARMA_WORKLOAD_KINDS.ARTIFACT],
      operations: ['submit', 'get', 'logs', 'collect', 'cancel', 'release'],
      persistentSemantics: false,
      maxTimeoutSeconds: 3600,
      notes: 'Unified cloud sandbox adapter for Daytona, E2B, Modal, and Blaxel.',
    },
    async submit(ctx) {
      const { placement, request, runtimeEnv, context } = ctx;
      const provider = normalizeProviderName(placement.provider);
      if (typeof sandboxExecutor === 'function') return sandboxExecutor('submit', { provider, ...ctx });
      const cred = typeof resolveCredential === 'function' ? await resolveCredential(provider, placement.accountAlias || null, context) : null;
      if (!cred?.token) throw new KarmaError('KARMA_CREDENTIAL_MISSING', `No Vault credential for sandbox "${provider}".`, { status: 401, retryable: true });
      const endpoint = cred.baseUrl || ENDPOINTS[provider];
      const res = await fetcher(endpoint, {
        method: 'POST',
        headers: { authorization: `Bearer ${cred.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          runtime: request.workload.runtime || 'node',
          code: request.workload.source?.inline || null,
          command: cmdStr(request.workload),
          image: request.workload.source?.image || null,
          env: runtimeEnv,
          timeoutSeconds: request.policy.timeoutSeconds,
        }),
      });
      if (!res.ok) throw new KarmaError('KARMA_SANDBOX_HTTP_ERROR', `Sandbox "${provider}" HTTP ${res.status}.`, { status: res.status, retryable: [408, 429, 502, 503, 504].includes(res.status) });
      const body = await res.json().catch(() => ({}));
      return {
        status: mapStatus(body.status || (typeof body.exitCode === 'number' ? (body.exitCode === 0 ? 'succeeded' : 'failed') : 'running')),
        providerExecutionId: String(body.sandboxId || body.id || body.executionId || `${provider}_${Date.now()}`),
        exitCode: typeof body.exitCode === 'number' ? body.exitCode : null,
        stdout: typeof body.stdout === 'string' ? body.stdout : undefined,
        stderr: typeof body.stderr === 'string' ? body.stderr : undefined,
        structuredOutput: body.structuredOutput ?? body.result,
        artifacts: Array.isArray(body.artifacts) ? body.artifacts : [],
        usage: body.usage || null,
        providerDiagnostics: { endpoint },
      };
    },
    async get(record, { context }) {
      const provider = normalizeProviderName(record.selectedProvider);
      if (typeof sandboxExecutor === 'function') return sandboxExecutor('get', { provider, record, context });
      const cred = typeof resolveCredential === 'function' ? await resolveCredential(provider, null, context) : null;
      if (!cred?.token || !record.providerExecutionId) return { status: record.status };
      const res = await fetcher(`${cred.baseUrl || ENDPOINTS[provider]}/${encodeURIComponent(record.providerExecutionId)}`, {
        method: 'GET',
        headers: { authorization: `Bearer ${cred.token}` },
      });
      if (!res.ok) return { status: record.status };
      const body = await res.json().catch(() => ({}));
      return {
        status: mapStatus(body.status),
        exitCode: typeof body.exitCode === 'number' ? body.exitCode : null,
        stdout: typeof body.stdout === 'string' ? body.stdout : undefined,
        stderr: typeof body.stderr === 'string' ? body.stderr : undefined,
        structuredOutput: body.structuredOutput ?? body.result,
        artifacts: Array.isArray(body.artifacts) ? body.artifacts : [],
      };
    },
    async logs(record, opts, { context }) {
      const provider = normalizeProviderName(record.selectedProvider);
      if (typeof sandboxExecutor === 'function') return sandboxExecutor('logs', { provider, record, opts, context });
      const entries = [];
      if (record.stdoutPreview) entries.push({ timestamp: record.updatedAt, stream: 'stdout', message: record.stdoutPreview });
      if (record.stderrPreview) entries.push({ timestamp: record.updatedAt, stream: 'stderr', message: record.stderrPreview });
      return { entries, nextCursor: null, hasMore: false, truncated: false };
    },
    async collect(record, { context }) {
      const provider = normalizeProviderName(record.selectedProvider);
      if (typeof sandboxExecutor === 'function') return sandboxExecutor('collect', { provider, record, context });
      return { stdout: record.stdoutPreview || '', stderr: record.stderrPreview || '', structuredOutput: record.structuredOutput ?? null, artifacts: record.artifacts || [] };
    },
    async cancel(record, { reason }, { context }) {
      const provider = normalizeProviderName(record.selectedProvider);
      if (typeof sandboxExecutor === 'function') return sandboxExecutor('cancel', { provider, record, reason, context });
      const cred = typeof resolveCredential === 'function' ? await resolveCredential(provider, null, context) : null;
      if (cred?.token && record.providerExecutionId) {
        await fetcher(`${cred.baseUrl || ENDPOINTS[provider]}/${encodeURIComponent(record.providerExecutionId)}`, {
          method: 'DELETE',
          headers: { authorization: `Bearer ${cred.token}` },
        }).catch(() => null);
      }
      return { cancelled: true, provider, reason };
    },
    async release(record, { context }) {
      if (typeof sandboxExecutor === 'function') await sandboxExecutor('release', { provider: normalizeProviderName(record.selectedProvider), record, context });
    },
  };
}

export function createNonRepoCiAdapter({ resolveCredential, fetcher = globalThis.fetch, dispatchCi = dispatchRemoteCi, inspectCi = inspectRemoteCi } = {}) {
  return {
    id: 'karma.non_repo_ci',
    version: '1.0.0',
    family: KARMA_ADAPTER_FAMILIES.NON_REPO_CI,
    providers: ['circleci', 'semaphore', 'buildkite', 'buildkite_cloud', 'appveyor'],
    capabilities: {
      workloadKinds: [KARMA_WORKLOAD_KINDS.CODE, KARMA_WORKLOAD_KINDS.SCRIPT, KARMA_WORKLOAD_KINDS.COMMAND, KARMA_WORKLOAD_KINDS.BUILD_TEST, KARMA_WORKLOAD_KINDS.ARTIFACT],
      operations: ['submit', 'get', 'collect'],
      persistentSemantics: false,
      maxTimeoutSeconds: 7200,
      notes: 'Consolidates non-repository CI providers via provider-adapters.mjs.',
    },
    async submit({ placement, request, runtimeEnv, context }) {
      const provider = normalizeProviderName(placement.provider);
      const cred = typeof resolveCredential === 'function' ? await resolveCredential(provider, placement.accountAlias || null, context) : null;
      if (!cred) throw new KarmaError('KARMA_CREDENTIAL_MISSING', `No Vault credential for CI "${provider}".`, { status: 401, retryable: true });
      const dispatched = await dispatchCi(ciRoute(placement, request), cred, {
        command: cmdStr(request.workload),
        env: runtimeEnv,
        repository: request.workload.source?.repository || null,
        ref: request.workload.source?.ref || 'main',
        artifactRef: request.workload.source?.artifactRef || null,
      }, fetcher);
      return {
        status: mapStatus(dispatched?.status || 'queued'),
        providerExecutionId: String(dispatched?.executionId || dispatched?.runId || dispatched?.id || `${provider}_${Date.now()}`),
        stdout: typeof dispatched?.stdout === 'string' ? dispatched.stdout : undefined,
        structuredOutput: dispatched?.data ?? dispatched,
        providerDiagnostics: redactKarmaSecrets({ url: dispatched?.url || null, provider }),
      };
    },
    async get(record, { context }) {
      const provider = normalizeProviderName(record.selectedProvider);
      const cred = typeof resolveCredential === 'function' ? await resolveCredential(provider, null, context) : null;
      if (!cred) return { status: record.status };
      const inspected = await inspectCi({ provider, executionId: record.providerExecutionId, providerExecutionId: record.providerExecutionId, url: record.providerDiagnostics?.url || null }, cred, fetcher);
      return {
        status: mapStatus(inspected?.status || record.status),
        exitCode: typeof inspected?.exitCode === 'number' ? inspected.exitCode : null,
        stdout: typeof inspected?.stdout === 'string' ? inspected.stdout : undefined,
        stderr: typeof inspected?.stderr === 'string' ? inspected.stderr : undefined,
        structuredOutput: inspected?.data ?? inspected,
        artifacts: Array.isArray(inspected?.artifacts) ? inspected.artifacts : [],
      };
    },
    async collect(record, ctx) {
      const live = await this.get(record, ctx);
      return { stdout: live.stdout ?? record.stdoutPreview ?? '', stderr: live.stderr ?? record.stderrPreview ?? '', structuredOutput: live.structuredOutput ?? record.structuredOutput ?? null, artifacts: live.artifacts || record.artifacts || [] };
    },
  };
}

export function createRepoCiAdapter({ resolveCredential, fetcher = globalThis.fetch, dispatchCi = dispatchRemoteCi, inspectCi = inspectRemoteCi } = {}) {
  return {
    id: 'karma.repo_ci',
    version: '1.0.0',
    family: KARMA_ADAPTER_FAMILIES.REPO_CI,
    providers: ['github_actions', 'gitlab_ci', 'bitbucket_pipelines', 'gitea_actions'],
    capabilities: {
      workloadKinds: [KARMA_WORKLOAD_KINDS.BUILD_TEST, KARMA_WORKLOAD_KINDS.DEPLOYMENT],
      operations: ['submit', 'get', 'collect'],
      persistentSemantics: false,
      maxTimeoutSeconds: 7200,
      notes: 'Strictly restricted to the owning repository build/test/release lifecycle.',
    },
    async submit({ placement, request, runtimeEnv, context }) {
      const provider = normalizeProviderName(placement.provider);
      const policy = evaluateKarmaPolicyBoundaries({ provider, request });
      if (!policy.allowed) throw new KarmaError(policy.code, policy.reason, { status: 403, retryable: false });
      const cred = typeof resolveCredential === 'function' ? await resolveCredential(provider, placement.accountAlias || null, context) : null;
      if (!cred) throw new KarmaError('KARMA_CREDENTIAL_MISSING', `No Vault credential for repo CI "${provider}".`, { status: 401, retryable: false });
      const dispatched = await dispatchCi(ciRoute(placement, request), cred, {
        repository: request.workload.source.repository,
        ref: request.workload.source.ref || 'main',
        workflow: request.workload.entrypoint || null,
        inputs: runtimeEnv,
      }, fetcher);
      return {
        status: mapStatus(dispatched?.status || 'queued'),
        providerExecutionId: String(dispatched?.executionId || dispatched?.runId || dispatched?.id || `${provider}_${Date.now()}`),
        structuredOutput: dispatched?.data ?? dispatched,
        providerDiagnostics: redactKarmaSecrets({ repository: request.workload.source.repository, url: dispatched?.url || null }),
      };
    },
    async get(record, { context }) {
      const provider = normalizeProviderName(record.selectedProvider);
      const cred = typeof resolveCredential === 'function' ? await resolveCredential(provider, null, context) : null;
      if (!cred) return { status: record.status };
      const inspected = await inspectCi({ provider, executionId: record.providerExecutionId, providerExecutionId: record.providerExecutionId, repository: record.request?.workload?.source?.repository || null }, cred, fetcher);
      return {
        status: mapStatus(inspected?.status || record.status),
        exitCode: typeof inspected?.exitCode === 'number' ? inspected.exitCode : null,
        structuredOutput: inspected?.data ?? inspected,
        artifacts: Array.isArray(inspected?.artifacts) ? inspected.artifacts : [],
      };
    },
    async collect(record, ctx) {
      const live = await this.get(record, ctx);
      return { stdout: record.stdoutPreview || '', stderr: record.stderrPreview || '', structuredOutput: live.structuredOutput ?? record.structuredOutput ?? null, artifacts: live.artifacts || record.artifacts || [] };
    },
  };
}

export function createEdgeServerlessAdapter({ resolveCredential, fetcher = globalThis.fetch, edgeExecutor = null } = {}) {
  return {
    id: 'karma.edge_serverless',
    version: '1.0.0',
    family: KARMA_ADAPTER_FAMILIES.EDGE_SERVERLESS,
    providers: ['cloudflare', 'cloudflare_workers', 'cloudflare_pages'],
    capabilities: {
      workloadKinds: [KARMA_WORKLOAD_KINDS.CODE, KARMA_WORKLOAD_KINDS.SCRIPT, KARMA_WORKLOAD_KINDS.ARTIFACT, KARMA_WORKLOAD_KINDS.DEPLOYMENT],
      operations: ['submit', 'get', 'collect'],
      persistentSemantics: true,
      maxTimeoutSeconds: 300,
      notes: 'Provider-native Cloudflare Workers & Pages adapter.',
    },
    async submit(ctx) {
      const { placement, request, runtimeEnv, context } = ctx;
      const provider = normalizeProviderName(placement.provider);
      if (typeof edgeExecutor === 'function') return edgeExecutor('submit', { provider, ...ctx });
      const cred = typeof resolveCredential === 'function' ? await resolveCredential('cloudflare', placement.accountAlias || null, context) : null;
      if (!cred?.token) throw new KarmaError('KARMA_CREDENTIAL_MISSING', 'No Cloudflare Vault credential available.', { status: 401, retryable: true });
      const accountId = cred.accountId || placement.metadata?.accountId || null;
      const scriptName = request.workload.deployment?.name || request.workload.entrypoint || `karma-${Date.now()}`;
      if (!accountId) throw new KarmaError('KARMA_CLOUDFLARE_ACCOUNT_REQUIRED', 'Cloudflare accountId is required.', { status: 400, retryable: false });
      const res = await fetcher(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/workers/scripts/${encodeURIComponent(scriptName)}`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${cred.token}`, 'content-type': 'application/javascript+module' },
        body: request.workload.source?.inline || 'export default { fetch() { return new Response("ok"); } };',
      });
      if (!res.ok) throw new KarmaError('KARMA_CLOUDFLARE_ERROR', `Cloudflare Workers HTTP ${res.status}.`, { status: res.status, retryable: [429, 502, 503, 504].includes(res.status) });
      const body = await res.json().catch(() => ({}));
      const deploymentId = String(body?.result?.id || scriptName);
      return {
        status: KARMA_STATUSES.SUCCEEDED,
        providerExecutionId: deploymentId,
        persistentResource: request.workload.kind === KARMA_WORKLOAD_KINDS.DEPLOYMENT
          ? { provider, resourceType: 'cloudflare_worker', scriptName, accountId, deploymentId, state: 'active' }
          : null,
        structuredOutput: { scriptName, accountId, envKeys: Object.keys(runtimeEnv || {}), result: body?.result || null },
      };
    },
    async get(record, { context }) {
      if (typeof edgeExecutor === 'function') return edgeExecutor('get', { provider: record.selectedProvider, record, context });
      return { status: record.status, persistentResource: record.persistentResource };
    },
    async collect(record) {
      return { stdout: record.stdoutPreview || '', stderr: record.stderrPreview || '', structuredOutput: record.structuredOutput ?? null, artifacts: record.artifacts || [] };
    },
  };
}

export function createPersistentHostingAdapter({ resolveCredential, fetcher = globalThis.fetch, hostingExecutor = null } = {}) {
  return {
    id: 'karma.persistent_hosting',
    version: '1.0.0',
    family: KARMA_ADAPTER_FAMILIES.PERSISTENT_HOSTING,
    providers: ['render', 'fly', 'fly_io', 'vercel', 'railway'],
    capabilities: {
      workloadKinds: [KARMA_WORKLOAD_KINDS.DEPLOYMENT],
      operations: ['submit', 'get', 'cancel'],
      persistentSemantics: true,
      maxTimeoutSeconds: 1800,
      notes: 'Consolidates Render & Fly app-runner-adapters plus Vercel & Railway while preserving persistent resource identity.',
    },
    async submit(ctx) {
      const { placement, request, runtimeEnv, context } = ctx;
      const provider = normalizeProviderName(placement.provider);
      const dep = request.workload.deployment || {};
      if (typeof hostingExecutor === 'function') return hostingExecutor('submit', { provider, ...ctx });
      const credProvider = provider === 'fly_io' ? 'fly' : provider;
      const cred = typeof resolveCredential === 'function' ? await resolveCredential(credProvider, placement.accountAlias || null, context) : null;
      if (!cred?.token) throw new KarmaError('KARMA_CREDENTIAL_MISSING', `No Vault credential for host "${provider}".`, { status: 401, retryable: true });

      if (provider === 'render') {
        const res = await renderCreateAndDeployService({
          apiKey: cred.token,
          name: dep.name || `karma-svc-${Date.now()}`,
          repoUrl: request.workload.source?.repository,
          branch: request.workload.source?.ref || 'main',
          serviceType: dep.serviceType || 'web_service',
          runtime: request.workload.runtime || 'node',
          buildCommand: dep.buildCommand || 'npm install',
          startCommand: dep.startCommand || request.workload.command || 'npm start',
          envVars: runtimeEnv,
          plan: dep.plan || 'free',
          region: dep.region || placement.region || 'oregon',
          healthCheckPath: dep.healthCheckPath || '/',
          autoDeploy: dep.autoDeploy,
        }, fetcher);
        return {
          status: mapStatus(res?.status || 'running'),
          providerExecutionId: String(res?.deployId || res?.serviceId || `render_${Date.now()}`),
          persistentResource: { provider: 'render', resourceType: 'render_service', serviceId: res?.serviceId || dep.serviceId || null, name: dep.name || null, url: res?.url || res?.serviceUrl || null, state: res?.status || 'deploying', region: dep.region || 'oregon' },
          structuredOutput: res,
        };
      }
      if (provider === 'fly' || provider === 'fly_io') {
        const res = await flyRunMachine({
          apiToken: cred.token,
          appName: dep.appName || dep.name || `karma-fly-${Date.now()}`,
          image: request.workload.source?.image,
          region: dep.region || placement.region || 'iad',
          env: runtimeEnv,
          cmd: request.workload.command ? [request.workload.command, ...(request.workload.args || [])] : undefined,
          internalPort: dep.internalPort || 8080,
          autoDestroy: Boolean(dep.autoDestroy),
          autoStop: dep.autoStop,
        }, fetcher);
        return {
          status: mapStatus(res?.state || res?.status || 'running'),
          providerExecutionId: String(res?.machineId || res?.id || `fly_${Date.now()}`),
          persistentResource: { provider: 'fly', resourceType: 'fly_machine', appName: res?.appName || dep.appName || dep.name || null, machineId: res?.machineId || res?.id || null, url: res?.url || null, state: res?.state || 'started', region: res?.region || dep.region || 'iad' },
          structuredOutput: res,
        };
      }

      const endpoint = provider === 'vercel' ? 'https://api.vercel.com/v13/deployments' : 'https://backboard.railway.app/graphql/v2';
      const payload = provider === 'vercel'
        ? { name: dep.name || `karma-${Date.now()}`, gitSource: request.workload.source?.repository ? { repo: request.workload.source.repository, ref: request.workload.source.ref || 'main' } : undefined }
        : { query: 'mutation { deploymentTrigger { id status url } }' };
      const res = await fetcher(endpoint, { method: 'POST', headers: { authorization: `Bearer ${cred.token}`, 'content-type': 'application/json' }, body: JSON.stringify(payload) });
      if (!res.ok) throw new KarmaError('KARMA_HOSTING_ERROR', `Persistent host "${provider}" HTTP ${res.status}.`, { status: res.status, retryable: [429, 502, 503, 504].includes(res.status) });
      const body = await res.json().catch(() => ({}));
      const id = String(body.id || body.uid || body?.data?.deploymentTrigger?.id || `${provider}_${Date.now()}`);
      return {
        status: mapStatus(body.readyState || body.status || 'queued'),
        providerExecutionId: id,
        persistentResource: { provider, resourceType: `${provider}_deployment`, serviceId: id, name: dep.name || null, url: body.url || body?.data?.deploymentTrigger?.url || null, state: body.readyState || body.status || 'building' },
        structuredOutput: body,
      };
    },
    async get(record, { context }) {
      const provider = normalizeProviderName(record.selectedProvider);
      if (typeof hostingExecutor === 'function') return hostingExecutor('get', { provider, record, context });
      const cred = typeof resolveCredential === 'function' ? await resolveCredential(provider === 'fly_io' ? 'fly' : provider, null, context) : null;
      if (!cred?.token) return { status: record.status, persistentResource: record.persistentResource };
      if (provider === 'render' && record.persistentResource?.serviceId) {
        const res = await renderGetServiceStatus({ apiKey: cred.token, serviceId: record.persistentResource.serviceId }, fetcher);
        return { status: mapStatus(res?.status || record.status), persistentResource: { ...record.persistentResource, state: res?.status || record.persistentResource.state, url: res?.url || record.persistentResource.url }, structuredOutput: res };
      }
      if ((provider === 'fly' || provider === 'fly_io') && record.persistentResource?.appName && record.persistentResource?.machineId) {
        const res = await flyGetMachineStatus({ apiToken: cred.token, appName: record.persistentResource.appName, machineId: record.persistentResource.machineId }, fetcher);
        return { status: mapStatus(res?.state || record.status), persistentResource: { ...record.persistentResource, state: res?.state || record.persistentResource.state }, structuredOutput: res };
      }
      return { status: record.status, persistentResource: record.persistentResource };
    },
    async cancel(record, { reason }, { context }) {
      const provider = normalizeProviderName(record.selectedProvider);
      if (typeof hostingExecutor === 'function') return hostingExecutor('cancel', { provider, record, reason, context });
      const cred = typeof resolveCredential === 'function' ? await resolveCredential(provider === 'fly_io' ? 'fly' : provider, null, context) : null;
      if (!cred?.token) return { cancelled: false, reason: 'missing_credential' };
      if (provider === 'render' && record.persistentResource?.serviceId) {
        const del = record.request?.workload?.deployment?.action === 'delete';
        if (del) await renderDeleteService({ apiKey: cred.token, serviceId: record.persistentResource.serviceId }, fetcher);
        else await renderControlService({ apiKey: cred.token, serviceId: record.persistentResource.serviceId, action: 'suspend' }, fetcher);
        return { cancelled: true, provider: 'render', action: del ? 'delete' : 'suspend' };
      }
      if ((provider === 'fly' || provider === 'fly_io') && record.persistentResource?.appName && record.persistentResource?.machineId) {
        const del = record.request?.workload?.deployment?.action === 'delete';
        if (del) await flyDestroyMachine({ apiToken: cred.token, appName: record.persistentResource.appName, machineId: record.persistentResource.machineId }, fetcher);
        else await flyControlMachine({ apiToken: cred.token, appName: record.persistentResource.appName, machineId: record.persistentResource.machineId, action: 'stop' }, fetcher);
        return { cancelled: true, provider: 'fly', action: del ? 'destroy' : 'stop' };
      }
      return { cancelled: true, provider, action: 'local_only' };
    },
  };
}

export function createDefaultKarmaAdapters(deps = {}) {
  return [
    createAtaxRemoteAdapter(deps),
    createCloudSandboxAdapter(deps),
    createNonRepoCiAdapter(deps),
    createRepoCiAdapter(deps),
    createEdgeServerlessAdapter(deps),
    createPersistentHostingAdapter(deps),
  ];
}
