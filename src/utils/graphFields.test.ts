import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assembleFieldsToJson,
  buildFieldHandleId,
  buildParentPortVariables,
  extractFieldPreviewValue,
  inferFieldsFromJsonValue,
  parseFieldHandleRole,
} from './graphFields';
import { createObjectVariable, getEncompassedScopeKey } from './graphAnnotations';

test('buildParentPortVariables exposes Get-only Input and Set-only Output for vision, goal, and task scopes', () => {
  assert.deepEqual(
    buildParentPortVariables({ navLevel: 'root', parentNode: { id: 'v1' } }),
    []
  );

  const visionScope = getEncompassedScopeKey('vision', 'v1');
  const existing = [
    createObjectVariable(
      visionScope,
      'vision',
      'v1',
      'Vision Input',
      'json',
      '{"repo":"atax","count":3}',
      0,
      0,
      { operation: 'get', variableKey: 'port:vision:v1:input', portBinding: 'input' }
    ),
  ];

  const visionPorts = buildParentPortVariables({
    navLevel: 'vision',
    parentNode: { id: 'v1', title: 'Alpha Vision', inputType: 'json', outputType: 'artifact' },
    existingVariables: existing,
  });

  assert.equal(visionPorts.length, 2);
  assert.equal(visionPorts[0].portBinding, 'input');
  assert.equal(visionPorts[0].valueType, 'json');
  assert.equal(visionPorts[0].value, '{"repo":"atax","count":3}');
  assert.equal(visionPorts[0].scopeKey, 'visions:vision:v1');
  assert.equal(visionPorts[1].portBinding, 'output');
  assert.equal(visionPorts[1].valueType, 'artifact');
  assert.equal(visionPorts[1].scopeKey, 'visions:vision:v1');

  const goalPorts = buildParentPortVariables({
    navLevel: 'goal',
    parentNode: { id: 'g1', title: 'Goal One', inputType: 'string', outputType: 'number' },
  });
  assert.equal(goalPorts[0].name, 'Goal Input');
  assert.equal(goalPorts[0].valueType, 'string');
  assert.equal(goalPorts[1].name, 'Goal Output');
  assert.equal(goalPorts[1].valueType, 'number');

  const taskPorts = buildParentPortVariables({
    navLevel: 'task',
    parentNode: { id: 't1', title: 'Task One', inputType: 'boolean', outputType: 'json' },
  });
  assert.equal(taskPorts[0].name, 'Task Input');
  assert.equal(taskPorts[1].name, 'Task Output');
  assert.equal(taskPorts[1].valueType, 'json');
});

test('inferFieldsFromJsonValue, buildFieldHandleId, extractFieldPreviewValue, and assembleFieldsToJson round-trip cleanly', () => {
  const inferred = inferFieldsFromJsonValue(
    '{"repo":"atax","retries":3,"verified":true,"meta":{"owner":"ops"}}',
    'json'
  );
  assert.equal(inferred.length, 4);
  assert.deepEqual(
    inferred.map((f) => [f.name, f.valueType]),
    [
      ['repo', 'string'],
      ['retries', 'number'],
      ['verified', 'boolean'],
      ['meta', 'json'],
    ]
  );

  const singleFallback = inferFieldsFromJsonValue('', 'string');
  assert.equal(singleFallback.length, 1);
  assert.equal(singleFallback[0].valueType, 'string');

  const outHandle = buildFieldHandleId('break_output', inferred[0].id, inferred[0].valueType);
  assert.equal(outHandle, `field-out.${inferred[0].id}:string`);
  assert.deepEqual(parseFieldHandleRole(`field-out.${inferred[0].id}`), {
    direction: 'break_output',
    fieldId: inferred[0].id,
  });

  const inHandle = buildFieldHandleId('break_input', 'fld_2', 'number');
  assert.equal(inHandle, 'field-in.fld_2:number');
  assert.deepEqual(parseFieldHandleRole('field-in.fld_2'), {
    direction: 'break_input',
    fieldId: 'fld_2',
  });

  const extracted = extractFieldPreviewValue(
    '{"repo":"atax","meta":{"owner":"ops"}}',
    'meta.owner'
  );
  assert.equal(extracted, 'ops');

  const assembled = assembleFieldsToJson(
    [
      { id: 'f1', name: 'summary', valueType: 'string' },
      { id: 'f2', name: 'count', valueType: 'number' },
      { id: 'f3', name: 'ok', valueType: 'boolean' },
    ],
    { f1: 'shipped', f2: '5', f3: 'true' }
  );
  assert.deepEqual(JSON.parse(assembled), { summary: 'shipped', count: 5, ok: true });
});
