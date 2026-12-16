/**
 * tools/remote-workflow-executor/adapters/android-adapter.mjs
 *
 * ATAX Remote Android execution target adapter.
 *
 * Accurately models Android OS background execution restrictions:
 *  - `foreground_active`: app in foreground (eligible for immediate execution)
 *  - `foreground_service`: explicit user-visible ForegroundService running (eligible)
 *  - `bg_task_bounded`: WorkManager bounded job window (eligible for short tasks <= maxExecutionSeconds)
 *  - `suspended`: Doze / backgrounded without ForegroundService (NOT eligible; refuses polling/execution)
 *
 * Android targets NEVER claim continuous desktop-style availability.
 */
const ANDROID_ALLOWED_STATES = new Set(['foreground_active', 'foreground_service', 'bg_task_bounded', 'suspended', 'draining', 'offline']);

export function createAndroidRemoteAdapter({
  workerId,
  hostname = 'android-device',
  arch = 'arm64',
  runtimeVersion = 'android-15',
  capabilities = ['android_device', 'http_fetch', 'notifications'],
  maxConcurrency = 1,
  initialState = 'suspended',
  boundedWindowSeconds = 180,
  ownerSubject = null,
  region = null,
} = {}) {
  let availabilityState = ANDROID_ALLOWED_STATES.has(initialState) ? initialState : 'suspended';

  function currentMaxExecutionSeconds() {
    if (availabilityState === 'bg_task_bounded') return Math.max(15, Number(boundedWindowSeconds) || 180);
    if (availabilityState === 'foreground_active' || availabilityState === 'foreground_service') return 600;
    return 0;
  }

  return {
    platform: 'android',
    targetClass: 'remote_device',

    setLifecycleState(nextState) {
      if (!ANDROID_ALLOWED_STATES.has(nextState)) {
        throw new Error(`Invalid Android lifecycle state "${nextState}".`);
      }
      availabilityState = nextState;
    },

    getRegistrationProfile() {
      return {
        workerId,
        targetClass: 'remote_device',
        hostname,
        platform: 'android',
        arch,
        runtime: 'android-kotlin',
        runtimeVersion,
        capabilities,
        maxConcurrency: Math.max(1, Math.min(2, Number(maxConcurrency) || 1)),
        availabilityState,
        backgroundRestricted: true,
        maxExecutionSeconds: currentMaxExecutionSeconds(),
        ownerSubject,
        region,
      };
    },

    canPoll({ activeInvocations = 0 } = {}) {
      const executable = availabilityState === 'foreground_active' ||
        availabilityState === 'foreground_service' ||
        availabilityState === 'bg_task_bounded';
      return executable && activeInvocations < maxConcurrency;
    },

    canAcceptEnvelope(envelope, { activeInvocations = 0 } = {}) {
      if (availabilityState === 'suspended' || availabilityState === 'offline' || availabilityState === 'draining') {
        return {
          allowed: false,
          code: 'ANDROID_BACKGROUND_RESTRICTED',
          reason: `Android target is "${availabilityState}" and cannot execute background dispatches.`,
        };
      }
      if (activeInvocations >= maxConcurrency) {
        return { allowed: false, code: 'CONCURRENCY_LIMIT_REACHED', reason: 'Android worker concurrency limit reached.' };
      }
      const maxSecs = currentMaxExecutionSeconds();
      const requestedTimeoutMs = Number(envelope?.nodeSpec?.timeoutMs || 0);
      if (maxSecs > 0 && requestedTimeoutMs > maxSecs * 1000) {
        return {
          allowed: false,
          code: 'ANDROID_WINDOW_EXCEEDED',
          reason: `Requested node timeout (${Math.ceil(requestedTimeoutMs / 1000)}s) exceeds Android ${availabilityState} window (${maxSecs}s).`,
        };
      }
      return { allowed: true };
    },
  };
}
