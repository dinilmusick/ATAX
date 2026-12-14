import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkingBrainSessionService } from './working-brain-session-service.mjs';
import { assertWorkingBrainSelected, assertWorkingBrainSessionMatch } from '../../shared/working-brain-session-contract.mjs';

function makeService() {
  const brains = [
    { id: 'working-a', name: 'Workspace A', description: 'First workspace' },
    { id: 'working-b', name: 'Workspace B', description: 'Second workspace' },
  ];
  const bindings = new Map();
  return {
    bindings,
    service: createWorkingBrainSessionService({
      listWorkingBrains: async () => brains,
      createWorkingBrain: async () => ({ id: 'working-created', name: 'Created' }),
      getWorkingBrain: async ({ workingBrainId }) => brains.find((brain) => brain.id === workingBrainId) || null,
      getSessionBinding: async ({ sessionId }) => bindings.get(sessionId) || null,
      saveSessionBinding: async ({ sessionId, binding }) => {
        bindings.set(sessionId, { workingBrainId: binding.working_brain_id });
        return { ok: true };
      },
    }),
  };
}

test('a new MCP session has no implicit Working Brain selection', async () => {
  const { service } = makeService();
  const menu = await service.options({ principal: { id: 'principal-a' }, sessionId: 'client-a' });
  assert.equal(menu.selection_required, true);
  assert.equal(menu.selected_working_brain_id, null);
  assert.throws(() => assertWorkingBrainSelected(null), { code: 'WORKING_BRAIN_SELECTION_REQUIRED' });
});

test('an unselected session is rejected instead of falling back to a catalogue entry', async () => {
  const { service } = makeService();
  await assert.rejects(
    service.resolve({ principal: { id: 'principal-a' }, sessionId: 'client-a' }),
    { code: 'WORKING_BRAIN_SELECTION_REQUIRED' },
  );
});

test('selection is client-session scoped and resolves only the selected workspace', async () => {
  const { service } = makeService();
  await service.select({ principal: { id: 'principal-a' }, sessionId: 'client-a', workingBrainId: 'working-a' });
  await service.select({ principal: { id: 'principal-a' }, sessionId: 'client-b', workingBrainId: 'working-b' });
  const a = await service.resolve({ principal: { id: 'principal-a' }, sessionId: 'client-a' });
  const b = await service.resolve({ principal: { id: 'principal-a' }, sessionId: 'client-b' });
  assert.equal(a.workingBrainId, 'working-a');
  assert.equal(b.workingBrainId, 'working-b');
});

test('a request cannot override its session-selected Working Brain', async () => {
  const { service } = makeService();
  await service.select({ principal: { id: 'principal-a' }, sessionId: 'client-a', workingBrainId: 'working-a' });
  assert.throws(
    () => assertWorkingBrainSessionMatch({ workingBrainId: 'working-a' }, 'working-b'),
    { code: 'working_brain_session_mismatch' },
  );
  await assert.rejects(
    service.resolve({ principal: { id: 'principal-a' }, sessionId: 'client-a', requestedWorkingBrainId: 'working-b' }),
    { code: 'working_brain_session_mismatch' },
  );
});

test('deleted or inaccessible selections fail closed', async () => {
  const { service, bindings } = makeService();
  bindings.set('client-a', { workingBrainId: 'working-deleted' });
  await assert.rejects(
    service.resolve({ principal: { id: 'principal-a' }, sessionId: 'client-a' }),
    { code: 'selected_working_brain_unavailable' },
  );
});
