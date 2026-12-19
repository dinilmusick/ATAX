/**
 * tools/remote-workflow-executor/adapters/linux-adapter.mjs
 *
 * ATAX Remote Linux execution target adapter.
 * Continuously available daemon (systemd / headless CLI) with multi-slot concurrency.
 */
import {
  DEFAULT_BUILDKITE_REMOTE_QUEUE,
  buildBuildkiteAgentTags,
  hasBuildkiteAgentCapability,
} from '../buildkite-agent.mjs';

export function createLinuxRemoteAdapter({
  workerId,
  hostname = 'linux-remote',
  arch = 'x64',
  runtimeVersion = process?.version || 'v20.0.0',
  capabilities = ['git', 'node', 'npm', 'python3', 'bash', 'buildkite-agent'],
  buildkiteQueue = DEFAULT_BUILDKITE_REMOTE_QUEUE,
  maxConcurrency = 4,
  ownerSubject = null,
  region = null,
} = {}) {
  let availabilityState = 'available';

  return {
    platform: 'linux',
    targetClass: 'remote_device',

    setAvailabilityState(next) {
      availabilityState = next;
    },

    getRegistrationProfile() {
      const buildkiteEnabled = hasBuildkiteAgentCapability(capabilities);
      return {
        workerId,
        targetClass: 'remote_device',
        hostname,
        platform: 'linux',
        arch,
        runtime: 'node',
        runtimeVersion,
        capabilities,
        buildkiteAgent: buildkiteEnabled
          ? {
              enabled: true,
              queue: buildkiteQueue,
              tags: buildBuildkiteAgentTags({ workerId, platform: 'linux', arch, queue: buildkiteQueue }),
            }
          : { enabled: false },
        maxConcurrency: Math.max(1, Number(maxConcurrency) || 4),
        availabilityState,
        backgroundRestricted: false,
        maxExecutionSeconds: null,
        ownerSubject,
        region,
      };
    },

    canPoll({ activeInvocations = 0 } = {}) {
      return availabilityState === 'available' && activeInvocations < maxConcurrency;
    },

    canAcceptEnvelope(_envelope, { activeInvocations = 0 } = {}) {
      if (availabilityState !== 'available') {
        return { allowed: false, code: 'WORKER_UNAVAILABLE', reason: `Linux worker is ${availabilityState}.` };
      }
      if (activeInvocations >= maxConcurrency) {
        return { allowed: false, code: 'CONCURRENCY_LIMIT_REACHED', reason: 'Linux worker concurrency limit reached.' };
      }
      return { allowed: true };
    },
  };
}
