#!/usr/bin/env node
/**
 * Build reproducible, versioned private release artifacts for @atax/shared-core.
 *
 * Outputs under dist/shared-core/ (never published to public npm, zero credentials):
 *   1. atax-shared-core-v<version>.tgz          — Portable zero-dependency ESM package
 *                                                 for JS/TS consumers (e.g. Linux Remote).
 *   2. atax-shared-core-contracts-v<version>.json — Machine-readable manifest, schemas,
 *                                                   error taxonomy, compatibility policy,
 *                                                   and golden parity vectors for native
 *                                                   Swift/Kotlin Remotes (Android, iOS, macOS).
 *   3. atax-shared-core-v<version>.sha256       — SHA-256 integrity checksums.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { SHARED_CORE_VERSION } from '../shared/core/version.mjs';
import { buildParityVectorBundle } from '../shared/core/parity-harness.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const outDir = path.join(repoRoot, 'dist', 'shared-core');
const stageDir = path.join(outDir, '.stage', 'package');

function sha256File(filePath) {
  const h = crypto.createHash('sha256');
  h.update(fs.readFileSync(filePath));
  return h.digest('hex');
}

function copyPortableSharedTree(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === 'appium-automation') continue; // Host-specific Appium drivers
    if (entry.name.endsWith('.test.mjs')) continue;
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyPortableSharedTree(srcPath, dstPath);
    } else if (entry.name.endsWith('.mjs') || entry.name.endsWith('.d.mts') || entry.name.endsWith('.d.ts') || entry.name === 'package.json') {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

async function main() {
  const bundle = await buildParityVectorBundle();
  if (!bundle.paritySuite.allPassed) {
    console.error('Refusing to build shared-core release: parity suite failed.');
    process.exit(1);
  }

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });

  // Copy portable shared/ into package/shared/
  copyPortableSharedTree(path.join(repoRoot, 'shared'), path.join(stageDir, 'shared'));

  // Write top-level package.json for tarball installation
  const corePkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'shared', 'core', 'package.json'), 'utf8'));
  const distExports = {};
  for (const [subpath, target] of Object.entries(corePkg.exports || {})) {
    if (typeof target === 'string') {
      distExports[subpath] = target.startsWith('../')
        ? `./shared/${target.slice(3)}`
        : `./shared/core/${target.slice(2)}`;
    } else if (target && typeof target === 'object') {
      distExports[subpath] = {
        types: `./shared/core/${target.types.slice(2)}`,
        default: `./shared/core/${target.default.slice(2)}`,
      };
    }
  }
  const distPkg = {
    ...corePkg,
    main: './shared/core/index.mjs',
    types: './shared/core/index.d.mts',
    exports: distExports,
  };
  fs.writeFileSync(path.join(stageDir, 'package.json'), `${JSON.stringify(distPkg, null, 2)}\n`, 'utf8');

  const contractsFile = path.join(outDir, `atax-shared-core-contracts-v${SHARED_CORE_VERSION}.json`);
  fs.writeFileSync(contractsFile, `${JSON.stringify(bundle, null, 2)}\n`, 'utf8');

  const tarballFile = path.join(outDir, `atax-shared-core-v${SHARED_CORE_VERSION}.tgz`);
  execFileSync('tar', ['-czf', tarballFile, '-C', path.join(outDir, '.stage'), 'package']);
  fs.rmSync(path.join(outDir, '.stage'), { recursive: true, force: true });

  const checksums = [
    `${sha256File(tarballFile)}  ${path.basename(tarballFile)}`,
    `${sha256File(contractsFile)}  ${path.basename(contractsFile)}`,
  ];
  const checksumFile = path.join(outDir, `atax-shared-core-v${SHARED_CORE_VERSION}.sha256`);
  fs.writeFileSync(checksumFile, `${checksums.join('\n')}\n`, 'utf8');

  console.log(
    JSON.stringify(
      {
        ok: true,
        version: SHARED_CORE_VERSION,
        contractDigest: bundle.manifest.contractDigest,
        parityPassed: `${bundle.paritySuite.passedCount}/${bundle.paritySuite.totalCount}`,
        artifacts: [
          path.relative(repoRoot, tarballFile),
          path.relative(repoRoot, contractsFile),
          path.relative(repoRoot, checksumFile),
        ],
      },
      null,
      2,
    ),
  );
}

await main();
