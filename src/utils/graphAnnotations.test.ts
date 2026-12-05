import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendUniqueCustomEdge,
  createBranchingNode,
  createCustomDomainNode,
  createCustomEdge,
  createEvalNode,
  createFieldBreakNode,
  createGroupingBox,
  createObjectVariable,
  createScriptNode,
  createStickyNote,
  createTaskStep,
  DEFAULT_NODE_BODY_COLORS,
  defaultPortLabelsForBranching,
  ensureUniqueStickyNoteName,
  formatRuleSetText,
  getEncompassedScopeKey,
  getVariableDefinitionsForScopes,
  isPointInsideRect,
  normalizeScopedVariables,
  parseRuleSetText,
  resolveApplicableConstraints,
  resolveNodeBodyColor,
  resolveScopedContextNotes,
  sanitizeStepExternalUrl,
} from './graphAnnotations';

test('DEFAULT_NODE_BODY_COLORS assigns distinct body colors to each node type', () => {
  const values = Object.values(DEFAULT_NODE_BODY_COLORS);
  assert.equal(new Set(values).size, values.length);
});

test('resolveNodeBodyColor prioritizes per-node override over per-type preference', () => {
  const prefs = {
    byType: { ...DEFAULT_NODE_BODY_COLORS, goal: '#442211' },
    byNodeId: { 'goal-special': '#113355' },
  };
  assert.equal(resolveNodeBodyColor(prefs, 'goal', 'goal-regular'), '#442211');
  assert.equal(resolveNodeBodyColor(prefs, 'goal', 'goal-special'), '#113355');
});

test('createStickyNote and createGroupingBox scaffold scoped items and spatial containment check', () => {
  const note = createStickyNote('visions:root', 120, 80);
  assert.equal(note.scopeKey, 'visions:root');
  assert.equal(note.x, 120);
  assert.equal(note.y, 80);

  const box = createGroupingBox('systems:root', 100, 100, 'Core Cluster');
  assert.equal(box.scopeKey, 'systems:root');
  assert.equal(box.title, 'Core Cluster');
  assert.equal(isPointInsideRect(250, 200, box), true);
  assert.equal(isPointInsideRect(50, 200, box), false);
});

test('createBranchingNode creates all 3 branching logic node types with valid port labels', () => {
  const miso = createBranchingNode('visions:root', 'multi_in_single_out', 40, 60);
  assert.equal(miso.kind, 'multi_in_single_out');
  assert.equal(miso.portCount, 3);
  assert.deepEqual(miso.portLabels, ['In 1', 'In 2', 'In 3']);

  const simo = createBranchingNode('visions:vision:v1', 'single_in_multi_out', 100, 200);
  assert.equal(simo.kind, 'single_in_multi_out');
  assert.deepEqual(simo.portLabels, ['Route A', 'Route B', 'Fallback']);

  const fanOut = createBranchingNode('systems:root', 'fan_out', 300, 150);
  assert.equal(fanOut.kind, 'fan_out');
  assert.deepEqual(fanOut.portLabels, ['Lane 1', 'Lane 2', 'Lane 3']);
  assert.equal(defaultPortLabelsForBranching('fan_out', 4).length, 4);
});

test('createCustomDomainNode scaffolds contextual domain nodes cleanly with default string fields', () => {
  const goal = createCustomDomainNode('visions:vision:v1', 'goal', 240, 180, 'v1', 2);
  assert.equal(goal.domainKind, 'goal');
  assert.equal(goal.parentId, 'v1');
  assert.equal(goal.readableKey, 'GOAL-NEW-2');
  assert.equal(goal.x, 240);
  assert.equal(goal.y, 180);
  assert.equal(goal.inputType, 'string');
  assert.equal(goal.outputType, 'string');
  assert.deepEqual(goal.inputFields, [{ id: 'fld_in_1', name: 'input', valueType: 'string' }]);
  assert.deepEqual(goal.outputFields, [{ id: 'fld_out_1', name: 'output', valueType: 'string' }]);
});

test('createCustomEdge rejects self-loops and appendUniqueCustomEdge deduplicates identical connections', () => {
  assert.equal(createCustomEdge('visions:root', 'a', 'a'), null);
  const e1 = createCustomEdge('visions:root', 'a', 'b', 'out', 'in');
  const e2 = createCustomEdge('visions:root', 'a', 'b', 'out', 'in');
  const e3 = createCustomEdge('visions:root', 'a', 'b', 'out-1', 'in');
  assert.ok(e1 && e2 && e3);

  let list = appendUniqueCustomEdge([], e1);
  list = appendUniqueCustomEdge(list, e2);
  assert.equal(list.length, 1);
  list = appendUniqueCustomEdge(list, e3);
  assert.equal(list.length, 2);
});

