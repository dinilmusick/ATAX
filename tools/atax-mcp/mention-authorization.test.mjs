import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MENTION_RESOURCE_KINDS,
  parseResourceMentions,
  evaluateMentionAuthorization,
  revokeMentionGrant,
  assertMentionGrantAuthorized,
} from '../../shared/mention-authorization-contract.mjs';

test('parses agent, @Atax, Brain, Vision, Goal, Storage Volume, and Capability Workflow mentions without granting access', () => {
  const mentions = parseResourceMentions(
    'Hey @claude and @Atax, check @brain:working-v2, @vision:vis-1, @goal:goal-1, @volume:vol_r2[read,list], and @workflow:w_abc123456789[execute]',
    { knownAgents: ['claude'] }
  );

  const kinds = mentions.map((m) => m.kind);
  assert.ok(kinds.includes('agent'));
  assert.ok(kinds.includes('atax'));
  assert.ok(kinds.includes('brain'));
  assert.ok(kinds.includes('vision'));
  assert.ok(kinds.includes('goal'));
  assert.ok(kinds.includes('storage_volume'));
  assert.ok(kinds.includes('capability_workflow'));
  assert.equal('operations' in mentions[0], false);
  assert.deepEqual(MENTION_RESOURCE_KINDS, [
    'agent',
    'atax',
    'brain',
    'vision',
    'goal',
    'storage_volume',
    'capability_workflow',
  ]);
});

test('rejects legacy task mentions', () => {
  assert.throws(() => parseResourceMentions('Please inspect @task:legacy-123'), /capability_workflow/i);
});

test('agent mention and @Atax never automatically grant the entire ATAX tool surface', () => {
  const mentions = parseResourceMentions('@claude @Atax @volume:vol_b2[read,delete]', { knownAgents: ['claude'] });
  const decision = evaluateMentionAuthorization({
    mentions,
    actorId: 'agent:claude',
    runId: 'run-1',
    policy: {
      allowAtaxOperations: ['discover_capabilities', 'inspect_workflow'],
      resourcePolicies: { 'storage_volume:vol_b2': ['read', 'list'] },
    },
  });

  assert.equal(decision.grantsFullToolSurface, false);
  const agentGrant = decision.grants.find((g) => g.resourceKind === 'agent');
  assert.deepEqual(agentGrant.operations, ['notify']);

  const ataxGrant = decision.grants.find((g) => g.resourceKind === 'atax');
  assert.deepEqual(ataxGrant.operations, ['discover_capabilities', 'inspect_workflow']);
  assert.throws(
    () => assertMentionGrantAuthorized({ grants: decision.grants, resourceKind: 'atax', resourceId: 'atax', operation: 'execute_workflow' }),
    /Unauthorized/i
  );

  const volGrant = decision.grants.find((g) => g.resourceKind === 'storage_volume');
  assert.deepEqual(volGrant.operations, ['read']);
  assert.equal(volGrant.exposesCredentials, false);
  assert.throws(
    () => assertMentionGrantAuthorized({ grants: decision.grants, resourceKind: 'storage_volume', resourceId: 'vol_b2', operation: 'delete' }),
    /Unauthorized/i
  );
  assert.ok(decision.auditEvents.length >= 3);
});

test('mention grants are revocable and immediately fail authorization once revoked', () => {
  const mentions = parseResourceMentions('@brain:b-1 @goal:g-1 @volume:vol_macos[read]');
  const decision = evaluateMentionAuthorization({
    mentions,
    actorId: 'agent:gemini',
    runId: 'run-2',
    policy: {
      defaultOperationsByKind: { brain: ['read_viewport'], goal: ['read'] },
      resourcePolicies: { 'storage_volume:vol_macos': ['read'] },
    },
  });

  const volGrant = decision.grants.find((g) => g.resourceKind === 'storage_volume');
  assert.ok(volGrant);
  assert.equal(
    assertMentionGrantAuthorized({ grants: decision.grants, resourceKind: 'storage_volume', resourceId: 'vol_macos', operation: 'read' }).authorized,
    true
  );

  const { grant: revokedGrant, auditEvent } = revokeMentionGrant(volGrant, { revokedBy: 'owner-1', reason: 'run_finished' });
  assert.equal(auditEvent.eventType, 'mention_grant_revoked');
  assert.throws(
    () => assertMentionGrantAuthorized({ grants: [revokedGrant], resourceKind: 'storage_volume', resourceId: 'vol_macos', operation: 'read' }),
    /Unauthorized/i
  );
});
