/**
 * ATAX Remote Supabase-Direct Self-Updater with Automatic Rollback
 *
 * Zero-dependency module that lets macOS and Linux ATAX Remote daemons check
 * Supabase directly (`atax_remote_releases`) on connect and periodically —
 * with zero Cloudflare Worker involvement — verify new code before restart,
 * and automatically roll back to the previous known-good commit on any
 * pre-flight failure, startup crash, or crash-loop.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

const DEFAULT_CHANNEL = 'stable';
const DEFAULT_MAX_BOOT_ATTEMPTS = 2;
const DEFAULT_VERIFY_WINDOW_MS = 15_000;
const DEFAULT_FETCH_TIMEOUT_MS = 10_000;

export function loadSupabaseDirectConfig({
  env = process.env,
  configFile = path.join(os.homedir(), '.atax-remote-supabase.json'),
} = {}) {
  let fileCfg = {};
  try {
    if (fs.existsSync(configFile)) {
      fileCfg = JSON.parse(fs.readFileSync(configFile, 'utf8')) || {};
    }
  } catch {
    fileCfg = {};
  }

  const url = String(
    env.ATAX_SUPABASE_URL || env.SUPABASE_URL || fileCfg.supabaseUrl || fileCfg.url || ''
  )
    .trim()
    .replace(/\/+$/, '');
  const anonKey = String(
    env.ATAX_SUPABASE_ANON_KEY || env.SUPABASE_ANON_KEY || fileCfg.supabaseAnonKey || fileCfg.anonKey || ''
  ).trim();
  const channel = String(env.ATAX_UPDATE_CHANNEL || fileCfg.channel || DEFAULT_CHANNEL).trim() || DEFAULT_CHANNEL;
  const enabled = String(env.ATAX_AUTO_UPDATE ?? fileCfg.enabled ?? 'true').toLowerCase() !== 'false';

  return {
    enabled: Boolean(enabled && url && anonKey),
    url,
    anonKey,
    channel,
  };
}

export function createSelfUpdater({
  repoDir,
  workerId = os.hostname(),
  platform = process.platform,
  nodeBin = process.execPath,
  workerScript = path.join(repoDir, 'local-worker', 'atax-local-worker.mjs'),
  stateFile = path.join(os.homedir(), '.atax-remote-update-state.json'),
  supabaseConfig = loadSupabaseDirectConfig(),
  fetcher = globalThis.fetch,
  execGit = null,
  execNode = null,
  restartFn = null,
  isBusy = () => false,
  maxBootAttempts = DEFAULT_MAX_BOOT_ATTEMPTS,
  verifyWindowMs = DEFAULT_VERIFY_WINDOW_MS,
  logger = console,
} = {}) {
  let verifyTimer = null;
  let updating = false;

  const runGit =
    execGit ||
    ((args) =>
      execFileSync('git', args, {
        cwd: repoDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 60_000,
      }).trim());

  const runNode =
    execNode ||
    ((args) =>
      execFileSync(nodeBin, args, {
        cwd: repoDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 20_000,
      }).trim());

  function readState() {
    try {
      if (!fs.existsSync(stateFile)) {
        return {
          status: 'idle',
          lastGoodSha: null,
          previousSha: null,
          targetSha: null,
          bootAttempts: 0,
          blacklistedShas: {},
        };
      }
      const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      return {
        status: parsed?.status || 'idle',
        lastGoodSha: parsed?.lastGoodSha || null,
        previousSha: parsed?.previousSha || null,
        targetSha: parsed?.targetSha || null,
        bootAttempts: Number(parsed?.bootAttempts || 0),
        blacklistedShas: parsed?.blacklistedShas && typeof parsed.blacklistedShas === 'object' ? parsed.blacklistedShas : {},
        updatedAt: parsed?.updatedAt || null,
        lastError: parsed?.lastError || null,
      };
    } catch {
      return {
        status: 'idle',
        lastGoodSha: null,
        previousSha: null,
        targetSha: null,
        bootAttempts: 0,
        blacklistedShas: {},
      };
    }
  }

  function writeState(next) {
    const dir = path.dirname(stateFile);
    fs.mkdirSync(dir, { recursive: true });
    const payload = {
      ...next,
      updatedAt: new Date().toISOString(),
    };
    const tmp = `${stateFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, stateFile);
    return payload;
  }

  function getCurrentSha() {
    try {
      return runGit(['rev-parse', 'HEAD']);
    } catch {
      return null;
    }
  }

  async function reportUpdateEvent({ fromSha, toSha, status, errorMessage = null }) {
    if (!supabaseConfig?.enabled || !supabaseConfig.url || !supabaseConfig.anonKey || !toSha) return;
    try {
      await fetcher(`${supabaseConfig.url}/rest/v1/atax_remote_update_events`, {
        method: 'POST',
        headers: {
          apikey: supabaseConfig.anonKey,
          authorization: `Bearer ${supabaseConfig.anonKey}`,
          'content-type': 'application/json',
          prefer: 'return=minimal',
        },
        body: JSON.stringify({
          worker_id: workerId,
          platform,
          from_sha: fromSha || null,
          to_sha: toSha,
          status,
          error_message: errorMessage ? String(errorMessage).slice(0, 500) : null,
        }),
        signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
      });
    } catch {
      // Telemetry is strictly best-effort and must never block self-update or rollback
    }
  }

  function rollbackToPreviousSha(previousSha, badSha, reason) {
    const state = readState();
    const blacklisted = { ...(state.blacklistedShas || {}) };
    if (badSha) {
      blacklisted[badSha] = {
        reason: String(reason || 'update_failed').slice(0, 300),
        at: new Date().toISOString(),
      };
    }
    let rolledBack = false;
    if (previousSha) {
      try {
        runGit(['reset', '--hard', previousSha]);
        rolledBack = true;
      } catch (err) {
        logger.error(`[atax-self-updater] git rollback to ${previousSha} failed: ${err?.message || err}`);
      }
    }
    writeState({
      ...state,
      status: rolledBack ? 'rolled_back' : 'failed',
      targetSha: null,
      bootAttempts: 0,
      lastGoodSha: previousSha || state.lastGoodSha,
      blacklistedShas: blacklisted,
      lastError: String(reason || 'update_failed').slice(0, 500),
    });
    return { rolledBack, previousSha, badSha, reason };
  }

  function runPreFlightVerification() {
    const filesToCheck = [
      path.join(repoDir, 'local-worker', 'atax-local-worker.mjs'),
      path.join(repoDir, 'local-worker', 'self-updater.mjs'),
      path.join(repoDir, 'shared', 'atax-remote-contracts.mjs'),
    ];
    for (const file of filesToCheck) {
      if (fs.existsSync(file)) {
        runNode(['--check', file]);
      }
    }
    runNode([workerScript, '--self-test']);
  }

  function triggerRestart(reason) {
    if (typeof restartFn === 'function') {
      return restartFn(reason);
    }
    // Under systemd (Restart=always) or launchd (KeepAlive=true), exiting cleanly
    // lets the service supervisor restart us immediately on the new checkout.
    const managedBySupervisor = Boolean(process.env.INVOCATION_ID || process.env.XPC_SERVICE_NAME || process.env.LAUNCHD_JOB_LABEL);
    if (managedBySupervisor) {
      logger.log(`[atax-self-updater] exiting for service manager restart (${reason})...`);
      process.exit(0);
    }
    // Standalone mode: spawn the updated worker detached, then exit cleanly.
    logger.log(`[atax-self-updater] spawning updated worker process (${reason})...`);
    const child = spawn(nodeBin, [workerScript, ...process.argv.slice(2)], {
      cwd: repoDir,
      env: process.env,
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    process.exit(0);
  }

  async function fetchLatestReleaseFromSupabase() {
    if (!supabaseConfig?.enabled) return null;
    const channel = encodeURIComponent(supabaseConfig.channel || DEFAULT_CHANNEL);
    const plat = encodeURIComponent(platform);
    const url =
      `${supabaseConfig.url}/rest/v1/atax_remote_releases` +
      `?select=version,git_ref,commit_sha,repo_url,min_node_major,release_notes,published_at,platform` +
      `&channel=eq.${channel}&is_active=eq.true&platform=in.(all,${plat})` +
      `&order=published_at.desc&limit=1`;

    const res = await fetcher(url, {
      method: 'GET',
      headers: {
        apikey: supabaseConfig.anonKey,
        authorization: `Bearer ${supabaseConfig.anonKey}`,
        accept: 'application/json',
      },
      signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      throw new Error(`Supabase release lookup failed (HTTP ${res.status})`);
    }
    const rows = await res.json();
    if (!Array.isArray(rows) || rows.length === 0) return null;
    return rows[0];
  }

  function handleStartupBootCheck() {
    const state = readState();
    const currentSha = getCurrentSha();
    if (state.status !== 'pending_verification') {
      if (currentSha && !state.lastGoodSha) {
        writeState({ ...state, lastGoodSha: currentSha });
      }
      return { action: 'normal', currentSha };
    }

    const attempts = Number(state.bootAttempts || 0) + 1;
    if (attempts > maxBootAttempts) {
      const reason = `crash_loop_detected_after_${attempts - 1}_attempts`;
      logger.error(`[atax-self-updater] ${reason} on ${state.targetSha}; rolling back to ${state.previousSha}`);
      const rb = rollbackToPreviousSha(state.previousSha, state.targetSha, reason);
      void reportUpdateEvent({
        fromSha: state.previousSha,
        toSha: state.targetSha,
        status: 'rolled_back',
        errorMessage: reason,
      });
      triggerRestart('rollback_after_crash_loop');
      return { action: 'rolled_back', ...rb };
    }

    writeState({
      ...state,
      bootAttempts: attempts,
    });

    // Guard fatal startup crashes during the verification window
    const onFatalDuringVerify = (err) => {
      const currentState = readState();
      if (currentState.status !== 'pending_verification') return;
      const reason = `startup_crash: ${err instanceof Error ? err.message : String(err)}`;
      logger.error(`[atax-self-updater] ${reason}; rolling back to ${currentState.previousSha}`);
      rollbackToPreviousSha(currentState.previousSha, currentState.targetSha, reason);
      triggerRestart('rollback_after_startup_crash');
    };
    process.once('uncaughtException', onFatalDuringVerify);
    process.once('unhandledRejection', onFatalDuringVerify);

    return { action: 'verifying', bootAttempts: attempts, targetSha: state.targetSha, previousSha: state.previousSha };
  }

  function markBootHealthy() {
    const state = readState();
    if (state.status !== 'pending_verification') return { confirmed: false };

    const confirmNow = () => {
      const latest = readState();
      if (latest.status !== 'pending_verification') return;
      const currentSha = getCurrentSha() || latest.targetSha;
      writeState({
        ...latest,
        status: 'healthy',
        lastGoodSha: currentSha,
        previousSha: latest.previousSha,
        targetSha: null,
        bootAttempts: 0,
        lastError: null,
      });
      logger.log(`[atax-self-updater] confirmed healthy boot on ${currentSha}`);
      void reportUpdateEvent({
        fromSha: latest.previousSha,
        toSha: currentSha,
        status: 'healthy',
      });
    };

    if (verifyWindowMs <= 0) {
      confirmNow();
      return { confirmed: true };
    }
    if (!verifyTimer) {
      verifyTimer = setTimeout(() => {
        verifyTimer = null;
        confirmNow();
      }, verifyWindowMs);
      verifyTimer.unref?.();
    }
    return { confirmed: false, scheduledMs: verifyWindowMs };
  }

  async function checkAndApplyUpdate() {
    if (!supabaseConfig?.enabled) return { updated: false, reason: 'disabled' };
    if (updating) return { updated: false, reason: 'already_updating' };
    if (isBusy()) return { updated: false, reason: 'worker_busy' };

    updating = true;
    try {
      const release = await fetchLatestReleaseFromSupabase();
      if (!release || !release.commit_sha) {
        return { updated: false, reason: 'no_active_release' };
      }

      const targetSha = String(release.commit_sha).trim();
      const gitRef = String(release.git_ref || 'main').trim();
      const minNodeMajor = Number(release.min_node_major || 18);
      const currentNodeMajor = Number(process.versions.node.split('.')[0] || 0);
      if (currentNodeMajor < minNodeMajor) {
        return { updated: false, reason: `node_too_old_${currentNodeMajor}_lt_${minNodeMajor}` };
      }

      const currentSha = getCurrentSha();
      if (!currentSha) {
        return { updated: false, reason: 'not_a_git_checkout' };
      }
      if (currentSha === targetSha || currentSha.startsWith(targetSha) || targetSha.startsWith(currentSha)) {
        return { updated: false, reason: 'already_up_to_date', currentSha };
      }

      const state = readState();
      if (state.blacklistedShas && state.blacklistedShas[targetSha]) {
        return {
          updated: false,
          reason: 'target_sha_blacklisted',
          targetSha,
          blacklistReason: state.blacklistedShas[targetSha].reason,
        };
      }

      logger.log(`[atax-self-updater] Supabase release ${release.version} (${targetSha.slice(0, 7)}) available; updating from ${currentSha.slice(0, 7)}...`);
      await reportUpdateEvent({ fromSha: currentSha, toSha: targetSha, status: 'started' });

      try {
        try {
          runGit(['fetch', '--depth', '1', 'origin', targetSha]);
        } catch {
          runGit(['fetch', '--depth', '5', 'origin', gitRef]);
        }
        runGit(['reset', '--hard', targetSha]);
        runPreFlightVerification();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logger.error(`[atax-self-updater] pre-flight failed for ${targetSha}: ${msg}; rolling back to ${currentSha}`);
        rollbackToPreviousSha(currentSha, targetSha, `preflight_failed: ${msg}`);
        await reportUpdateEvent({
          fromSha: currentSha,
          toSha: targetSha,
          status: 'rolled_back',
          errorMessage: `preflight_failed: ${msg}`,
        });
        return { updated: false, rolledBack: true, reason: 'preflight_failed', error: msg };
      }

      // Refresh Linux Desktop UI launcher if installed
      if (platform === 'linux') {
        const installUiScript = path.join(repoDir, 'local-worker', 'linux', 'install-desktop-ui.sh');
        if (fs.existsSync(installUiScript) && fs.existsSync(path.join(os.homedir(), '.local', 'bin', 'atax-remote-ui'))) {
          try {
            execFileSync('bash', [installUiScript], { cwd: repoDir, stdio: 'ignore', timeout: 15_000 });
          } catch {
            // Non-fatal UI refresh error
          }
        }
      }

      // Refresh macOS Menu Bar app (ATAX Remote.app) if installed and macOS UI files changed
      if (platform === 'darwin') {
        const installMacScript = path.join(repoDir, 'local-worker', 'macos', 'install-macos-menubar.sh');
        const hasInstalledApp =
          fs.existsSync('/Applications/ATAX Remote.app') ||
          fs.existsSync(path.join(os.homedir(), 'Applications', 'ATAX Remote.app'));
        if (hasInstalledApp && fs.existsSync(installMacScript)) {
          let macUiChanged = true;
          try {
            const changedFiles = runGit(['diff', '--name-only', currentSha, targetSha]);
            macUiChanged = changedFiles.split('\n').some((f) => f.startsWith('local-worker/macos/'));
          } catch {
            // Shallow checkout may not have full diff history; refresh safely
            macUiChanged = true;
          }
          if (macUiChanged) {
            try {
              execFileSync('bash', [installMacScript], { cwd: repoDir, stdio: 'ignore', timeout: 60_000 });
            } catch {
              // Non-fatal macOS menu bar UI refresh error
            }
          }
        }
      }

      writeState({
        ...state,
        status: 'pending_verification',
        previousSha: currentSha,
        lastGoodSha: currentSha,
        targetSha,
        bootAttempts: 0,
        lastError: null,
      });
      await reportUpdateEvent({ fromSha: currentSha, toSha: targetSha, status: 'pending_verification' });

      triggerRestart(`updated_to_${targetSha.slice(0, 7)}`);
      return { updated: true, fromSha: currentSha, toSha: targetSha, version: release.version };
    } finally {
      updating = false;
    }
  }

  return {
    getCurrentSha,
    readState,
    fetchLatestReleaseFromSupabase,
    handleStartupBootCheck,
    markBootHealthy,
    checkAndApplyUpdate,
    rollbackToPreviousSha,
  };
}