test('sticky notes enforce unique names within scope and propagate lightweight proxies downstream', () => {
  const n1 = createStickyNote('visions:vision:v1', 0, 0, undefined, 'Architecture Spec', []);
  const n2 = createStickyNote('visions:vision:v1', 50, 50, undefined, 'Architecture Spec', [n1]);
  assert.equal(n1.name, 'Architecture Spec');
  assert.equal(n2.name, 'Architecture Spec (2)');
  assert.equal(ensureUniqueStickyNoteName([n1, n2], 'visions:vision:v1', 'Architecture Spec'), 'Architecture Spec (3)');

  const resolved = resolveScopedContextNotes([n1, n2], 'visions:goal:g1', ['visions:vision:v1']);
  assert.equal(resolved.length, 2);
  assert.equal(resolved[0].isProxy, true);
  assert.equal(resolved[0].readOnly, true);
  assert.equal(resolved[0].sourceNoteId, n1.id);
});

test('createObjectVariable and createEvalNode scaffold scoped variables and Eval gates', () => {
  const v = createObjectVariable('visions:vision:v1', 'vision', 'v1', 'target_sha', 'string', 'abc123', 100, 120);
  assert.equal(v.ownerScope, 'vision');
  assert.equal(v.valueType, 'string');
  assert.equal(v.value, 'abc123');

  const ev = createEvalNode('visions:goal:g1', 'Gate 1', 'string', 'abc123', 'equals', 300, 120);
  assert.equal(ev.sourceType, 'string');
  assert.equal(ev.lastStatus, 'pending');
});

test('Vision -> Goal -> Task context propagation keeps proxy references without duplicating content', () => {
  const visionNote = createStickyNote('visions:vision:v1', 0, 0, undefined, 'Vision Spec', []);
  visionNote.text = 'Authoritative Vision spec';
  const goalNote = createStickyNote('visions:goal:g1', 10, 10, undefined, 'Goal Note', []);
  goalNote.text = 'Goal local note';

  const taskResolved = resolveScopedContextNotes(
    [visionNote, goalNote],
    'visions:task:t1',
    ['visions:goal:g1', 'visions:vision:v1']
  );
  assert.equal(taskResolved.length, 2);
  assert.equal(taskResolved.every((n) => n.isProxy && n.readOnly), true);
  assert.deepEqual(
    taskResolved.map((n) => n.sourceNoteId).sort(),
    [goalNote.id, visionNote.id].sort()
  );
});

test('getEncompassedScopeKey and normalizeScopedVariables place owner variables inside their encompassed inner graph', () => {
  assert.equal(getEncompassedScopeKey('vision', 'v-123'), 'visions:vision:v-123');
  assert.equal(getEncompassedScopeKey('goal', 'g-456'), 'visions:goal:g-456');
  assert.equal(getEncompassedScopeKey('task', 't-789'), 'visions:task:t-789');

  const legacyMisScoped = {
    id: 'objvar-legacy',
    scopeKey: 'visions:root',
    ownerScope: 'vision' as const,
    ownerId: 'v-123',
    name: 'release_sha',
    valueType: 'string' as const,
    value: 'main',
    x: 200,
    y: 200,
  };
  const normalized = normalizeScopedVariables([legacyMisScoped]);
  assert.equal(normalized[0].scopeKey, 'visions:vision:v-123');

  const defs = getVariableDefinitionsForScopes(normalized, ['visions:vision:v-123']);
  assert.equal(defs.length, 1);
  assert.equal(defs[0].name, 'release_sha');
  assert.equal(getVariableDefinitionsForScopes(normalized, ['visions:root']).length, 0);
});

test('createCustomDomainNode distinguishes Agent vs Human task and sets typed input/output ports', () => {
  const agentTask = createCustomDomainNode('visions:goal:g1', 'task', 100, 120, 'g1', 1, {
    executionActorType: 'agent',
    inputType: 'json',
    outputType: 'artifact',
    title: 'Generate Report',
  });
  const humanTask = createCustomDomainNode('visions:goal:g1', 'task', 300, 120, 'g1', 2, {
    executionActorType: 'human',
    inputType: 'artifact',
    outputType: 'boolean',
    title: 'Sign Off Release',
  });
  assert.equal(agentTask.executionActorType, 'agent');
  assert.equal(agentTask.inputType, 'json');
  assert.equal(agentTask.outputType, 'artifact');
  assert.equal(humanTask.executionActorType, 'human');
  assert.equal(humanTask.inputType, 'artifact');
  assert.equal(humanTask.outputType, 'boolean');
  assert.notEqual(agentTask.readableKey, humanTask.readableKey);
});

test('delete A -> add B -> delete A & B -> add C invariant never resurrects deleted nodes', () => {
  const a = createCustomDomainNode('visions:root', 'vision', 10, 10, null, 1, { title: 'A' });
  const b = createCustomDomainNode('visions:root', 'vision', 20, 20, null, 2, { title: 'B' });
  const c = createCustomDomainNode('visions:root', 'vision', 30, 30, null, 3, { title: 'C' });

  let list = [a];
  list = list.filter((n) => n.id !== a.id);
  list = [...list, b];
  assert.deepEqual(list.map((n) => n.title), ['B']);

  list = list.filter((n) => n.id !== a.id && n.id !== b.id);
  list = [...list, c];
  assert.deepEqual(list.map((n) => n.title), ['C']);
});

