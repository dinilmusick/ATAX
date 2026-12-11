/**
 * local-worker/app-supervisor.mjs
 *
 * Persistent Application Supervisor for ATAX Remote.
 * Strictly separated from finite compute-job execution:
 * - Lifecycle states: provisioning -> starting -> running -> stopping -> stopped | failed
 * - Git checkout/update, dependency install, build, persistent process supervision
 * - Stop, restart, redeploy, crash detection & bounded restart recovery, cleanup/removal
 * - Strict minimal environment isolation (never leaks Remote/MCP/Supabase/daemon secrets)
 * - Local health checks & verifiable endpoint registration
 * - Persists local instance state atomically and reconciles after daemon restart
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  buildIsolatedAppEnv,
  checkEndpointPolicyAllowance,
  extractVaultBindingsFromAppRow,
  stripInternalAppEnvKeys,
} from '../shared/atax-remote-contracts.mjs';

const MAX_LOG_RING = 120;
const HEALTH_POLL_INTERVAL_MS = 10_000;

function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function resolveSafeAppDir(appsRoot, appId, instanceId) {
  const safeApp = String(appId || '').trim();
  const safeInst = String(instanceId || '').trim();
  if (!/^[a-zA-Z0-9._-]{1,100}$/.test(safeApp) || !/^[a-zA-Z0-9._-]{1,100}$/.test(safeInst)) {
    throw new Error('Invalid appId or instanceId for app workspace resolution');
  }
  const target = path.resolve(appsRoot, safeApp, safeInst);
  const rel = path.relative(appsRoot, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Path traversal rejected outside ATAX apps root');
  }
  return target;
}

function runCommandIsolated(command, args, cwd, env, timeoutMs, onLog, useShell = false) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd,
      shell: useShell,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const timer = setTimeout(() => {
      onLog?.('stderr', `Command timed out after ${timeoutMs}ms\n`);
      try { child.kill('SIGTERM'); } catch {}
    }, timeoutMs);
    timer.unref?.();

    child.stdout.on('data', (chunk) => onLog?.('stdout', chunk.toString()));
    child.stderr.on('data', (chunk) => onLog?.('stderr', chunk.toString()));
    child.on('error', (err) => {
      clearTimeout(timer);
      onLog?.('stderr', `${err.message}\n`);
      resolve(1);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code ?? 1);
    });
  });
}

export async function probeLocalEndpoint({
  protocol = 'http',
  localHost = '127.0.0.1',
  localPort,
  healthPath = '/health',
  timeoutMs = 3000,
  fetcher = fetch,
}) {
  const url = `${protocol}://${localHost}:${localPort}${healthPath.startsWith('/') ? healthPath : `/${healthPath}`}`;
  try {
    const res = await fetcher(url, {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    });
    return {
      reachable: res.status >= 200 && res.status < 500,
      healthy: res.ok,
      status: res.status,
      url,
      error: res.ok ? null : `Health check returned HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      reachable: false,
      healthy: false,
      status: 0,
      url,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function createAppSupervisor({
  workerId,
  workspaceRoot,
  appsRoot = path.join(workspaceRoot, '.atax-apps'),
  stateFile = path.join(workspaceRoot, '.atax-remote-apps.json'),
  getEffectiveConfig,
  reportAppState,
  registerEndpoint,
  updateEndpointHealth,
  deregisterEndpoints,
  resolveGitAuth = null,
  resolveAppVaultEnv = null,
  fetcher = fetch,
  hostEnv = process.env,
  healthIntervalMs = HEALTH_POLL_INTERVAL_MS,
}) {
  fs.mkdirSync(appsRoot, { recursive: true });

  // instanceId -> runtime record
  const instances = new Map();
  let shuttingDown = false;
  let healthTimer = null;

  function persistLocalState() {
    const snapshot = {};
    for (const [id, rec] of instances.entries()) {
      snapshot[id] = {
        instanceId: id,
        appId: rec.spec.app_id,
        deployRevision: rec.spec.deploy_revision,
        desiredState: rec.spec.desired_state,
        state: rec.state,
        pid: rec.child?.pid ?? null,
        port: rec.spec.port ?? null,
        healthPath: rec.spec.health_path ?? null,
        restartCount: rec.restartCount,
        lastExitCode: rec.lastExitCode,
        lastError: rec.lastError,
        healthStatus: rec.healthStatus,
        appDir: rec.appDir,
        registeredEndpointIds: rec.registeredEndpointIds,
        updatedAt: new Date().toISOString(),
      };
    }
    try {
      atomicWriteJson(stateFile, { workerId, instances: snapshot });
    } catch {
      // Best-effort local persistence
    }
  }

  function pushLog(rec, stream, text) {
    const entry = { ts: new Date().toISOString(), stream, text: String(text || '').slice(0, 2048) };
    rec.logs.push(entry);
    if (rec.logs.length > MAX_LOG_RING) rec.logs.splice(0, rec.logs.length - MAX_LOG_RING);
    rec.pendingLogs.push(entry);
  }

  async function flushState(rec, extra = {}) {
    const appendLogs = rec.pendingLogs.splice(0, rec.pendingLogs.length);
    persistLocalState();
    if (typeof reportAppState === 'function') {
      await reportAppState(rec.spec.instance_id, {
        state: rec.state,
        pid: rec.child?.pid ?? null,
        restartCount: rec.restartCount,
        lastExitCode: rec.lastExitCode,
        lastError: rec.lastError,
        healthStatus: rec.healthStatus,
        appendLogs,
        ...extra,
      }).catch(() => {});
    }
  }

  async function stopChildProcess(rec) {
    if (rec.restartTimer) {
      clearTimeout(rec.restartTimer);
      rec.restartTimer = null;
    }
    const child = rec.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      rec.child = null;
      return;
    }
    rec.intentionalStop = true;
    const killTree = (sig) => {
      if (process.platform !== 'win32' && child.pid) {
        try {
          process.kill(-child.pid, sig);
          return;
        } catch {}
      }
      try { child.kill(sig); } catch {}
    };
    await new Promise((resolve) => {
      const killTimer = setTimeout(() => {
        killTree('SIGKILL');
        resolve();
      }, 4000);
      killTimer.unref?.();
      child.once('close', () => {
        clearTimeout(killTimer);
        resolve();
      });
      try { killTree('SIGTERM'); } catch { clearTimeout(killTimer); resolve(); }
    });
    rec.child = null;
  }

  async function verifyAndRegisterEndpoints(rec) {
    const effective = typeof getEffectiveConfig === 'function' ? getEffectiveConfig() : null;
    const epPolicy = effective?.endpointExposurePolicy || { enabled: true, allowLocalhostOnly: true };
    if (!epPolicy.enabled) return;

    const declared = Array.isArray(rec.spec.declared_endpoints) && rec.spec.declared_endpoints.length > 0
      ? rec.spec.declared_endpoints
      : rec.spec.port
        ? [{
            name: 'default',
            protocol: 'http',
            localHost: '127.0.0.1',
            localPort: rec.spec.port,
            basePath: '/',
            healthPath: rec.spec.health_path || '/health',
            discoveryMethod: 'declared',
          }]
        : [];

    rec.registeredEndpointIds = [];
    for (const ep of declared.slice(0, epPolicy.maxEndpointsPerApp || 8)) {
      const allowance = checkEndpointPolicyAllowance(ep, epPolicy);
      if (!allowance.allowed) {
        pushLog(rec, 'stderr', `Endpoint "${ep.name}" blocked by policy: ${allowance.reason}\n`);
        continue;
      }

      // Probe local reachability (with brief startup retries)
      let probe = null;
      for (let attempt = 0; attempt < 15; attempt += 1) {
        if (rec.intentionalStop || rec.state !== 'starting' && rec.state !== 'running') break;
        probe = await probeLocalEndpoint({
          protocol: ep.protocol || 'http',
          localHost: ep.localHost || '127.0.0.1',
          localPort: ep.localPort,
          healthPath: ep.healthPath || rec.spec.health_path || '/health',
          timeoutMs: 1500,
          fetcher,
        });
        if (probe.healthy || (!epPolicy.requireHealthCheck && probe.reachable)) break;
        await new Promise((r) => setTimeout(r, 200));
      }

      const verified = Boolean(probe?.healthy || (!epPolicy.requireHealthCheck && probe?.reachable));
      if (typeof registerEndpoint === 'function') {
        const reg = await registerEndpoint({
          instanceId: rec.spec.instance_id,
          appId: rec.spec.app_id,
          name: ep.name || 'default',
          protocol: ep.protocol || 'http',
          localHost: ep.localHost || '127.0.0.1',
          localPort: ep.localPort,
          basePath: ep.basePath || '/',
          healthPath: ep.healthPath || rec.spec.health_path || '/health',
          discoveryMethod: ep.discoveryMethod || 'declared',
          publicPathPrefixes: ep.publicPathPrefixes || ep.public_path_prefixes || [],
          verified,
          healthStatus: verified ? 'healthy' : 'unhealthy',
          lastError: probe?.error || null,
        }).catch(() => null);
        const regEndpointId = reg?.endpoint_id || reg?.endpoint?.endpoint_id;
        if (regEndpointId) {
          rec.registeredEndpointIds.push({
            endpointId: regEndpointId,
            protocol: ep.protocol || 'http',
            localHost: ep.localHost || '127.0.0.1',
            localPort: ep.localPort,
            healthPath: ep.healthPath || rec.spec.health_path || '/health',
          });
        }
      }
      rec.healthStatus = verified ? 'healthy' : 'unhealthy';
    }
  }

  async function spawnPersistentApp(rec) {
    const effective = typeof getEffectiveConfig === 'function' ? getEffectiveConfig() : null;
    const hostingPolicy = effective?.appHostingPolicy || { enabled: true, deniedEnvKeys: [], allowAutoRestart: true, maxRestartsPerWindow: 5, restartWindowSeconds: 300 };

    const vaultBindings = extractVaultBindingsFromAppRow(rec.spec);
    let brokeredVaultEnv = {};
    if (vaultBindings.length > 0 && typeof resolveAppVaultEnv === 'function') {
      try {
        const brokerRes = await resolveAppVaultEnv(rec.spec.instance_id);
        if (brokerRes && brokerRes.ok && brokerRes.env && typeof brokerRes.env === 'object') {
          brokeredVaultEnv = brokerRes.env;
          const resolvedCount = Array.isArray(brokerRes.bindings)
            ? brokerRes.bindings.filter((b) => b.status === 'resolved').length
            : Object.keys(brokeredVaultEnv).length;
          const missingList = Array.isArray(brokerRes.bindings)
            ? brokerRes.bindings.filter((b) => b.status === 'missing').map((b) => b.provider)
            : [];
          pushLog(
            rec,
            'stdout',
            `[atax-vault] brokered ${resolvedCount}/${vaultBindings.length} Vault binding(s) in-memory` +
              (missingList.length > 0 ? ` (pending in Vault: ${missingList.join(', ')})` : '') +
              '\n'
          );
        } else if (brokerRes && brokerRes.error) {
          pushLog(rec, 'stderr', `[atax-vault] ${brokerRes.error}\n`);
          if (vaultBindings.some((b) => b.required)) {
            rec.state = 'failed';
            rec.lastError = brokerRes.error;
            await flushState(rec);
            return;
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        pushLog(rec, 'stderr', `[atax-vault] credential broker fetch failed: ${msg}\n`);
        if (vaultBindings.some((b) => b.required)) {
          rec.state = 'failed';
          rec.lastError = `Vault credential broker failed: ${msg}`;
          await flushState(rec);
          return;
        }
      }
    }

    const appEnv = buildIsolatedAppEnv(
      {
        ...stripInternalAppEnvKeys(rec.spec.env || {}),
        ...brokeredVaultEnv,
        ...(rec.spec.port ? { PORT: String(rec.spec.port) } : {}),
        HOST: '127.0.0.1',
      },
      hostEnv,
      hostingPolicy.deniedEnvKeys || []
    );

    const runCwd = rec.spec.working_subdir
      ? path.resolve(rec.appDir, rec.spec.working_subdir)
      : rec.appDir;

    rec.state = 'starting';
    rec.intentionalStop = false;
    rec.lastError = null;
    await flushState(rec);

    const child = spawn(rec.spec.start_cmd, [], {
      cwd: runCwd,
      shell: true,
      detached: process.platform !== 'win32',
      env: appEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    rec.child = child;

    child.stdout.on('data', (chunk) => pushLog(rec, 'stdout', chunk.toString()));
    child.stderr.on('data', (chunk) => pushLog(rec, 'stderr', chunk.toString()));

    child.on('close', async (code, signal) => {
      rec.child = null;
      rec.lastExitCode = code ?? (signal ? 143 : 1);

      if (rec.intentionalStop || shuttingDown || rec.spec.desired_state !== 'running') {
        rec.state = 'stopped';
        rec.healthStatus = 'stopped';
        await flushState(rec);
        return;
      }

      // Unexpected crash — apply bounded restart window
      const now = Date.now();
      const windowMs = (hostingPolicy.restartWindowSeconds || 300) * 1000;
      rec.crashTimestamps = rec.crashTimestamps.filter((ts) => now - ts <= windowMs);
      rec.crashTimestamps.push(now);
      rec.restartCount += 1;
      rec.lastError = `Process exited unexpectedly (code=${rec.lastExitCode}, signal=${signal || 'none'})`;
      pushLog(rec, 'stderr', `${rec.lastError}\n`);

      if (typeof deregisterEndpoints === 'function') {
        await deregisterEndpoints(rec.spec.instance_id).catch(() => {});
      }

      if (hostingPolicy.allowAutoRestart !== false && rec.crashTimestamps.length <= (hostingPolicy.maxRestartsPerWindow ?? 5)) {
        const backoffMs = Math.min(1000 * rec.crashTimestamps.length, 10_000);
        rec.state = 'starting';
        rec.healthStatus = 'unhealthy';
        await flushState(rec);
        rec.restartTimer = setTimeout(() => {
          rec.restartTimer = null;
          if (!shuttingDown && rec.spec.desired_state === 'running') {
            spawnPersistentApp(rec).catch(() => {});
          }
        }, backoffMs);
        rec.restartTimer.unref?.();
      } else {
        rec.state = 'failed';
        rec.healthStatus = 'unhealthy';
        await flushState(rec);
      }
    });

    await verifyAndRegisterEndpoints(rec);

    if (rec.child && rec.child.exitCode === null && !rec.intentionalStop) {
      rec.state = 'running';
      if (!rec.spec.port && (!rec.spec.declared_endpoints || rec.spec.declared_endpoints.length === 0)) {
        rec.healthStatus = 'healthy';
      }
      await flushState(rec, { healthChecked: true });
    }
  }

  async function provisionAndStart(rec) {
    const effective = typeof getEffectiveConfig === 'function' ? getEffectiveConfig() : null;
    const hostingPolicy = effective?.appHostingPolicy || { enabled: true, maxConcurrentApps: 5, deniedEnvKeys: [] };
    if (!hostingPolicy.enabled) {
      rec.state = 'failed';
      rec.lastError = 'Persistent application hosting is disabled by effective Remote policy';
      await flushState(rec);
      return;
    }

    const activeCount = Array.from(instances.values()).filter(
      (i) => i.spec.instance_id !== rec.spec.instance_id && ['provisioning', 'starting', 'running'].includes(i.state)
    ).length;
    if (activeCount >= (hostingPolicy.maxConcurrentApps ?? 5)) {
      rec.state = 'failed';
      rec.lastError = `Max concurrent apps limit (${hostingPolicy.maxConcurrentApps}) reached`;
      await flushState(rec);
      return;
    }

    rec.state = 'provisioning';
    rec.lastError = null;
    await flushState(rec);

    const isolatedEnv = buildIsolatedAppEnv(rec.spec.env || {}, hostEnv, hostingPolicy.deniedEnvKeys || []);
    fs.mkdirSync(path.dirname(rec.appDir), { recursive: true });

    const onLog = (stream, text) => pushLog(rec, stream, text);

    let gitAuth = null;
    if (typeof resolveGitAuth === 'function') {
      try {
        const resolved = await resolveGitAuth(rec.spec.repo_url);
        if (resolved && resolved.authenticated && resolved.host && resolved.extraHeader) {
          gitAuth = resolved;
        }
      } catch {
        gitAuth = null;
      }
    }
    const withGitAuth = (args) =>
      gitAuth ? ['-c', `http.${gitAuth.host}.extraheader=${gitAuth.extraHeader}`, ...args] : args;

    let code = 0;
    if (!fs.existsSync(path.join(rec.appDir, '.git'))) {
      code = await runCommandIsolated('git', withGitAuth(['clone', rec.spec.repo_url, rec.appDir]), path.dirname(rec.appDir), isolatedEnv, 300_000, onLog);
    } else {
      code = await runCommandIsolated('git', withGitAuth(['fetch', '--all', '--prune']), rec.appDir, isolatedEnv, 120_000, onLog);
    }
    if (code === 0) {
      code = await runCommandIsolated('git', ['checkout', rec.spec.ref || 'main'], rec.appDir, isolatedEnv, 60_000, onLog);
    }
    if (code === 0) {
      await runCommandIsolated('git', withGitAuth(['pull', '--ff-only']), rec.appDir, isolatedEnv, 120_000, onLog);
    }
    if (code !== 0) {
      rec.state = 'failed';
      rec.lastError = 'Repository checkout/update failed';
      await flushState(rec);
      return;
    }

    const workDir = rec.spec.working_subdir
      ? path.resolve(rec.appDir, rec.spec.working_subdir)
      : rec.appDir;

    if (rec.spec.install_cmd) {
      const installCode = await runCommandIsolated(rec.spec.install_cmd, [], workDir, isolatedEnv, 600_000, onLog, true);
      if (installCode !== 0) {
        rec.state = 'failed';
        rec.lastError = `Dependency install failed with exit code ${installCode}`;
        await flushState(rec);
        return;
      }
    }

    if (rec.spec.build_cmd) {
      const buildCode = await runCommandIsolated(rec.spec.build_cmd, [], workDir, isolatedEnv, 600_000, onLog, true);
      if (buildCode !== 0) {
        rec.state = 'failed';
        rec.lastError = `Build step failed with exit code ${buildCode}`;
        await flushState(rec);
        return;
      }
    }

    await spawnPersistentApp(rec);
  }

  async function reconcileInstance(spec) {
    const id = spec.instance_id;
    let rec = instances.get(id);

    if (spec.desired_state === 'removed') {
      if (rec) {
        rec.spec = spec;
        rec.state = 'stopping';
        await flushState(rec);
        await stopChildProcess(rec);
        if (typeof deregisterEndpoints === 'function') {
          await deregisterEndpoints(id).catch(() => {});
        }
        try { fs.rmSync(rec.appDir, { recursive: true, force: true }); } catch {}
        rec.state = 'stopped';
        rec.healthStatus = 'stopped';
        await flushState(rec);
        instances.delete(id);
        persistLocalState();
      }
      return;
    }

    if (!rec) {
      rec = {
        spec,
        appDir: resolveSafeAppDir(appsRoot, spec.app_id, id),
        state: 'stopped',
        child: null,
        intentionalStop: false,
        restartCount: 0,
        crashTimestamps: [],
        restartTimer: null,
        lastExitCode: null,
        lastError: null,
        healthStatus: 'unknown',
        logs: [],
        pendingLogs: [],
        registeredEndpointIds: [],
        appliedDeployRevision: 0,
      };
      instances.set(id, rec);
    }

    const deployChanged = Number(spec.deploy_revision || 1) !== rec.appliedDeployRevision;
    rec.spec = spec;

    if (spec.desired_state === 'stopped') {
      if (rec.child || rec.state !== 'stopped') {
        rec.state = 'stopping';
        await flushState(rec);
        await stopChildProcess(rec);
        if (typeof deregisterEndpoints === 'function') {
          await deregisterEndpoints(id).catch(() => {});
        }
        rec.state = 'stopped';
        rec.healthStatus = 'stopped';
        await flushState(rec);
      }
      return;
    }

    if (spec.desired_state === 'running') {
      if (deployChanged || (!rec.child && rec.state !== 'failed' && rec.state !== 'provisioning')) {
        if (rec.child) {
          rec.state = 'stopping';
          await flushState(rec);
          await stopChildProcess(rec);
        }
        rec.appliedDeployRevision = Number(spec.deploy_revision || 1);
        rec.crashTimestamps = [];
        await provisionAndStart(rec);
      }
    }
  }

  async function reconcileAll(desiredSpecs) {
    for (const spec of Array.isArray(desiredSpecs) ? desiredSpecs : []) {
      await reconcileInstance(spec);
    }
  }

  async function runHealthChecks() {
    for (const rec of instances.values()) {
      if (rec.state !== 'running') continue;
      for (const ep of rec.registeredEndpointIds) {
        const probe = await probeLocalEndpoint({
          protocol: ep.protocol,
          localHost: ep.localHost,
          localPort: ep.localPort,
          healthPath: ep.healthPath,
          timeoutMs: 2000,
          fetcher,
        });
        const nextHealth = probe.healthy ? 'healthy' : 'unhealthy';
        const prevHealth = rec.healthStatus;
        rec.healthStatus = nextHealth;
        if (prevHealth !== nextHealth) {
          await flushState(rec, { healthChecked: true }).catch(() => {});
        }
        if (typeof updateEndpointHealth === 'function') {
          await updateEndpointHealth(ep.endpointId, {
            healthStatus: nextHealth,
            verified: probe.healthy,
            lastError: probe.error,
          }).catch(() => {});
        }
      }
    }
  }

  function startHealthLoop() {
    if (healthTimer) return;
    healthTimer = setInterval(() => {
      runHealthChecks().catch(() => {});
    }, healthIntervalMs);
    healthTimer.unref?.();
  }

  async function shutdownAll() {
    shuttingDown = true;
    if (healthTimer) {
      clearInterval(healthTimer);
      healthTimer = null;
    }
    for (const rec of instances.values()) {
      await stopChildProcess(rec);
      if (typeof deregisterEndpoints === 'function') {
        await deregisterEndpoints(rec.spec.instance_id).catch(() => {});
      }
      rec.state = 'stopped';
      rec.healthStatus = 'stopped';
      await flushState(rec);
    }
  }

  function readPersistedState() {
    return readJsonSafe(stateFile);
  }

  return {
    reconcileInstance,
    reconcileAll,
    runHealthChecks,
    startHealthLoop,
    shutdownAll,
    readPersistedState,
    getInstance: (id) => instances.get(id) || null,
    listInstances: () => Array.from(instances.values()),
  };
}
