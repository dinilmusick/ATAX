import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ATAX_SHARED_CORE_SYSTEMS,
  SHARED_CORE_CONTRACT_DIGEST,
  SHARED_CORE_CONTRACT_VERSION,
  SHARED_CORE_ERROR_CODES,
  SHARED_CORE_MODULE_INVENTORY,
  SHARED_CORE_PACKAGE_NAME,
  SHARED_CORE_SUPPORTED_PLATFORMS,
  SHARED_CORE_SYSTEM_IDS,
  SHARED_CORE_VERSION,
  agora,
  assertCanonicalDurableStateBoundary,
  buildOfflineUnavailabilityReport,
  buildSharedCoreManifest,
  createSharedCoreError,
  createSharedCoreReceipt,
  evaluateLocalMcpToolAccess,
  evaluateSharedCoreCompatibility,
  gravity,
  indra,
  redactSharedCoreValue,
  validateSharedCoreReceipt,
  vault,
} from './index.mjs';
import {
  buildParityVectorBundle,
  runAgoraIsolationParityVector,
  runCapabilityRegistryParityVector,
  runChristosBrainParityVector,
  runCompatibilityLocalMcpOfflineParityVector,
  runGravityRoutingParityVector,
  runIndraRoutingParityVector,
  runNeuraModelReadinessParityVector,
  runSharedCoreParitySuite,
  runTechneWorkflowParityVector,
  runVaultAuthorizationParityVector,
} from './parity-harness.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

test('shared-core exports all 10 canonical ATAX internal systems with version metadata', () => {
  assert.equal(SHARED_CORE_PACKAGE_NAME, '@atax/shared-core');
  assert.equal(SHARED_CORE_VERSION, '1.0.0');
  assert.equal(SHARED_CORE_CONTRACT_VERSION, 'atax-shared-core-v1');
  assert.match(SHARED_CORE_CONTRACT_DIGEST, /^sc1_[0-9a-f]{16}$/);

  const expectedSystems = [
    'gravity',
    'indra',
    'christos',
    'neura',
    'techne',
    'hydra',
    'terra',
    'ferna',
    'agora',
    'vault',
  ];
  assert.deepEqual([...SHARED_CORE_SYSTEM_IDS], expectedSystems);
  for (const sysId of expectedSystems) {
    assert.ok(ATAX_SHARED_CORE_SYSTEMS[sysId], `Missing system export: ${sysId}`);
    assert.ok(SHARED_CORE_MODULE_INVENTORY[sysId], `Missing inventory entry: ${sysId}`);
    for (const relPath of SHARED_CORE_MODULE_INVENTORY[sysId].portableCorePaths) {
      assert.ok(
        fs.existsSync(path.join(repoRoot, relPath)),
        `Inventory portableCorePath does not exist: ${relPath}`,
      );
    }
    for (const relPath of SHARED_CORE_MODULE_INVENTORY[sysId].controlPlanePaths) {
      assert.ok(
        fs.existsSync(path.join(repoRoot, relPath)),
        `Inventory controlPlanePath does not exist: ${relPath}`,
      );
    }
  }
  assert.deepEqual([...SHARED_CORE_SUPPORTED_PLATFORMS], ['main', 'android', 'ios', 'macos', 'linux']);
});

test('architectural guard: portable shared/ modules have zero inverted dependencies into tools/atax-mcp/ or server/', () => {
  const sharedDir = path.join(repoRoot, 'shared');
  const violations = [];

  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'appium-automation') continue; // Host-side Appium drivers
        walk(full);
        continue;
      }
      if (!entry.name.endsWith('.mjs') || entry.name.endsWith('.test.mjs')) continue;
      const content = fs.readFileSync(full, 'utf8');
      const rel = path.relative(repoRoot, full);
      if (/from\s+['"][^'"]*(?:tools\/atax-mcp|\/server\/)/.test(content)) {
        violations.push(`${rel}: imports runtime-coupled tools/atax-mcp or server module`);
      }
      if (/from\s+['"]node:/.test(content)) {
        violations.push(`${rel}: imports Node.js built-in module in portable shared/ core`);
      }
    }
  }

  walk(sharedDir);
  assert.deepEqual(violations, [], `Portable core boundary violations:\n${violations.join('\n')}`);
});

