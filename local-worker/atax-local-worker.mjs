#!/usr/bin/env node
/**
 * ATAX Local Compute Worker Daemon
 *
 * Zero-dependency outbound daemon for macOS (including Intel x64 / Monterey 12.7.6)
 * and Ubuntu Linux. Connects outbound over HTTPS to the ATAX MCP server (no port
 * forwarding required), clones/checks out repositories inside a sandboxed workspace
 * directory, runs build/test/deploy steps, and streams logs back to ATAX.
 *
 * Requires: Node.js >= 18 (uses built-in global fetch; zero npm dependencies).
 */
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';

const SERVER_URL = String(process.env.ATAX_SERVER_URL || 'http://127.0.0.1:8787').trim().replace(/\/+$/, '');
const WORKER_TOKEN = String(process.env.ATAX_WORKER_TOKEN || '').trim();
const WORKER_ID = String(process.env.ATAX_WORKER_ID || `${os.hostname().replace(/[^a-zA-Z0-9._-]/g, '-')}`).slice(0, 80);
const WORKSPACE_ROOT = path.resolve(process.env.ATAX_WORKSPACE_DIR || path.join(os.homedir(), 'atax-workspaces'));
const POLL_INTERVAL_MS = Math.max(1_000, Number(process.env.ATAX_POLL_INTERVAL_MS || 3_000));
const DEFAULT_TIMEOUT_MS = Math.max(5_000, Number(process.env.ATAX_JOB_TIMEOUT_MS || 15 * 60_000));
const PNPM_STORE_DIR = process.env.ATAX_PNPM_STORE_DIR || process.env.PNPM_STORE_DIR || '';
const BUN_CACHE_DIR = process.env.ATAX_BUN_CACHE_DIR || process.env.BUN_INSTALL_CACHE_DIR || '';
const DRAIN_FILE = path.resolve(process.env.ATAX_DRAIN_FILE || path.join(WORKSPACE_ROOT, '.atax-worker-drain'));
const PID_FILE = path.resolve(process.env.ATAX_PID_FILE || path.join(WORKSPACE_ROOT, '.atax-worker.pid'));
const STATE_FILE = path.resolve(process.env.ATAX_STATE_FILE || path.join(WORKSPACE_ROOT, '.atax-worker-state.json'));

fs.mkdirSync(WORKSPACE_ROOT, { recursive: true });

let stopping = false;
let drainSignaled = false;
let forceStopping = false;
let activeChild = null;
let activeJobId = null;
let cancelRequested = false;
let sleepWake = null;

function isDrainFilePresent() {
  try {
    return fs.existsSync(DRAIN_FILE);
  } catch {
    return false;
  }
}

function isDraining() {
  return stopping || drainSignaled || isDrainFilePresent();
}

function writeWorkerState(status, extra = {}) {
  try {
    const payload = {
      pid: process.pid,
      workerId: WORKER_ID,
      serverUrl: SERVER_URL,
      status,
      currentJobId: activeJobId,
      draining: isDraining(),
      updatedAt: new Date().toISOString(),
      ...extra,
    };
    const tmp = `${STATE_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n');
    fs.renameSync(tmp, STATE_FILE);
  } catch {
    // Best-effort local status file
  }
}

function writePidFile() {
  try {
    fs.writeFileSync(PID_FILE, `${process.pid}\n`);
  } catch {
    // Best-effort local PID file
  }
}

function cleanupRuntimeFiles() {
  try {
    if (fs.existsSync(PID_FILE) && fs.readFileSync(PID_FILE, 'utf8').trim() === String(process.pid)) {
      fs.unlinkSync(PID_FILE);
    }
  } catch {
    // Ignore cleanup errors
  }
}

function wakeLoop() {
  if (typeof sleepWake === 'function') {
    const fn = sleepWake;
    sleepWake = null;
    fn();
  }
}

function detectCapabilities() {
  const candidates = ['git', 'node', 'npm', 'pnpm', 'bun', 'python3', 'docker'];
  const found = [];
  for (const bin of candidates) {
    try {
      execFileSync(bin, ['--version'], { stdio: 'ignore', timeout: 3000 });
      found.push(bin);
    } catch {
      // Tool not installed on this machine
    }
  }
  return found;
}

function buildHeaders() {
  const headers = { 'content-type': 'application/json', accept: 'application/json' };
  if (WORKER_TOKEN) headers.authorization = `Bearer ${WORKER_TOKEN}`;
  return headers;
}

async function apiPost(endpoint, body) {
  const res = await fetch(`${SERVER_URL}${endpoint}`, {
    method: 'POST',
    headers: buildHeaders(),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${endpoint}: ${data?.error || text.slice(0, 160)}`);
  }
  return data;
}

