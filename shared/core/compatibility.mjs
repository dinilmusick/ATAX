/**
 * Canonical Shared-Core SemVer Compatibility, Upgrade, and Rollback Policy.
 *
 * Guarantees that Main ATAX and all four ATAX Remote apps never silently load
 * stale or incompatible internal implementations.
 */

import { createSharedCoreError, SHARED_CORE_ERROR_CODES } from './errors.mjs';
import {
  SHARED_CORE_CONTRACT_DIGEST,
  SHARED_CORE_CONTRACT_VERSION,
  SHARED_CORE_MIN_COMPATIBLE_VERSION,
  SHARED_CORE_SUPPORTED_PLATFORMS,
  SHARED_CORE_VERSION,
} from './version.mjs';

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

export function parseSemver(raw) {
  const match = String(raw || '').trim().match(SEMVER_RE);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] || null,
    normalized: `${match[1]}.${match[2]}.${match[3]}${match[4] ? `-${match[4]}` : ''}`,
  };
}

export function compareSemver(aRaw, bRaw) {
  const a = typeof aRaw === 'object' && aRaw !== null ? aRaw : parseSemver(aRaw);
  const b = typeof bRaw === 'object' && bRaw !== null ? bRaw : parseSemver(bRaw);
  if (!a || !b) {
    throw new Error(`Invalid SemVer comparison: "${aRaw}" vs "${bRaw}"`);
  }
  if (a.major !== b.major) return a.major > b.major ? 1 : -1;
  if (a.minor !== b.minor) return a.minor > b.minor ? 1 : -1;
  if (a.patch !== b.patch) return a.patch > b.patch ? 1 : -1;
  if (a.prerelease && !b.prerelease) return -1;
  if (!a.prerelease && b.prerelease) return 1;
  if (a.prerelease && b.prerelease) {
    return a.prerelease.localeCompare(b.prerelease);
  }
  return 0;
}

export const SHARED_CORE_COMPATIBILITY_POLICY = Object.freeze({
  contractVersion: SHARED_CORE_CONTRACT_VERSION,
  currentVersion: SHARED_CORE_VERSION,
  minCompatibleVersion: SHARED_CORE_MIN_COMPATIBLE_VERSION,
  semverRules: Object.freeze({
    major: 'Breaking contract/schema change; fail closed with HTTP 426 SHARED_CORE_INCOMPATIBLE_VERSION.',
    minor: 'Additive backward-compatible API/module expansion; compatible within same MAJOR with upgrade_recommended notice.',
    patch: 'Bug fixes and parity hardening; fully compatible within same MAJOR.',
  }),
  silentStaleFallbackAllowed: false,
  upgradePolicy: Object.freeze({
    order: Object.freeze(['main_control_plane_first', 'shared_core_release_tag', 'remote_ci_parity_gate', 'remote_app_rollout']),
    minSupportWindowMinorVersions: 2,
    deprecationNoticeDays: 30,
  }),
  rollbackPolicy: Object.freeze({
    strategy: 'immutable_release_pin_and_additive_schema',
    rules: Object.freeze([
      'Control-plane Supabase schema migrations MUST remain additive across at least one minor release so a rolled-back Remote or Worker remains readable.',
      'Each Remote repository pins an exact immutable shared-core version + SHA-256 digest and can revert cleanly to the previous tag without local database migration.',
      'Control-plane rollback reverts Worker/server deployment first; Remotes re-negotiate via GET /api/remote/core/manifest and POST /api/remote/core/compatibility.',
    ]),
  }),
});

/**
 * Evaluate compatibility between a Remote client and the canonical Main ATAX shared core.
 * Never silently allows an incompatible or stale client version.
 */
