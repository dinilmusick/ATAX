/**
 * local-worker/native-app-manager.mjs
 *
 * Native macOS application management executed through the logged-in user session.
 * - Validates application identity, .app bundle path, bundle identifier, and code-signing identity
 * - Enforces effective remote nativeAppPolicy allowlist
 * - Uses macOS user-session `open` mechanism (never assumes root can launch GUI apps cleanly)
 * - Reports honestly when non-macOS, headless/no Aqua session, or TCC/Automation approval is required
 * - Never claims native applications expose an HTTP API
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

const ALLOWED_APP_PREFIXES = ['/Applications/', '/System/Applications/'];

export function isAllowedMacAppPath(appPath, homeDir = os.homedir()) {
  if (typeof appPath !== 'string' || !appPath.endsWith('.app')) return false;
  const resolved = path.resolve(appPath);
  if (resolved.includes('\0')) return false;
  const userAppsPrefix = path.resolve(homeDir, 'Applications') + '/';
  return (
    ALLOWED_APP_PREFIXES.some((prefix) => resolved.startsWith(prefix)) ||
    resolved.startsWith(userAppsPrefix)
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
      // Fallback: parse plain XML Info.plist if plutil is unavailable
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
    // codesign writes signature details to stderr even on exit 0; capture stderr if present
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

export async function launchNativeMacApp(request, {
  effectiveConfig,
  machineCapabilities,
  platform = process.platform,
  homeDir = os.homedir(),
  execFn = execFileSync,
  spawnFn = spawn,
  fsApi = fs,
} = {}) {
  if (platform !== 'darwin') {
    return {
      ok: false,
      status: 'unsupported_platform',
      error: `Native macOS application launching is unsupported on "${platform}".`,
      exposesHttpApi: false,
    };
  }

  const policy = effectiveConfig?.nativeAppPolicy;
  if (!policy?.enabled) {
    return {
      ok: false,
      status: 'denied_by_policy',
      error: 'Native macOS application management is disabled in effective Remote policy.',
      exposesHttpApi: false,
    };
  }

  if (!machineCapabilities?.hasGuiSession) {
    return {
      ok: false,
      status: 'requires_interactive_session',
      error: 'No logged-in macOS Aqua GUI user session is active; native app launch requires an interactive user session.',
      remediation: 'Run the ATAX Remote LaunchAgent inside the logged-in macOS user session.',
      exposesHttpApi: false,
    };
  }

  const allowlist = Array.isArray(policy.allowlist) ? policy.allowlist : [];
  const entry = allowlist.find(
    (item) =>
      (request.appId && item.appId === request.appId) ||
      (request.bundleId && item.bundleId === request.bundleId)
  );
  if (!entry) {
    return {
      ok: false,
      status: 'not_allowlisted',
      error: `Application "${request.appId || request.bundleId}" is not in the effective nativeAppPolicy allowlist.`,
      exposesHttpApi: false,
    };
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
