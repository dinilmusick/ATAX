import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assembleFieldsToJson,
  buildFieldHandleId,
  buildParentPortVariables,
  createDefaultPortFields,
  extractFieldPreviewValue,
  inferFieldsFromJsonValue,
  isFieldNameDuplicate,
  isPortDefined,
  parseFieldHandleRole,
  removePortField,
  resolveLiveSchemaFieldsForVariable,
  syncFieldBreakFieldsWithSchema,
  upsertPortField,
} from './graphFields';
import { createObjectVariable, getEncompassedScopeKey } from './graphAnnotations';

test('isPortDefined strictly checks whether fields or non-any portType are present', () => {
  assert.equal(isPortDefined('any', []), false);
  assert.equal(isPortDefined(undefined, []), false);
  assert.equal(isPortDefined(null, []), false);
  assert.equal(isPortDefined('string', []), true);
  assert.equal(isPortDefined('json', []), true);
  assert.equal(isPortDefined('any', [{ id: 'f1', name: 'repo', valueType: 'string' }]), true);
});

test('buildParentPortVariables returns no ports when inputs and outputs are undefined, and only returns defined ports', () => {
  assert.deepEqual(
    buildParentPortVariables({ navLevel: 'root', parentNode: { id: 'v1' } }),
    []
  );

  // Both undefined (empty fields, 'any' type)
  assert.deepEqual(
    buildParentPortVariables({
      navLevel: 'vision',
      parentNode: { id: 'v0', title: 'Empty Vision', inputType: 'any', outputType: 'any', inputFields: [], outputFields: [] },
    }),
    []
  );

  // Only input defined
  const onlyInput = buildParentPortVariables({
    navLevel: 'goal',
    parentNode: { id: 'g0', title: 'Input Only Goal', inputType: 'string', outputType: 'any', inputFields: [], outputFields: [] },
  });
  assert.equal(onlyInput.length, 1);
  assert.equal(onlyInput[0].portBinding, 'input');
  assert.equal(onlyInput[0].name, 'Goal Input');

  // Only output defined via fields
  const onlyOutput = buildParentPortVariables({
    navLevel: 'task',
    parentNode: {
      id: 't0',
      title: 'Output Only Task',
      inputType: 'any',
      inputFields: [],
      outputFields: [{ id: 'f1', name: 'result', valueType: 'string' }],
    },
  });
  assert.equal(onlyOutput.length, 1);
  assert.equal(onlyOutput[0].portBinding, 'output');
  assert.equal(onlyOutput[0].name, 'Task Output');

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

test('resolveLiveSchemaFieldsForVariable prefers live parent port fields over stale spawned Getter/Setter copies', () => {
  const visionScope = getEncompassedScopeKey('vision', 'v-live');
  const staleGetter = createObjectVariable(
    visionScope,
    'vision',
    'v-live',
    'Vision Input',
    'any',
    '',
    100,
    100,
    {
      operation: 'get',
      variableKey: 'port:vision:v-live:input',
      portBinding: 'input',
      schemaFields: [],
    }
  );
  const livePortDef = createObjectVariable(
    visionScope,
    'vision',
    'v-live',
    'Vision Input',
    'json',
    '',
    0,
    0,
    {
      operation: 'definition',
      variableKey: 'port:vision:v-live:input',
      portBinding: 'input',
      schemaFields: [
        { id: 'fld_repo', name: 'repo', valueType: 'string' },
        { id: 'fld_pr', name: 'pr_number', valueType: 'number' },
      ],
    }
  );

  const resolved = resolveLiveSchemaFieldsForVariable({
    nodeId: staleGetter.id,
    allVariables: [staleGetter],
    availableVariables: [livePortDef],
  });

  assert.equal(resolved.isParentPort, true);
  assert.equal(resolved.valueType, 'json');
  assert.deepEqual(
    resolved.schemaFields.map((f) => [f.id, f.name, f.valueType]),
    [
      ['fld_repo', 'repo', 'string'],
      ['fld_pr', 'pr_number', 'number'],
    ]
  );
});

test('upsertPortField, removePortField, isFieldNameDuplicate, and syncFieldBreakFieldsWithSchema maintain consistent schemas', () => {
  let fields = upsertPortField([], { name: 'repo_url', valueType: 'string' });
  fields = upsertPortField(fields, { name: 'max_retries', valueType: 'number' });
  assert.equal(fields.length, 2);
  assert.equal(isFieldNameDuplicate(fields, 'REPO_URL'), true);
  assert.equal(isFieldNameDuplicate(fields, 'REPO_URL', fields[0].id), false);

  const edited = upsertPortField(fields, {
    fieldId: fields[1].id,
    name: 'retry_limit',
    valueType: 'number',
  });
  assert.equal(edited[1].name, 'retry_limit');

  const synced = syncFieldBreakFieldsWithSchema(
    [
      { id: fields[0].id, name: 'repo_url', valueType: 'string' },
      { id: fields[1].id, name: 'max_retries', valueType: 'string' },
      { id: 'fld_deleted', name: 'stale', valueType: 'boolean' },
    ],
    edited
  );
  assert.deepEqual(
    synced.map((f) => [f.id, f.name, f.valueType]),
    [
      [fields[0].id, 'repo_url', 'string'],
      [fields[1].id, 'retry_limit', 'number'],
    ]
  );

  const afterRemove = removePortField(edited, fields[0].id);
  assert.equal(afterRemove.length, 1);
  assert.equal(afterRemove[0].name, 'retry_limit');
});

test('createDefaultPortFields creates default string fields for input and output handles', () => {
  const defaultIn = createDefaultPortFields('input');
  const defaultOut = createDefaultPortFields('output');
  assert.deepEqual(defaultIn, [{ id: 'fld_in_1', name: 'input', valueType: 'string' }]);
  assert.deepEqual(defaultOut, [{ id: 'fld_out_1', name: 'output', valueType: 'string' }]);
  assert.deepEqual(createDefaultPortFields('input', 'any'), [
    { id: 'fld_in_1', name: 'input', valueType: 'string' },
  ]);
  assert.deepEqual(createDefaultPortFields('output', 'number'), [
    { id: 'fld_out_1', name: 'output', valueType: 'number' },
  ]);
});

