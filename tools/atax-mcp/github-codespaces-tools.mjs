/**
 * tools/atax-mcp/github-codespaces-tools.mjs
 * MCP tool definitions for GitHub Codespaces lifecycle, remote execution transport,
 * and orphan cleanup reconciliation. Registered inside atax_module_settings without
 * increasing the top-level MCP module tool count.
 */
import { resolveProviderAccount } from './provider-accounts.mjs';
import {
  CODESPACE_MIN_DELETE_AGE_MINUTES,
  CODESPACES_FREE_TIER_QUOTA,
  createCodespace,
  deleteCodespace,
  inspectCodespace,
  listCodespaceMachines,
  listCodespaces,
  publishCodespace,
  startCodespace,
  stopCodespace,
} from './github-codespaces.mjs';
import { createCodespaceExecutionBridge } from './github-codespaces-transport.mjs';
import { reconcileOrphanCodespaces } from './github-codespaces-lifecycle.mjs';
import { createLocalWorkerStore } from './local-worker-store.mjs';
import { selectBestLocalWorker } from './fmrl-orchestrator.mjs';

const one = (description, properties, required = []) => ({
  type: 'object',
  description,
  properties,
  required,
  additionalProperties: false,
});
const s = (description, maxLength = 256) => ({ type: 'string', minLength: 1, maxLength, description });
const tool = (name, description, scope, inputSchema, invoke) => ({ name, description, scope, inputSchema, invoke });

function resolveGithub(ctx, principal, account) {
  return resolveProviderAccount(ctx.env, principal, 'github', account);
}

