import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dispatchDomainSpaceRequest } from './domainSpaceService';

async function handleDomainSpaceRequest(request: Request, env: Record<string, string | undefined>) {
  const res = await dispatchDomainSpaceRequest(request, env);
  assert.ok(res, `Expected route match for ${request.url}`);
  return res;
}
import { resetVisualState } from '../tools/atax-mcp/visual-store.mjs';

test('working brains collection exposes every created brain without globally activating new ones', async () => {
  resetVisualState('all');
  const created: Array<Record<string, unknown>> = [];
  for (const item of [
    { name: 'ATAX Architecture', description: 'Core MCP and Working Brain design', tags: ['atax', 'mcp'] },
    { name: 'Cloudflare AI', description: 'Workers AI provider integration', tags: ['cloudflare', 'ai'] },
  ]) {
    const res = await handleDomainSpaceRequest(
      new Request('https://atax.local/api/domain-space/brains/working/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(item),
      }),
      {},
    );
    assert.equal(res.status, 201);
    const body = res.body as Record<string, unknown>;
    assert.equal(body.created, true);
    assert.equal(body.activeWorkingBrainId, undefined);
    created.push(body.workingBrain as Record<string, unknown>);
  }

  const list = await handleDomainSpaceRequest(
    new Request('https://atax.local/api/domain-space/brains/working/list'),
    {},
  );
  assert.equal(list.status, 200);
  const listBody = list.body as { workingBrains: Array<Record<string, unknown>>; count: number };
  assert.equal(listBody.count, listBody.workingBrains.length);
  const ids = new Set(listBody.workingBrains.map((b) => String(b.id)));
  for (const brain of created) {
    assert.ok(ids.has(String(brain.id)), `Expected working brain ${String(brain.id)} in collection`);
  }

  // Independent edit by explicit workingBrainId does not alter the peer Working Brain
  const firstId = String(created[0].id);
  const secondId = String(created[1].id);
  const upd = await handleDomainSpaceRequest(
    new Request('https://atax.local/api/domain-space/brains/working/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workingBrainId: firstId,
        description: 'Updated ATAX Architecture description',
        tags: ['atax', 'mcp', 'verified'],
      }),
    }),
    {},
  );
  assert.equal(upd.status, 200);

  const afterUpd = await handleDomainSpaceRequest(
    new Request('https://atax.local/api/domain-space/brains/working/list'),
    {},
  );
  const afterList = (afterUpd.body as { workingBrains: Array<Record<string, unknown>> }).workingBrains;
  const firstAfter = afterList.find((b) => b.id === firstId);
  const secondAfter = afterList.find((b) => b.id === secondId);
  assert.equal(firstAfter?.description, 'Updated ATAX Architecture description');
  assert.equal(secondAfter?.description, 'Workers AI provider integration');

  // Explicit workingBrainId scopes mounts independently across peer Working Brains
  const ltRes = await handleDomainSpaceRequest(
    new Request('https://atax.local/api/domain-space/brains', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Cloudflare Docs', description: 'Workers AI reference', tags: ['cloudflare'] }),
    }),
    {},
  );
  assert.equal(ltRes.status, 201);
  const ltId = String((ltRes.body as { brain: { id: string } }).brain.id);

  const mountRes = await handleDomainSpaceRequest(
    new Request('https://atax.local/api/domain-space/brains/working/mount', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workingBrainId: secondId, brainId: ltId, op: 'add', weight: 1.0 }),
    }),
    {},
  );
  assert.equal(mountRes.status, 200);

  const checkFirst = await handleDomainSpaceRequest(
    new Request(`https://atax.local/api/domain-space/brains/working?workingBrainId=${encodeURIComponent(firstId)}`),
    {},
  );
  const checkSecond = await handleDomainSpaceRequest(
    new Request(`https://atax.local/api/domain-space/brains/working?workingBrainId=${encodeURIComponent(secondId)}`),
    {},
  );
  const firstMounts = ((checkFirst.body as { workingBrain: { mounts: unknown[] } }).workingBrain.mounts || []);
  const secondMounts = ((checkSecond.body as { workingBrain: { mounts: Array<{ brainId: string }> } }).workingBrain.mounts || []);
  assert.equal(firstMounts.length, 0);
  assert.equal(secondMounts.length, 1);
  assert.equal(secondMounts[0].brainId, ltId);

  resetVisualState('all');
});
