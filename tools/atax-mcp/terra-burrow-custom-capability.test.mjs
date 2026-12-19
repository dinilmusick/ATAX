import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test('inspect custom capability wiring in worker.mjs', () => {
  const worker = fs.readFileSync(path.join(__dirname, 'worker.mjs'), 'utf8').split('\n');
  const out = [];
  for (let i = 0; i < worker.length; i++) {
    if (/createCapabilityWorkflowService|listCustomCapabilities|invokeCustomEndpoint|createWorkflowService/.test(worker[i])) {
      out.push(`=== worker.mjs:${i + 1} ===`);
      for (let j = Math.max(0, i - 3); j < Math.min(worker.length, i + 70); j++) {
        out.push(`${j + 1}: ${worker[j]}`);
      }
      i += 65;
    }
  }
  assert.fail('DIAG_WORKER:\n' + out.join('\n').slice(0, 6000));
});