export function resolveSafeRepoDir(repoName, workspaceRoot = WORKSPACE_ROOT) {
  if (!/^[a-zA-Z0-9._-]{1,100}$/.test(String(repoName || ''))) {
    throw new Error(`Invalid repoName "${repoName}": only letters, digits, ., _, - are allowed`);
  }
  const target = path.resolve(workspaceRoot, repoName);
  const rel = path.relative(workspaceRoot, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Path traversal rejected outside ATAX_WORKSPACE_DIR');
  }
  return target;
}

function buildJobEnv(extraEnv = {}) {
  const env = { ...process.env, ...extraEnv };
  if (PNPM_STORE_DIR && !env.PNPM_STORE_DIR) env.PNPM_STORE_DIR = PNPM_STORE_DIR;
  if (BUN_CACHE_DIR && !env.BUN_INSTALL_CACHE_DIR) env.BUN_INSTALL_CACHE_DIR = BUN_CACHE_DIR;
  return env;
}

async function sendLog(jobId, step, stream, text) {
  try {
    const res = await apiPost(`/api/local-workers/jobs/${encodeURIComponent(jobId)}/log`, {
      workerId: WORKER_ID,
      step,
      stream,
      text,
    });
    if (res?.cancelRequested) {
      cancelRequested = true;
      if (activeChild) activeChild.kill('SIGTERM');
    }
  } catch {
    // Best-effort log shipping
  }
}

async function sendStep(jobId, step, status, exitCode = null) {
  try {
    const res = await apiPost(`/api/local-workers/jobs/${encodeURIComponent(jobId)}/step`, {
      workerId: WORKER_ID,
      step,
      status,
      exitCode,
    });
    if (res?.cancelRequested) {
      cancelRequested = true;
      if (activeChild) activeChild.kill('SIGTERM');
    }
  } catch {
    // Best-effort step reporting
  }
}

function runProcess(jobId, stepName, command, args, cwd, env, timeoutMs, useShell = false) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd,
      shell: useShell,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    activeChild = child;

    const timer = setTimeout(() => {
      sendLog(jobId, stepName, 'stderr', `Step timed out after ${timeoutMs}ms\n`);
      child.kill('SIGTERM');
    }, timeoutMs);

    const logPromises = [];
    child.stdout.on('data', (chunk) => {
      logPromises.push(sendLog(jobId, stepName, 'stdout', chunk.toString()));
    });
    child.stderr.on('data', (chunk) => {
      logPromises.push(sendLog(jobId, stepName, 'stderr', chunk.toString()));
    });

    child.on('error', async (err) => {
      clearTimeout(timer);
      activeChild = null;
      await sendLog(jobId, stepName, 'stderr', `${err.message}\n`);
      await Promise.allSettled(logPromises);
      resolve(1);
    });

    child.on('close', async (code) => {
      clearTimeout(timer);
      activeChild = null;
      await Promise.allSettled(logPromises);
      resolve(code ?? 1);
    });
  });
}

