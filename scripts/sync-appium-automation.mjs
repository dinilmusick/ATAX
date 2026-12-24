#!/usr/bin/env node
/**
 * scripts/sync-appium-automation.mjs
 *
 * Canonical source-of-truth parity check and sync utility between:
 *   - Canonical: dinilmusick/ATAX/shared/appium-automation/
 *   - Targets:   atax-remote-macos/runtime/appium-automation/
 *                atax-remote-linux/runtime/appium-automation/
 *
 * Usage:
 *   node scripts/sync-appium-automation.mjs --check --target ../atax-remote-macos/runtime/appium-automation
 *   node scripts/sync-appium-automation.mjs --sync  --target ../atax-remote-macos/runtime/appium-automation
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CANONICAL_DIR = path.resolve(__dirname, '..', 'shared', 'appium-automation');

export const CANONICAL_APPIUM_FILES = Object.freeze([
  'appium-automation-contracts.mjs',
  'appium-automation-engine.mjs',
  'appium-server-lifecycle.mjs',
  'appium-session-manager.mjs',
  'driver-adapters.mjs',
  'driver-provisioning.mjs',
  'legacy-android-adapter.mjs',
  'permission-checker.mjs',
  'target-discovery.mjs',
]);

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function checkParity(canonicalDir, targetDir) {
  const diffs = [];
  for (const rel of CANONICAL_APPIUM_FILES) {
    const src = path.join(canonicalDir, rel);
    const dst = path.join(targetDir, rel);
    if (!fs.existsSync(src)) {
      diffs.push({ file: rel, status: 'missing_in_canonical' });
      continue;
    }
    if (!fs.existsSync(dst)) {
      diffs.push({ file: rel, status: 'missing_in_target' });
      continue;
    }
    const h1 = sha256File(src);
    const h2 = sha256File(dst);
    if (h1 !== h2) {
      diffs.push({ file: rel, status: 'content_mismatch', canonicalSha256: h1, targetSha256: h2 });
    }
  }
  return { ok: diffs.length === 0, canonicalDir, targetDir, checkedFiles: CANONICAL_APPIUM_FILES.length, diffs };
}

export function syncFiles(canonicalDir, targetDir) {
  fs.mkdirSync(targetDir, { recursive: true });
  const copied = [];
  for (const rel of CANONICAL_APPIUM_FILES) {
    const src = path.join(canonicalDir, rel);
    const dst = path.join(targetDir, rel);
    fs.copyFileSync(src, dst);
    copied.push(rel);
  }
  return { ok: true, canonicalDir, targetDir, copied };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const mode = args.includes('--sync') ? 'sync' : 'check';
  const targetIdx = args.indexOf('--target');
  const targetDir = targetIdx >= 0 && args[targetIdx + 1] ? path.resolve(args[targetIdx + 1]) : null;
  const canonicalIdx = args.indexOf('--canonical');
  const canonicalDir = canonicalIdx >= 0 && args[canonicalIdx + 1] ? path.resolve(args[canonicalIdx + 1]) : DEFAULT_CANONICAL_DIR;

  if (!targetDir) {
    // Self-check canonical directory completeness
    const missing = CANONICAL_APPIUM_FILES.filter((f) => !fs.existsSync(path.join(canonicalDir, f)));
    console.log(JSON.stringify({ ok: missing.length === 0, canonicalDir, files: CANONICAL_APPIUM_FILES, missing }, null, 2));
    process.exit(missing.length === 0 ? 0 : 1);
  }

  const res = mode === 'sync' ? syncFiles(canonicalDir, targetDir) : checkParity(canonicalDir, targetDir);
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.ok ? 0 : 1);
}
