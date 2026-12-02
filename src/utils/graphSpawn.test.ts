import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSpawnEdgeParams,
  filterCapabilitiesByQuery,
  filterWorkflowsByQuery,
  getCompatibleSpawnOptions,
  parseWorkflowAspectHandle,
} from './graphSpawn';
import { createObjectVariable, getEncompassedScopeKey } from './graphAnnotations';

test('getCompatibleSpawnOptions returns context-compatible sources when dragging from in-ctx:context', () => {
  const options = getCompatibleSpawnOptions({
    origin: {
      graphKind: 'visions',
      nodeId: 'vision-1',
      nodeType: 'visionNode',
      handleId: 'in-ctx:context',
      handleType: 'target',
    },
    navLevel: 'root',
  });

  const actionTypes = options.map((o) => o.actionType);
  assert.ok(actionTypes.includes('spawn_sticky'));
  assert.ok(actionTypes.includes('spawn_branching'));
  // Context input should NOT suggest incompatible domain nodes or variables directly
  assert.equal(actionTypes.includes('spawn_vision'), false);
  assert.equal(actionTypes.includes('spawn_var_get'), false);
});

test('getCompatibleSpawnOptions separates Agent Task and Human Task in goal scope and filters scoped variables by type', () => {
  const strVar = createObjectVariable(
    getEncompassedScopeKey('goal', 'goal-1'),
    'goal',
    'goal-1',
    'repo_branch',
    'string',
    'main',
    0,
    0,
    { operation: 'definition' }
  );
  const numVar = createObjectVariable(
    getEncompassedScopeKey('goal', 'goal-1'),
    'goal',
    'goal-1',
    'retry_count',
    'number',
    '3',
    0,
    0,
    { operation: 'definition' }
  );

  const fromTypedIn = getCompatibleSpawnOptions({
    origin: {
      graphKind: 'visions',
      nodeId: 'task-1',
      nodeType: 'taskNode',
      handleId: 'in-typed:string',
      handleType: 'target',
    },
    navLevel: 'goal',
    availableVariables: [strVar, numVar],
  });

  assert.ok(fromTypedIn.some((o) => o.actionType === 'spawn_agent_task'));
  assert.ok(fromTypedIn.some((o) => o.actionType === 'spawn_human_task'));
  assert.ok(fromTypedIn.some((o) => o.actionType === 'spawn_var_get' && o.variableName === 'repo_branch'));
  assert.equal(
    fromTypedIn.some((o) => o.actionType === 'spawn_var_get' && o.variableName === 'retry_count'),
    false
  );

  const fromTypedOut = getCompatibleSpawnOptions({
    origin: {
      graphKind: 'visions',
      nodeId: 'task-1',
      nodeType: 'taskNode',
      handleId: 'out-typed:number',
      handleType: 'source',
    },
    navLevel: 'goal',
    availableVariables: [strVar, numVar],
  });

  assert.ok(fromTypedOut.some((o) => o.actionType === 'spawn_var_set' && o.variableName === 'retry_count'));
  assert.equal(
    fromTypedOut.some((o) => o.actionType === 'spawn_var_set' && o.variableName === 'repo_branch'),
    false
  );
});

test('getCompatibleSpawnOptions supports systems and workflows graphs including aspect splitting', () => {
  const sysOptions = getCompatibleSpawnOptions({
    origin: {
      graphKind: 'systems',
      nodeId: 'sys-1',
      nodeType: 'systemNode',
      handleId: 's-right',
      handleType: 'source',
    },
    focusedSystemId: null,
  });
  assert.ok(sysOptions.some((o) => o.actionType === 'spawn_system'));
  assert.ok(sysOptions.some((o) => o.actionType === 'spawn_branching'));

  const subOptions = getCompatibleSpawnOptions({
    origin: {
      graphKind: 'systems',
      nodeId: 'sub-1',
      nodeType: 'subsystemNode',
      handleId: 't-left',
      handleType: 'target',
    },
    focusedSystemId: 'sys-1',
  });
  assert.ok(subOptions.some((o) => o.actionType === 'spawn_subsystem'));
  assert.ok(subOptions.some((o) => o.actionType === 'spawn_sticky'));

  assert.deepEqual(parseWorkflowAspectHandle('out:skills'), {
    direction: 'output',
    aspectKind: 'skills',
  });

  const wfOptions = getCompatibleSpawnOptions({
    origin: {
      graphKind: 'workflows',
      nodeId: 'wf-cap-1',
      nodeType: 'capabilityNode',
      handleId: 'out:skills',
      handleType: 'source',
    },
  });
  assert.equal(wfOptions[0].actionType, 'split_workflow_aspect');
  assert.ok(wfOptions.some((o) => o.actionType === 'spawn_workflow_capability'));
  assert.ok(wfOptions.some((o) => o.actionType === 'spawn_branching'));
});

