/**
 * tools/atax-mcp/github-codespaces-tools.mjs
 * MCP tool definitions for GitHub Codespaces lifecycle, remote execution transport,
 * and orphan cleanup reconciliation. Registered inside atax_module_settings without
 * increasing the top-level MCP module tool count.
 */
import { resolveProviderAccount } from './provider-accounts.mjs';
import {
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

export const githubCodespacesTools = [
  tool(
    'atax_github_codespace_create',
    'Provision an isolated GitHub Codespace development computer for a repository (POST /repos/{owner}/{repo}/codespaces). Free tier: 120 core-hours/month, 15 GB-month storage, 30-min idle timeout (separate from Actions). Delete after work to protect storage quota.',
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
    }, ['repository']),
    async (a, _db, p, ctx) => {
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
      return { account: selected.alias, ...res };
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
    'Stop a running GitHub Codespace (POST /user/codespaces/{name}/stop). Note: stopped Codespaces still consume 15 GB-month storage quota; prefer deletion for disposable agent workspaces.',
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
    'Delete a GitHub Codespace (DELETE /user/codespaces/{name}) and independently verify deletion via HTTP 404 on GET /user/codespaces/{name}. Never mistakes 403/429 for deletion proof.',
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
    'Execute a remote shell command, file read/write, dev-server process action, or port inspection on a provisioned GitHub Codespace via the configured SSH execution bridge (or return a sanitized gh codespace ssh handoff spec).',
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
    'Recovery path for interrupted agents or failed cleanups: find orphaned ATAX-managed GitHub Codespaces, delete them, and independently verify HTTP 404 for each.',
    'atax:fmrl:execute',
    one('Reconcile orphan Codespaces', {
      account: { type: 'string', maxLength: 48, description: 'Named GH_KEY_<ALIAS> credential' },
      repository: { type: 'string', maxLength: 205, description: 'Optional repository owner/name filter' },
      name_prefix: { type: 'string', maxLength: 64, description: 'Display/name prefix identifying ATAX workspaces (default atax-)' },
      explicit_names: { type: 'array', maxItems: 50, items: s('Codespace name', 128), description: 'Optional explicit list of Codespace names to delete and verify' },
      max_age_minutes: { type: 'integer', minimum: 0, maximum: 43200, description: 'Minimum inactivity age in minutes before reaping (default 60)' },
      dry_run: { type: 'boolean', description: 'Preview orphaned Codespaces without deleting (default false)' },
    }),
    async (a, _db, p, ctx) => {
      const selected = resolveGithub(ctx, p, a.account);
      const res = await reconcileOrphanCodespaces({
        fetcher: ctx.fetcher,
        token: selected.token,
        repository: a.repository || null,
        namePrefix: a.name_prefix || 'atax-',
        explicitNames: a.explicit_names || null,
        maxAgeMinutes: a.max_age_minutes ?? 60,
        dryRun: Boolean(a.dry_run),
      });
      return { account: selected.alias, execution_plane: 'github_codespaces', ...res };
    },
  ),
];
