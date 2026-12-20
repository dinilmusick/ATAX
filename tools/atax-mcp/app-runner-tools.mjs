/**
 * Native FRNES-pattern App Runner MCP tools for ATAX.
 * Runs non-Worker apps (Node.js servers, web APIs, Docker containers, ephemeral microVMs)
 * directly on configured Render and Fly.io accounts with weighted rotation and verified cleanup.
 * Registered under atax_module_workers via the `atax_compute_` prefix.
 */
import { listAllComputeAccounts, resolveComputeAccount, resolveProviderAccount } from './provider-accounts.mjs';
import {
  findExistingPreviewUrl,
  postPrVerificationReceipt,
  resolveGithubPullRequest,
  runDirectHttpChecks,
} from './pr-preview-verify.mjs';
import { getAccountUsage, recordAccountUsage } from './resource-telemetry.mjs';
import { createAtaxGravityRuntime, GRAVITY_DOMAINS } from '../../shared/gravity/atax-runtime.mjs';
import { createAccountPoolResourceSource } from './gravity-resource-sources.mjs';
import {
  flyControlMachine,
  flyDestroyMachine,
  flyGetMachineStatus,
  flyListApps,
  flyRunMachine,
  renderControlService,
  renderCreateAndDeployService,
  renderDeleteService,
  renderGetServiceStatus,
  renderListServices,
} from './app-runner-adapters.mjs';

const APP_RUNNER_PROVIDERS = ['render', 'fly'];