async function executeJob(job) {
  const jobId = job.job_id;
  const timeoutMs = Number(job.timeout_ms || DEFAULT_TIMEOUT_MS);
  const jobEnv = buildJobEnv(job.env || {});
  activeJobId = jobId;
  cancelRequested = false;
  writeWorkerState('busy');

  try {
    const repoDir = resolveSafeRepoDir(job.repo_name);

    await sendStep(jobId, 'git-checkout', 'started');
    let gitCode = 0;
    if (!fs.existsSync(path.join(repoDir, '.git'))) {
      gitCode = await runProcess(jobId, 'git-checkout', 'git', ['clone', job.repo_url, repoDir], WORKSPACE_ROOT, jobEnv, timeoutMs);
    } else {
      gitCode = await runProcess(jobId, 'git-checkout', 'git', ['fetch', '--all', '--prune'], repoDir, jobEnv, timeoutMs);
    }
    if (gitCode === 0 && !cancelRequested) {
      gitCode = await runProcess(jobId, 'git-checkout', 'git', ['checkout', job.ref || 'main'], repoDir, jobEnv, timeoutMs);
    }
    if (gitCode === 0 && !cancelRequested) {
      await runProcess(jobId, 'git-checkout', 'git', ['pull', '--ff-only'], repoDir, jobEnv, timeoutMs);
    }
    await sendStep(jobId, 'git-checkout', gitCode === 0 ? 'succeeded' : 'failed', gitCode);

    if (cancelRequested) {
      await apiPost(`/api/local-workers/jobs/${encodeURIComponent(jobId)}/complete`, {
        workerId: WORKER_ID,
        status: 'cancelled',
        exitCode: 130,
      });
      return;
    }
    if (gitCode !== 0) {
      await apiPost(`/api/local-workers/jobs/${encodeURIComponent(jobId)}/complete`, {
        workerId: WORKER_ID,
        status: 'failed',
        exitCode: gitCode,
        error: 'Git checkout failed',
      });
      return;
    }

    for (const step of job.steps || []) {
      if (cancelRequested) {
        await apiPost(`/api/local-workers/jobs/${encodeURIComponent(jobId)}/complete`, {
          workerId: WORKER_ID,
          status: 'cancelled',
          exitCode: 130,
        });
        return;
      }
      await sendStep(jobId, step.name, 'started');
      const code = await runProcess(jobId, step.name, step.cmd, [], repoDir, jobEnv, timeoutMs, true);
      await sendStep(jobId, step.name, code === 0 ? 'succeeded' : 'failed', code);

      if (cancelRequested) {
        await apiPost(`/api/local-workers/jobs/${encodeURIComponent(jobId)}/complete`, {
          workerId: WORKER_ID,
          status: 'cancelled',
          exitCode: 130,
        });
        return;
      }
      if (code !== 0) {
        await apiPost(`/api/local-workers/jobs/${encodeURIComponent(jobId)}/complete`, {
          workerId: WORKER_ID,
          status: 'failed',
          exitCode: code,
          error: `Step "${step.name}" failed with exit code ${code}`,
        });
        return;
      }
    }

    await apiPost(`/api/local-workers/jobs/${encodeURIComponent(jobId)}/complete`, {
      workerId: WORKER_ID,
      status: 'succeeded',
      exitCode: 0,
    });
  } catch (err) {
    await apiPost(`/api/local-workers/jobs/${encodeURIComponent(jobId)}/complete`, {
      workerId: WORKER_ID,
      status: 'failed',
      exitCode: 1,
      error: err instanceof Error ? err.message : String(err),
    }).catch(() => {});
  } finally {
    activeChild = null;
    activeJobId = null;
    cancelRequested = false;
    writeWorkerState(isDraining() ? 'draining' : 'idle');
  }
}

async function register() {
  const capabilities = detectCapabilities();
  await apiPost('/api/local-workers/register', {
    workerId: WORKER_ID,
    hostname: os.hostname(),
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
    cpus: os.cpus().length,
    workspaceRoot: WORKSPACE_ROOT,
    capabilities,
    metadata: {
      nodeVersion: process.version,
      sharedPnpmStore: Boolean(PNPM_STORE_DIR),
      sharedBunCache: Boolean(BUN_CACHE_DIR),
    },
  });
  console.log(
    `[atax-local-worker] registered "${WORKER_ID}" (${process.platform}/${process.arch}) -> ${SERVER_URL} (capabilities: ${capabilities.join(', ')})`
  );
}