test('buildSpawnEdgeParams wires source and target correctly regardless of drag direction', () => {
  const fromSource = buildSpawnEdgeParams(
    {
      graphKind: 'visions',
      nodeId: 'goal-1',
      nodeType: 'goalNode',
      handleId: 'out-typed:json',
      handleType: 'source',
    },
    'new-goal-2',
    { newNodeHandleId: 'in-typed:json', edgeLabel: 'json' }
  );
  assert.equal(fromSource.source, 'goal-1');
  assert.equal(fromSource.target, 'new-goal-2');
  assert.equal(fromSource.sourceHandle, 'out-typed:json');
  assert.equal(fromSource.targetHandle, 'in-typed:json');

  const fromTarget = buildSpawnEdgeParams(
    {
      graphKind: 'visions',
      nodeId: 'goal-1',
      nodeType: 'goalNode',
      handleId: 'in-ctx:context',
      handleType: 'target',
    },
    'sticky-9',
    { newNodeHandleId: 'out-ctx:context', edgeLabel: 'context' }
  );
  assert.equal(fromTarget.source, 'sticky-9');
  assert.equal(fromTarget.target, 'goal-1');
  assert.equal(fromTarget.sourceHandle, 'out-ctx:context');
  assert.equal(fromTarget.targetHandle, 'in-ctx:context');
});

test('getCompatibleSpawnOptions exposes break options on Getter/Setter handles and enforces Get-only/Set-only parent ports', () => {
  const parentIn = createObjectVariable(
    getEncompassedScopeKey('vision', 'v1'),
    'vision',
    'v1',
    'Vision Input',
    'json',
    '{"repo":"atax"}',
    0,
    0,
    { operation: 'definition', variableKey: 'port:vision:v1:input', portBinding: 'input' }
  );
  const parentOut = createObjectVariable(
    getEncompassedScopeKey('vision', 'v1'),
    'vision',
    'v1',
    'Vision Output',
    'json',
    '',
    0,
    0,
    { operation: 'definition', variableKey: 'port:vision:v1:output', portBinding: 'output' }
  );

  // Dragging from a Getter node's output handle offers Break Output Into Fields AND Set Parent Output, never Set Parent Input
  const fromGetterOut = getCompatibleSpawnOptions({
    origin: {
      graphKind: 'visions',
      nodeId: 'get-node-1',
      nodeType: 'objectVariableNode',
      handleId: 'get:json',
      handleType: 'source',
    },
    navLevel: 'vision',
    availableVariables: [parentIn, parentOut],
  });
  assert.equal(fromGetterOut[0].actionType, 'break_var_output');
  assert.ok(fromGetterOut.some((o) => o.actionType === 'spawn_var_set' && o.variableName === 'Vision Output'));
  assert.equal(fromGetterOut.some((o) => o.actionType === 'spawn_var_set' && o.variableName === 'Vision Input'), false);

  // Dragging from a Setter node's input handle offers Break Input Into Fields AND Get Parent Input, never Get Parent Output
  const fromSetterIn = getCompatibleSpawnOptions({
    origin: {
      graphKind: 'visions',
      nodeId: 'set-node-1',
      nodeType: 'objectVariableNode',
      handleId: 'set:json',
      handleType: 'target',
    },
    navLevel: 'vision',
    availableVariables: [parentIn, parentOut],
  });
  assert.equal(fromSetterIn[0].actionType, 'break_var_input');
  assert.ok(fromSetterIn.some((o) => o.actionType === 'spawn_var_get' && o.variableName === 'Vision Input'));
  assert.equal(fromSetterIn.some((o) => o.actionType === 'spawn_var_get' && o.variableName === 'Vision Output'), false);
});

