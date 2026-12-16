/**
 * tools/remote-workflow-executor/adapters/cloud-remote-adapter.mjs
 *
 * Contract-compatible adapter interface for future Cloudflare Workers and Vercel
 * ATAX Remote deployments (`targetClass: 'cloud_remote'`).
 *
 * Note: Per PR #1991 scope, standalone Cloudflare/Vercel Remote apps are NOT built
 * here; this adapter demonstrates and verifies that future cloud Remote targets can
 * join the exact same fleet and execute `atax-workflow-execution-v1` envelopes
 * without modifying the coordinator or protocol.
 */
export function createCloudRemoteAdapter({
  workerId,
  provider = 'cloudflare', // 'cloudflare' | 'vercel'
  endpointUrl,
  region = 'global',
  capabilities = ['http_fetch', 'edge_compute'],
  maxConcurrency = 16,
  maxExecutionSeconds = 30,
  ownerSubject = null,
} = {}) {
  const normalizedProvider = String(provider || 'cloudflare').toLowerCase();
  const runtime = normalizedProvider === 'vercel' ? 'vercel-serverless' : 'cloudflare-worker';
  let availabilityState = 'available';

  return {
    platform: runtime,
    targetClass: 'cloud_remote',

    setAvailabilityState(next) {
      availabilityState = next;
    },

    getRegistrationProfile() {
      return {
        workerId,
        targetClass: 'cloud_remote',
        appUrl: endpointUrl || null,
        hostname: `${normalizedProvider}-remote`,
        platform: runtime,
        arch: 'wasm',
        runtime,
        runtimeVersion: 'v1',
        capabilities,
        maxConcurrency: Math.max(1, Number(maxConcurrency) || 16),
        availabilityState,
        backgroundRestricted: false,
        maxExecutionSeconds: Math.max(5, Number(maxExecutionSeconds) || 30),
        ownerSubject,
        region,
      };
    },

    canPoll() {
      return false; // Cloud Remote targets are HTTP push-driven
    },

    canAcceptEnvelope(envelope, { activeInvocations = 0 } = {}) {
      if (availabilityState !== 'available') {
        return { allowed: false, code: 'CLOUD_TARGET_UNAVAILABLE', reason: `Cloud Remote target is ${availabilityState}.` };
      }
      if (activeInvocations >= maxConcurrency) {
        return { allowed: false, code: 'CONCURRENCY_LIMIT_REACHED', reason: 'Cloud Remote concurrency limit reached.' };
      }
      const requestedTimeoutMs = Number(envelope?.nodeSpec?.timeoutMs || 0);
      if (maxExecutionSeconds > 0 && requestedTimeoutMs > maxExecutionSeconds * 1000) {
        return {
          allowed: false,
          code: 'CLOUD_EXECUTION_LIMIT_EXCEEDED',
          reason: `Requested timeout exceeds ${runtime} limit (${maxExecutionSeconds}s).`,
        };
      }
      return { allowed: true };
    },
  };
}
