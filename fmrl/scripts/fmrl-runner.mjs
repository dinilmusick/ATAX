#!/usr/bin/env node
/**
 * fmrl/scripts/fmrl-runner.mjs
 * Portable, zero-dependency CLI entrypoint for the FMRL Zero-Local-Machine Cloud Dev Capability.
 *
 * Usage:
 *   node fmrl/scripts/fmrl-runner.mjs plan --repo owner/repo --branch main --visibility private
 *   node fmrl/scripts/fmrl-runner.mjs rotate --capability inference --op operate
 *
 * Reads configured provider aliases from process.env (never prints or leaks secrets).
 */
import { buildUnifiedAccounts } from '../../tools/atax-mcp/provider-accounts.mjs';
import { buildFmrlCloudWorkspacePlan } from '../../tools/atax-mcp/fmrl-orchestrator.mjs';
import { selectRotatedAccount } from '../../tools/atax-mcp/account-rotator.mjs';

function parseArgs(argv) {
  const [command = 'plan', ...rest] = argv;
  const flags = {};
  for (let i = 0; i < rest.length; i += 1) {
    const tok = rest[i];
    if (tok.startsWith('--')) {
      const key = tok.slice(2);
      const next = rest[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i += 1;
      }
    }
  }
  return { command, flags };
}

export function runFmrlCli(argv = process.argv.slice(2), env = process.env) {
  const { command, flags } = parseArgs(argv);
  const principal = { id: env.MCP_SHARED_SUBJECT || 'fmrl-cli-operator', scopes: new Set(['atax:admin']) };
  const accounts = buildUnifiedAccounts(env, principal, []);

  if (command === 'rotate') {
    const capability = String(flags.capability || 'inference');
    const result = selectRotatedAccount(accounts, capability, {
      provider: flags.provider || null,
      operationClass: flags.op === 'provision' ? 'provision' : 'operate',
      resourceKey: flags.resource || null,
    });
    return { command, result };
  }

  const plan = buildFmrlCloudWorkspacePlan(accounts, {
    repository: flags.repo || null,
    branch: flags.branch || 'main',
    ref: flags.ref || null,
    visibility: flags.visibility === 'public' ? 'public' : 'private',
    sourceProvider: flags.source || 'github',
    previewUrl: flags.preview || null,
    workloadType: flags.workload || 'auto',
    requiresLocalMachine: Boolean(flags['requires-local-machine']),
    ...(flags.platform ? { requiredPlatform: String(flags.platform) } : {}),
    ...(flags.arch ? { requiredArch: String(flags.arch) } : {}),
    forceCodespaces: Boolean(flags['force-codespaces']),
  });
  return { command: 'plan', result: plan };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const output = runFmrlCli();
  process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
}
