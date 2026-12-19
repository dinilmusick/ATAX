import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test('inspect custom capability wiring', () => {
  const worker = fs.readFileSync(path.join(__dirname, 'worker.mjs'), 'utf8').split('\n');
  for (let i = 50; i < worker.length; i++) {
    if (/createCapabilityWorkflowService|createWorkflowService|listCustomCapabilities|invokeCustomEndpoint/.test(worker[i])) {
      console.log(`[DIAG] === worker.mjs:${i + 1} ===`);
      for (let j = Math.max(0, i - 3); j < Math.min(worker.length, i + 45); j++) {
        console.log(`[DIAG] W${j + 1}: ${worker[j]}`);
      }
      i += 45;
    }
  }
  const svc = fs.readFileSync(path.join(__dirname, 'capability-workflow-service.mjs'), 'utf8').split('\n');
  for (let i = 0; i < svc.length; i++) {
    if (/listCustomCapabilities|invokeCustomEndpoint|loadCustom/.test(svc[i])) {
      console.log(`[DIAG] === svc.mjs:${i + 1} ===`);
      for (let j = Math.max(0, i - 2); j < Math.min(svc.length, i + 25); j++) {
        console.log(`[DIAG] S${j + 1}: ${svc[j]}`);
      }
      i += 25;
    }
  }
  assert.fail('diag_done');
});
