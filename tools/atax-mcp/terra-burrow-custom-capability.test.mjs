import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test('inspect loadCustomCapabilities and invoke endpoint', () => {
  const svc = fs.readFileSync(path.join(__dirname, 'capability-workflow-service.mjs'), 'utf8').split('\n');
  for (let j = 530; j < 580; j++) {
    console.log(`[DIAG2] S${j + 1}: ${svc[j]}`);
  }
  const ct = fs.readFileSync(path.join(__dirname, 'capability-tools.mjs'), 'utf8').split('\n');
  for (let i = 0; i < ct.length; i++) {
    if (/atax_capability_endpoint_invoke/.test(ct[i])) {
      for (let j = Math.max(0, i - 2); j < Math.min(ct.length, i + 55); j++) {
        console.log(`[DIAG2] C${j + 1}: ${ct[j]}`);
      }
      break;
    }
  }
  assert.fail('diag2_done');
});