const CODESPACES_ENDPOINT_TESTING_PATTERNS = [
  /\bendpoint[-_\s]+parity\b/i,
  /\bparity[-_\s]+test/i,
  /\b(?:curl|wget|httpie|xh)\b[^\n]*https?:\/\//i,
  /\bfetch\s*\(\s*['"`]https?:\/\//i,
  /https?:\/\/[^\s'"]+\.(?:workers\.dev|vercel\.app|onrender\.com|fly\.dev|pages\.dev|netlify\.app|railway\.app)/i,
  /\b(?:smoke|endpoint|api)\s*[-_ ]?(?:test|probe|check|parity)\b[^\n]*(?:https?:\/\/|localhost|127\.0\.0\.1|\/api\/)/i,
];

export function detectCodespacesEndpointTestingViolation(input = {}) {
  const fields = [
    input.command,
    input.display_name,
    input.purpose,
    input.reason,
    input.path,
  ]
    .filter((v) => typeof v === 'string' && v.trim().length > 0)
    .join(' \n ');
  if (!fields) return null;
  for (const rx of CODESPACES_ENDPOINT_TESTING_PATTERNS) {
    if (rx.test(fields)) {
      return {
        blocked: true,
        blocked_by_codespaces_endpoint_policy: true,
        code: 'CODESPACES_ENDPOINT_TESTING_FORBIDDEN',
        execution_plane: 'blocked',
        reason:
          'GitHub Codespaces are strictly forbidden for hitting/testing application endpoints or endpoint parity testing. Use configured cloud compute sandboxes (Daytona, E2B, Modal, Blaxel) or ATAX remote workers instead.',
        recommended_providers: ['daytona', 'e2b', 'modal', 'blaxel', 'atax_remote_worker'],
      };
    }
  }
  return null;
}

export const githubCodespacesTools = [
  tool(
    'atax_github_codespace_create',
    'Provision an isolated GitHub Codespace development computer (POST /repos/{owner}/{repo}/codespaces) inside Ferna/Furnace as Tier 3 scarce interactive cloud (120 core-hours/month free tier). NEVER use GitHub Codespaces for hitting/testing application endpoints or endpoint parity testing — use cloud compute sandboxes (Daytona, E2B, Modal, Blaxel) or ATAX remote workers instead. Never use for standard CI; STOP after work and do not delete until at least 3 days (72 hours) old.',
    'atax:github:create',
    one('Create GitHub Codespace', {
      repository: s('GitHub owner/name repository', 205),
      account: { type: 'string', maxLength: 48, description: 'Named GH_KEY_<ALIAS> credential; omit when exactly one is available' },
      ref: { type: 'string', maxLength: 120, description: 'Optional git branch or commit SHA' },
      machine: { type: 'string', maxLength: 80, description: 'Optional machine SKU (e.g. basicLinux32gb for 2-core ~60 hrs/mo)' },
      location: { type: 'string', maxLength: 40, description: 'Optional region (e.g. EastUs, WestUs2, WestEurope, SouthEastAsia)' },
      idle_timeout_minutes: { type: 'integer', minimum: 5, maximum: 240, description: 'Idle timeout in minutes (default 30)' },
      retention_period_minutes: { type: 'integer', minimum: 60, maximum: 43200, description: 'Optional retention period in minutes' },
      display_name: { type: 'string', maxLength: 48, description: 'Optional display name (prefix atax- for orphan tracking)' },
      devcontainer_path: { type: 'string', maxLength: 256, description: 'Optional path to devcontainer.json' },
      working_directory: { type: 'string', maxLength: 256, description: 'Optional working directory inside workspace' },
      allow_when_local_worker_online: { type: 'boolean', description: 'Cloud-first default is true (minimizes local compute); set explicitly to false only to force blocking Codespaces when a local worker is online' },
      required_capabilities: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 64 }, description: 'Optional required local-worker capabilities checked during local-worker-first preflight' },
      required_platform: { type: 'string', maxLength: 32, description: 'Optional required OS platform checked during local-worker-first preflight (e.g. linux, darwin)' },
      required_arch: { type: 'string', maxLength: 32, description: 'Optional required CPU architecture checked during local-worker-first preflight (e.g. x64, arm64)' },
    }, ['repository']),
    async (a, _db, p, ctx) => {
      const endpointViolation = detectCodespacesEndpointTestingViolation(a);
      if (endpointViolation) {
        return { created: false, ...endpointViolation };
      }
      let localWorkers = [];
      let preflightChecked = false;
      try {
        localWorkers = await createLocalWorkerStore(ctx.env, ctx.fetcher).listWorkers();
        preflightChecked = true;
      } catch {
        localWorkers = [];
      }

      const localEval = selectBestLocalWorker(localWorkers, {
        requiredCapabilities: Array.isArray(a.required_capabilities) ? a.required_capabilities : [],
        requiredPlatform: a.required_platform || null,
        requiredArch: a.required_arch || null,
        allowBusy: true,
      });

      if (localEval.selected && a.allow_when_local_worker_online === false) {
        const repoName = String(a.repository || '').split('/').pop()?.replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 100) || 'workspace';
        return {
          created: false,
          blocked_by_local_worker_priority: true,
          codespaces_tokens_saved: true,
          execution_plane: 'local_daemon',
          reason:
            'An eligible online ATAX local worker is available. Prioritizing local worker execution via atax_compute_local_job_submit to conserve GitHub Codespaces core-hours. Pass allow_when_local_worker_online: true only when Codespaces is explicitly required.',
          online_local_worker_count: localEval.onlineCount,
          idle_local_worker_count: localEval.idleCount,
          recommended_local_worker: localEval.selected,
          recommended_invocation: {
            module: 'atax_module_workers',
            operation: 'atax_compute_local_job_submit',
            input: {
              repoUrl: `https://github.com/${a.repository}.git`,
              repoName,
              ref: a.ref || 'main',
              workerId: localEval.selected.worker_id,
              steps: [{ name: 'cli-task', cmd: 'echo "Replace with target CLI/build command"' }],
            },
          },
        };
      }

      const selected = resolveGithub(ctx, p, a.account);
      const res = await createCodespace({
        fetcher: ctx.fetcher,
        token: selected.token,
        repository: a.repository,
        ref: a.ref,
        machine: a.machine,
        location: a.location,
        idle_timeout_minutes: a.idle_timeout_minutes ?? CODESPACES_FREE_TIER_QUOTA.default_idle_timeout_minutes,
        retention_period_minutes: a.retention_period_minutes,
        display_name: a.display_name,
        devcontainer_path: a.devcontainer_path,
        working_directory: a.working_directory,
      });
      return {
        account: selected.alias,
        service_tier: 'scarce_interactive_cloud',
        cloud_first_applied: a.allow_when_local_worker_online !== false,
        local_compute_minimized: a.allow_when_local_worker_online !== false,
        local_worker_preflight: {
          checked: preflightChecked,
          online_local_worker_count: localEval.onlineCount,
          eligible_local_worker_count: localEval.eligibleCount,
          fallback_reason: localEval.selected
            ? 'cloud_first_local_compute_minimized'
            : localEval.fallbackReason || 'no_online_local_worker',
        },
        ...res,
      };
    },
  ),

  tool(
    'atax_github_codespace_list',
    'List GitHub Codespaces for the authenticated account (GET /user/codespaces), optionally filtered by repository.',
    'atax:github:read',
    one('List GitHub Codespaces', {
      account: { type: 'string', maxLength: 48, description: 'Named GH_KEY_<ALIAS> credential' },
      repository: { type: 'string', maxLength: 205, description: 'Optional owner/name filter' },
      per_page: { type: 'integer', minimum: 1, maximum: 100, description: 'Items per page (default 30)' },
      page: { type: 'integer', minimum: 1, maximum: 1000, description: 'Page number (default 1)' },
    }),
    async (a, _db, p, ctx) => {
      const selected = resolveGithub(ctx, p, a.account);
      const res = await listCodespaces({
        fetcher: ctx.fetcher,
        token: selected.token,
        per_page: a.per_page,
        page: a.page,
        repository: a.repository,
      });
      return { account: selected.alias, ...res };
    },
  ),

  tool(
    'atax_github_codespace_machines',
    'List available GitHub Codespaces machine SKUs and core-hour burn rates for a repository (GET /repos/{owner}/{repo}/codespaces/machines).',
    'atax:github:read',
    one('List Codespace machines', {
      repository: s('GitHub owner/name repository', 205),
      account: { type: 'string', maxLength: 48, description: 'Named GH_KEY_<ALIAS> credential' },
      ref: { type: 'string', maxLength: 120, description: 'Optional branch or commit ref' },
      location: { type: 'string', maxLength: 40, description: 'Optional region' },
    }, ['repository']),
    async (a, _db, p, ctx) => {
      const selected = resolveGithub(ctx, p, a.account);
      const res = await listCodespaceMachines({
        fetcher: ctx.fetcher,
        token: selected.token,
        repository: a.repository,
        ref: a.ref,
        location: a.location,
      });
      return { account: selected.alias, ...res };
    },
  ),

  tool(
    'atax_github_codespace_inspect',
    'Inspect the live state, machine, git status, and idle timeout of a GitHub Codespace (GET /user/codespaces/{name}).',
    'atax:github:read',
    one('Inspect GitHub Codespace', {
      name: s('GitHub Codespace name', 128),
      account: { type: 'string', maxLength: 48, description: 'Named GH_KEY_<ALIAS> credential' },
    }, ['name']),
    async (a, _db, p, ctx) => {
      const selected = resolveGithub(ctx, p, a.account);
      const res = await inspectCodespace({ fetcher: ctx.fetcher, token: selected.token, name: a.name });
      return { account: selected.alias, ...res };
    },
  ),

  tool(
    'atax_github_codespace_start',
    'Start a stopped GitHub Codespace (POST /user/codespaces/{name}/start). Requires Codespaces lifecycle admin: write.',
    'atax:github:create',
    one('Start GitHub Codespace', {
      name: s('GitHub Codespace name', 128),
      account: { type: 'string', maxLength: 48, description: 'Named GH_KEY_<ALIAS> credential' },
    }, ['name']),
    async (a, _db, p, ctx) => {
      const selected = resolveGithub(ctx, p, a.account);
      const res = await startCodespace({ fetcher: ctx.fetcher, token: selected.token, name: a.name });
      return { account: selected.alias, ...res };
    },
  ),

  tool(
    'atax_github_codespace_stop',
    'Stop a running GitHub Codespace (POST /user/codespaces/{name}/stop). Preferred teardown action after finishing work: ATAX enforces a minimum 3-day (72-hour) retention age before deletion to prevent GitHub account flags.',
    'atax:github:create',
    one('Stop GitHub Codespace', {
      name: s('GitHub Codespace name', 128),
      account: { type: 'string', maxLength: 48, description: 'Named GH_KEY_<ALIAS> credential' },
    }, ['name']),
    async (a, _db, p, ctx) => {
      const selected = resolveGithub(ctx, p, a.account);
      const res = await stopCodespace({ fetcher: ctx.fetcher, token: selected.token, name: a.name });
      return { account: selected.alias, ...res };
    },
  ),

  tool(
    'atax_github_codespace_delete',
    'Delete a GitHub Codespace (DELETE /user/codespaces/{name}) and independently verify deletion via HTTP 404. Blocked unless the Codespace is at least 3 days (72 hours) old; stop younger Codespaces instead.',
    'atax:github:create',
    one('Delete GitHub Codespace', {
      name: s('GitHub Codespace name', 128),
      account: { type: 'string', maxLength: 48, description: 'Named GH_KEY_<ALIAS> credential' },
      verify_deletion: { type: 'boolean', description: 'Independently verify HTTP 404 after deletion (default true)' },
    }, ['name']),
    async (a, _db, p, ctx) => {
      const selected = resolveGithub(ctx, p, a.account);
      const res = await deleteCodespace({
        fetcher: ctx.fetcher,
        token: selected.token,
        name: a.name,
        verifyDeletion: a.verify_deletion !== false,
      });
      return { account: selected.alias, ...res };
    },
  ),

  tool(
    'atax_github_codespace_publish',
    'Publish an unassociated GitHub Codespace to a repository (POST /user/codespaces/{name}/publish).',
    'atax:github:create',
    one('Publish GitHub Codespace', {
      name: s('GitHub Codespace name', 128),
      repository_name: { type: 'string', maxLength: 100, description: 'Optional target repository name' },
      private: { type: 'boolean', description: 'Publish as private repository (default true)' },
      account: { type: 'string', maxLength: 48, description: 'Named GH_KEY_<ALIAS> credential' },
    }, ['name']),
    async (a, _db, p, ctx) => {
      const selected = resolveGithub(ctx, p, a.account);
      const res = await publishCodespace({
        fetcher: ctx.fetcher,
        token: selected.token,
        name: a.name,
        repository_name: a.repository_name,
        is_private: a.private !== false,
      });
      return { account: selected.alias, ...res };
    },
  ),

  tool(
    'atax_github_codespace_exec',
    'Execute a remote shell command, file read/write, dev-server process action, or port inspection on a provisioned GitHub Codespace via the configured SSH execution bridge. NEVER use Codespaces for hitting/testing application endpoints or endpoint parity testing (use Daytona, E2B, Modal, Blaxel, or ATAX remote workers instead).',
    'atax:fmrl:execute',
    one('Codespace remote execution', {
      name: s('GitHub Codespace name', 128),
      action: { type: 'string', enum: ['exec', 'read_file', 'write_file', 'process', 'ports'], description: 'Remote workspace operation' },
      command: { type: 'string', maxLength: 4000, description: 'Shell command (required for exec and process start)' },
      path: { type: 'string', maxLength: 512, description: 'Repository-relative file path (required for read_file/write_file)' },
      content: { type: 'string', description: 'File content (required for write_file)' },
      cwd: { type: 'string', maxLength: 512, description: 'Optional repository-relative working directory' },
      process_action: { type: 'string', enum: ['start', 'status', 'stop', 'logs'], description: 'Process lifecycle action when action=process' },
      process_name: { type: 'string', maxLength: 64, description: 'Process identifier when action=process' },
      port: { type: 'integer', minimum: 1, maximum: 65535, description: 'Optional application port for process start' },
      timeout_ms: { type: 'integer', minimum: 1000, maximum: 300000, description: 'Optional command timeout in ms (default 60000)' },
      repository: { type: 'string', maxLength: 205, description: 'Optional repository owner/name metadata' },
      account: { type: 'string', maxLength: 48, description: 'Named GH_KEY_<ALIAS> credential' },
    }, ['name', 'action']),
    async (a, _db, p, ctx) => {
      if (a.action === 'exec' || a.action === 'process') {
        const endpointViolation = detectCodespacesEndpointTestingViolation(a);
        if (endpointViolation) {
          return { ok: false, ...endpointViolation };
        }
      }
      const selected = resolveGithub(ctx, p, a.account);
      const bridge = createCodespaceExecutionBridge({
        bridgeUrl: ctx.env?.CODESPACES_EXEC_BRIDGE_URL || null,
        bridgeToken: ctx.env?.CODESPACES_EXEC_BRIDGE_TOKEN || null,
        githubToken: selected.token,
        accountAlias: selected.alias,
        fetcher: ctx.fetcher,
      });

      let res;
      if (a.action === 'exec') {
        res = await bridge.execCommand({
          codespaceName: a.name,
          command: a.command,
          cwd: a.cwd,
          timeoutMs: a.timeout_ms,
          repository: a.repository,
        });
      } else if (a.action === 'read_file') {
        res = await bridge.readFile({ codespaceName: a.name, path: a.path, repository: a.repository });
      } else if (a.action === 'write_file') {
        res = await bridge.writeFile({ codespaceName: a.name, path: a.path, content: a.content, repository: a.repository });
      } else if (a.action === 'process') {
        res = await bridge.manageProcess({
          codespaceName: a.name,
          action: a.process_action || 'status',
          name: a.process_name,
          command: a.command,
          cwd: a.cwd,
          port: a.port,
          repository: a.repository,
        });
      } else {
        res = await bridge.inspectPorts({ codespaceName: a.name, repository: a.repository });
      }
      return { account: selected.alias, execution_plane: 'github_codespaces', ...res };
    },
  ),

  tool(
    'atax_github_codespace_reconcile',
    'Recovery path for expired ATAX-managed GitHub Codespaces: reaps only Codespaces that are at least 3 days (72 hours / 4320 minutes) old and independently verifies HTTP 404 for each. Younger Codespaces are skipped.',
    'atax:fmrl:execute',
    one('Reconcile orphan Codespaces', {
      account: { type: 'string', maxLength: 48, description: 'Named GH_KEY_<ALIAS> credential' },
      repository: { type: 'string', maxLength: 205, description: 'Optional repository owner/name filter' },
      name_prefix: { type: 'string', maxLength: 64, description: 'Display/name prefix identifying ATAX workspaces (default atax-)' },
      explicit_names: { type: 'array', maxItems: 50, items: s('Codespace name', 128), description: 'Optional explicit list of Codespace names to evaluate (still enforces 3-day minimum age)' },
      max_age_minutes: { type: 'integer', minimum: 4320, maximum: 43200, description: 'Minimum age in minutes before deletion (minimum and default 4320 = 3 days / 72 hours)' },
      dry_run: { type: 'boolean', description: 'Preview eligible Codespaces without deleting (default false)' },
    }),
    async (a, _db, p, ctx) => {
      const selected = resolveGithub(ctx, p, a.account);
      const res = await reconcileOrphanCodespaces({
        fetcher: ctx.fetcher,
        token: selected.token,
        repository: a.repository || null,
        namePrefix: a.name_prefix || 'atax-',
        explicitNames: a.explicit_names || null,
        maxAgeMinutes: Math.max(CODESPACE_MIN_DELETE_AGE_MINUTES, a.max_age_minutes ?? CODESPACE_MIN_DELETE_AGE_MINUTES),
        dryRun: Boolean(a.dry_run),
      });
      return { account: selected.alias, execution_plane: 'github_codespaces', ...res };
    },
  ),
];
