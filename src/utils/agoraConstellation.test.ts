import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createPlanNodeForChat,
  getParentChatIdForPlan,
  getPlansForChat,
  removePlanNode,
  renamePlanNode,
} from './agoraConstellation.ts';

test('cannot create a Plan node without a parent Chat node', () => {
  assert.throws(() => createPlanNodeForChat('', 'Orphan Plan'), /parent Chat node/);
  assert.throws(() => createPlanNodeForChat('   ', 'Orphan Plan'), /parent Chat node/);
});

test('multiple Plan nodes can be created from and linked to a single Chat node', () => {
  const first = createPlanNodeForChat('chat-alpha', undefined, [], 'board-1');
  const second = createPlanNodeForChat('chat-alpha', 'Launch Checklist', [first], 'board-2');
  const other = createPlanNodeForChat('chat-beta', 'Other Plan', [first, second], 'board-3');

  const all = [first, second, other];
  assert.equal(first.title, 'Plan 1');
  assert.equal(second.title, 'Launch Checklist');
  assert.equal(getPlansForChat(all, 'chat-alpha').length, 2);
  assert.equal(getPlansForChat(all, 'chat-beta').length, 1);
  assert.equal(getParentChatIdForPlan(all, first.id), 'chat-alpha');
  assert.equal(getParentChatIdForPlan(all, second.id), 'chat-alpha');
  assert.equal(getParentChatIdForPlan(all, other.id), 'chat-beta');
});

test('rename and remove Plan nodes keep sibling links intact', () => {
  const first = createPlanNodeForChat('chat-alpha', 'Plan A');
  const second = createPlanNodeForChat('chat-alpha', 'Plan B', [first]);
  const renamed = renamePlanNode([first, second], first.id, 'Architecture Plan');
  assert.equal(renamed[0].title, 'Architecture Plan');
  assert.equal(renamed[0].parentChatId, 'chat-alpha');

  const afterRemove = removePlanNode(renamed, first.id);
  assert.equal(afterRemove.length, 1);
  assert.equal(afterRemove[0].id, second.id);
});
