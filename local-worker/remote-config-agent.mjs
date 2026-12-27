/**
 * local-worker/remote-config-agent.mjs
 *
 * Independent central configuration agent for ATAX Remote.
 * - Fetches/receives desired configuration revisions over the authenticated outbound channel
 * - Validates schema version and target workerId identity
 * - Evaluates requested permissions against local policy ceiling and detected OS/TCC capabilities
 * - Applies configuration atomically (tmp + rename) and retains last-known-good on failure
 * - Handles duplicate/out-of-order revisions idempotently and reconciles on restart/reconnect
 * - Preserves local CLI bootstrap/recovery policy precedence
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  defaultDesiredRemoteConfig,
  evaluateEffectiveConfiguration,
  validateDesiredRemoteConfig,
} from '../shared/atax-remote-contracts.mjs';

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

export function loadLocalPolicyCeiling(policyFilePath) {
  const raw = readJsonSafe(policyFilePath);
  if (!raw || typeof raw !== 'object') {
    return {
      allowTrustedMachine: false,
      allowAppHosting: true,
      allowNativeApps: false,
      allowEndpointExposure: true,
      allowPrivilegedHelper: false,
      hardDeniedDirs: [],
      hardDeniedNativeApps: [],
      maxConcurrentAppsCeiling: 10,
      allowedHelperOperationsCeiling: ['health_ping', 'diagnostics_collect'],
    };
  }
  return {
    allowTrustedMachine: Boolean(raw.allowTrustedMachine),
    allowAppHosting: raw.allowAppHosting !== false,
    allowNativeApps: Boolean(raw.allowNativeApps),
    allowEndpointExposure: raw.allowEndpointExposure !== false,
    allowPrivilegedHelper: Boolean(raw.allowPrivilegedHelper),
    hardDeniedDirs: Array.isArray(raw.hardDeniedDirs) ? raw.hardDeniedDirs.map(String) : [],
    hardDeniedNativeApps: Array.isArray(raw.hardDeniedNativeApps) ? raw.hardDeniedNativeApps.map(String) : [],
    maxConcurrentAppsCeiling: Number.isInteger(raw.maxConcurrentAppsCeiling) ? raw.maxConcurrentAppsCeiling : 10,
    allowedHelperOperationsCeiling: Array.isArray(raw.allowedHelperOperationsCeiling)
      ? raw.allowedHelperOperationsCeiling.map(String)
      : ['health_ping', 'diagnostics_collect'],
  };
}

export function saveLocalPolicyCeiling(policyFilePath, ceiling) {
  atomicWriteJson(policyFilePath, {
    ...ceiling,
    updatedAt: new Date().toISOString(),
  });
}

export function createRemoteConfigAgent({
  workerId,
  workspaceRoot,
  localPolicyFile,
  configStateFile = path.join(workspaceRoot, '.atax-remote-config.json'),
  lkgConfigFile = path.join(workspaceRoot, '.atax-remote-config.lkg.json'),
  inspectCapabilities,
  onConfigApplied = null,
}) {
  let activeState = readJsonSafe(configStateFile) || null;
  let lkgState = readJsonSafe(lkgConfigFile) || null;

  function getCurrentEffectiveConfig() {
    if (activeState?.effectiveConfig) return activeState.effectiveConfig;
    const fallback = defaultDesiredRemoteConfig(workerId, {
      revision: 0,
      workspaceRoots: [workspaceRoot],
    });
    const ceiling = loadLocalPolicyCeiling(localPolicyFile);
    const caps = typeof inspectCapabilities === 'function' ? inspectCapabilities() : {};
    return evaluateEffectiveConfiguration(fallback, ceiling, caps).effectiveConfig;
  }

  function getLastKnownGoodRevision() {
    return Number(lkgState?.appliedRevision || activeState?.lastKnownGoodRevision || 0);
  }

  function getAppliedRevision() {
    return Number(activeState?.appliedRevision || 0);
  }

  /**
   * Validates and atomically applies a desired config payload from the control plane.
   * Returns a structured effective-state report ready to POST to /api/remote/effective-state.
   */
  async function applyDesiredConfig(desiredPayload, { forceReconcile = false } = {}) {
    const ceiling = loadLocalPolicyCeiling(localPolicyFile);
    const machineCapabilities = typeof inspectCapabilities === 'function'
      ? await inspectCapabilities()
      : {};

    const incomingRevision = Number(desiredPayload?.revision || 0);
    const currentAppliedRevision = getAppliedRevision();

    // Idempotent duplicate / stale revision handling
    if (!forceReconcile && incomingRevision > 0 && incomingRevision < currentAppliedRevision) {
      return {
        skipped: true,
        reason: `Ignored stale revision ${incomingRevision} (current applied revision is ${currentAppliedRevision})`,
        report: {
          desiredRevision: incomingRevision,
          appliedRevision: currentAppliedRevision,
          lastKnownGoodRevision: getLastKnownGoodRevision(),
          applyStatus: 'applied',
          applyError: null,
          effectiveConfig: getCurrentEffectiveConfig(),
          machineCapabilities,
          permissionReport: activeState?.permissionReport || {},
          helperStatus: machineCapabilities.helperStatus || {},
        },
      };
    }

    if (!forceReconcile && incomingRevision > 0 && incomingRevision === currentAppliedRevision && activeState?.effectiveConfig) {
      return {
        skipped: true,
        reason: `Revision ${incomingRevision} already applied (idempotent no-op)`,
        report: {
          desiredRevision: incomingRevision,
          appliedRevision: currentAppliedRevision,
          lastKnownGoodRevision: getLastKnownGoodRevision(),
          applyStatus: 'applied',
          applyError: null,
          effectiveConfig: activeState.effectiveConfig,
          machineCapabilities,
          permissionReport: activeState.permissionReport || {},
          helperStatus: machineCapabilities.helperStatus || {},
        },
      };
    }

    // 1. Validate schema & target workerId identity
    const validated = validateDesiredRemoteConfig(desiredPayload, workerId);
    if (!validated.valid) {
      const errMsg = `Rejected invalid desired config: ${validated.errors.join('; ')}`;
      return {
        skipped: false,
        applied: false,
        retainedLastKnownGood: true,
        report: {
          desiredRevision: incomingRevision,
          appliedRevision: currentAppliedRevision,
          lastKnownGoodRevision: getLastKnownGoodRevision(),
          applyStatus: 'rejected',
          applyError: errMsg,
          effectiveConfig: getCurrentEffectiveConfig(),
          machineCapabilities,
          permissionReport: activeState?.permissionReport || {},
          helperStatus: machineCapabilities.helperStatus || {},
        },
      };
    }

    // 2. Evaluate against local machine ceiling & detected OS/TCC capabilities
    const { effectiveConfig, permissionReport } = evaluateEffectiveConfiguration(
      validated.config,
      ceiling,
      machineCapabilities
    );

    // Ensure the default workspace root is always present if none specified
    if (effectiveConfig.workspaceRoots.length === 0) {
      effectiveConfig.workspaceRoots = [workspaceRoot];
    }

    // 3. Apply atomically; retain last-known-good if onConfigApplied hook or write fails
    const previousActive = activeState;
    const nextState = {
      workerId,
      desiredRevision: validated.config.revision,
      appliedRevision: validated.config.revision,
      lastKnownGoodRevision: validated.config.revision,
      desiredConfig: validated.config,
      effectiveConfig,
      permissionReport,
      appliedAt: new Date().toISOString(),
    };

    try {
      if (typeof onConfigApplied === 'function') {
        await onConfigApplied(effectiveConfig, permissionReport);
      }
      atomicWriteJson(configStateFile, nextState);
      atomicWriteJson(lkgConfigFile, nextState);
      activeState = nextState;
      lkgState = nextState;

      return {
        skipped: false,
        applied: true,
        retainedLastKnownGood: false,
        report: {
          desiredRevision: validated.config.revision,
          appliedRevision: validated.config.revision,
          lastKnownGoodRevision: validated.config.revision,
          applyStatus: 'applied',
          applyError: null,
          effectiveConfig,
          machineCapabilities,
          permissionReport,
          helperStatus: machineCapabilities.helperStatus || {},
        },
      };
    } catch (err) {
      // Roll back in-memory state to last-known-good
      activeState = previousActive || lkgState;
      const errMsg = err instanceof Error ? err.message : String(err);
      return {
        skipped: false,
        applied: false,
        retainedLastKnownGood: true,
        report: {
          desiredRevision: validated.config.revision,
          appliedRevision: getAppliedRevision(),
          lastKnownGoodRevision: getLastKnownGoodRevision(),
          applyStatus: 'failed',
          applyError: `Atomic config apply failed (retained last-known-good rev ${getLastKnownGoodRevision()}): ${errMsg}`,
          effectiveConfig: getCurrentEffectiveConfig(),
          machineCapabilities,
          permissionReport: activeState?.permissionReport || permissionReport,
          helperStatus: machineCapabilities.helperStatus || {},
        },
      };
    }
  }

  return {
    getCurrentEffectiveConfig,
    getAppliedRevision,
    getLastKnownGoodRevision,
    applyDesiredConfig,
    getStateSnapshot: () => activeState,
  };
}
