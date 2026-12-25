/**
 * shared/remote-session-launch-contract.mjs
 *
 * Shared ATAX Remote capability contract and Techne workflow builder for
 * human-equivalent remote application launching:
 *   detect_state -> wake -> restore_gui -> authorized unlock -> launch -> foreground -> verify
 *
 * Security invariant:
 *   Unlocking MUST ONLY use an explicitly authorized local mechanism configured
 *   in the remote machine's local policy ceiling. ATAX MUST NEVER bypass OS
 *   authentication or invent credentials.
 */

export const REMOTE_SESSION_CAPABILITIES = Object.freeze({
  SESSION_STATE: 'local.session.state',
  SESSION_PREPARE: 'local.session.prepare',
  LAUNCH_APPLICATION: 'local.app.launch_application',
  LEGACY_LAUNCH: 'local.app.launch',
});

export const REMOTE_SESSION_STATES = Object.freeze([
  'asleep',
  'awake_locked',
  'awake_unlocked',
  'no_graphical_session',
  'unknown',
]);

export const AUTHORIZED_UNLOCK_MECHANISMS = Object.freeze([
  'interactive_only',
  'loginctl_authorized',
  'authorized_helper_command',
]);

export const LAUNCH_APPLICATION_STAGES = Object.freeze([
  'detect_state',
  'wake',
  'restore_gui',
  'unlock',
  'launch',
  'foreground',
  'verify',
]);

export const YOUTUBE_MEDIA_HOSTS = Object.freeze([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'youtu.be',
  'music.youtube.com',
]);

/**
 * Returns true if the URL points to YouTube or YouTube Music.
 */
export function isYouTubeUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return false;
  try {
    const parsed = new URL(url.trim());
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'youtube.com' ||
      host.endsWith('.youtube.com') ||
      host === 'youtu.be'
    );
  } catch {
    return false;
  }
}

/**
 * Validates and normalizes a `launch_application` capability request.
 * Works for arbitrary applications as well as URLs (e.g. YouTube playback).
 */
export function validateLaunchApplicationRequest(raw = {}) {
  const errors = [];
  if (!raw || typeof raw !== 'object') {
    return { valid: false, errors: ['launch_application request must be an object.'], normalized: null };
  }

  const appName = typeof raw.appName === 'string' ? raw.appName.trim() : '';
  const appId = typeof raw.appId === 'string' ? raw.appId.trim() : '';
  const bundleId = typeof raw.bundleId === 'string' ? raw.bundleId.trim() : '';
  const url = typeof raw.url === 'string' ? raw.url.trim() : '';
  const windowHint = typeof raw.windowHint === 'string' ? raw.windowHint.trim() : '';
  const processHint = typeof raw.processHint === 'string' ? raw.processHint.trim() : '';

  if (!appName && !appId && !bundleId && !url) {
    errors.push('launch_application requires at least one of appName, appId, bundleId, or url.');
  }

  if (url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:') {
        errors.push(`Only HTTPS URLs are permitted (received "${parsed.protocol}").`);
      }
    } catch {
      errors.push(`Invalid URL "${url}".`);
    }
  }

  const args = Array.isArray(raw.args)
    ? raw.args.filter((item) => typeof item === 'string' && item.length > 0)
    : [];

  if (raw.unlockMechanism !== undefined && !AUTHORIZED_UNLOCK_MECHANISMS.includes(raw.unlockMechanism)) {
    errors.push(
      `unlockMechanism must be one of: ${AUTHORIZED_UNLOCK_MECHANISMS.join(', ')}.`
    );
  }

  // Strictly forbid passing raw passwords/PINs/credentials in remote launch requests.
  const forbiddenCredentialKeys = ['password', 'passcode', 'pin', 'secret', 'credentials', 'sudoPassword'];
  for (const key of forbiddenCredentialKeys) {
    if (raw[key] !== undefined && raw[key] !== null && raw[key] !== '') {
      errors.push(
        `Security violation: "${key}" must never be supplied in launch_application requests. Unlocking must use an explicitly authorized local mechanism on the remote host.`
      );
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors, normalized: null };
  }

  const verifyPlayback = raw.verifyPlayback !== undefined
    ? Boolean(raw.verifyPlayback)
    : isYouTubeUrl(url);

  return {
    valid: true,
    errors: [],
    normalized: {
      appName: appName || appId || bundleId || null,
      appId: appId || null,
      bundleId: bundleId || null,
      url: url || null,
      args,
      windowHint: windowHint || (isYouTubeUrl(url) ? 'YouTube' : (appName || appId || bundleId || null)),
      processHint: processHint || appName || appId || bundleId || null,
      prepareSession: raw.prepareSession !== false,
      wakeIfAsleep: raw.wakeIfAsleep !== false,
      requireUnlocked: raw.requireUnlocked !== false,
      bringToForeground: raw.bringToForeground !== false,
      verifyRunning: raw.verifyRunning !== false,
      verifyPlayback,
      verifyTimeoutMs: Math.max(1000, Math.min(30000, Number(raw.verifyTimeoutMs) || 8000)),
    },
  };
}