export function evaluateSharedCoreCompatibility(input = {}) {
  const serverVersion = String(input.serverVersion || SHARED_CORE_VERSION).trim();
  const minCompatibleVersion = String(input.minCompatibleVersion || SHARED_CORE_MIN_COMPATIBLE_VERSION).trim();
  const expectedContractVersion = String(input.expectedContractVersion || SHARED_CORE_CONTRACT_VERSION).trim();
  const clientVersion = String(input.clientVersion || '').trim();
  const clientContractVersion = input.clientContractVersion ? String(input.clientContractVersion).trim() : expectedContractVersion;
  const platform = String(input.platform || '').trim().toLowerCase();

  if (platform && !SHARED_CORE_SUPPORTED_PLATFORMS.includes(platform)) {
    return {
      compatible: false,
      status: 'incompatible',
      action: 'reject_unknown_platform',
      serverVersion,
      minCompatibleVersion,
      clientVersion: clientVersion || null,
      platform,
      contractDigest: SHARED_CORE_CONTRACT_DIGEST,
      errorEnvelope: createSharedCoreError(
        SHARED_CORE_ERROR_CODES.CONTRACT_VIOLATION,
        `Unsupported ATAX Remote platform "${platform}".`,
        { httpStatus: 400, domain: 'compatibility', details: { supportedPlatforms: SHARED_CORE_SUPPORTED_PLATFORMS } },
      ),
    };
  }

  const parsedClient = parseSemver(clientVersion);
  const parsedServer = parseSemver(serverVersion);
  const parsedMin = parseSemver(minCompatibleVersion);

  if (!parsedClient) {
    return {
      compatible: false,
      status: 'incompatible',
      action: 'upgrade_required',
      serverVersion,
      minCompatibleVersion,
      clientVersion: clientVersion || null,
      platform: platform || null,
      contractDigest: SHARED_CORE_CONTRACT_DIGEST,
      errorEnvelope: createSharedCoreError(
        SHARED_CORE_ERROR_CODES.INCOMPATIBLE_VERSION,
        `Missing or invalid client shared-core SemVer version "${clientVersion || 'empty'}".`,
        {
          httpStatus: 426,
          domain: 'compatibility',
          details: { serverVersion, minCompatibleVersion, expectedContractVersion },
          remediation: `Upgrade client to @atax/shared-core >= ${minCompatibleVersion} (${expectedContractVersion}).`,
        },
      ),
    };
  }

  if (clientContractVersion !== expectedContractVersion) {
    return {
      compatible: false,
      status: 'incompatible',
      action: 'upgrade_required',
      serverVersion,
      minCompatibleVersion,
      clientVersion: parsedClient.normalized,
      platform: platform || null,
      contractDigest: SHARED_CORE_CONTRACT_DIGEST,
      errorEnvelope: createSharedCoreError(
        SHARED_CORE_ERROR_CODES.INCOMPATIBLE_VERSION,
        `Contract version mismatch: client sent "${clientContractVersion}", server requires "${expectedContractVersion}".`,
        {
          httpStatus: 426,
          domain: 'compatibility',
          details: { clientContractVersion, expectedContractVersion, serverVersion, minCompatibleVersion },
          remediation: `Update client to contract "${expectedContractVersion}" (shared-core ${serverVersion}).`,
        },
      ),
    };
  }

  if (parsedClient.major !== parsedServer.major || compareSemver(parsedClient, parsedMin) < 0) {
    return {
      compatible: false,
      status: 'incompatible',
      action: parsedClient.major > parsedServer.major ? 'upgrade_control_plane_or_rollback_client' : 'upgrade_required',
      serverVersion: parsedServer.normalized,
      minCompatibleVersion: parsedMin.normalized,
      clientVersion: parsedClient.normalized,
      platform: platform || null,
      contractDigest: SHARED_CORE_CONTRACT_DIGEST,
      errorEnvelope: createSharedCoreError(
        SHARED_CORE_ERROR_CODES.INCOMPATIBLE_VERSION,
        `Client shared-core ${parsedClient.normalized} is incompatible with control plane ${parsedServer.normalized} (minimum supported: ${parsedMin.normalized}).`,
        {
          httpStatus: 426,
          domain: 'compatibility',
          details: {
            clientVersion: parsedClient.normalized,
            serverVersion: parsedServer.normalized,
            minCompatibleVersion: parsedMin.normalized,
            expectedContractVersion,
          },
          remediation:
            parsedClient.major > parsedServer.major
              ? `Control plane is on v${parsedServer.major}.x; upgrade Main ATAX or roll back client to v${parsedServer.major}.x.`
              : `Upgrade client to @atax/shared-core ${parsedServer.normalized} (minimum ${parsedMin.normalized}).`,
        },
      ),
    };
  }

  const cmpServer = compareSemver(parsedClient, parsedServer);
  const status = cmpServer < 0 ? 'upgrade_recommended' : 'compatible';

  return {
    compatible: true,
    status,
    action: status === 'upgrade_recommended' ? 'upgrade_recommended' : 'none',
    serverVersion: parsedServer.normalized,
    minCompatibleVersion: parsedMin.normalized,
    clientVersion: parsedClient.normalized,
    clientContractVersion,
    expectedContractVersion,
    platform: platform || null,
    contractDigest: SHARED_CORE_CONTRACT_DIGEST,
    errorEnvelope: null,
  };
}
