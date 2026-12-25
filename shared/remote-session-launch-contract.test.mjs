import test from 'node:test';
import assert from 'node:assert/strict';
import {
  REMOTE_SESSION_CAPABILITIES,
  validateLaunchApplicationRequest,
  evaluateLaunchApplicationResult,
  buildRemoteLaunchApplicationWorkflow,
  isYouTubeUrl,
} from './remote-session-launch-contract.mjs';

test('validateLaunchApplicationRequest auto-enables playback verification for YouTube URLs', () => {
  const res = validateLaunchApplicationRequest({
    appName: 'chromium',
    url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  });
  assert.equal(res.valid, true);
  assert.equal(res.normalized.verifyPlayback, true);
  assert.equal(res.normalized.windowHint, 'YouTube');
  assert.equal(res.normalized.prepareSession, true);
  assert.equal(res.normalized.requireUnlocked, true);
  assert.equal(isYouTubeUrl('https://youtu.be/abc123'), true);
  assert.equal(isYouTubeUrl('https://example.com'), false);
});

test('validateLaunchApplicationRequest rejects raw credentials and non-HTTPS URLs', () => {
  const withPassword = validateLaunchApplicationRequest({
    appName: 'firefox',
    password: 'super-secret-password',
  });
  assert.equal(withPassword.valid, false);
  assert.match(withPassword.errors.join(' '), /Security violation/i);

  const withHttp = validateLaunchApplicationRequest({
    appName: 'chromium',
    url: 'http://youtube.com/watch?v=123',
  });
  assert.equal(withHttp.valid, false);
  assert.match(withHttp.errors.join(' '), /HTTPS/i);
});

test('buildRemoteLaunchApplicationWorkflow produces valid Techne workflow for arbitrary apps', () => {
  const wf = buildRemoteLaunchApplicationWorkflow({
    name: 'Launch LibreOffice on Linux',
    workerId: 'linux-todadjp-hunter',
    appName: 'libreoffice',
  });
  assert.equal(wf.schemaVersion, 1);
  assert.equal(wf.outputNodeId, 'launch_prepared_app');
  assert.equal(wf.nodes[0].config.operation, 'launch_application');
  assert.equal(wf.nodes[0].config.capability, REMOTE_SESSION_CAPABILITIES.LAUNCH_APPLICATION);
  assert.equal(wf.nodes[0].config.payload.verifyPlayback, false);
});

test('evaluateLaunchApplicationResult accepts verified playback and rejects locked/unverified runs', () => {
  const okEval = evaluateLaunchApplicationResult({
    ok: true,
    preparation: { readyForLaunch: true },
    verification: {
      appRunning: true,
      windowVisible: true,
      verifyPlaybackRequested: true,
      playbackPlaying: true,
    },
    stages: [
      { stage: 'detect_state', ok: true },
      { stage: 'wake', ok: true },
      { stage: 'restore_gui', ok: true },
      { stage: 'unlock', ok: true },
      { stage: 'launch', ok: true },
      { stage: 'foreground', ok: true },
      { stage: 'verify', ok: true },
    ],
  });
  assert.equal(okEval.accepted, true);
  assert.equal(okEval.completedStages.length, 7);

  const lockedEval = evaluateLaunchApplicationResult({
    ok: false,
    status: 'requires_user_unlock',
    code: 'REMOTE_UNLOCK_UNAUTHORIZED',
    error: 'Session is locked.',
  });
  assert.equal(lockedEval.accepted, false);
  assert.equal(lockedEval.code, 'REMOTE_UNLOCK_UNAUTHORIZED');
});