/**
 * Validates the structured result returned by a remote worker for `launch_application`.
 */
export function evaluateLaunchApplicationResult(result = {}) {
  if (!result || typeof result !== 'object') {
    return {
      accepted: false,
      reason: 'Missing launch_application result payload.',
      completedStages: [],
    };
  }

  const stages = Array.isArray(result.stages) ? result.stages : [];
  const completedStages = stages.filter((s) => s && s.ok).map((s) => s.stage);

  if (!result.ok) {
    return {
      accepted: false,
      status: result.status || 'failed',
      code: result.code || null,
      reason: result.error || 'Remote launch_application failed.',
      remediation: result.remediation || null,
      completedStages,
    };
  }

  const prepReady = result.preparation?.readyForLaunch !== false;
  const appRunning = Boolean(result.verification?.appRunning || result.verification?.windowVisible);
  const playbackRequested = Boolean(result.verification?.verifyPlaybackRequested);
  const playbackOk = !playbackRequested || Boolean(result.verification?.playbackPlaying);

  const accepted = Boolean(prepReady && appRunning && playbackOk);
  return {
    accepted,
    status: accepted ? 'verified' : 'incomplete_verification',
    prepReady,
    appRunning,
    playbackRequested,
    playbackOk,
    completedStages,
    reason: accepted
      ? 'Application launched in an awake, unlocked foreground session and verified.'
      : !prepReady
        ? 'Desktop session was not verified awake and unlocked before launch.'
        : !appRunning
          ? 'Application launch could not be verified as running.'
          : 'Media playback verification did not confirm active playback.',
  };
}

/**
 * Builds a canonical Techne workflow definition for launching any application
 * (or YouTube playback acceptance test) on a target remote worker using the
 * shared `launch_application` capability.
 */
export function buildRemoteLaunchApplicationWorkflow({
  name = 'Remote Prepared Application Launch',
  workerId,
  appName,
  url = null,
  args = [],
  windowHint = null,
  processHint = null,
  verifyPlayback = undefined,
} = {}) {
  const check = validateLaunchApplicationRequest({
    appName,
    url,
    args,
    windowHint,
    processHint,
    verifyPlayback,
  });
  if (!check.valid) {
    throw new Error(`Invalid launch_application workflow request: ${check.errors.join(' ')}`);
  }

  return {
    name,
    schemaVersion: 1,
    nodes: [
      {
        id: 'launch_prepared_app',
        type: 'remote_worker',
        label: `Prepare session & launch ${check.normalized.appName || check.normalized.url}`,
        config: {
          workerId: workerId || null,
          operation: 'launch_application',
          capability: REMOTE_SESSION_CAPABILITIES.LAUNCH_APPLICATION,
          payload: check.normalized,
        },
      },
    ],
    edges: [],
    outputNodeId: 'launch_prepared_app',
  };
}
