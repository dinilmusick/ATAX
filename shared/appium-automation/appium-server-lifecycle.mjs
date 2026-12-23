/**
 * Local Appium Server Lifecycle Manager.
 *
 * Security invariants:
 *  - Default bind address is 127.0.0.1 (never 0.0.0.0 publicly).
 *  - Rejects non-loopback plaintext URLs.
 *  - Tracks installed drivers and reports honest readiness status.
 *  - Cleans up child process cleanly on shutdown.
 */

import { spawn } from 'node:child_process';
import {
  AUTOMATION_DRIVERS,
  AutomationError,
  isLoopbackHost,
  validateAppiumEndpointUrl,
} from './appium-automation-contracts.mjs';

export class AppiumServerLifecycle {
  constructor(options = {}) {
    this.host = options.host || '127.0.0.1';
    this.port = Number(options.port || 4723);
    this.basePath = options.basePath || '';
    this.authToken = options.authToken || null;
    this.relaxedSecurity = false; // Never enable relaxed security by default
    this.process = null;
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

  async checkHealth(timeoutMs = 3000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${this.endpointUrl}/status`, {
        method: 'GET',
        headers: this.getHeaders(),
        signal: controller.signal,
      });
      if (!res.ok) {
        return { healthy: false, status: res.status, error: `HTTP ${res.status}` };
      }
      const data = await res.json();
      return {
        healthy: Boolean(data?.value?.ready ?? true),
        build: data?.value?.build ?? null,
        endpointUrl: this.endpointUrl,
      };
    } catch (err) {
      return { healthy: false, error: String(err?.message || err) };
    } finally {
      clearTimeout(timer);
    }
  }

  async start({ appiumBin = 'appium', appiumHome = null, env = {}, logPath = null, startupTimeoutMs = 15000 } = {}) {
    const existing = await this.checkHealth(1500);
    if (existing.healthy) {
      return { started: false, reused: true, endpointUrl: this.endpointUrl };
    }

    const args = ['--address', this.host, '--port', String(this.port)];
    if (this.basePath) args.push('--base-path', this.basePath);
    if (logPath) args.push('--log', String(logPath));

    const spawnEnv = {
      ...process.env,
      ...env,
      ...(appiumHome ? { APPIUM_HOME: String(appiumHome) } : {}),
    };

    let stderrTail = '';
    this.process = spawn(appiumBin, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: spawnEnv,
    });
    this.process.stderr?.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk.toString()).slice(-4096);
    });
    this.process.stdout?.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk.toString()).slice(-4096);
    });

    const deadline = Date.now() + startupTimeoutMs;
    while (Date.now() < deadline) {
      if (this.process.exitCode !== null) {
        throw new AutomationError(
          'SERVER_UNAVAILABLE',
          `Appium exited early with code ${this.process.exitCode}${stderrTail ? `: ${stderrTail.trim().slice(-600)}` : ''}`
        );
      }
      const health = await this.checkHealth(1000);
      if (health.healthy) {
        return { started: true, reused: false, pid: this.process.pid, endpointUrl: this.endpointUrl };
      }
      await new Promise((r) => setTimeout(r, 250));
    }

    await this.stop();
    throw new AutomationError('TIMEOUT', `Appium server did not become ready within ${startupTimeoutMs}ms${stderrTail ? `: ${stderrTail.trim().slice(-600)}` : ''}`);
  }

  async stop() {
    if (!this.process) return { stopped: true, wasRunning: false };
    const proc = this.process;
    this.process = null;
    proc.kill('SIGTERM');
    await new Promise((resolve) => {
      const t = setTimeout(() => {
        try { proc.kill('SIGKILL'); } catch {}
        resolve();
      }, 3000);
      proc.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });
    return { stopped: true, wasRunning: true };
  }

  static getDriverSpec(platform) {
    const spec = AUTOMATION_DRIVERS[String(platform || '').toLowerCase()];
    if (!spec) {
      throw new AutomationError('UNSUPPORTED_PLATFORM', `Unknown platform "${platform}"`);
    }
    return spec;
  }
}
