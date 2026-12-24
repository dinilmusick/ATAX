/**
 * Local Appium Server Lifecycle Manager.
 *
 * Security & Reliability invariants:
 *  - Default bind address is 127.0.0.1 (never 0.0.0.0 publicly).
 *  - Rejects non-loopback plaintext URLs.
 *  - Explicitly handles child-process 'error' events (missing executable never crashes worker).
 *  - Handles early exits, startup timeouts, clean restarts, and full shutdown cleanup.
 *  - Validates /status strictly (`data?.value?.ready === true`) and verifies target driver readiness.
 *  - Redacts tokens, passwords, and secrets from server stderr/stdout diagnostic tails.
 */

import { spawn as cpSpawn } from 'node:child_process';
import {
  AUTOMATION_DRIVERS,
  AutomationError,
  isLoopbackHost,
  validateAppiumEndpointUrl,
} from './appium-automation-contracts.mjs';

export function redactAppiumLog(text) {
  let out = String(text || '');
  // Redact Bearer / Basic authorization headers
  out = out.replace(/(authorization\s*[:=]\s*)(?:bearer|basic)\s+[^\s'",;]+/gi, '$1[REDACTED]');
  out = out.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/g, 'Bearer [REDACTED]');
  // Redact common secret key prefixes (ATAX worker tokens, GitHub, OpenAI, JWTs)
  out = out.replace(/\b(?:atw_|ghp_|gho_|ghs_|github_pat_|sk-[A-Za-z0-9_-]{10,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})[A-Za-z0-9._~+/=-]*/g, '[REDACTED]');
  // Redact key=value / "password":"..." patterns
  out = out.replace(/((?:password|passwd|secret|token|api[_-]?key|access[_-]?token)["']?\s*[:=]\s*["']?)([^"'\s,;}{]+)/gi, '$1[REDACTED]');
  return out;
}

export class AppiumServerLifecycle {
  constructor(options = {}) {
    this.host = options.host || '127.0.0.1';
    this.port = Number(options.port || 4723);
    this.basePath = options.basePath || '';
    this.authToken = options.authToken || null;
    this.relaxedSecurity = false; // Never enable relaxed security by default
    this.spawnFn = options.spawnFn || cpSpawn;
    this.fetchFn = options.fetchFn || fetch;
    this.process = null;
    this.lastStartOptions = null;
    this.endpointUrl = validateAppiumEndpointUrl(
      options.endpointUrl || `http://${this.host}:${this.port}${this.basePath}`
    );

    if (!isLoopbackHost(this.host) && !this.authToken) {
      throw new AutomationError(
        'SECURITY_VIOLATION',
        'Non-loopback Appium host requires explicit authToken and HTTPS termination.'
      );
    }
  }

  getHeaders() {
    const headers = { 'content-type': 'application/json' };
    if (this.authToken) {
      headers.authorization = `Bearer ${this.authToken}`;
    }
    return headers;
  }

  /**
   * Strict /status validation: requires HTTP 200 AND `data.value.ready === true`.
   */
  async checkHealth(timeoutMs = 3000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await this.fetchFn(`${this.endpointUrl}/status`, {
        method: 'GET',
        headers: this.getHeaders(),
        signal: controller.signal,
      });
      if (!res.ok) {
        return { healthy: false, status: res.status, error: `HTTP ${res.status}`, endpointUrl: this.endpointUrl };
      }
      let data;
      try {
        data = await res.json();
      } catch {
        return { healthy: false, error: 'Malformed JSON from Appium /status endpoint', endpointUrl: this.endpointUrl };
      }
      const ready = data?.value?.ready === true;
      return {
        healthy: ready,
        ready,
        build: data?.value?.build ?? null,
        message: data?.value?.message ?? null,
        endpointUrl: this.endpointUrl,
        ...(ready ? {} : { error: `Appium /status reported ready=${String(data?.value?.ready)}` }),
      };
    } catch (err) {
      return { healthy: false, ready: false, error: redactAppiumLog(String(err?.message || err)), endpointUrl: this.endpointUrl };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Verifies both Appium /status health AND that the requested target platform's
   * driver is installed and compatible in the host's discovered driver inventory.
   */
  async checkDriverReadiness(targetPlatform, { driverInventory = null, timeoutMs = 3000 } = {}) {
    const target = String(targetPlatform || '').trim().toLowerCase();
    const spec = AppiumServerLifecycle.getDriverSpec(target);
    const health = await this.checkHealth(timeoutMs);

    if (!driverInventory || typeof driverInventory !== 'object') {
      return {
        ready: false,
        serverHealthy: health.healthy,
        targetPlatform: target,
        driverKey: spec.driverKey,
        reason: 'Driver inventory was not provided; /status alone cannot prove driver readiness.',
        health,
      };
    }

    const entry = driverInventory.drivers?.[target] || null;
    if (!entry) {
      return {
        ready: false,
        serverHealthy: health.healthy,
        targetPlatform: target,
        driverKey: spec.driverKey,
        code: 'TARGET_UNAVAILABLE',
        reason: `Host "${driverInventory.hostPlatform || 'unknown'}" cannot run "${spec.driverKey}" for target "${target}".`,
        health,
      };
    }
    if (!entry.installed) {
      return {
        ready: false,
        serverHealthy: health.healthy,
        targetPlatform: target,
        driverKey: spec.driverKey,
        code: 'DRIVER_NOT_INSTALLED',
        reason: `Appium driver "${spec.driverKey}" is not installed in ${entry.appiumHome || 'APPIUM_HOME'}.`,
        installCommand: spec.installCommand,
        health,
      };
    }
    if (!entry.compatible) {
      return {
        ready: false,
        serverHealthy: health.healthy,
        targetPlatform: target,
        driverKey: spec.driverKey,
        code: 'DRIVER_INCOMPATIBLE',
        reason: (entry.compatibilityWarnings || []).join('; ') || `Driver "${spec.driverKey}@${entry.installedVersion}" is incompatible with Appium.`,
        health,
      };
    }
    if (entry.prerequisitesMet === false) {
      return {
        ready: false,
        serverHealthy: health.healthy,
        targetPlatform: target,
        driverKey: spec.driverKey,
        code: 'TARGET_UNAVAILABLE',
        reason: `Missing host prerequisites for "${target}": ${(entry.missingPrerequisites || []).join(', ')}`,
        missingPrerequisites: entry.missingPrerequisites || [],
        health,
      };
    }

    return {
      ready: Boolean(health.healthy),
      serverHealthy: health.healthy,
      targetPlatform: target,
      driverKey: spec.driverKey,
      driverVersion: entry.installedVersion,
      appiumVersion: driverInventory.appium?.version || health.build?.version || null,
      ...(health.healthy ? {} : { code: 'SERVER_UNAVAILABLE', reason: health.error || 'Appium server is not healthy' }),
      health,
    };
  }

  async start(options = {}) {
    const {
      appiumBin = 'appium',
      appiumHome = null,
      env = {},
      logPath = null,
      startupTimeoutMs = 15000,
      pollIntervalMs = 200,
      targetPlatform = null,
      driverInventory = null,
    } = options;
    this.lastStartOptions = { ...options };

    if (targetPlatform && driverInventory) {
      const readiness = await this.checkDriverReadiness(targetPlatform, { driverInventory, timeoutMs: 1200 });
      if (readiness.code && readiness.code !== 'SERVER_UNAVAILABLE') {
        throw new AutomationError(readiness.code, readiness.reason, {
          targetPlatform,
          driverKey: readiness.driverKey,
          missingPrerequisites: readiness.missingPrerequisites,
        });
      }
      if (readiness.serverHealthy && readiness.ready) {
        return { started: false, reused: true, endpointUrl: this.endpointUrl, driverReady: true };
      }
    } else {
      const existing = await this.checkHealth(1500);
      if (existing.healthy) {
        return { started: false, reused: true, endpointUrl: this.endpointUrl };
      }
    }

    const args = ['--address', this.host, '--port', String(this.port)];
    if (this.basePath) args.push('--base-path', this.basePath);
    if (logPath) args.push('--log', String(logPath));

    const spawnEnv = {
      ...process.env,
      ...env,
      ...(appiumHome ? { APPIUM_HOME: String(appiumHome) } : {}),
    };

    let outputTail = '';
    let spawnError = null;
    let exited = false;
    let exitCode = null;
    let exitSignal = null;

    let proc;
    try {
      proc = this.spawnFn(appiumBin, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: spawnEnv,
      });
    } catch (err) {
      throw new AutomationError(
        'SERVER_UNAVAILABLE',
        `Failed to spawn Appium executable "${appiumBin}": ${redactAppiumLog(err?.message || err)}`,
        { appiumBin, errno: err?.code || null }
      );
    }

    this.process = proc;

    proc.on('error', (err) => {
      spawnError = err;
      if (this.process === proc) this.process = null;
    });

    proc.on('exit', (code, signal) => {
      exited = true;
      exitCode = code;
      exitSignal = signal;
      if (this.process === proc) this.process = null;
    });

    proc.stderr?.on('data', (chunk) => {
      outputTail = redactAppiumLog((outputTail + chunk.toString()).slice(-4096));
    });
    proc.stdout?.on('data', (chunk) => {
      outputTail = redactAppiumLog((outputTail + chunk.toString()).slice(-4096));
    });

    const deadline = Date.now() + startupTimeoutMs;
    while (Date.now() < deadline) {
      if (spawnError) {
        await this.stop().catch(() => {});
        throw new AutomationError(
          'SERVER_UNAVAILABLE',
          `Failed to start Appium executable "${appiumBin}": ${redactAppiumLog(spawnError.message || spawnError)}`,
          { appiumBin, errno: spawnError.code || null }
        );
      }
      if (exited || proc.exitCode !== null) {
        const code = exitCode ?? proc.exitCode;
        this.process = null;
        throw new AutomationError(
          'SERVER_UNAVAILABLE',
          `Appium exited early (code=${code ?? 'null'}, signal=${exitSignal ?? 'none'})${outputTail ? `: ${outputTail.trim().slice(-600)}` : ''}`,
          { exitCode: code, exitSignal }
        );
      }
      const health = await this.checkHealth(Math.min(1000, Math.max(200, deadline - Date.now())));
      if (health.healthy) {
        return {
          started: true,
          reused: false,
          pid: proc.pid,
          endpointUrl: this.endpointUrl,
          build: health.build,
        };
      }
      await new Promise((r) => setTimeout(r, Math.min(pollIntervalMs, Math.max(25, deadline - Date.now()))));
    }

    await this.stop().catch(() => {});
    throw new AutomationError(
      'TIMEOUT',
      `Appium server did not become ready within ${startupTimeoutMs}ms${outputTail ? `: ${outputTail.trim().slice(-600)}` : ''}`,
      { startupTimeoutMs }
    );
  }

  async stop() {
    if (!this.process) return { stopped: true, wasRunning: false };
    const proc = this.process;
    this.process = null;
    if (proc.exitCode !== null || proc.killed) {
      return { stopped: true, wasRunning: false };
    }
    try {
      proc.kill('SIGTERM');
    } catch {
      return { stopped: true, wasRunning: false };
    }
    await new Promise((resolve) => {
      const t = setTimeout(() => {
        try { proc.kill('SIGKILL'); } catch {}
        resolve();
      }, 3000);
      if (typeof t.unref === 'function') t.unref();
      proc.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });
    return { stopped: true, wasRunning: true };
  }

  async restart(options = null) {
    await this.stop();
    return this.start(options || this.lastStartOptions || {});
  }

  static getDriverSpec(platform) {
    const spec = AUTOMATION_DRIVERS[String(platform || '').toLowerCase()];
    if (!spec) {
      throw new AutomationError('UNSUPPORTED_PLATFORM', `Unknown platform "${platform}"`);
    }
    return spec;
  }
}
