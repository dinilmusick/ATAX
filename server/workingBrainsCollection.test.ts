import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchDomainSpaceRequest } from './domainSpaceService.ts';

test('Working Brain collection API creates, lists, and selects independent named brains', async () => {
  const suffix = Math.random().toString(36).slice(2, 9);
  const names = [`Routing Test Alpha ${suffix}`, `Routing Test Beta ${suffix}`];
  const created = [];
  for (const name of names) {
    const response = await dispatchDomainSpaceRequest(new Request('http://localhost/api/domain-space/brains/working/create', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, description: `Test workspace for ${name}`, select: false }),
    }), {});
    assert.equal(response?.status, 201);
    const body = response?.body as { workingBrain: { id: string }; workingBrains: Array<{ id: string; name: string }> };
    assert.ok(body.workingBrain.id);
    created.push(body.workingBrain.id);
  }

  const listResponse = await dispatchDomainSpaceRequest(
    new Request('http://localhost/api/domain-space/brains/working/list'),
    {},
  );
  assert.equal(listResponse?.status, 200);
  const list = listResponse?.body as { workingBrains: Array<{ id: string; name: string }>; count: number };
  for (const id of created) assert.ok(list.workingBrains.some(brain => brain.id === id));
  assert.ok(list.count >= 2);

  const selectResponse = await dispatchDomainSpaceRequest(new Request('http://localhost/api/domain-space/brains/working/select', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workingBrain: created[0] }),
  }), {});
  assert.equal(selectResponse?.status, 200);
  const selected = selectResponse?.body as { workingBrain: { id: string }; workingBrains: Array<{ id: string; isActive?: boolean }> };
  assert.equal(selected.workingBrain.id, created[0]);
  assert.ok(selected.workingBrains.some(brain => brain.id === created[0] && brain.isActive));
  assert.ok(selected.workingBrains.some(brain => brain.id === created[1]));
});