async function markOffline() {
  try {
    await apiPost('/api/local-workers/heartbeat', {
      workerId: WORKER_ID,
      status: 'offline',
      currentJobId: null,
    });
    console.log(`[atax-local-worker] marked "${WORKER_ID}" offline`);
  } catch {
    // Best-effort offline notification
  }
}

async function sleep(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (sleepWake === done) sleepWake = null;
      resolve();
    }, ms);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    sleepWake = done;
  });
}

async function runLoop() {
  let registered = false;
  let backoffMs = POLL_INTERVAL_MS;
  let offlineMarkedForDrain = false;

  writePidFile();
  writeWorkerState('starting');

  while (!stopping) {
    if (isDraining()) {
      if (registered && !offlineMarkedForDrain) {
        await markOffline();
        offlineMarkedForDrain = true;
      }
      writeWorkerState('drained');
      if (stopping) break;
      await sleep(500);
      if (!isDraining()) {
        // Drain file was removed without stopping the process; re-register cleanly.
        registered = false;
        offlineMarkedForDrain = false;
        writeWorkerState('starting');
      }
      continue;
    }

    try {
      if (!registered) {
        await register();
        registered = true;
        offlineMarkedForDrain = false;
        backoffMs = POLL_INTERVAL_MS;
        writeWorkerState('idle');
      }
      const poll = await apiPost('/api/local-workers/poll', { workerId: WORKER_ID });
      backoffMs = POLL_INTERVAL_MS;

      if (poll?.cancelJobId && activeChild) {
        cancelRequested = true;
        activeChild.kill('SIGTERM');
      } else if (poll?.job) {
        console.log(`[atax-local-worker] claimed job ${poll.job.job_id} (${poll.job.repo_name}@${poll.job.ref})`);
        await executeJob(poll.job);
      }

      if (stopping) break;
      if (isDraining()) continue;
      await sleep(POLL_INTERVAL_MS);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('HTTP 404')) registered = false;
      console.error(`[atax-local-worker] poll error: ${msg}; retrying in ${backoffMs}ms`);
      writeWorkerState('error', { lastError: msg });
      if (stopping) break;
      await sleep(backoffMs);
      backoffMs = Math.min(backoffMs * 2, 30_000);
    }
  }

  if (registered && !offlineMarkedForDrain) {
    await markOffline();
  }
  writeWorkerState('offline');
  cleanupRuntimeFiles();
  console.log(`[atax-local-worker] "${WORKER_ID}" stopped cleanly.`);
}

function handleSignal(sig) {
  if (sig === 'SIGUSR1') {
    drainSignaled = true;
    if (activeJobId) {
      console.log(`[atax-local-worker] drain requested (${sig}); finishing active job ${activeJobId} before stopping.`);
      writeWorkerState('draining');
    } else {
      console.log(`[atax-local-worker] drain requested (${sig}); no active job, marking offline.`);
    }
    wakeLoop();
    return;
  }

  if (!stopping) {
    stopping = true;
    if (activeJobId) {
      console.log(
        `[atax-local-worker] received ${sig}; finishing active job ${activeJobId} before shutting down (send ${sig} again to force-stop)...`
      );
      writeWorkerState('draining');
    } else {
      console.log(`[atax-local-worker] received ${sig}, shutting down cleanly...`);
      writeWorkerState('stopping');
    }
    wakeLoop();
    return;
  }

  if (!forceStopping) {
    forceStopping = true;
    console.log(`[atax-local-worker] received second ${sig}, force-stopping active job...`);
    cancelRequested = true;
    if (activeChild) activeChild.kill('SIGTERM');
    wakeLoop();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.on('SIGUSR1', () => handleSignal('SIGUSR1'));
  process.on('SIGINT', () => handleSignal('SIGINT'));
  process.on('SIGTERM', () => handleSignal('SIGTERM'));
  runLoop();
}