const schema = (properties, required = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

const tool = (name, description, scope, inputSchema, invoke) => ({
  name,
  description,
  scope,
  inputSchema,
  invoke,
});

async function pickAppRunnerAccount(env, principal, { provider, alias, repo, image } = {}) {
  const targetProvider = provider && provider !== 'auto'
    ? String(provider).toLowerCase()
    : image
      ? 'fly'
      : repo
        ? 'render'
        : null;

  if (targetProvider && !APP_RUNNER_PROVIDERS.includes(targetProvider)) {
    throw new Error(`Unsupported app runner provider "${targetProvider}". Use "render" or "fly".`);
  }

  if (targetProvider && alias) {
    const resolved = resolveComputeAccount(env, principal, targetProvider, alias);
    return { providerId: targetProvider, alias: resolved.alias, token: resolved.token };
  }

  const filter = targetProvider ? [targetProvider] : APP_RUNNER_PROVIDERS;
  const candidates = listAllComputeAccounts(env, principal, filter);
  if (!candidates.length) {
    throw new Error(
      targetProvider
        ? `No configured "${targetProvider}" compute account found`
        : 'No configured Render or Fly.io app-runner compute accounts found'
    );
  }
  const nowMs = Date.now();
  const runtime = createAtaxGravityRuntime();
  runtime.discovery.registerSource(
    createAccountPoolResourceSource({
      id: 'atax-terra-app-runner-source',
      domain: GRAVITY_DOMAINS.HOSTING,
      accounts: candidates,
      capability: 'hosting',
      nowMs,
    })
  );
  const decision = await runtime.route('terra_burrow', {
    requirements: {
      ...(targetProvider ? { requiredProviders: [targetProvider] } : {}),
    },
  }, { nowMs });
  const selectedRes = decision.selected?.resource;
  if (!selectedRes) {
    throw new Error(decision.reason || 'Gravity terra.burrow.v1 found no eligible app-runner account');
  }
  const chosen = candidates.find(
    (c) => String(c.providerId).toLowerCase() === String(selectedRes.provider).toLowerCase()
      && String(c.alias).toUpperCase() === String(selectedRes.account).toUpperCase()
  );
  if (!chosen) {
    throw new Error(`Gravity selected unknown app-runner account ${selectedRes.provider}:${selectedRes.account}`);
  }
  return {
    providerId: chosen.providerId,
    alias: chosen.alias,
    token: chosen.token,
    gravity: {
      contractVersion: runtime.contractVersion,
      profileId: 'terra.burrow.v1',
      domain: GRAVITY_DOMAINS.HOSTING,
      selectedResourceId: selectedRes.id,
    },
  };
}

async function runWithUsageTracking(account, fn) {
  const started = Date.now();
  try {
    const result = await fn();
    recordAccountUsage(account.providerId, account.alias, {
      ok: true,
      durationMs: Date.now() - started,
    });
    return result;
  } catch (err) {
    recordAccountUsage(account.providerId, account.alias, {
      ok: false,
      durationMs: Date.now() - started,
    });
    throw err;
  }
}

export const appRunnerTools = [
  tool(
    'atax_compute_app_providers',
    'List configured native app-runner accounts (Render for persistent Node/Python/Docker web services; Fly.io for on-demand container microVMs) with routing weights and usage stats. Never exposes credentials.',
    'atax:read',
    schema({
      provider: { type: 'string', enum: ['render', 'fly'], description: 'Optional provider filter' },
    }),
    async (a, _db, p, ctx) => {
      const filter = a.provider ? [a.provider] : APP_RUNNER_PROVIDERS;
      const accounts = listAllComputeAccounts(ctx.env, p, filter);
      return {
        providers: accounts.map((acc) => ({
          provider: acc.providerId,
          alias: acc.alias,
          weight: acc.weight ?? 1,
          remainingFraction: acc.remainingFraction ?? null,
          routingUsage: getAccountUsage(acc.providerId, acc.alias),
          strengths: acc.providerId === 'render'
            ? 'Git-deployed Node/Python/Go/Docker web services & background workers (750 free instance-hours/mo)'
            : 'Fast on-demand Docker/Node microVM machines & HTTP apps on fly.dev',
        })),
        count: accounts.length,
        fetchedAt: new Date().toISOString(),
      };
    }
  ),

  tool(
    'atax_compute_app_list',
    'List currently deployed/running non-Worker apps and services across configured Render and/or Fly.io accounts.',
    'atax:read',
    schema({
      provider: { type: 'string', enum: ['render', 'fly'], description: 'Optional provider filter' },
      alias: { type: 'string', minLength: 1, maxLength: 48, description: 'Optional account alias' },
      name: { type: 'string', minLength: 1, maxLength: 120, description: 'Optional Render service name filter' },
      orgSlug: { type: 'string', minLength: 1, maxLength: 120, description: 'Optional Fly.io org slug' },
      limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Max items per Render account (default 20)' },
    }),
    async (a, _db, p, ctx) => {
      const fetcher = ctx.fetcher || fetch;
      const targets = a.provider && a.alias
        ? [await pickAppRunnerAccount(ctx.env, p, { provider: a.provider, alias: a.alias })]
        : listAllComputeAccounts(ctx.env, p, a.provider ? [a.provider] : APP_RUNNER_PROVIDERS);

      const apps = [];
      const errors = [];
      for (const acc of targets) {
        try {
          const items = await runWithUsageTracking(acc, () =>
            acc.providerId === 'render'
              ? renderListServices(acc.token, fetcher, { name: a.name, limit: a.limit })
              : flyListApps(acc.token, fetcher, { orgSlug: a.orgSlug })
          );
          for (const item of items) {
            apps.push({ ...item, account: acc.alias });
          }
        } catch (err) {
          errors.push({
            provider: acc.providerId,
            account: acc.alias,
            error: err instanceof Error ? err.message : 'Unable to list apps',
          });
        }
      }
      return { apps, count: apps.length, errors, fetchedAt: new Date().toISOString() };
    }
  ),

  tool(
    'atax_compute_app_run',
    'Deploy and run a non-Worker app (Node.js server, web API, Docker container, or ephemeral microVM) on Render or Fly.io using FRNES-pattern weighted account selection. Auto-selects Render for GitHub repos and Fly.io for container images.',
    'atax:write',
    schema({
      name: { type: 'string', minLength: 2, maxLength: 63, description: 'App or service name' },
      provider: { type: 'string', enum: ['auto', 'render', 'fly'], description: 'Target provider (default auto: render for repo, fly for image)' },
      alias: { type: 'string', minLength: 1, maxLength: 48, description: 'Optional compute account alias' },
      // Render (Git-backed Node/Python/Docker) fields
      repo: { type: 'string', minLength: 3, maxLength: 256, description: 'GitHub/GitLab repo URL or owner/repo (for Render)' },
      branch: { type: 'string', minLength: 1, maxLength: 120, description: 'Git branch (default main)' },
      runtime: { type: 'string', enum: ['node', 'python', 'docker', 'go', 'rust'], description: 'Render runtime (default node)' },
      serviceType: { type: 'string', enum: ['web_service', 'background_worker'], description: 'Render service type (default web_service)' },
      rootDir: { type: 'string', maxLength: 256, description: 'Optional subdirectory inside repo' },
      buildCommand: { type: 'string', maxLength: 512, description: 'Render build command (default npm install)' },
      startCommand: { type: 'string', maxLength: 512, description: 'Render start command (default npm start)' },
      dockerfilePath: { type: 'string', maxLength: 256, description: 'Optional Dockerfile path when runtime=docker' },
      dockerContext: { type: 'string', maxLength: 256, description: 'Optional Docker build context path' },
      healthCheckPath: { type: 'string', maxLength: 256, description: 'Optional HTTP health check path (e.g. /health)' },
      plan: { type: 'string', maxLength: 64, description: 'Render instance plan (default free)' },
      ownerId: { type: 'string', maxLength: 128, description: 'Optional explicit Render ownerId' },
      autoDeploy: { type: 'boolean', description: 'Auto-deploy on git push for Render (default true)' },
      // Fly.io (Container / microVM) fields
      image: { type: 'string', minLength: 2, maxLength: 256, description: 'Container image (for Fly.io, e.g. node:22-alpine)' },
      cmd: { type: 'array', items: { type: 'string', maxLength: 512 }, maxItems: 32, description: 'Optional container command argv (for Fly.io)' },
      internalPort: { type: 'integer', minimum: 1, maximum: 65535, description: 'Expose HTTP/HTTPS on fly.dev forwarding to this port (for Fly.io)' },
      orgSlug: { type: 'string', maxLength: 120, description: 'Optional Fly.io org slug (default auto/personal)' },
      machineName: { type: 'string', maxLength: 80, description: 'Optional Fly.io machine name' },
      cpus: { type: 'integer', minimum: 1, maximum: 8, description: 'Fly.io vCPU count (default 1)' },
      memoryMb: { type: 'integer', minimum: 256, maximum: 16384, description: 'Fly.io RAM in MB (default 256)' },
      cpuKind: { type: 'string', enum: ['shared', 'performance'], description: 'Fly.io CPU tier (default shared)' },
      autoDestroy: { type: 'boolean', description: 'Auto-destroy Fly.io machine when command exits (default false)' },
      autoStop: { type: 'boolean', description: 'Auto-stop idle Fly.io HTTP machine (default true)' },
      // Shared fields
      region: { type: 'string', maxLength: 64, description: 'Optional target region (e.g. oregon for Render, sin/iad for Fly.io)' },
      envVars: {
        type: 'array',
        maxItems: 50,
        items: {
          type: 'object',
          properties: {
            key: { type: 'string', minLength: 1, maxLength: 128 },
            value: { type: 'string', maxLength: 4096 },
          },
          required: ['key', 'value'],
          additionalProperties: false,
        },
        description: 'Optional environment variables for the app',
      },
    }, ['name']),
    async (a, _db, p, ctx) => {
      const fetcher = ctx.fetcher || fetch;
      const account = await pickAppRunnerAccount(ctx.env, p, {
        provider: a.provider,
        alias: a.alias,
        repo: a.repo,
        image: a.image,
      });

      const result = await runWithUsageTracking(account, () => {
        if (account.providerId === 'render') {
          return renderCreateAndDeployService(account.token, fetcher, a);
        }
        return flyRunMachine(account.token, fetcher, {
          ...a,
          appName: a.name,
        });
      });

      return {
        ...result,
        account: account.alias,
        startedAt: new Date().toISOString(),
      };
    }
  ),

  tool(
    'atax_compute_app_status',
    'Inspect live status, deploy progress, and public URL of a running Render service or Fly.io machine.',
    'atax:read',
    schema({
      provider: { type: 'string', enum: ['render', 'fly'], description: 'Target provider' },
      alias: { type: 'string', minLength: 1, maxLength: 48, description: 'Optional compute account alias' },
      serviceId: { type: 'string', minLength: 1, maxLength: 128, description: 'Render service ID (required when provider=render)' },
      appName: { type: 'string', minLength: 2, maxLength: 63, description: 'Fly.io app name (required when provider=fly)' },
      machineId: { type: 'string', minLength: 1, maxLength: 128, description: 'Fly.io machine ID (required when provider=fly)' },
    }, ['provider']),
    async (a, _db, p, ctx) => {
      const fetcher = ctx.fetcher || fetch;
      const account = await pickAppRunnerAccount(ctx.env, p, { provider: a.provider, alias: a.alias });
      const result = await runWithUsageTracking(account, () => {
        if (account.providerId === 'render') {
          if (!a.serviceId) throw new Error('serviceId is required for Render status');
          return renderGetServiceStatus(account.token, fetcher, a.serviceId);
        }
        if (!a.appName || !a.machineId) throw new Error('appName and machineId are required for Fly.io status');
        return flyGetMachineStatus(account.token, fetcher, { appName: a.appName, machineId: a.machineId });
      });
      return { ...result, account: account.alias, checkedAt: new Date().toISOString() };
    }
  ),

  tool(
    'atax_compute_app_control',
    'Start, stop/suspend, resume, restart, or trigger a redeploy for a running Render service or Fly.io machine.',
    'atax:write',
    schema({
      provider: { type: 'string', enum: ['render', 'fly'], description: 'Target provider' },
      action: { type: 'string', enum: ['start', 'stop', 'suspend', 'resume', 'restart', 'redeploy'], description: 'Lifecycle control action' },
      alias: { type: 'string', minLength: 1, maxLength: 48, description: 'Optional compute account alias' },
      serviceId: { type: 'string', minLength: 1, maxLength: 128, description: 'Render service ID (required when provider=render)' },
      clearCache: { type: 'boolean', description: 'Clear build cache on Render redeploy (default false)' },
      appName: { type: 'string', minLength: 2, maxLength: 63, description: 'Fly.io app name (required when provider=fly)' },
      machineId: { type: 'string', minLength: 1, maxLength: 128, description: 'Fly.io machine ID (required when provider=fly)' },
    }, ['provider', 'action']),
    async (a, _db, p, ctx) => {
      const fetcher = ctx.fetcher || fetch;
      const account = await pickAppRunnerAccount(ctx.env, p, { provider: a.provider, alias: a.alias });
      const result = await runWithUsageTracking(account, () => {
        if (account.providerId === 'render') {
          if (!a.serviceId) throw new Error('serviceId is required for Render control');
          return renderControlService(account.token, fetcher, a.serviceId, a.action, {
            clearCache: Boolean(a.clearCache),
          });
        }
        if (!a.appName || !a.machineId) throw new Error('appName and machineId are required for Fly.io control');
        const flyAction = a.action === 'suspend' ? 'stop' : a.action === 'resume' ? 'start' : a.action;
        return flyControlMachine(account.token, fetcher, {
          appName: a.appName,
          machineId: a.machineId,
          action: flyAction,
        });
      });
      return { ...result, account: account.alias, executedAt: new Date().toISOString() };
    }
  ),

  tool(
    'atax_compute_app_destroy',
    'Delete a Render service or destroy a Fly.io machine (and optionally its app) with independent deletion verification.',
    'atax:write',
    schema({
      provider: { type: 'string', enum: ['render', 'fly'], description: 'Target provider' },
      alias: { type: 'string', minLength: 1, maxLength: 48, description: 'Optional compute account alias' },
      serviceId: { type: 'string', minLength: 1, maxLength: 128, description: 'Render service ID (required when provider=render)' },
      appName: { type: 'string', minLength: 2, maxLength: 63, description: 'Fly.io app name (required when provider=fly)' },
      machineId: { type: 'string', minLength: 1, maxLength: 128, description: 'Fly.io machine ID' },
      force: { type: 'boolean', description: 'Force destroy running Fly.io machine (default true)' },
      deleteApp: { type: 'boolean', description: 'Also delete the parent Fly.io app (default false)' },
    }, ['provider']),
    async (a, _db, p, ctx) => {
      const fetcher = ctx.fetcher || fetch;
      const account = await pickAppRunnerAccount(ctx.env, p, { provider: a.provider, alias: a.alias });
      const result = await runWithUsageTracking(account, () => {
        if (account.providerId === 'render') {
          if (!a.serviceId) throw new Error('serviceId is required for Render destroy');
          return renderDeleteService(account.token, fetcher, a.serviceId);
        }
        if (!a.appName) throw new Error('appName is required for Fly.io destroy');
        return flyDestroyMachine(account.token, fetcher, {
          appName: a.appName,
          machineId: a.machineId,
          force: a.force !== false,
          deleteApp: Boolean(a.deleteApp),
        });
      });
      return { ...result, account: account.alias, destroyedAt: new Date().toISOString() };
    }
  ),

  tool(
    'atax_compute_pr_preview_launch',
    'Resolve an existing PR preview URL (e.g. Cloudflare Workers/Pages) or launch an ephemeral PR preview on Render or Fly.io from the PR head branch so new features can be functionally tested before merge.',
    'atax:write',
    schema({
      repository: { type: 'string', minLength: 3, maxLength: 205, description: 'GitHub owner/name repository' },
      pull_number: { type: 'integer', minimum: 1, maximum: 9007199254740991, description: 'Pull request number' },
      mode: { type: 'string', enum: ['auto', 'cloudflare', 'render', 'fly'], description: 'Preview strategy (default auto: detect existing Cloudflare/deployment preview first, else launch ephemeral Render/Fly preview)' },
      github_account: { type: 'string', maxLength: 48, description: 'Optional GitHub account alias' },
      compute_alias: { type: 'string', maxLength: 48, description: 'Optional Render or Fly.io compute account alias' },
      runtime: { type: 'string', enum: ['node', 'python', 'docker', 'go', 'rust'], description: 'Render runtime when launching ephemeral preview (default node)' },
      buildCommand: { type: 'string', maxLength: 512, description: 'Render build command' },
      startCommand: { type: 'string', maxLength: 512, description: 'Render start command' },
      image: { type: 'string', maxLength: 256, description: 'Container image when mode=fly' },
      internalPort: { type: 'integer', minimum: 1, maximum: 65535, description: 'HTTP internal port when mode=fly (default 3000)' },
      region: { type: 'string', maxLength: 64, description: 'Optional region' },
    }, ['repository', 'pull_number']),
    async (a, _db, p, ctx) => {
      const fetcher = ctx.fetcher || fetch;
      const gh = resolveProviderAccount(ctx.env, p, 'github', a.github_account);
      const pr = await resolveGithubPullRequest(fetcher, gh.token, a.repository, a.pull_number);
      const mode = a.mode || 'auto';

      if (mode === 'auto' || mode === 'cloudflare') {
        const existing = await findExistingPreviewUrl(fetcher, gh.token, a.repository, pr.headSha);
        if (existing) {
          return {
            repository: a.repository,
            pull_number: pr.number,
            head_branch: pr.headBranch,
            head_sha: pr.headSha,
            provider: existing.source,
            preview_url: existing.url,
            ephemeral: false,
            ready: true,
          };
        }
        if (mode === 'cloudflare') {
          return {
            repository: a.repository,
            pull_number: pr.number,
            head_branch: pr.headBranch,
            head_sha: pr.headSha,
            provider: 'cloudflare',
            preview_url: null,
            ephemeral: false,
            ready: false,
            note: 'No completed Cloudflare preview deployment URL found yet for this PR head SHA.',
          };
        }
      }

      const repoSlug = a.repository.split('/')[1].toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 32);
      const previewName = `pr-${pr.number}-${repoSlug}`.replace(/-+/g, '-').slice(0, 50);
      const providerPref = mode === 'fly' || a.image ? 'fly' : 'render';
      const account = await pickAppRunnerAccount(ctx.env, p, {
        provider: providerPref,
        alias: a.compute_alias,
        repo: a.repository,
        image: a.image,
      });

      const launched = await runWithUsageTracking(account, () => {
        if (account.providerId === 'render') {
          return renderCreateAndDeployService(account.token, fetcher, {
            name: previewName,
            repo: a.repository,
            branch: pr.headBranch,
            runtime: a.runtime || 'node',
            buildCommand: a.buildCommand,
            startCommand: a.startCommand,
            region: a.region,
            plan: 'free',
            autoDeploy: false,
          });
        }
        return flyRunMachine(account.token, fetcher, {
          appName: previewName,
          image: a.image,
          internalPort: a.internalPort || 3000,
          region: a.region,
          autoStop: true,
        });
      });

      return {
        repository: a.repository,
        pull_number: pr.number,
        head_branch: pr.headBranch,
        head_sha: pr.headSha,
        provider: account.providerId,
        account: account.alias,
        preview_url: launched.url || null,
        serviceId: launched.id || null,
        appName: launched.appName || null,
        machineId: launched.machineId || null,
        ephemeral: true,
        ready: Boolean(launched.url),
        teardown_hint: account.providerId === 'render'
          ? { provider: 'render', alias: account.alias, serviceId: launched.id }
          : { provider: 'fly', alias: account.alias, appName: launched.appName, machineId: launched.machineId, deleteApp: true },
      };
    }
  ),

  tool(
    'atax_compute_pr_verify',
    'Functionally test a live PR preview URL with direct HTTP checks and/or multi-step Playwright browser scenarios, post a SHA-bound ATAX PR Functional Verification receipt on the PR, and optionally tear down ephemeral Render/Fly previews.',
    'atax:write',
    schema({
      repository: { type: 'string', minLength: 3, maxLength: 205, description: 'GitHub owner/name repository' },
      pull_number: { type: 'integer', minimum: 1, maximum: 9007199254740991, description: 'Pull request number' },
      preview_url: { type: 'string', minLength: 10, maxLength: 2048, description: 'Live HTTPS preview URL to test' },
      github_account: { type: 'string', maxLength: 48, description: 'Optional GitHub account alias' },
      http_checks: {
        type: 'array',
        maxItems: 15,
        items: { type: 'object' },
        description: 'Direct HTTP API smoke checks ({ path, method, expectStatus, expectIncludes })',
      },
      steps: {
        type: 'array',
        maxItems: 25,
        items: { type: 'object' },
        description: 'Optional multi-step Playwright UI scenario dispatched to browser-probe.yml',
      },
      dispatch_browser_probe: { type: 'boolean', description: 'Dispatch browser-probe.yml Playwright run (auto-true when steps are provided)' },
      browser_probe_ref: { type: 'string', maxLength: 120, description: 'Branch containing browser-probe.yml (defaults to PR head branch)' },
      summary: { type: 'string', maxLength: 500, description: 'Short summary of verified features' },
      browser_steps_passed: { type: 'integer', minimum: 0, maximum: 100, description: 'Optional count of passed browser steps when recording receipt after polling browser probe' },
      browser_steps_total: { type: 'integer', minimum: 0, maximum: 100, description: 'Optional total browser steps when recording receipt after polling browser probe' },
      probe_run_id: { type: 'integer', minimum: 1, maximum: 9007199254740991, description: 'Optional Playwright GitHub Actions run ID to attach to receipt' },
      auto_record_receipt: { type: 'boolean', description: 'Post SHA-bound verification receipt comment on the PR when checks pass (default true)' },
      teardown_preview: {
        type: 'object',
        properties: {
          provider: { type: 'string', enum: ['render', 'fly'] },
          alias: { type: 'string', maxLength: 48 },
          serviceId: { type: 'string', maxLength: 128 },
          appName: { type: 'string', maxLength: 63 },
          machineId: { type: 'string', maxLength: 128 },
          deleteApp: { type: 'boolean' },
        },
        required: ['provider'],
        additionalProperties: false,
        description: 'Optional ephemeral preview to destroy and verify deleted after testing',
      },
    }, ['repository', 'pull_number', 'preview_url']),
    async (a, _db, p, ctx) => {
      const fetcher = ctx.fetcher || fetch;
      const gh = resolveProviderAccount(ctx.env, p, 'github', a.github_account);
      const pr = await resolveGithubPullRequest(fetcher, gh.token, a.repository, a.pull_number);

      const httpResults = Array.isArray(a.http_checks) && a.http_checks.length > 0
        ? await runDirectHttpChecks(fetcher, a.preview_url, a.http_checks)
        : [];
      const httpPassed = httpResults.filter((r) => r.ok).length;
      const allHttpOk = httpResults.every((r) => r.ok);

      let browserDispatch = null;
      const shouldDispatchBrowser = Boolean(a.dispatch_browser_probe) || (Array.isArray(a.steps) && a.steps.length > 0);
      if (shouldDispatchBrowser) {
        const requestId = `pr-${pr.number}-${Date.now().toString(36)}`;
        const ref = a.browser_probe_ref || pr.headBranch || 'main';
        const dispatchRes = await fetcher(
          `https://api.github.com/repos/${a.repository}/actions/workflows/browser-probe.yml/dispatches`,
          {
            method: 'POST',
            redirect: 'manual',
            headers: {
              accept: 'application/vnd.github+json',
              'x-github-api-version': '2022-11-28',
              'user-agent': 'atax-mcp-control-plane',
              authorization: `Bearer ${gh.token}`,
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              ref,
              inputs: {
                target_url: a.preview_url,
                check_console_errors: 'true',
                ...(Array.isArray(a.steps) && a.steps.length > 0 ? { steps_json: JSON.stringify(a.steps.slice(0, 25)) } : {}),
                ...(Array.isArray(a.http_checks) && a.http_checks.length > 0 ? { http_checks_json: JSON.stringify(a.http_checks.slice(0, 15)) } : {}),
                request_id: requestId,
              },
            }),
          }
        );
        if (!dispatchRes.ok) {
          throw new Error(`PR browser probe dispatch failed (HTTP ${dispatchRes.status})`);
        }
        browserDispatch = { dispatched: true, request_id: requestId, ref };
      }

      const browserStepsComplete =
        typeof a.browser_steps_total === 'number' &&
        typeof a.browser_steps_passed === 'number' &&
        a.browser_steps_passed === a.browser_steps_total;

      const passed = allHttpOk && (!shouldDispatchBrowser || browserStepsComplete);
      let receipt = null;
      if (a.auto_record_receipt !== false && passed) {
        receipt = await postPrVerificationReceipt(fetcher, gh.token, a.repository, pr.number, {
          headSha: pr.headSha,
          previewUrl: a.preview_url,
          passed: true,
          summary: a.summary || `Verified PR #${pr.number} (${pr.title})`,
          ...(httpResults.length > 0 ? { httpChecksPassed: httpPassed, httpChecksTotal: httpResults.length } : {}),
          ...(typeof a.browser_steps_total === 'number'
            ? { browserStepsPassed: a.browser_steps_passed ?? 0, browserStepsTotal: a.browser_steps_total }
            : {}),
          ...(a.probe_run_id ? { probeRunId: a.probe_run_id } : {}),
        });
      }

      let teardown = null;
      if (a.teardown_preview && !shouldDispatchBrowser) {
        const tp = a.teardown_preview;
        const account = await pickAppRunnerAccount(ctx.env, p, { provider: tp.provider, alias: tp.alias });
        teardown = await runWithUsageTracking(account, () =>
          account.providerId === 'render'
            ? renderDeleteService(account.token, fetcher, tp.serviceId)
            : flyDestroyMachine(account.token, fetcher, {
                appName: tp.appName,
                machineId: tp.machineId,
                force: true,
                deleteApp: Boolean(tp.deleteApp),
              })
        );
      }

      return {
        repository: a.repository,
        pull_number: pr.number,
        head_sha: pr.headSha,
        preview_url: a.preview_url,
        passed,
        http_checks: httpResults,
        browser_probe: browserDispatch,
        receipt,
        teardown,
        verifiedAt: new Date().toISOString(),
      };
    }
  ),
];
