/**
 * local-worker/macos-trust.mjs
 *
 * Honest capability, architecture, and macOS TCC/authorization inspection for ATAX Remote.
 * - Supports macOS Intel (x64) and Apple Silicon (arm64) as well as Linux.
 * - Never bypasses macOS security controls (TCC, SIP, Gatekeeper).
 * - Never assumes root grants Full Disk Access.
 * - Reports real effective capabilities and clear owner-approval remediation steps.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pingPrivilegedHelper } from './macos-privileged-helper.mjs';

export function detectInstalledTools(execFn = execFileSync) {
  const candidates = ['git', 'node', 'npm', 'pnpm', 'bun', 'python3', 'docker', 'codesign', 'plutil', 'launchctl', 'systemctl', 'apt-get', 'dpkg', 'snap', 'flatpak', 'notify-send', 'gtk-launch', 'gio', 'code', 'gh', 'curl'];
  const found = [];
  for (const bin of candidates) {
    try {
      const flag = bin === 'launchctl' ? ['help'] : bin === 'codesign' ? ['-h'] : bin === 'plutil' ? ['-help'] : ['--version'];
      execFn(bin, flag, { stdio: 'ignore', timeout: 2500 });
      found.push(bin);
    } catch (err) {
      // codesign -h and plutil -help may exit non-zero while still proving binary exists
      if (err && typeof err === 'object' && err.code !== 'ENOENT' && typeof err.status === 'number') {
        found.push(bin);
      }
    }
  }
  return found;
}

/**
 * Non-intrusive macOS Full Disk Access detection.
 * Checks read access to a TCC-protected user directory (e.g. ~/Library/Safari or
 * /Library/Application Support/com.apple.TCC/TCC.db) without modifying anything.
 */
export function detectMacOsFullDiskAccess({
  platform = process.platform,
  homeDir = os.homedir(),
  fsApi = fs,
} = {}) {
  if (platform !== 'darwin') return 'not_applicable';

  const probePaths = [
    path.join(homeDir, 'Library', 'Mail'),
    path.join(homeDir, 'Library', 'Safari'),
    '/Library/Application Support/com.apple.TCC/TCC.db',
  ];

  let sawEperm = false;
  for (const probe of probePaths) {
    try {
      fsApi.accessSync(probe, fs.constants.R_OK);
      const stat = fsApi.statSync(probe);
      if (stat.isDirectory()) {
        fsApi.readdirSync(probe);
      }
      return 'granted';
    } catch (err) {
      if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
        sawEperm = true;
      }
    }
  }
  return sawEperm ? 'denied' : 'unknown';
}

export function detectGuiUserSession({
  platform = process.platform,
  env = process.env,
  execFn = execFileSync,
} = {}) {
  if (platform === 'darwin') {
    if (env.TERM_PROGRAM || env.SSH_TTY === undefined) {
      try {
        const out = String(execFn('launchctl', ['managername'], { encoding: 'utf8', timeout: 2000 })).trim();
        if (out === 'Aqua') return true;
        if (out === 'Background' || out === 'System') return false;
      } catch {
        // Fallback when launchctl is unavailable in non-macOS test environments
      }
    }
    return Boolean(env.TERM_PROGRAM || env.Apple_PubSub_Socket_Render);
  }
  if (platform === 'linux') {
    if (env.DISPLAY || env.WAYLAND_DISPLAY) return true;
    try {
      if (fs.existsSync('/tmp/.X11-unix')) {
        const sockets = fs.readdirSync('/tmp/.X11-unix');
        if (sockets.some((s) => s.startsWith('X'))) return true;
      }
      const uid = typeof process.getuid === 'function' ? process.getuid() : null;
      if (uid !== null && fs.existsSync(`/run/user/${uid}/wayland-0`)) return true;
    } catch {
      // Ignore probe errors
    }
    return false;
  }
  return false;
}

export async function inspectMachineCapabilities({
  platform = process.platform,
  arch = process.arch,
  osRelease = os.release(),
  homeDir = os.homedir(),
  env = process.env,
  helperSocketPath = env.ATAX_HELPER_SOCKET || '/var/run/atax-remote-helper.sock',
  helperTokenFile = env.ATAX_HELPER_TOKEN_FILE || path.join(homeDir, '.atax-helper-token'),
  execFn = execFileSync,
  fsApi = fs,
} = {}) {
  const tools = detectInstalledTools(execFn);
  const fullDiskAccess = detectMacOsFullDiskAccess({ platform, homeDir, fsApi });
  const hasGuiSession = detectGuiUserSession({ platform, env, execFn });

  const helperInstalled = fsApi.existsSync(helperSocketPath);
  let helperReachable = false;
  let helperVersion = null;
  let helperError = null;

  if (helperInstalled && fsApi.existsSync(helperTokenFile)) {
    try {
      const token = fsApi.readFileSync(helperTokenFile, 'utf8').trim();
      const ping = await pingPrivilegedHelper({ socketPath: helperSocketPath, token, timeoutMs: 2000 });
      helperReachable = Boolean(ping?.ok);
      helperVersion = ping?.version || null;
    } catch (err) {
      helperError = err instanceof Error ? err.message : String(err);
    }
  }

  const macArchitecture = platform === 'darwin'
    ? (arch === 'arm64' ? 'apple_silicon' : arch === 'x64' ? 'intel_x64' : arch)
    : null;

  return {
    platform,
    arch,
    macArchitecture,
    osRelease,
    nodeVersion: process.version,
    cpus: os.cpus().length,
    tools,
    hasGuiSession,
    fullDiskAccess,
    helperInstalled,
    helperReachable,
    helperStatus: {
      installed: helperInstalled,
      reachable: helperReachable,
      socketPath: helperSocketPath,
      version: helperVersion,
      error: helperError,
    },
    inspectedAt: new Date().toISOString(),
  };
}
