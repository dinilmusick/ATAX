/**
 * local-worker/native-app-manager.mjs
 *
 * Native desktop application management (macOS and Linux) executed through the
 * logged-in user session.
 * - macOS: validates .app bundle path, bundle identifier, and code-signing identity,
 *   and launches via user-session `open`.
 * - Linux: validates `.desktop` entries or allowed executable paths, and launches
 *   via `gio launch`, `gtk-launch`, or direct detached user-session spawn with DISPLAY/WAYLAND_DISPLAY.
 * - Enforces effective remote nativeAppPolicy allowlist (or `allowAnyInstalled` in `trusted_machine` mode).
 * - Never claims native applications expose an HTTP API.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

const ALLOWED_MAC_APP_PREFIXES = ['/Applications/', '/System/Applications/'];
const ALLOWED_LINUX_BIN_PREFIXES = ['/usr/bin/', '/usr/local/bin/', '/bin/', '/snap/bin/', '/opt/'];
const ALLOWED_LINUX_DESKTOP_DIRS = [
  '/usr/share/applications',
  '/usr/local/share/applications',
  '/var/lib/snapd/desktop/applications',
];

export function isAllowedMacAppPath(appPath, homeDir = os.homedir()) {
  if (typeof appPath !== 'string' || !appPath.endsWith('.app')) return false;
  const resolved = path.resolve(appPath);
  if (resolved.includes('\0')) return false;
  const userAppsPrefix = path.resolve(homeDir, 'Applications') + '/';
  return (
    ALLOWED_MAC_APP_PREFIXES.some((prefix) => resolved.startsWith(prefix)) ||
    resolved.startsWith(userAppsPrefix)
  );
}

export function isAllowedLinuxAppPath(appPath, homeDir = os.homedir()) {
  if (typeof appPath !== 'string' || !appPath.startsWith('/')) return false;
  const resolved = path.resolve(appPath);
  if (resolved.includes('\0')) return false;
  const userBinPrefix = path.resolve(homeDir, '.local', 'bin') + '/';
  const userDesktopPrefix = path.resolve(homeDir, '.local', 'share', 'applications') + '/';
  if (resolved.endsWith('.desktop')) {
    return (
      ALLOWED_LINUX_DESKTOP_DIRS.some((dir) => resolved.startsWith(`${dir}/`)) ||
      resolved.startsWith(userDesktopPrefix)
    );
  }
  return (
    ALLOWED_LINUX_BIN_PREFIXES.some((prefix) => resolved.startsWith(prefix)) ||
    resolved.startsWith(userBinPrefix)
  );
}

export function inspectMacAppBundle(appPath, { execFn = execFileSync, fsApi = fs } = {}) {
  const result = {
    exists: false,
    bundleId: null,
    codeSigned: false,
    teamId: null,
    authority: null,
    error: null,
  };
  if (!fsApi.existsSync(appPath)) {
    result.error = `Application bundle not found at ${appPath}`;
    return result;
  }
  result.exists = true;

  const infoPlist = path.join(appPath, 'Contents', 'Info.plist');
  if (fsApi.existsSync(infoPlist)) {
    try {
      const out = String(
        execFn('plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', infoPlist], {
          encoding: 'utf8',
          timeout: 3000,
        })
      ).trim();
      if (out) result.bundleId = out;
    } catch {
      try {
        const xml = fsApi.readFileSync(infoPlist, 'utf8');
        const m = xml.match(/<key>CFBundleIdentifier<\/key>\s*<string>([^<]+)<\/string>/);
        if (m) result.bundleId = m[1].trim();
      } catch {}
    }
  }

  try {
    const out = String(
      execFn('codesign', ['-dv', '--verbose=2', appPath], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 4000,
      })
    );
    result.codeSigned = true;
    const teamMatch = out.match(/TeamIdentifier=([A-Z0-9]+)/);
    if (teamMatch) result.teamId = teamMatch[1];
    const authMatch = out.match(/Authority=(.+)/);
    if (authMatch) result.authority = authMatch[1].trim();
  } catch (err) {
    const stderr = String(err?.stderr || '');
    if (stderr.includes('Identifier=') && !stderr.includes('code object is not signed')) {
      result.codeSigned = true;
      const teamMatch = stderr.match(/TeamIdentifier=([A-Z0-9]+)/);
      if (teamMatch) result.teamId = teamMatch[1];
      const authMatch = stderr.match(/Authority=(.+)/);
      if (authMatch) result.authority = authMatch[1].trim();
    } else {
      result.codeSigned = false;
    }
  }

  return result;
}

function parseDesktopEntry(filePath, fsApi = fs) {
  try {
    const content = fsApi.readFileSync(filePath, 'utf8');
    let inDesktopEntry = false;
    let name = null;
    let execCmd = null;
    let noDisplay = false;
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      if (line.startsWith('[')) {
        inDesktopEntry = line === '[Desktop Entry]';
        continue;
      }
      if (!inDesktopEntry) continue;
      if (line.startsWith('Name=') && !name) name = line.slice(5).trim();
      else if (line.startsWith('Exec=') && !execCmd) execCmd = line.slice(5).trim();
      else if (line.startsWith('NoDisplay=')) noDisplay = line.slice(10).trim().toLowerCase() === 'true';
    }
    return {
      desktopId: path.basename(filePath, '.desktop'),
      name: name || path.basename(filePath, '.desktop'),
      exec: execCmd,
      path: filePath,
      noDisplay,
    };
  } catch {
    return null;
  }
}

export function listInstalledLinuxApps({
  platform = process.platform,
  homeDir = os.homedir(),
  fsApi = fs,
  limit = 150,
} = {}) {
  if (platform !== 'linux') return [];
  const dirs = [
    ...ALLOWED_LINUX_DESKTOP_DIRS,
    path.resolve(homeDir, '.local', 'share', 'applications'),
  ];
  const seen = new Set();
  const apps = [];
  for (const dir of dirs) {
    if (!fsApi.existsSync(dir)) continue;
    let entries = [];
    try {
      entries = fsApi.readdirSync(dir);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.endsWith('.desktop')) continue;
      const fullPath = path.join(dir, entry);
      if (seen.has(fullPath)) continue;
      seen.add(fullPath);
      const parsed = parseDesktopEntry(fullPath, fsApi);
      if (!parsed || parsed.noDisplay) continue;
      apps.push({
        appId: parsed.desktopId,
        name: parsed.name,
        path: parsed.path,
        exec: parsed.exec || null,
        platform: 'linux',
      });
      if (apps.length >= limit) return apps;
    }
  }
  return apps;
}

export function listInstalledMacApps({
  platform = process.platform,
  homeDir = os.homedir(),
  execFn = execFileSync,
  fsApi = fs,
  limit = 100,
} = {}) {
  if (platform !== 'darwin') return [];
  const dirs = ['/Applications', '/System/Applications', path.resolve(homeDir, 'Applications')];
  const seen = new Set();
  const apps = [];
  for (const dir of dirs) {
    if (!fsApi.existsSync(dir)) continue;
    let entries = [];
    try {
      entries = fsApi.readdirSync(dir);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.endsWith('.app')) continue;
      const fullPath = path.join(dir, entry);
      if (seen.has(fullPath)) continue;
      seen.add(fullPath);
      const name = entry.slice(0, -4);
      const info = inspectMacAppBundle(fullPath, { execFn, fsApi });
      apps.push({
        name,
        path: fullPath,
        bundleId: info.bundleId || null,
        codeSigned: info.codeSigned,
        teamId: info.teamId || null,
        platform: 'darwin',
      });
      if (apps.length >= limit) return apps;
    }
  }
  return apps;
}

export function listInstalledDesktopApps(opts = {}) {
  const platform = opts.platform || process.platform;
  if (platform === 'darwin') return listInstalledMacApps(opts);
  if (platform === 'linux') return listInstalledLinuxApps(opts);
  return [];
}

function launchLinuxDesktopApp(request, {
  entry,
  homeDir,
  spawnFn,
  fsApi,
  env = process.env,
}) {
  const launchEnv = { ...env };
  if (!launchEnv.DISPLAY && !launchEnv.WAYLAND_DISPLAY) {
    launchEnv.DISPLAY = ':0';
  }
  const extraArgs = Array.isArray(request.args) ? request.args.slice(0, 16).map(String) : [];

  if (entry.path) {
    if (!isAllowedLinuxAppPath(entry.path, homeDir)) {
      return {
        ok: false,
        status: 'invalid_app_path',
        error: `Linux application path "${entry.path}" must reside inside standard system or user application/bin directories.`,
        exposesHttpApi: false,
      };
    }
    if (!fsApi.existsSync(entry.path)) {
      return {
        ok: false,
        status: 'not_found',
        error: `Linux application not found at ${entry.path}`,
        exposesHttpApi: false,
      };
    }
    try {
      if (entry.path.endsWith('.desktop')) {
        const child = spawnFn('gio', ['launch', entry.path, ...extraArgs], {
          env: launchEnv,
          stdio: 'ignore',
          detached: true,
        });
        child.unref?.();
        return {
          ok: true,
          status: 'launched',
          platform: 'linux',
          appId: entry.appId,
          name: entry.name,
          path: entry.path,
          exposesHttpApi: false,
          note: 'Launched via Linux user-session `gio launch`.',
        };
      }
      const child = spawnFn(entry.path, extraArgs, {
        env: launchEnv,
        stdio: 'ignore',
        detached: true,
      });
      child.unref?.();
      return {
        ok: true,
        status: 'launched',
        platform: 'linux',
        appId: entry.appId,
        name: entry.name,
        path: entry.path,
        exposesHttpApi: false,
        note: 'Launched directly in Linux user session.',
      };
    } catch (err) {
      return {
        ok: false,
        status: 'launch_failed',
        error: err instanceof Error ? err.message : String(err),
        exposesHttpApi: false,
      };
    }
  }

  // Launch by desktop ID via gtk-launch or direct command name
  const desktopTarget = String(entry.appId || entry.name || '').trim();
  try {
    const child = spawnFn('gtk-launch', [desktopTarget, ...extraArgs], {
      env: launchEnv,
      stdio: 'ignore',
      detached: true,
    });
    child.unref?.();
    return {
      ok: true,
      status: 'launched',
      platform: 'linux',
      appId: entry.appId,
      name: entry.name,
      path: null,
      exposesHttpApi: false,
      note: 'Launched via Linux user-session `gtk-launch`.',
    };
  } catch (err) {
    return {
      ok: false,
      status: 'launch_failed',
      error: err instanceof Error ? err.message : String(err),
      exposesHttpApi: false,
    };
  }
}

export async function launchNativeMacApp(request, {
  effectiveConfig,
  machineCapabilities,
  platform = process.platform,
  homeDir = os.homedir(),
  execFn = execFileSync,
  spawnFn = spawn,
  fsApi = fs,
  env = process.env,
} = {}) {
  if (platform !== 'darwin' && platform !== 'linux') {
    return {
      ok: false,
      status: 'unsupported_platform',
      error: `Native desktop application launching is unsupported on "${platform}".`,
      exposesHttpApi: false,
    };
  }

  const policy = effectiveConfig?.nativeAppPolicy;
  if (!policy?.enabled) {
    return {
      ok: false,
      status: 'denied_by_policy',
      error: 'Native desktop application management is disabled in effective Remote policy.',
      exposesHttpApi: false,
    };
  }

  if (!machineCapabilities?.hasGuiSession) {
    return {
      ok: false,
      status: 'requires_interactive_session',
      error: platform === 'linux'
        ? 'No active Linux X11/Wayland GUI session detected; native app launch requires an interactive desktop session.'
        : 'No logged-in macOS Aqua GUI user session is active; native app launch requires an interactive user session.',
      remediation: platform === 'linux'
        ? 'Run the ATAX Remote worker inside the logged-in desktop session with DISPLAY or WAYLAND_DISPLAY set.'
        : 'Run the ATAX Remote LaunchAgent inside the logged-in macOS user session.',
      exposesHttpApi: false,
    };
  }

  const allowlist = Array.isArray(policy.allowlist) ? policy.allowlist : [];
  let entry = allowlist.find(
    (item) =>
      (request.appId && item.appId === request.appId) ||
      (request.bundleId && item.bundleId === request.bundleId)
  );

  // When trusted_machine + allowAnyInstalled is enabled, resolve against installed apps directly
  if (!entry && policy.allowAnyInstalled && effectiveConfig?.accessMode === 'trusted_machine') {
    if (platform === 'linux') {
      const installed = listInstalledLinuxApps({ platform, homeDir, fsApi });
      const match = installed.find(
        (app) =>
          (request.appId && (app.appId === request.appId || app.name.toLowerCase() === String(request.appId).toLowerCase())) ||
          (request.path && app.path === request.path)
      );
      if (match) {
        entry = { appId: match.appId, name: match.name, path: match.path };
      } else if (request.path && isAllowedLinuxAppPath(request.path, homeDir)) {
        entry = {
          appId: request.appId || path.basename(request.path),
          name: request.appId || path.basename(request.path),
          path: request.path,
        };
      }
    } else if (platform === 'darwin') {
      const installed = listInstalledMacApps({ platform, homeDir, execFn, fsApi });
      const match = installed.find(
        (app) =>
          (request.bundleId && app.bundleId === request.bundleId) ||
          (request.appId && app.name.toLowerCase() === String(request.appId).toLowerCase())
      );
      if (match) {
        entry = {
          appId: request.appId || match.name,
          name: match.name,
          bundleId: match.bundleId,
          path: match.path,
          requireCodeSign: false,
        };
      }
    }
  }

  if (!entry) {
    return {
      ok: false,
      status: 'not_allowlisted',
      error: `Application "${request.appId || request.bundleId || request.path}" is not in the effective nativeAppPolicy allowlist.`,
      exposesHttpApi: false,
    };
  }

  if (platform === 'linux') {
    return launchLinuxDesktopApp(request, { entry, homeDir, spawnFn, fsApi, env });
  }

  let inspection = null;
  if (entry.path) {
    if (!isAllowedMacAppPath(entry.path, homeDir)) {
      return {
        ok: false,
        status: 'invalid_app_path',
        error: `Application path "${entry.path}" must reside inside /Applications, /System/Applications, or ~/Applications.`,
        exposesHttpApi: false,
      };
    }
    inspection = inspectMacAppBundle(entry.path, { execFn, fsApi });
    if (!inspection.exists) {
      return {
        ok: false,
        status: 'not_found',
        error: inspection.error,
        exposesHttpApi: false,
      };
    }
    if (entry.bundleId && inspection.bundleId && inspection.bundleId !== entry.bundleId) {
      return {
        ok: false,
        status: 'bundle_id_mismatch',
        error: `Bundle ID mismatch: expected "${entry.bundleId}", found "${inspection.bundleId}".`,
        exposesHttpApi: false,
      };
    }
    if (entry.requireCodeSign && !inspection.codeSigned) {
      return {
        ok: false,
        status: 'unsigned_application',
        error: `Refused to launch unsigned application at "${entry.path}" (requireCodeSign=true).`,
        exposesHttpApi: false,
      };
    }
    if (entry.teamId && inspection.teamId && inspection.teamId !== entry.teamId) {
      return {
        ok: false,
        status: 'team_id_mismatch',
        error: `Code-signing TeamIdentifier mismatch: expected "${entry.teamId}", found "${inspection.teamId}".`,
        exposesHttpApi: false,
      };
    }
  }

  const openArgs = entry.bundleId
    ? ['-b', entry.bundleId]
    : entry.path
      ? [entry.path]
      : ['-a', entry.name];

  if (Array.isArray(request.args) && request.args.length > 0) {
    openArgs.push('--args', ...request.args.slice(0, 16).map(String));
  }

  try {
    const child = spawnFn('open', openArgs, { stdio: 'ignore', detached: true });
    child.unref?.();
    return {
      ok: true,
      status: 'launched',
      platform: 'darwin',
      appId: entry.appId,
      name: entry.name,
      bundleId: inspection?.bundleId || entry.bundleId || null,
      path: entry.path || null,
      codeSigned: inspection?.codeSigned ?? null,
      teamId: inspection?.teamId ?? null,
      exposesHttpApi: false,
      note: 'Launched via macOS user-session `open`. Interactive or Automation/TCC permissions may still be prompted by macOS on first use.',
    };
  } catch (err) {
    return {
      ok: false,
      status: 'launch_failed',
      error: err instanceof Error ? err.message : String(err),
      exposesHttpApi: false,
    };
  }
}

export const launchNativeDesktopApp = launchNativeMacApp;