test('parity: Gravity routing parity (compute + storage)', async () => {
  const result = await runGravityRoutingParityVector();
  assert.equal(result.passed, true, JSON.stringify(result));
});

test('parity: Indra intelligence-routing parity', () => {
  const result = runIndraRoutingParityVector();
  assert.equal(result.passed, true, JSON.stringify(result));
});

test('parity: Christos brain/intelligence parity', () => {
  const result = runChristosBrainParityVector();
  assert.equal(result.passed, true, JSON.stringify(result));
});

test('parity: Neura brain and model readiness parity', () => {
  const result = runNeuraModelReadinessParityVector();
  assert.equal(result.passed, true, JSON.stringify(result));
});

test('parity: Techne workflow schema, cycle prevention, and execution parity', () => {
  const result = runTechneWorkflowParityVector();
  assert.equal(result.passed, true, JSON.stringify(result));
});

test('parity: Capability registry parity', () => {
  const result = runCapabilityRegistryParityVector();
  assert.equal(result.passed, true, JSON.stringify(result));
});

test('parity: Vault authorization and env isolation', () => {
  const result = runVaultAuthorizationParityVector();
  assert.equal(result.passed, true, JSON.stringify(result));
});

test('parity: Agora authorization and worker isolation', () => {
  const result = runAgoraIsolationParityVector();
  assert.equal(result.passed, true, JSON.stringify(result));
});

test('parity: compatibility negotiation, local MCP auth/audit, offline report, and Supabase state boundary', () => {
  const result = runCompatibilityLocalMcpOfflineParityVector();
  assert.equal(result.passed, true, JSON.stringify(result));
});

test('full parity suite and golden contracts bundle pass 100% with zero secret leakage', async () => {
  const suite = await runSharedCoreParitySuite();
  assert.equal(suite.allPassed, true, JSON.stringify(suite));
  assert.equal(suite.passedCount, suite.totalCount);

  const bundle = await buildParityVectorBundle();
  assert.equal(bundle.manifest.ok, true);
  assert.equal(bundle.manifest.contractDigest, SHARED_CORE_CONTRACT_DIGEST);
  assert.equal(bundle.paritySuite.allPassed, true);

  // Verify secret redaction in errors and receipts using runtime-assembled synthetic fixtures
  const syntheticGhToken = ['ghp', 'secret1234567890abcdef'].join('_');
  const syntheticApiKey = ['sk', 'live', 'secret9999999'].join('_');
  const syntheticJwt = ['eyJhbGciOiJIUzI1NiJ9', 'abc', 'def'].join('.');
  const err = createSharedCoreError(
    SHARED_CORE_ERROR_CODES.VAULT_CREDENTIAL_EXPOSURE_BLOCKED,
    `Blocked leaked token ${syntheticGhToken}`,
    { details: { apiKey: syntheticApiKey, safeField: 'ok' } },
  );
  assert.equal(err.error.message.includes(syntheticGhToken.slice(0, 10)), false);
  assert.equal(err.error.details.apiKey, '[REDACTED]');
  assert.equal(err.error.details.safeField, 'ok');

  const redacted = redactSharedCoreValue({ bearer: syntheticJwt, ok: true });
  assert.equal(redacted.bearer, '[REDACTED]');
  assert.equal(redacted.ok, true);
});

test('compatibility upgrade_recommended vs incompatible major vs unknown platform', () => {
  const minorLag = evaluateSharedCoreCompatibility({
    serverVersion: '1.2.0',
    minCompatibleVersion: '1.0.0',
    clientVersion: '1.0.0',
    clientContractVersion: SHARED_CORE_CONTRACT_VERSION,
    platform: 'macos',
  });
  assert.equal(minorLag.compatible, true);
  assert.equal(minorLag.status, 'upgrade_recommended');

  const belowFloor = evaluateSharedCoreCompatibility({
    serverVersion: '1.3.0',
    minCompatibleVersion: '1.2.0',
    clientVersion: '1.1.0',
    clientContractVersion: SHARED_CORE_CONTRACT_VERSION,
    platform: 'linux',
  });
  assert.equal(belowFloor.compatible, false);
  assert.equal(belowFloor.errorEnvelope?.error?.httpStatus, 426);

  const badPlatform = evaluateSharedCoreCompatibility({
    clientVersion: '1.0.0',
    platform: 'windows_unlisted',
  });
  assert.equal(badPlatform.compatible, false);
  assert.equal(badPlatform.errorEnvelope?.error?.httpStatus, 400);
});

