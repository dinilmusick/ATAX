/**
 * Repository-wide static guard preventing reintroduction of legacy routing paths.
 *
 * Ensures:
 * 1. `tools/atax-mcp/weighted-rotation.mjs` remains deleted.
 * 2. Zero production files import or call `weighted-rotation.mjs`,
 *    `selectWeightedAccount`, `rankWeightedAccounts`, or `routeComputeExecution`.
 * 3. Production routing entrypoints consume the canonical Gravity runtime
 *    (`shared/gravity/atax-runtime.mjs` / `gravity-resource-sources.mjs`).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');

function walkSourceFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSourceFiles(full, out);
    } else if (/\.(mjs|js|ts|mts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

test('legacy guard: weighted-rotation.mjs is deleted', () => {
  const legacyPath = path.join(REPO_ROOT, 'tools/atax-mcp/weighted-rotation.mjs');
  assert.equal(fs.existsSync(legacyPath), false, 'tools/atax-mcp/weighted-rotation.mjs must not exist');
});

test('legacy guard: zero production callers of weighted-rotation selectors or routeComputeExecution', () => {
  const roots = ['tools/atax-mcp', 'server', 'shared'].map((r) => path.join(REPO_ROOT, r));
  const files = roots.flatMap((r) => walkSourceFiles(r));
  const violations = [];

  for (const file of files) {
    const rel = path.relative(REPO_ROOT, file);
    const content = fs.readFileSync(file, 'utf8');

    if (/weighted-rotation\.mjs/.test(content)) {
      violations.push(`${rel}: references deleted weighted-rotation.mjs`);
    }
    if (/\b(selectWeightedAccount|rankWeightedAccounts)\b/.test(content)) {
      violations.push(`${rel}: references legacy weighted selector`);
    }
    if (/\brouteComputeExecution\b/.test(content)) {
      violations.push(`${rel}: references deleted legacy routeComputeExecution`);
    }
  }

  assert.deepEqual(violations, [], `Legacy routing regressions found:\n${violations.join('\n')}`);
});

test('legacy guard: production callers are wired to canonical shared/gravity/atax-runtime.mjs', () => {
  const requiredBindings = [
    ['tools/atax-mcp/inference-tools.mjs', /atax-runtime\.mjs/],
    ['tools/atax-mcp/compute-tools.mjs', /atax-runtime\.mjs/],
    ['tools/atax-mcp/app-runner-tools.mjs', /atax-runtime\.mjs/],
    ['tools/atax-mcp/gravity-remote-compute-pool.mjs', /atax-runtime\.mjs/],
    ['tools/atax-mcp/capability-artifact-dispatcher.mjs', /routeUnifiedComputeViaGravity/],
    ['tools/atax-mcp/unified-tools.mjs', /routeFernaComputeViaGravity/],
    ['server/supabaseVault.ts', /routeFernaComputeViaGravity/],
  ];

  for (const [rel, pattern] of requiredBindings) {
    const full = path.join(REPO_ROOT, rel);
    const content = fs.readFileSync(full, 'utf8');
    assert.match(content, pattern, `${rel} must route through canonical Gravity runtime`);
  }
});