test('getCompatibleSpawnOptions prioritizes defined schemaFields when breaking getter output or assembling setter input', () => {
  const schemaFields = [
    { id: 'fld_user', name: 'user_id', valueType: 'string' as const },
    { id: 'fld_score', name: 'score', valueType: 'number' as const },
  ];
  const parentInWithSchema = createObjectVariable(
    getEncompassedScopeKey('vision', 'v2'),
    'vision',
    'v2',
    'Vision Input',
    'json',
    '',
    0,
    0,
    {
      operation: 'definition',
      variableKey: 'port:vision:v2:input',
      portBinding: 'input',
      schemaFields,
    }
  );

  const getterInstance = createObjectVariable(
    getEncompassedScopeKey('vision', 'v2'),
    'vision',
    'v2',
    'Vision Input',
    'json',
    '',
    100,
    100,
    {
      operation: 'get',
      variableKey: 'port:vision:v2:input',
      portBinding: 'input',
      schemaFields,
    }
  );

  const options = getCompatibleSpawnOptions({
    origin: {
      graphKind: 'visions',
      nodeId: getterInstance.id,
      nodeType: 'objectVariableNode',
      handleId: 'get:json',
      handleType: 'source',
    },
    navLevel: 'vision',
    availableVariables: [parentInWithSchema],
    allVariables: [getterInstance],
  });

  const breakAll = options.find((o) => o.id.startsWith('break-all-fields-'));
  assert.ok(breakAll, 'Should provide Break All Fields option');
  assert.equal(breakAll?.presetFields?.length, 2);
  assert.equal(breakAll?.label.includes('user_id'), true);

  const extractUser = options.find((o) => o.id.includes('fld_user'));
  assert.ok(extractUser, 'Should provide Extract user_id option');
  assert.equal(extractUser?.presetFields?.[0].name, 'user_id');
  assert.equal(extractUser?.presetFields?.[0].valueType, 'string');

  const extractScore = options.find((o) => o.id.includes('fld_score'));
  assert.ok(extractScore, 'Should provide Extract score option');
  assert.equal(extractScore?.presetFields?.[0].name, 'score');
  assert.equal(extractScore?.presetFields?.[0].valueType, 'number');

  const configureOption = options.find((o) => o.id.startsWith('break-var-output-config-'));
  assert.ok(configureOption, 'Should provide Configure Field Break option');
  assert.equal(configureOption?.presetFields?.length, 2);
});

test('getCompatibleSpawnOptions resolves newly defined parent port fields even on previously spawned Getter/Setter nodes', () => {
  const visionScope = getEncompassedScopeKey('vision', 'v3');
  const staleSetter = createObjectVariable(
    visionScope,
    'vision',
    'v3',
    'Vision Output',
    'json',
    '',
    220,
    180,
    {
      operation: 'set',
      variableKey: 'port:vision:v3:output',
      portBinding: 'output',
      schemaFields: [],
    }
  );
  const liveOutputDef = createObjectVariable(
    visionScope,
    'vision',
    'v3',
    'Vision Output',
    'json',
    '',
    0,
    0,
    {
      operation: 'definition',
      variableKey: 'port:vision:v3:output',
      portBinding: 'output',
      schemaFields: [
        { id: 'fld_summary', name: 'summary', valueType: 'string' },
        { id: 'fld_passed', name: 'passed', valueType: 'boolean' },
      ],
    }
  );

  const fromStaleSetter = getCompatibleSpawnOptions({
    origin: {
      graphKind: 'visions',
      nodeId: staleSetter.id,
      nodeType: 'objectVariableNode',
      handleId: 'set:json',
      handleType: 'target',
    },
    navLevel: 'vision',
    availableVariables: [liveOutputDef],
    allVariables: [staleSetter],
  });

  const assembleAll = fromStaleSetter.find((o) => o.id.startsWith('assemble-all-fields-'));
  assert.ok(assembleAll);
  assert.deepEqual(
    assembleAll?.presetFields?.map((f) => f.name),
    ['summary', 'passed']
  );

  const assembleSingle = fromStaleSetter.find((o) => o.id.includes('fld_summary'));
  assert.ok(assembleSingle);
  assert.equal(assembleSingle?.presetFields?.[0].name, 'summary');

  const chooseOption = fromStaleSetter.find((o) => o.id.startsWith('break-var-input-config-'));
  assert.ok(chooseOption);
  assert.equal(chooseOption?.presetFields?.length, 2);

  // Empty parent port schema must return empty presetFields instead of inventing field_1
  const emptyPortDef = createObjectVariable(
    visionScope,
    'vision',
    'v4',
    'Vision Input',
    'any',
    '',
    0,
    0,
    {
      operation: 'definition',
      variableKey: 'port:vision:v4:input',
      portBinding: 'input',
      schemaFields: [],
    }
  );
  const getterForEmpty = createObjectVariable(
    visionScope,
    'vision',
    'v4',
    'Vision Input',
    'any',
    '',
    100,
    100,
    {
      operation: 'get',
      variableKey: 'port:vision:v4:input',
      portBinding: 'input',
      schemaFields: [],
    }
  );
  const emptyOptions = getCompatibleSpawnOptions({
    origin: {
      graphKind: 'visions',
      nodeId: getterForEmpty.id,
      nodeType: 'objectVariableNode',
      handleId: 'get:any',
      handleType: 'source',
    },
    navLevel: 'vision',
    availableVariables: [emptyPortDef],
    allVariables: [getterForEmpty],
  });
  const fallbackBreak = emptyOptions.find((o) => o.actionType === 'break_var_output');
  assert.ok(fallbackBreak);
  assert.deepEqual(fallbackBreak?.presetFields, []);
});

