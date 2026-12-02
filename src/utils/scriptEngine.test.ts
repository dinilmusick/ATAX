import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_SCRIPT_LINES,
  executeSandboxedScript,
  validateScriptConstraints,
} from './scriptEngine';

test('executeSandboxedScript runs expressions, closures, array transforms, and captures console logs', () => {
  const res = executeSandboxedScript(`
    const items = [1, 2, 3, 4];
    const double = (n) => n * 2;
    const sum = items.map(double).reduce((acc, v) => acc + v, 0);
    console.log('sum:', sum);
    sum + 22;
  `);

  assert.equal(res.ok, true);
  assert.equal(res.value, 42);
  assert.equal(res.output, '42');
  assert.deepEqual(res.logs, ['sum: 20']);
  assert.equal(res.error, null);
});

test('executeSandboxedScript supports top-level return, destructuring, and try/catch', () => {
  const res = executeSandboxedScript(`
    const { a, b = 10 } = { a: 5 };
    let extra = 0;
    try {
      throw new Error('handled');
    } catch (err) {
      extra = err.message.length;
    }
    return { total: a + b + extra };
  `);

  assert.equal(res.ok, true);
  assert.deepEqual(res.value, { total: 22 });
  assert.equal(res.output, '{"total":22}');
});

test('executeSandboxedScript enforces step/loop limit and call depth limit', () => {
  const loopRes = executeSandboxedScript('while (true) {}', { maxSteps: 500 });
  assert.equal(loopRes.ok, false);
  assert.match(loopRes.error || '', /step limit exceeded/i);

  const depthRes = executeSandboxedScript('function f() { return f(); } f();', { maxCallDepth: 12 });
  assert.equal(depthRes.ok, false);
  assert.match(depthRes.error || '', /call stack depth exceeded/i);
});

test('executeSandboxedScript blocks prototype access and host globals', () => {
  const protoRes = executeSandboxedScript('const o = {}; o.__proto__.polluted = true;');
  assert.equal(protoRes.ok, false);
  assert.match(protoRes.error || '', /restricted property/i);

  const ctorRes = executeSandboxedScript('({}).constructor');
  assert.equal(ctorRes.ok, false);
  assert.match(ctorRes.error || '', /restricted property/i);

  const globalRes = executeSandboxedScript('process.env');
  assert.equal(globalRes.ok, false);
  assert.match(globalRes.error || '', /not defined/i);
});

test('executeSandboxedScript reports clean syntax errors without crashing', () => {
  const res = executeSandboxedScript('const broken = (1 + ;');
  assert.equal(res.ok, false);
  assert.match(res.error || '', /SyntaxError/i);
});

test('executeSandboxedScript enforces 200-line script limit', () => {
  assert.equal(MAX_SCRIPT_LINES, 200);

  const exactLines = Array.from({ length: 199 }, (_, i) => `// line ${i + 1}`).join('\n') + '\nreturn 200;';
  const okCheck = validateScriptConstraints(exactLines);
  assert.equal(okCheck.valid, true);
  assert.equal(okCheck.lineCount, 200);
  const okRes = executeSandboxedScript(exactLines);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.value, 200);

  const tooLong = Array.from({ length: 201 }, (_, i) => `const v${i} = ${i};`).join('\n');
  const failCheck = validateScriptConstraints(tooLong);
  assert.equal(failCheck.valid, false);
  assert.equal(failCheck.lineCount, 201);
  assert.match(failCheck.error || '', /200-line limit/i);

  const failRes = executeSandboxedScript(tooLong);
  assert.equal(failRes.ok, false);
  assert.match(failRes.error || '', /200-line limit/i);
});

test('executeSandboxedScript rejects imports, exports, and require calls while allowing words in strings/comments', () => {
  const staticImport = executeSandboxedScript(`import fs from 'node:fs';`);
  assert.equal(staticImport.ok, false);
  assert.match(staticImport.error || '', /imports are not allowed/i);

  const dynImport = executeSandboxedScript(`const m = import('./helper.js');`);
  assert.equal(dynImport.ok, false);
  assert.match(dynImport.error || '', /imports are not allowed/i);

  const exportStmt = executeSandboxedScript(`export const answer = 42;`);
  assert.equal(exportStmt.ok, false);
  assert.match(exportStmt.error || '', /exports are not supported/i);

  const reqCall = executeSandboxedScript(`const lodash = require('lodash');`);
  assert.equal(reqCall.ok, false);
  assert.match(reqCall.error || '', /require\(\) calls are not allowed/i);

  const commentAndString = executeSandboxedScript(`
    // Do not import external modules or require packages here
    const msg = "import fs from 'node:fs'; require('x')";
    msg.includes('import') && msg.includes('require');
  `);
  assert.equal(commentAndString.ok, true);
  assert.equal(commentAndString.value, true);

  const partialImport = validateScriptConstraints(`import fs from 'fs';\\`);
  assert.equal(partialImport.valid, false);
  assert.match(partialImport.error || '', /not allowed in the inbuilt JS sandbox/i);
});

