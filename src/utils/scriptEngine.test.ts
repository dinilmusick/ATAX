import test from 'node:test';
import assert from 'node:assert/strict';
import { executeSandboxedScript } from './scriptEngine';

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
