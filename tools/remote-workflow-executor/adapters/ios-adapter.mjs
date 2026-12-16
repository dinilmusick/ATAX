/**
 * tools/remote-workflow-executor/adapters/ios-adapter.mjs
 *
 * ATAX Remote iOS execution target adapter.
 *
 * Accurately models strict iOS background execution limits:
 *  - `foreground_active`: app is active in foreground (eligible)
 *  - `bg_task_bounded`: BGAppRefreshTask / BGProcessingTask window (strictly bounded, default 25s)
 *  - `suspended`: app backgrounded/suspended by iOS (NOT eligible; cannot poll or execute)
 *
 * iOS targets NEVER claim continuous availability and reject envelopes that
 * exceed the active iOS execution window.
 */
const IOS_ALLOWED_STATES = new Set(['foreground_active', 'bg_task_bounded', 'suspended', 'draining', 'offline']);

export function createIosRemoteAdapter({
  workerId,
  hostname = 'ios-device',
  arch = 'arm64',
  runtimeVersion = 'ios-18',
  capabilities = ['ios_device', 'http_fetch', 'shortcuts'],
  maxConcurrency = 1,
  initialState = 'suspended',
  bgTaskWindowSeconds = 25,
  ownerSubject = null,
  region = null,
} = {}) {
  let availabilityState = IOS_ALLOWED_STATES.has(initialState) ? initialState : 'suspended';

  function currentMaxExecutionSeconds() {
    if (availabilityState === 'bg_task_bounded') return Math.max(5, Math.min(30, Number(bgTaskWindowSeconds) || 25));
    if (availabilityState === 'foreground_active') return 300;
    return 0;
  }

  return {
    platform: 'ios',
    targetClass: 'remote_device',

    setLifecycleState(nextState) {
      if (!IOS_ALLOWED_STATES.has(nextState)) {
        throw new Error(`Invalid iOS lifecycle state "${nextState}".`);
      }
      availabilityState = nextState;
    },

    getRegistrationProfile() {
      return {
        workerId,
        targetClass: 'remote_device',
        hostname,
        platform: 'ios',
        arch,
        runtime: 'ios-swift',
        runtimeVersion,
        capabilities,
        maxConcurrency: 1,
        availabilityState,
        backgroundRestricted: true,
        maxExecutionSeconds: currentMaxExecutionSeconds(),
        ownerSubject,
        region,
      };
    },

    canPoll({ activeInvocations = 0 } = {}) {
      const executable = availabilityState === 'foreground_active' || availabilityState === 'bg_task_bounded';
      return executable && activeInvocations < 1;
    },

    canAcceptEnvelope(envelope, { activeInvocations = 0 } = {}) {
      if (availabilityState === 'suspended' || availabilityState === 'offline' || availabilityState === 'draining') {
        return {
          allowed: false,
          code: 'IOS_SUSPENDED',
          reason: `iOS target is "${availabilityState}" and cannot run background workflow nodes.`,
        };
      }
      if (activeInvocations >= 1) {
        return { allowed: false, code: 'CONCURRENCY_LIMIT_REACHED', reason: 'iOS target is limited to 1 active invocation.' };
      }
      const maxSecs = currentMaxExecutionSeconds();
      const requestedTimeoutMs = Number(envelope?.nodeSpec?.timeoutMs || 0);
      if (maxSecs > 0 && requestedTimeoutMs > maxSecs * 1000) {
        return {
          allowed: false,
          code: 'IOS_BG_WINDOW_EXCEEDED',
          reason: `Requested node timeout (${Math.ceil(requestedTimeoutMs / 1000)}s) exceeds iOS ${availabilityState} limit (${maxSecs}s).`,
        };
      }
      return { allowed: true };
    },
  };
}