test('createFieldBreakNode initializes break_output and break_input specs cleanly', () => {
  const breakOut = createFieldBreakNode(
    'visions:vision:v1',
    'break_output',
    'Split Vision Input',
    'json',
    [
      { id: 'fld_1', name: 'repo', valueType: 'string' },
      { id: 'fld_2', name: 'count', valueType: 'number' },
    ],
    220,
    180,
    'var-get-1'
  );
  assert.equal(breakOut.direction, 'break_output');
  assert.equal(breakOut.parentType, 'json');
  assert.equal(breakOut.fields.length, 2);
  assert.equal(breakOut.sourceVariableId, 'var-get-1');

  const breakIn = createFieldBreakNode(
    'visions:goal:g1',
    'break_input',
    '',
    'artifact',
    [],
    300,
    240
  );
  assert.equal(breakIn.title, 'Assemble Fields (Set)');
  assert.equal(breakIn.fields.length, 1);
  assert.equal(breakIn.fields[0].name, 'field_1');
});

test('sanitizeStepExternalUrl permits only http/https URLs and createScriptNode/createTaskStep scaffold clean items', () => {
  assert.equal(sanitizeStepExternalUrl('https://example.com/docs?q=1'), 'https://example.com/docs?q=1');
  assert.equal(sanitizeStepExternalUrl('http://localhost:3000/test'), 'http://localhost:3000/test');
  assert.equal(sanitizeStepExternalUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeStepExternalUrl('data:text/html,hi'), null);
  assert.equal(sanitizeStepExternalUrl('not a url'), null);

  const script = createScriptNode('visions:task:t1', 120, 220, 'Transform Data', 'return 42;');
  assert.equal(script.scopeKey, 'visions:task:t1');
  assert.equal(script.title, 'Transform Data');
  assert.equal(script.code, 'return 42;');
  assert.equal(script.runCount, 0);

  const step = createTaskStep('visions:task:t1', 't1', 'Run transformation', 1, {
    capabilitySlugs: ['atax-tooling', 'atax-tooling'],
    scriptNodeIds: [script.id],
    links: [
      { id: '1', label: 'Good', url: 'https://atax.dev' },
      { id: '2', label: 'Evil', url: 'javascript:alert(1)' },
    ],
  });
  assert.deepEqual(step.capabilitySlugs, ['atax-tooling']);
  assert.deepEqual(step.scriptNodeIds, [script.id]);
  assert.equal(step.links.length, 1);
  assert.equal(step.links[0].url, 'https://atax.dev/');
});

test('rule_set sticky notes format numbered lists and inherit parent Vision -> Goal -> Task constraints', () => {
  assert.deepEqual(parseRuleSetText('1. First rule\n2. Second rule\n- Third rule'), [
    'First rule',
    'Second rule',
    'Third rule',
  ]);
  assert.equal(formatRuleSetText(['Alpha', 'Beta']), '1. Alpha\n2. Beta');

  const visionRules = createStickyNote(
    'visions:vision:v1',
    10,
    10,
    undefined,
    'Vision Constraints',
    [],
    'rule_set',
    ['Never expose credentials', 'Always validate inputs']
  );
  assert.equal(visionRules.noteType, 'rule_set');
  assert.deepEqual(visionRules.rules, ['Never expose credentials', 'Always validate inputs']);
  assert.equal(visionRules.text, '1. Never expose credentials\n2. Always validate inputs');

  const goalRules = createStickyNote(
    'visions:goal:g1',
    20,
    20,
    undefined,
    'Goal Constraints',
    [],
    'rule_set',
    ['Run integration tests before merge']
  );

  const taskRules = createStickyNote(
    'visions:task:t1',
    30,
    30,
    undefined,
    'Task Constraints',
    [],
    'rule_set',
    ['Keep diff minimal']
  );

  const taskContext = createStickyNote(
    'visions:task:t1',
    40,
    40,
    undefined,
    'Task Context',
    [],
    'context'
  );
  taskContext.text = 'Just informational context';

  // Scoped context resolution preserves noteType & rules on inherited proxies
  const scoped = resolveScopedContextNotes(
    [visionRules, goalRules, taskRules, taskContext],
    'visions:task:t1',
    ['visions:vision:v1', 'visions:goal:g1']
  );
  const proxyVision = scoped.find((n) => n.sourceNoteId === visionRules.id);
  assert.ok(proxyVision);
  assert.equal(proxyVision.noteType, 'rule_set');
  assert.deepEqual(proxyVision.rules, ['Never expose credentials', 'Always validate inputs']);

  // Applicable constraints for task include Vision -> Goal -> Task rules (excluding context notes)
  const resolved = resolveApplicableConstraints({
    allNotes: [visionRules, goalRules, taskRules, taskContext],
    targetScopeKey: 'visions:task:t1',
    parentScopeKeys: ['visions:vision:v1', 'visions:goal:g1'],
  });
  assert.deepEqual(resolved.statements, [
    'Never expose credentials',
    'Always validate inputs',
    'Run integration tests before merge',
    'Keep diff minimal',
  ]);
  assert.equal(resolved.constraints[0].inherited, true);
  assert.equal(resolved.constraints[3].inherited, false);
  assert.equal(resolved.constraints[3].index, 4);
});


