import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkingBrainSessionService } from './working-brain-session-service.mjs';

test('session service lists options without selecting a global active Brain', async () => {
  const service = createWorkingBrainSessionService({
    listWorkingBrains: async () => [{ id: 'wb-a', name: 'Audio' }],
    createWorkingBrain: async () => null,
    getSessionBinding: async () => null,
    saveSessionBinding: async () => {},
    getWorkingBrain: async () => null,
  });
  const menu = await service.options({ principal: { id: 'p1' }, sessionId: 's1' });
  assert.equal(menu.selection_required, true);
  assert.equal(menu.selected_working_brain_id, null);
  assert.equal(menu.options[0].id, 'wb-a');
});

test('session selection persists a principal + MCP-session binding', async () => {
  let saved;
  const brain = { id: 'wb-a', name: 'Audio' };
  const service = createWorkingBrainSessionService({
    listWorkingBrains: async () => [brain],
    createWorkingBrain: async () => null,
    getSessionBinding: async () => null,
    saveSessionBinding: async ({ binding }) => { saved = binding; },
    getWorkingBrain: async ({ workingBrainId }) => workingBrainId === brain.id ? brain : null,
  });
  const result = await service.select({ principal: { id: 'p1' }, sessionId: 's1', workingBrainId: 'wb-a' });
  assert.equal(result.selected, true);
  assert.equal(saved.principal_id, 'p1');
  assert.equal(saved.session_id, 's1');
  assert.equal(saved.working_brain_id, 'wb-a');
});

test('two sessions can resolve different Brains independently', async () => {
  const brains = new Map([['wb-a', { id: 'wb-a' }], ['wb-b', { id: 'wb-b' }]]);
  const bindings = new Map([['s1', { workingBrainId: 'wb-a' }], ['s2', { workingBrainId: 'wb-b' }]]);
  const service = createWorkingBrainSessionService({
    listWorkingBrains: async () => [...brains.values()],
    createWorkingBrain: async () => null,
    getSessionBinding: async ({ sessionId }) => bindings.get(sessionId),
    saveSessionBinding: async () => {},
    getWorkingBrain: async ({ workingBrainId }) => brains.get(workingBrainId),
  });
  const a = await service.resolve({ principal: { id: 'p1' }, sessionId: 's1' });
  const b = await service.resolve({ principal: { id: 'p1' }, sessionId: 's2' });
  assert.equal(a.workingBrainId, 'wb-a');
  assert.equal(b.workingBrainId, 'wb-b');
  await assert.rejects(
    () => service.resolve({ principal: { id: 'p1' }, sessionId: 's1', requestedWorkingBrainId: 'wb-b' }),
    (error) => error.code === 'working_brain_session_mismatch',
  );
});

test('session service forwards the canonical database adapter to persistence hooks', async () => {
  const db = { rpc() {} };
  let readDb;
  let writeDb;
  const service = createWorkingBrainSessionService({
    listWorkingBrains: async () => [{ id: 'wb-a', name: 'Audio' }],
    createWorkingBrain: async () => null,
    getSessionBinding: async ({ db: received }) => { readDb = received; return null; },
    saveSessionBinding: async ({ db: received }) => { writeDb = received; },
    getWorkingBrain: async () => ({ id: 'wb-a', name: 'Audio' }),
  });
  await service.options({ principal: { id: 'p1' }, sessionId: 's1', db });
  await service.select({ principal: { id: 'p1' }, sessionId: 's1', workingBrainId: 'wb-a', db });
  assert.equal(readDb, db);
  assert.equal(writeDb, db);
});
