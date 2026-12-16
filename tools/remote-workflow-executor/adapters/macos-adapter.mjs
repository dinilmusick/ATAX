/**
 * tools/remote-workflow-executor/adapters/macos-adapter.mjs
 *
 * ATAX Remote macOS execution target adapter.
 * Continuously available daemon / menu bar host (launchd) on darwin (arm64 / x64).
 */
export function createMacosRemoteAdapter({
  workerId,
  hostname = 'macos-remote',
  arch = 'arm64',
  runtimeVersion = process?.version || 'v24.0.0',
  capabilities = ['git', 'node', 'npm', 'pnpm', 'python3', 'swift'],
  maxConcurrency = 4,
  ownerSubject = null,
  region = null,
} = {}) {
  let availabilityState = 'available';

  return {
    platform: 'darwin',
    targetClass: 'remote_device',

    setAvailabilityState(next) {
      availabilityState = next;
    },

    getRegistrationProfile() {
      return {
        workerId,
        targetClass: 'remote_device',
        hostname,
        platform: 'darwin',
        arch,
        runtime: 'node',
        runtimeVersion,
        capabilities,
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
        return { allowed: false, code: 'WORKER_UNAVAILABLE', reason: `macOS worker is ${availabilityState}.` };
      }
      if (activeInvocations >= maxConcurrency) {
        return { allowed: false, code: 'CONCURRENCY_LIMIT_REACHED', reason: 'macOS worker concurrency limit reached.' };
      }
      return { allowed: true };
    },
  };
}