test('getCompatibleSpawnOptions returns only capabilities and workflows when dragging from in-cap:capabilities', () => {
  const options = getCompatibleSpawnOptions({
    origin: {
      graphKind: 'visions',
      nodeId: 'task-1',
      nodeType: 'taskNode',
      handleId: 'in-cap:capabilities',
      handleType: 'target',
    },
    navLevel: 'goal',
    capabilities: [
      {
        id: 'cap-playwright',
        slug: 'playwright-testing',
        name: 'Playwright Testing',
        description: 'End to end browser testing capability',
        status: 'active',
        skills: [],
        scripts: [],
        repos: [],
        endpoints: [],
        mcpServers: [],
        mcpExports: [],
      },
    ],
    workflows: [
      {
        id: 'wf-ci-smoke',
        name: 'CI Smoke Test Workflow',
        description: 'Runs fast smoke checks',
        status: 'active',
        createdAt: '2026-01-01',
        updatedAt: '2026-01-02',
      },
    ],
  });

  const categories = options.map((o) => o.category);
  const actionTypes = options.map((o) => o.actionType);

  // Must only contain capability and workflow
  assert.ok(categories.includes('capability'));
  assert.ok(categories.includes('workflow'));
  assert.equal(categories.includes('branching'), false);
  assert.equal(categories.includes('domain'), false);
  assert.equal(categories.includes('variable'), false);

  assert.ok(actionTypes.includes('spawn_attached_capability'));
  assert.ok(actionTypes.includes('spawn_attached_workflow'));
  assert.equal(actionTypes.includes('spawn_branching'), false);
  assert.equal(actionTypes.includes('spawn_agent_task'), false);

  // Verify labels and handles
  const capOpt = options.find((o) => o.actionType === 'spawn_attached_capability');
  assert.equal(capOpt?.label, 'Playwright Testing');
  assert.equal(capOpt?.newNodeHandleId, 'out-cap:capabilities');

  const wfOpt = options.find((o) => o.actionType === 'spawn_attached_workflow');
  assert.equal(wfOpt?.label, 'CI Smoke Test Workflow');
  assert.equal(wfOpt?.newNodeHandleId, 'out-cap:capabilities');
});

test('filterCapabilitiesByQuery and filterWorkflowsByQuery filter items by name case-insensitively', () => {
  const caps = [
    {
      id: 'cap-1',
      slug: 'supabase-mcp',
      name: 'Supabase MCP',
      description: 'Database bridge',
      status: 'active' as const,
      skills: [],
      scripts: [],
      repos: [],
      endpoints: [],
      mcpServers: [],
      mcpExports: [],
    },
    {
      id: 'cap-2',
      slug: 'playwright-runner',
      name: 'Playwright Testing',
      description: 'Browser runner',
      status: 'active' as const,
      skills: [],
      scripts: [],
      repos: [],
      endpoints: [],
      mcpServers: [],
      mcpExports: [],
    },
  ];
  assert.equal(filterCapabilitiesByQuery(caps, '').length, 2);
  assert.deepEqual(
    filterCapabilitiesByQuery(caps, 'play').map((c) => c.id),
    ['cap-2']
  );
  assert.deepEqual(
    filterCapabilitiesByQuery(caps, 'supabase').map((c) => c.id),
    ['cap-1']
  );

  const wfs = [
    {
      id: 'wf-1',
      name: 'PR Release Pipeline',
      description: 'Deploys PRs',
      status: 'active' as const,
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
    },
    {
      id: 'wf-2',
      name: 'Nightly Security Audit',
      description: 'Audits repos',
      status: 'draft' as const,
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
    },
  ];
  assert.equal(filterWorkflowsByQuery(wfs, '').length, 2);
  assert.deepEqual(
    filterWorkflowsByQuery(wfs, 'security').map((w) => w.id),
    ['wf-2']
  );
});