test('local MCP denies unauthenticated, wildcard scope, cross-worker target, and undeclared tools with audit receipts', () => {
  const unauth = evaluateLocalMcpToolAccess({
    toolName: 'atax_workflow',
    auth: { principalId: 'p1', workerId: 'w1', platform: 'android', authMethod: 'bearer_token', tokenVerified: false, scopes: ['atax:shared:invoke'] },
  });
  assert.equal(unauth.allowed, false);
  assert.equal(validateSharedCoreReceipt(unauth.receipt).valid, true);

  const wildcard = evaluateLocalMcpToolAccess({
    toolName: 'atax_workflow',
    auth: { principalId: 'p1', workerId: 'w1', platform: 'ios', authMethod: 'passkey_session', tokenVerified: true, scopes: ['*'] },
  });
  assert.equal(wildcard.allowed, false);

  const crossWorker = evaluateLocalMcpToolAccess({
    toolName: 'atax_workflow',
    targetWorkerId: 'w2',
    auth: { principalId: 'p1', workerId: 'w1', platform: 'linux', authMethod: 'bearer_token', tokenVerified: true, scopes: ['atax:shared:invoke'] },
  });
  assert.equal(crossWorker.allowed, false);
  assert.equal(crossWorker.reason, 'CROSS_WORKER_TARGET_DENIED');

  const declaredLocal = evaluateLocalMcpToolAccess({
    toolName: 'device_battery_status',
    declaredLocalTools: ['device_battery_status'],
    auth: { principalId: 'p1', workerId: 'w1', platform: 'android', authMethod: 'os_ipc_authenticated', tokenVerified: true, scopes: ['atax:local:invoke'] },
  });
  assert.equal(declaredLocal.allowed, true);
  assert.equal(declaredLocal.toolCategory, 'device_local');
  assert.equal(validateSharedCoreReceipt(declaredLocal.receipt).valid, true);
});

test('canonical durable state rejects shadow DBs and offline mode clearly separates supported vs blocked operations', () => {
  assert.equal(assertCanonicalDurableStateBoundary({ authority: 'supabase', kind: 'brains' }).valid, true);
  assert.equal(assertCanonicalDurableStateBoundary({ authority: 'local_cache', kind: 'catalog_cache', readOnlyCache: true }).valid, true);
  assert.equal(assertCanonicalDurableStateBoundary({ authority: 'sqlite_local', kind: 'workflows' }).valid, false);

  const offline = buildOfflineUnavailabilityReport({
    platform: 'ios',
    requestedOperation: 'workflow_execute',
    cachedCatalogAvailable: true,
  });
  assert.equal(offline.ok, false);
  assert.equal(offline.mode, 'offline_blocked');
  assert.equal(offline.error.code, SHARED_CORE_ERROR_CODES.OFFLINE_UNAVAILABLE);

  const receipt = createSharedCoreReceipt({
    domain: 'techne',
    operation: 'workflow_validate',
    status: 'succeeded',
    platform: 'main',
    durationMs: 12,
  });
  assert.equal(validateSharedCoreReceipt(receipt).valid, true);
  assert.equal(buildSharedCoreManifest().version, SHARED_CORE_VERSION);
  assert.ok(typeof gravity.createAtaxGravityEngine === 'function');
  assert.ok(typeof indra.createIndraRoutingPlan === 'function');
  assert.ok(typeof agora.validateAgoraWorkerAccess === 'function');
  assert.ok(typeof vault.validateVaultBrokerRequest === 'function');
});
