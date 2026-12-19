/**
 * tools/remote-workflow-executor/buildkite-agent.mjs
 *
 * Buildkite Agent integration for ATAX Remote desktop/CLI workers (macOS & Linux).
 * Allows paired ATAX Remote machines to run CI/CD jobs via Buildkite's free tier
 * and self-hosted agent queues without embedding raw tokens in generated scripts.
 */

export const DEFAULT_BUILDKITE_REMOTE_QUEUE = 'atax-remote';

export function buildBuildkiteAgentTags({
  workerId,
  platform = 'linux',
  arch = 'x64',
  queue = DEFAULT_BUILDKITE_REMOTE_QUEUE,
  extraTags = [],
} = {}) {
  const cleanPlatform = String(platform || 'linux').trim().toLowerCase();
  const cleanArch = String(arch || 'x64').trim().toLowerCase();
  const cleanQueue = String(queue || DEFAULT_BUILDKITE_REMOTE_QUEUE).trim() || DEFAULT_BUILDKITE_REMOTE_QUEUE;
  const tags = [
    `queue=${cleanQueue}`,
    'atax_remote=true',
    `platform=${cleanPlatform}`,
    `arch=${cleanArch}`,
  ];
  if (workerId) {
    tags.push(`worker_id=${String(workerId).trim()}`);
  }
  for (const extra of Array.isArray(extraTags) ? extraTags : []) {
    const clean = String(extra || '').trim();
    if (clean && !tags.includes(clean)) tags.push(clean);
  }
  return tags;
}

export function hasBuildkiteAgentCapability(capabilities = []) {
  if (!Array.isArray(capabilities)) return false;
  return capabilities.some((c) => {
    const v = String(c || '').trim().toLowerCase();
    return v === 'buildkite-agent' || v === 'buildkite';
  });
}

export function buildBuildkiteAgentBootstrapPlan({
  workerId,
  platform = 'linux',
  arch = 'x64',
  queue = DEFAULT_BUILDKITE_REMOTE_QUEUE,
  agentTokenEnvVar = 'BUILDKITE_AGENT_TOKEN',
  extraTags = [],
} = {}) {
  const cleanPlatform = String(platform || 'linux').trim().toLowerCase();
  if (cleanPlatform !== 'darwin' && cleanPlatform !== 'macos' && cleanPlatform !== 'linux') {
    return {
      supported: false,
      platform: cleanPlatform,
      reason: `Buildkite agent self-hosted runner is only supported on macOS and Linux ATAX Remote workers (got "${cleanPlatform}").`,
    };
  }

  const normalizedPlatform = cleanPlatform === 'macos' ? 'darwin' : cleanPlatform;
  const tags = buildBuildkiteAgentTags({
    workerId,
    platform: normalizedPlatform,
    arch,
    queue,
    extraTags,
  });
  const tagsCsv = tags.join(',');
  const envVar = String(agentTokenEnvVar || 'BUILDKITE_AGENT_TOKEN').trim();
  const agentName = workerId ? `atax-remote-${workerId}-%n` : 'atax-remote-%hostname-%n';

  if (normalizedPlatform === 'darwin') {
    const installScript = [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      `if [ -z "\${${envVar}:-}" ]; then`,
      `  echo "Missing ${envVar} environment variable" >&2`,
      '  exit 1',
      'fi',
      'if ! command -v buildkite-agent >/dev/null 2>&1; then',
      '  brew install buildkite/buildkite/buildkite-agent',
      'fi',
      'CFG_DIR="${HOME}/.buildkite-agent"',
      'mkdir -p "${CFG_DIR}"',
      'cat > "${CFG_DIR}/buildkite-agent.cfg" <<EOF',
      `token="\${${envVar}}"`,
      `name="${agentName}"`,
      `tags="${tagsCsv}"`,
      'EOF',
      'chmod 600 "${CFG_DIR}/buildkite-agent.cfg"',
      'brew services restart buildkite/buildkite/buildkite-agent || buildkite-agent start --config "${CFG_DIR}/buildkite-agent.cfg" &',
    ].join('\n');

    return {
      supported: true,
      platform: 'darwin',
      queue: String(queue || DEFAULT_BUILDKITE_REMOTE_QUEUE),
      agentName,
      tags,
      agentTokenEnvVar: envVar,
      serviceManager: 'brew-services/launchd',
      installScript,
    };
  }

  const installScript = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    `if [ -z "\${${envVar}:-}" ]; then`,
    `  echo "Missing ${envVar} environment variable" >&2`,
    '  exit 1',
    'fi',
    'if ! command -v buildkite-agent >/dev/null 2>&1; then',
    '  curl -fsSL https://raw.githubusercontent.com/buildkite/agent/main/install.sh | bash',
    'fi',
    'CFG_DIR="${HOME}/.buildkite-agent"',
    'mkdir -p "${CFG_DIR}"',
    'cat > "${CFG_DIR}/buildkite-agent.cfg" <<EOF',
    `token="\${${envVar}}"`,
    `name="${agentName}"`,
    `tags="${tagsCsv}"`,
    'EOF',
    'chmod 600 "${CFG_DIR}/buildkite-agent.cfg"',
    'nohup "${HOME}/.buildkite-agent/bin/buildkite-agent" start --config "${CFG_DIR}/buildkite-agent.cfg" >/tmp/atax-buildkite-agent.log 2>&1 &',
  ].join('\n');

  return {
    supported: true,
    platform: 'linux',
    queue: String(queue || DEFAULT_BUILDKITE_REMOTE_QUEUE),
    agentName,
    tags,
    agentTokenEnvVar: envVar,
    serviceManager: 'systemd/user-daemon',
    installScript,
  };
}
